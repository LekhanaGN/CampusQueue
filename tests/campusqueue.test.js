const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

test("resolveDisplayName replaces placeholder 'User' with metadata or formatted email", () => {
    const { resolveDisplayName } = require(path.join(ROOT, "middleware/auth"));

    assert.equal(
        resolveDisplayName({ full_name: "Aarav Sharma" }, { email: "aarav@college.edu" }),
        "Aarav Sharma"
    );
    assert.equal(
        resolveDisplayName({ full_name: "User" }, { user_metadata: { full_name: "Lekhana G N" }, email: "l@college.edu" }),
        "Lekhana G N"
    );
    assert.equal(
        resolveDisplayName({ full_name: "User" }, { user_metadata: {}, email: "john.doe@college.edu" }),
        "John Doe"
    );
    assert.equal(
        resolveDisplayName({ full_name: "" }, { user_metadata: { name: "Priya Rao" }, email: "p@college.edu" }),
        "Priya Rao"
    );
});

test("appointments route helpers validate dates, IDs, and RPC error statuses", () => {
    const appointmentsRouter = require(path.join(ROOT, "routes/appointments"));
    const { parsePositiveInt, isValidDateString, mapBookingErrorStatus } =
        appointmentsRouter._helpers;

    assert.equal(parsePositiveInt("4"), 4);
    assert.equal(parsePositiveInt("0"), null);
    assert.equal(parsePositiveInt("-2"), null);
    assert.equal(parsePositiveInt("abc"), null);

    assert.equal(isValidDateString("2026-12-07"), true);
    assert.equal(isValidDateString("2026-02-30"), false);
    assert.equal(isValidDateString("12-07-2026"), false);

    assert.equal(mapBookingErrorStatus("This time slot is full"), 409);
    assert.equal(mapBookingErrorStatus("You have already booked this slot"), 409);
    assert.equal(mapBookingErrorStatus("Only students can book"), 403);
    assert.equal(mapBookingErrorStatus("Cannot book a past time slot"), 400);
});

test("realtime-client.js subscribes on initial connect and re-subscribes on reconnect", () => {
    const code = fs.readFileSync(
        path.join(ROOT, "public/js/realtime-client.js"),
        "utf8"
    );

    const emitted = [];
    const handlers = {};
    const ioHandlers = {};
    const mockSocket = {
        connected: false,
        on(evt, fn) {
            handlers[evt] = fn;
        },
        io: {
            on(evt, fn) {
                ioHandlers[evt] = fn;
            }
        },
        emit(evt, payload, ack) {
            emitted.push({ evt, payload });
            if (typeof ack === "function") ack({ ok: true });
        },
        removeAllListeners() {},
        disconnect() {
            this.connected = false;
        }
    };

    const windowObj = {
        io: () => mockSocket
    };
    vm.runInNewContext(code, { window: windowObj, Set, Array, Number });

    const statuses = [];
    windowObj.RealTimeQueue.connect({
        token: "fake-jwt",
        serviceIds: [1, 2],
        onStatusChange: (s) => statuses.push(s)
    });

    // Simulate initial socket connection
    mockSocket.connected = true;
    handlers.connect();
    assert.deepEqual(
        emitted.filter((e) => e.evt === "queue:subscribe").map((e) => e.payload.serviceId),
        [1, 2]
    );
    assert.equal(statuses.at(-1), "live");

    // Simulate disconnect + reconnect -> should re-subscribe cleanly
    emitted.length = 0;
    mockSocket.connected = false;
    handlers.disconnect();
    assert.equal(statuses.at(-1), "offline");

    mockSocket.connected = true;
    handlers.connect();
    assert.deepEqual(
        emitted.filter((e) => e.evt === "queue:subscribe").map((e) => e.payload.serviceId),
        [1, 2]
    );
    assert.equal(statuses.at(-1), "live");
});

