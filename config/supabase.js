const { createClient } = require("@supabase/supabase-js");
const { createDohFetch } = require("./dohFetch");
require("dotenv").config();

const lastFetchErrors = new WeakMap();

function sanitizeFetchError(err) {
    if (!err) return null;
    const cause = err.cause
        ? {
            name: err.cause.name,
            message: err.cause.message,
            code: err.cause.code
        }
        : null;

    return {
        name: err.name,
        message: err.message,
        cause,
        causeCode: err.cause ? err.cause.code : undefined,
        stack: err.stack
    };
}

function createSupabaseClient(token) {
    const supabaseUrl = (process.env.SUPABASE_URL || "").trim();
    const supabaseKey = (process.env.SUPABASE_KEY || "").trim();
    const dohFetch = createDohFetch(supabaseUrl);

    let client = null;

    const diagnosticFetch = async (input, init) => {
        try {
            return await dohFetch(input, init);
        } catch (err) {
            if (client) {
                lastFetchErrors.set(client, sanitizeFetchError(err));
            }
            throw err;
        }
    };

    client = createClient(
        supabaseUrl,
        supabaseKey,
        {
            auth: {
                persistSession: false,
                autoRefreshToken: false,
                detectSessionInUrl: false
            },
            global: {
                fetch: diagnosticFetch,
                headers: token
                    ? { Authorization: `Bearer ${token}` }
                    : {}
            }
        }
    );

    return client;
}

function getLastFetchError(client) {
    return client ? lastFetchErrors.get(client) || null : null;
}

const supabase = createSupabaseClient();

module.exports = supabase;
module.exports.createSupabaseClient = createSupabaseClient;
module.exports.getLastFetchError = getLastFetchError;