const { createSupabaseClient } = require("../config/supabase");

function formatEmailName(email) {
    if (typeof email !== "string" || !email.includes("@")) return "";
    const localPart = email.split("@")[0]
        .replace(/[._-]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    if (!localPart) return "";
    return localPart
        .split(" ")
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" ");
}

function isPlaceholderName(name) {
    const trimmed = typeof name === "string" ? name.trim() : "";
    return !trimmed || trimmed.toLowerCase() === "user";
}

function resolveDisplayName(profile, authUser) {
    const profileName = typeof profile?.full_name === "string" ? profile.full_name.trim() : "";
    if (!isPlaceholderName(profileName)) {
        return profileName;
    }

    const meta = authUser?.user_metadata || {};
    const metaCandidates = [meta.full_name, meta.name, meta.display_name];
    for (const candidate of metaCandidates) {
        if (typeof candidate === "string" && !isPlaceholderName(candidate)) {
            return candidate.trim();
        }
    }

    const emailName = formatEmailName(authUser?.email);
    if (emailName) {
        return emailName;
    }

    return profileName || "Student";
}

async function authenticate(req, res, next) {
    try {
        const token = req.headers.authorization?.split(" ")[1];

        if (!token) {
            return res.status(401).json({
                error: "Login required"
            });
        }

        const supabase = createSupabaseClient(token);

        const { data, error } = await supabase.auth.getUser(token);

        if (error || !data.user) {
            return res.status(401).json({
                error: "Invalid or expired session"
            });
        }

        const { data: profile, error: profileError } =
            await supabase
                .from("profiles")
                .select("*")
                .eq("id", data.user.id)
                .single();

        if (profileError || !profile) {
            return res.status(403).json({
                error: "Profile not found"
            });
        }

        req.user = {
            ...profile,
            full_name: resolveDisplayName(profile, data.user),
            email: data.user.email || null
        };
        req.accessToken = token;
        req.supabase = supabase;

        next();
    } catch (error) {
        res.status(500).json({
            error: "Authentication failed"
        });
    }
}

function authorize(...roles) {
    return (req, res, next) => {
        if (!roles.includes(req.user.role)) {
            return res.status(403).json({
                error: "Access denied"
            });
        }

        next();
    };
}

module.exports = { authenticate, authorize, resolveDisplayName };