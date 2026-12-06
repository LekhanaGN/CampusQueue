const express = require("express");
const router = express.Router();

const { createSupabaseClient, getLastFetchError } = require("../config/supabase");
const { createDohFetch } = require("../config/dohFetch");
const { authenticate, resolveDisplayName } = require("../middleware/auth");

function logSupabaseError(context, error, client) {
    const underlying = getLastFetchError(client);
    const cause = error?.cause || underlying?.cause || null;
    const causeCode = error?.cause?.code || underlying?.causeCode || undefined;

    console.error(`[Auth] ${context}:`, {
        name: error?.name || underlying?.name,
        message: error?.message || underlying?.message,
        cause,
        causeCode,
        stack: underlying?.stack || error?.stack
    });
}

function isSupabaseFetchError(error, client) {
    if (!error) return false;
    if (getLastFetchError(client)) return true;
    const msg = (error.message || "").toLowerCase();
    return (
        error.name === "AuthRetryableFetchError" ||
        error.status === 0 ||
        msg.includes("fetch failed") ||
        msg.includes("enotfound") ||
        msg.includes("etimedout") ||
        msg.includes("econnrefused") ||
        msg.includes("econnreset")
    );
}

// Registration
router.post("/register", async (req, res) => {
    const full_name = typeof req.body?.full_name === "string" ? req.body.full_name.trim() : "";
    const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";

    if (!full_name || !email || !password) {
        return res.status(400).json({
            error: "All fields are required"
        });
    }

    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_KEY) {
        return res.status(500).json({
            error: "Server authentication configuration is missing"
        });
    }

    try {
        const supabase = createSupabaseClient();

        const { data, error } = await supabase.auth.signUp({
            email,
            password,
            options: {
                data: { full_name }
            }
        });

        if (error) {
            if (isSupabaseFetchError(error, supabase)) {
                logSupabaseError("Supabase auth connectivity error during registration", error, supabase);
                return res.status(503).json({
                    error: "Unable to reach authentication service. Check internet connectivity, DNS, or Supabase availability."
                });
            }
            return res.status(400).json({
                error: error.message
            });
        }

        res.status(201).json({
            message: data.session
                ? "Registration successful"
                : "Check your email to confirm registration"
        });
    } catch (err) {
        logSupabaseError("Unexpected registration error", err, null);
        res.status(500).json({
            error: "Registration failed due to a server error"
        });
    }
});

// Login
router.post("/login", async (req, res) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";

    if (!email || !password) {
        return res.status(400).json({
            error: "Email and password are required"
        });
    }

    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_KEY) {
        return res.status(500).json({
            error: "Server authentication configuration is missing"
        });
    }

    try {
        const supabase = createSupabaseClient();

        const { data, error } =
            await supabase.auth.signInWithPassword({
                email,
                password
            });

        if (error) {
            if (isSupabaseFetchError(error, supabase)) {
                logSupabaseError("Supabase auth connectivity error during login", error, supabase);
                return res.status(503).json({
                    error: "Unable to reach authentication service. Check internet connectivity, DNS, or Supabase availability."
                });
            }
            return res.status(401).json({
                error: error.message
            });
        }

        const userClient = createSupabaseClient(
            data.session.access_token
        );

        const { data: profile, error: profileError } =
            await userClient
                .from("profiles")
                .select("*")
                .eq("id", data.user.id)
                .single();

        if (profileError) {
            if (isSupabaseFetchError(profileError, userClient)) {
                logSupabaseError("Supabase profile lookup connectivity error", profileError, userClient);
                return res.status(503).json({
                    error: "Unable to reach database service to load your profile."
                });
            }
            return res.status(403).json({
                error: "User profile not found"
            });
        }

        if (!profile) {
            return res.status(403).json({
                error: "User profile not found"
            });
        }

        res.json({
            message: "Login successful",
            token: data.session.access_token,
            user: {
                ...profile,
                full_name: resolveDisplayName(profile, data.user),
                email: data.user.email || null
            }
        });
    } catch (err) {
        logSupabaseError("Unexpected login error", err, null);
        res.status(500).json({
            error: "Login failed due to a server error"
        });
    }
});

// Get current user
router.get("/me", authenticate, (req, res) => {
    res.json(req.user);
});

// Update display name for the currently authenticated user
router.patch("/profile", authenticate, async (req, res) => {
    const fullName = typeof req.body?.full_name === "string"
        ? req.body.full_name.trim()
        : "";

    if (!fullName || fullName.length < 2 || fullName.length > 100) {
        return res.status(400).json({
            error: "Please enter a valid full name (2-100 characters)"
        });
    }

    try {
        const supabaseUrl = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
        const supabaseKey = (process.env.SUPABASE_KEY || "").trim();
        const dohFetch = createDohFetch(supabaseUrl);

        const authResponse = await dohFetch(`${supabaseUrl}/auth/v1/user`, {
            method: "PUT",
            headers: {
                apikey: supabaseKey,
                Authorization: `Bearer ${req.accessToken}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                data: { full_name: fullName }
            })
        });

        const authData = await authResponse.json().catch(() => ({}));
        if (!authResponse.ok) {
            return res.status(authResponse.status === 401 ? 401 : 400).json({
                error: authData.msg || authData.error_description || authData.message || "Unable to update profile"
            });
        }

        // Also sync public.profiles via update_my_profile RPC when deployed
        const { error: rpcError } = await req.supabase.rpc("update_my_profile", {
            p_full_name: fullName
        });
        if (rpcError && rpcError.code !== "PGRST202") {
            console.error("[Auth] update_my_profile RPC error:", rpcError.message);
        }

        res.json({
            message: "Profile name updated",
            user: {
                ...req.user,
                full_name: fullName
            }
        });
    } catch (err) {
        if (isSupabaseFetchError(err, null)) {
            logSupabaseError("Supabase auth connectivity error during profile update", err, null);
            return res.status(503).json({
                error: "Unable to reach authentication service while updating profile."
            });
        }
        logSupabaseError("Unexpected profile update error", err, req.supabase);
        res.status(500).json({
            error: "Failed to update profile"
        });
    }
});

// Logout
router.post("/logout", authenticate, async (req, res) => {
    try {
        const { error } = await req.supabase.auth.signOut({
            scope: "local"
        });

        if (error) {
            if (isSupabaseFetchError(error, req.supabase)) {
                logSupabaseError("Supabase auth connectivity error during logout", error, req.supabase);
                return res.status(503).json({
                    error: "Unable to reach authentication service during logout."
                });
            }
            return res.status(400).json({
                error: error.message
            });
        }

        res.json({
            message: "Logged out successfully"
        });
    } catch (err) {
        logSupabaseError("Unexpected logout error", err, req.supabase);
        res.status(500).json({
            error: "Logout failed due to a server error"
        });
    }
});

module.exports = router;