const dns = require("dns");
const https = require("https");
const net = require("net");
const { Readable } = require("stream");

const DOH_ENDPOINTS = [
    (hostname) =>
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=A`,
    (hostname) =>
        `https://dns.google/resolve?name=${encodeURIComponent(hostname)}&type=A`
];

const NULL_BODY_STATUSES = new Set([204, 205, 304]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
const DOH_QUERY_TIMEOUT_MS = 5000;
const REQUEST_TIMEOUT_MS = 15000;

const dnsCache = new Map();
const inFlightLookups = new Map();
const sharedHttpsAgent = new https.Agent({ keepAlive: true });

function shouldUseDoh(hostname, configuredHost) {
    if (!hostname || net.isIP(hostname)) return false;
    const normalized = hostname.toLowerCase();
    if (configuredHost && normalized === configuredHost.toLowerCase()) {
        return true;
    }
    return normalized.endsWith(".supabase.co");
}

async function querySingleDohEndpoint(endpointUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOH_QUERY_TIMEOUT_MS);

    try {
        const res = await globalThis.fetch(endpointUrl, {
            method: "GET",
            headers: { Accept: "application/dns-json" },
            signal: controller.signal
        });

        if (!res.ok) {
            throw new Error(`DoH query failed with status ${res.status}`);
        }

        const payload = await res.json();
        const answers = Array.isArray(payload?.Answer) ? payload.Answer : [];
        const aRecords = answers.filter(
            (record) => record && record.type === 1 && net.isIPv4(record.data)
        );

        if (aRecords.length === 0) {
            throw new Error("DoH response contained no IPv4 A records");
        }

        const ips = aRecords.map((record) => record.data);
        const minTtl = aRecords.reduce(
            (min, record) => Math.min(min, Number(record.TTL) || 60),
            300
        );
        const ttlSeconds = Math.max(30, Math.min(minTtl, 300));

        return { ips, ttlSeconds };
    } finally {
        clearTimeout(timer);
    }
}

async function resolveViaDoh(hostname) {
    const now = Date.now();
    const cached = dnsCache.get(hostname);
    if (cached && cached.expiresAt > now) {
        return cached.ips;
    }

    if (inFlightLookups.has(hostname)) {
        return inFlightLookups.get(hostname);
    }

    const promise = (async () => {
        let lastError = null;
        for (const buildUrl of DOH_ENDPOINTS) {
            try {
                const { ips, ttlSeconds } = await querySingleDohEndpoint(buildUrl(hostname));
                dnsCache.set(hostname, {
                    ips,
                    expiresAt: Date.now() + ttlSeconds * 1000
                });
                return ips;
            } catch (err) {
                lastError = err;
            }
        }
        throw lastError || new Error(`Unable to resolve ${hostname} via DoH`);
    })().finally(() => {
        inFlightLookups.delete(hostname);
    });

    inFlightLookups.set(hostname, promise);
    return promise;
}

function createDohLookup(configuredHost) {
    return (hostname, options, callback) => {
        let cb = callback;
        let opts = options;
        if (typeof opts === "function") {
            cb = opts;
            opts = {};
        }

        if (!shouldUseDoh(hostname, configuredHost)) {
            return dns.lookup(hostname, opts, cb);
        }

        resolveViaDoh(hostname)
            .then((ips) => {
                if (opts && opts.all) {
                    cb(
                        null,
                        ips.map((address) => ({ address, family: 4 }))
                    );
                } else {
                    cb(null, ips[0], 4);
                }
            })
            .catch(() => {
                // Fall back to system DNS if external DoH is unreachable (e.g., private intranet)
                dns.lookup(hostname, opts, cb);
            });
    };
}

function normalizeHeaders(inputHeaders, initHeaders) {
    const merged = new Headers(inputHeaders || undefined);
    if (initHeaders) {
        new Headers(initHeaders).forEach((value, key) => {
            merged.set(key, value);
        });
    }

    const plain = {};
    merged.forEach((value, key) => {
        plain[key] = value;
    });
    return plain;
}

async function normalizeBody(body) {
    if (body === null || body === undefined) return null;
    if (typeof body === "string" || Buffer.isBuffer(body)) return body;
    if (body instanceof URLSearchParams) return body.toString();
    if (body instanceof ArrayBuffer) return Buffer.from(body);
    if (ArrayBuffer.isView(body)) {
        return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
    }
    if (typeof body.arrayBuffer === "function") {
        return Buffer.from(await body.arrayBuffer());
    }
    if (typeof body.getReader === "function") {
        return Readable.fromWeb(body);
    }
    return String(body);
}

function buildResponseHeaders(nodeHeaders) {
    const headers = new Headers();
    for (const [key, value] of Object.entries(nodeHeaders || {})) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
            for (const item of value) {
                headers.append(key, String(item));
            }
        } else {
            headers.set(key, String(value));
        }
    }
    return headers;
}

function createAbortError() {
    return new DOMException("The operation was aborted.", "AbortError");
}