test("Express server endpoints, RBAC, Supabase connectivity, and Socket.IO auth", async (t) => {
    const TEST_PORT = "3098";
    const srv = spawn(process.execPath, ["server.js"], {
        cwd: ROOT,
        env: { ...process.env, PORT: TEST_PORT },
        stdio: ["ignore", "pipe", "pipe"]
    });

    await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("Server failed to start")), 10000);
        srv.stdout.on("data", (chunk) => {
            if (chunk.toString().includes("Server running")) {
                clearTimeout(timeout);
                resolve();
            }
        });
        srv.on("exit", (code) => {
            clearTimeout(timeout);
            reject(new Error(`Server exited early with code ${code}`));
        });
    });

    t.after(() => {
        srv.kill();
    });

    const base = `http://localhost:${TEST_PORT}`;

    // Static assets
    for (const page of [
        "/",
        "/login.html",
        "/register.html",
        "/student.html",
        "/staff.html",
        "/admin.html",
        "/socket.io/socket.io.js"
    ]) {
        const res = await fetch(`${base}${page}`);
        assert.equal(res.status, 200, `Expected 200 for ${page}`);
    }

    // Public services endpoint backed by Supabase + DoH
    const svcRes = await fetch(`${base}/api/services`);
    assert.equal(svcRes.status, 200);
    const services = await svcRes.json();
    assert.ok(Array.isArray(services) && services.length >= 1, "Expected active services from Supabase");

    // Auth validation & real Supabase Auth response (not 503 fetch failed)
    const emptyLogin = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "", password: "" })
    });
    assert.equal(emptyLogin.status, 400);

    const invalidLogin = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            email: "nonexistent-test-user@example.com",
            password: "WrongPassword123!"
        })
    });
    assert.equal(invalidLogin.status, 401);
    const invalidJson = await invalidLogin.json();
    assert.match(invalidJson.error, /invalid login credentials/i);

    // Protected API routes must reject unauthenticated requests with 401
    const protectedEndpoints = [
        ["GET", "/api/auth/me"],
        ["PATCH", "/api/auth/profile"],
        ["GET", "/api/student/dashboard"],
        ["GET", "/api/student/appointments"],
        ["GET", "/api/student/queue"],
        ["GET", "/api/slots/dates?serviceId=1"],
        ["GET", "/api/slots?serviceId=1&date=2026-12-07"],
        ["POST", "/api/appointments"],
        ["GET", "/api/appointments/my"],
        ["DELETE", "/api/appointments/1"],
        ["POST", "/api/queue/join"],
        ["GET", "/api/queue/my"],
        ["GET", "/api/queue/1/status"],
        ["DELETE", "/api/queue/1"],
        ["GET", "/api/staff/dashboard"],
        ["GET", "/api/staff/services"],
        ["GET", "/api/staff/appointments"],
        ["GET", "/api/staff/queue/1"],
        ["POST", "/api/staff/queue/1/call-next"],
        ["PATCH", "/api/staff/queue/1/complete"],
        ["PATCH", "/api/staff/queue/1/skip"],
        ["GET", "/api/admin/overview"],
        ["GET", "/api/admin/services"],
        ["GET", "/api/admin/students"],
        ["GET", "/api/admin/staff"],
        ["GET", "/api/admin/appointments"],
        ["GET", "/api/admin/queues"],
        ["GET", "/api/admin/analytics"]
    ];

    for (const [method, endpoint] of protectedEndpoints) {
        const res = await fetch(`${base}${endpoint}`, {
            method,
            headers: { "Content-Type": "application/json" },
            body: method === "POST" || method === "PATCH" ? JSON.stringify({}) : undefined
        });
        assert.equal(res.status, 401, `Expected 401 on ${method} ${endpoint}`);
    }

    // Socket.IO rejects unauthenticated connection via Engine.IO polling handshake
    const pollInitRes = await fetch(`${base}/socket.io/?EIO=4&transport=polling`);
    assert.equal(pollInitRes.status, 200);
    const pollInitBody = await pollInitRes.text();
    const sidMatch = pollInitBody.match(/"sid":"([^"]+)"/);
    assert.ok(sidMatch, "Expected Engine.IO session ID");
    const sid = sidMatch[1];

    const connectAttempt = await fetch(`${base}/socket.io/?EIO=4&transport=polling&sid=${encodeURIComponent(sid)}`, {
        method: "POST",
        body: "40"
    });
    assert.equal(connectAttempt.status, 200);

    const pollResp = await fetch(`${base}/socket.io/?EIO=4&transport=polling&sid=${encodeURIComponent(sid)}`);
    const pollText = await pollResp.text();
    assert.match(pollText, /Authentication required/i);
});
