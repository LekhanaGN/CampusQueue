const { createSupabaseClient } = require("./supabase");

let socketServer = null;

function initializeSocketServer(io) {
    socketServer = io;

    io.use(async (socket, next) => {
        try {
            const token = socket.handshake.auth?.token;
            if (!token) {
                return next(new Error("Authentication required"));
            }

            const supabase = createSupabaseClient(token);
            const { data, error } = await supabase.auth.getUser(token);
            if (error || !data.user) {
                return next(new Error("Invalid or expired session"));
            }

            const { data: profile, error: profileError } = await supabase
                .from("profiles")
                .select("id, full_name, role")
                .eq("id", data.user.id)
                .single();

            if (profileError || !profile) {
                return next(new Error("Profile not found"));
            }

            socket.data.user = profile;
            socket.data.supabase = supabase;
            socket.join(`user:${profile.id}`);
            next();
        } catch (error) {
            next(new Error("Socket authentication failed"));
        }
    });

    io.on("connection", (socket) => {
        socket.on("queue:subscribe", async (payload, acknowledge) => {
            const serviceId = Number(payload?.serviceId);
            if (!Number.isInteger(serviceId) || serviceId <= 0) {
                acknowledge?.({ ok: false, error: "Valid serviceId is required" });
                return;
            }

            try {
                const user = socket.data.user;
                let authorized = false;

                if (user.role === "student") {
                    const { data, error } = await socket.data.supabase
                        .from("services")
                        .select("id")
                        .eq("id", serviceId)
                        .eq("is_active", true)
                        .maybeSingle();
                    authorized = !error && Boolean(data);
                } else if (user.role === "staff") {
                    const { data, error } = await socket.data.supabase
                        .from("staff_services")
                        .select("service_id")
                        .eq("staff_id", user.id)
                        .eq("service_id", serviceId)
                        .maybeSingle();
                    authorized = !error && Boolean(data);
                } else if (user.role === "admin") {
                    const { data, error } = await socket.data.supabase
                        .from("services")
                        .select("id")
                        .eq("id", serviceId)
                        .maybeSingle();
                    authorized = !error && Boolean(data);
                }

                if (!authorized) {
                    acknowledge?.({ ok: false, error: "Service subscription denied" });
                    return;
                }

                socket.join(`service:${serviceId}`);
                acknowledge?.({ ok: true, serviceId });
            } catch (error) {
                acknowledge?.({ ok: false, error: "Unable to subscribe" });
            }
        });

        socket.on("queue:unsubscribe", (payload) => {
            const serviceId = Number(payload?.serviceId);
            if (Number.isInteger(serviceId) && serviceId > 0) {
                socket.leave(`service:${serviceId}`);
            }
        });

        socket.on("disconnect", () => {});
    });
}

function notifyQueueUpdate(payload) {
    if (!socketServer) return;

    const serviceId = Number(payload?.serviceId);
    if (!Number.isInteger(serviceId) || serviceId <= 0) return;

    socketServer.to(`service:${serviceId}`).emit("queue:updated", {
        serviceId,
        queueDate: payload.queueDate || null,
        changeType: payload.changeType || "queue_changed",
        updatedAt: new Date().toISOString()
    });

    if (payload.studentId) {
        socketServer.to(`user:${payload.studentId}`).emit("queue:personal-updated", {
            serviceId,
            queueDate: payload.queueDate || null,
            changeType: payload.changeType || "queue_changed",
            updatedAt: new Date().toISOString()
        });
    }
}

module.exports = {
    initializeSocketServer,
    notifyQueueUpdate
};