function createDohFetch(supabaseUrl) {
    let configuredHost = null;
    try {
        if (supabaseUrl) {
            configuredHost = new URL(supabaseUrl).hostname;
        }
    } catch {
        configuredHost = null;
    }

    const lookup = createDohLookup(configuredHost);

    async function performRequest(targetUrl, method, headers, body, signal, redirectMode, redirectCount) {
        if (signal?.aborted) {
            throw createAbortError();
        }

        if (targetUrl.protocol !== "https:" || !shouldUseDoh(targetUrl.hostname, configuredHost)) {
            return globalThis.fetch(targetUrl.toString(), {
                method,
                headers,
                body: body ?? undefined,
                signal,
                redirect: redirectMode
            });
        }

        const response = await new Promise((resolve, reject) => {
            let settled = false;
            const settle = (fn, value) => {
                if (settled) return;
                settled = true;
                cleanup();
                fn(value);
            };

            const req = https.request(
                targetUrl,
                {
                    method,
                    headers,
                    agent: sharedHttpsAgent,
                    lookup,
                    timeout: REQUEST_TIMEOUT_MS
                },
                (res) => {
                    const status = res.statusCode || 500;
                    const resHeaders = buildResponseHeaders(res.headers);

                    if (REDIRECT_STATUSES.has(status) && resHeaders.get("location")) {
                        res.resume();
                        if (redirectMode === "manual") {
                            settle(
                                resolve,
                                new Response(null, {
                                    status,
                                    statusText: res.statusMessage || "",
                                    headers: resHeaders
                                })
                            );
                            return;
                        }
                        if (redirectMode === "error" || redirectCount >= MAX_REDIRECTS) {
                            settle(reject, new TypeError("fetch failed"));
                            return;
                        }

                        const nextUrl = new URL(resHeaders.get("location"), targetUrl);
                        const nextMethod = status === 303 || ((status === 301 || status === 302) && method === "POST")
                            ? "GET"
                            : method;
                        const nextBody = nextMethod === "GET" ? null : body;
                        const nextHeaders = { ...headers };
                        if (nextMethod === "GET") {
                            delete nextHeaders["content-length"];
                            delete nextHeaders["content-type"];
                        }

                        performRequest(nextUrl, nextMethod, nextHeaders, nextBody, signal, redirectMode, redirectCount + 1)
                            .then((r) => settle(resolve, r))
                            .catch((e) => settle(reject, e));
                        return;
                    }

                    const hasNullBody = NULL_BODY_STATUSES.has(status) || method === "HEAD";
                    if (hasNullBody) {
                        res.resume();
                        settle(
                            resolve,
                            new Response(null, {
                                status,
                                statusText: res.statusMessage || "",
                                headers: resHeaders
                            })
                        );
                        return;
                    }

                    const webBody = Readable.toWeb(res);
                    settle(
                        resolve,
                        new Response(webBody, {
                            status,
                            statusText: res.statusMessage || "",
                            headers: resHeaders
                        })
                    );
                }
            );

            const onAbort = () => {
                const err = createAbortError();
                req.destroy(err);
                settle(reject, err);
            };

            const cleanup = () => {
                if (signal) {
                    signal.removeEventListener("abort", onAbort);
                }
            };

            if (signal) {
                signal.addEventListener("abort", onAbort, { once: true });
            }

            req.on("timeout", () => {
                const cause = Object.assign(
                    new Error(`Request timeout (${targetUrl.hostname}:443)`),
                    { code: "ETIMEDOUT" }
                );
                const err = new TypeError("fetch failed", { cause });
                req.destroy(err);
                settle(reject, err);
            });

            req.on("error", (err) => {
                const wrapped = err?.name === "AbortError"
                    ? err
                    : new TypeError("fetch failed", { cause: err });
                settle(reject, wrapped);
            });

            if (body instanceof Readable) {
                body.on("error", (err) => req.destroy(err));
                body.pipe(req);
            } else {
                if (body !== null && body !== undefined) {
                    req.write(body);
                }
                req.end();
            }
        });

        return response;
    }

    return async function dohFetch(input, init = {}) {
        const isRequestObj = typeof Request !== "undefined" && input instanceof Request;
        const rawUrl = isRequestObj ? input.url : String(input);
        const targetUrl = new URL(rawUrl);
        const method = String(init.method || (isRequestObj ? input.method : "GET")).toUpperCase();
        const headers = normalizeHeaders(isRequestObj ? input.headers : null, init.headers);
        const signal = init.signal || (isRequestObj ? input.signal : undefined);
        const redirectMode = init.redirect || (isRequestObj ? input.redirect : "follow");

        let rawBody = init.body;
        if (rawBody === undefined && isRequestObj && method !== "GET" && method !== "HEAD") {
            rawBody = Buffer.from(await input.clone().arrayBuffer());
        }
        const body = method === "GET" || method === "HEAD" ? null : await normalizeBody(rawBody);

        return performRequest(targetUrl, method, headers, body, signal, redirectMode, 0);
    };
}

module.exports = { createDohFetch };
