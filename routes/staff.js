const express = require("express");
const router = express.Router();

const { authenticate, authorize } = require("../middleware/auth");
const { notifyQueueUpdate } = require("../config/socket");

router.use(authenticate, authorize("staff"));

function getTodayDateString() {
    return new Date().toISOString().slice(0, 10);
}

function isValidDateString(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }

    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime())
        && parsed.toISOString().slice(0, 10) === value;
}

function parsePositiveInt(value) {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function mapStaffRpcError(message) {
    const lower = (message || "").toLowerCase();

    if (
        lower.includes("authentication")
        || lower.includes("only staff")
        || lower.includes("role")
    ) {
        return 403;
    }
    if (
        lower.includes("not assigned")
        || lower.includes("unassigned")
        || lower.includes("belongs")
    ) {
        return 403;
    }
    if (
        lower.includes("not found")
        || lower.includes("empty")
        || lower.includes("past")
        || lower.includes("invalid")
    ) {
        return 400;
    }
    if (
        lower.includes("already")
        || lower.includes("only a serving")
        || lower.includes("status")
    ) {
        return 409;
    }
    return 500;
}

router.get("/dashboard", async (req, res) => {
    const date = req.query.date || getTodayDateString();

    if (!isValidDateString(date)) {
        return res.status(400).json({
            error: "Valid date (YYYY-MM-DD) is required"
        });
    }

    try {
        const { data, error } = await req.supabase.rpc("get_staff_dashboard", {
            p_date: date
        });

        if (error) {
            return res.status(mapStaffRpcError(error.message)).json({
                error: error.message || "Unable to load staff dashboard"
            });
        }

        res.json({
            profile: req.user,
            date,
            stats: data || {}
        });
    } catch (error) {
        res.status(500).json({
            error: "Failed to load staff dashboard"
        });
    }
});

router.get("/services", async (req, res) => {
    const date = req.query.date || getTodayDateString();

    if (!isValidDateString(date)) {
        return res.status(400).json({
            error: "Valid date (YYYY-MM-DD) is required"
        });
    }

    try {
        const { data, error } = await req.supabase.rpc("get_staff_services", {
            p_date: date
        });

        if (error) {
            return res.status(mapStaffRpcError(error.message)).json({
                error: error.message || "Unable to load assigned services"
            });
        }

        res.json({
            date,
            services: data || []
        });
    } catch (error) {
        res.status(500).json({
            error: "Failed to load assigned services"
        });
    }
});

router.get("/appointments", async (req, res) => {
    const serviceId = req.query.serviceId
        ? parsePositiveInt(req.query.serviceId)
        : null;

    if (req.query.serviceId && !serviceId) {
        return res.status(400).json({
            error: "Valid serviceId is required"
        });
    }

    const date = req.query.date || null;
    if (date && !isValidDateString(date)) {
        return res.status(400).json({
            error: "Valid date (YYYY-MM-DD) is required"
        });
    }

    const status = req.query.status || null;
    if (status && !["booked", "completed", "cancelled"].includes(status)) {
        return res.status(400).json({
            error: "Invalid appointment status"
        });
    }

    try {
        const { data, error } = await req.supabase.rpc(
            "get_staff_appointments",
            {
                p_service_id: serviceId,
                p_date: date,
                p_status: status
            }
        );

        if (error) {
            return res.status(mapStaffRpcError(error.message)).json({
                error: error.message || "Unable to load appointments"
            });
        }

        res.json({
            appointments: data || []
        });
    } catch (error) {
        res.status(500).json({
            error: "Failed to load appointments"
        });
    }
});

router.get("/queue/:serviceId", async (req, res) => {
    const serviceId = parsePositiveInt(req.params.serviceId);
    if (!serviceId) {
        return res.status(400).json({
            error: "Valid serviceId is required"
        });
    }

    const date = req.query.date || getTodayDateString();
    if (!isValidDateString(date)) {
        return res.status(400).json({
            error: "Valid date (YYYY-MM-DD) is required"
        });
    }

    try {
        const { data, error } = await req.supabase.rpc("get_staff_queue", {
            p_service_id: serviceId,
            p_date: date
        });

        if (error) {
            return res.status(mapStaffRpcError(error.message)).json({
                error: error.message || "Unable to load queue"
            });
        }

        res.json(data || {});
    } catch (error) {
        res.status(500).json({
            error: "Failed to load queue"
        });
    }
});

router.post("/queue/:serviceId/call-next", async (req, res) => {
    const serviceId = parsePositiveInt(req.params.serviceId);
    if (!serviceId) {
        return res.status(400).json({
            error: "Valid serviceId is required"
        });
    }

    const date = req.body?.date || getTodayDateString();
    if (!isValidDateString(date)) {
        return res.status(400).json({
            error: "Valid date (YYYY-MM-DD) is required"
        });
    }

    try {
        const { data, error } = await req.supabase.rpc(
            "call_next_staff_queue",
            {
                p_service_id: serviceId,
                p_date: date
            }
        );

        if (error) {
            return res.status(mapStaffRpcError(error.message)).json({
                error: error.message || "Unable to call next token"
            });
        }

        res.status(200).json({
            message: "Next token is now being served",
            token: data
        });
        notifyQueueUpdate({
            serviceId,
            queueDate: date,
            changeType: "call_next",
            studentId: data?.student_id || null
        });
    } catch (error) {
        res.status(500).json({
            error: "Failed to call next token"
        });
    }
});

router.patch("/queue/:id/complete", async (req, res) => {
    const queueId = parsePositiveInt(req.params.id);
    if (!queueId) {
        return res.status(400).json({
            error: "Valid queue token ID is required"
        });
    }

    try {
        const { data: existingToken } = await req.supabase
            .from("queue")
            .select("student_id, service_id")
            .eq("id", queueId)
            .maybeSingle();

        const { data, error } = await req.supabase.rpc(
            "complete_staff_queue_token",
            { p_queue_id: queueId }
        );

        if (error) {
            return res.status(mapStaffRpcError(error.message)).json({
                error: error.message || "Unable to complete token"
            });
        }

        res.json({
            message: "Queue token completed",
            token: data
        });
        notifyQueueUpdate({
            serviceId: data?.service_id,
            changeType: "token_completed",
            studentId: existingToken?.student_id || data?.student_id || null
        });
    } catch (error) {
        res.status(500).json({
            error: "Failed to complete queue token"
        });
    }
});

router.patch("/queue/:id/skip", async (req, res) => {
    const queueId = parsePositiveInt(req.params.id);
    if (!queueId) {
        return res.status(400).json({
            error: "Valid queue token ID is required"
        });
    }

    try {
        const { data: existingToken } = await req.supabase
            .from("queue")
            .select("student_id, service_id")
            .eq("id", queueId)
            .maybeSingle();

        const { data, error } = await req.supabase.rpc(
            "skip_staff_queue_token",
            { p_queue_id: queueId }
        );

        if (error) {
            return res.status(mapStaffRpcError(error.message)).json({
                error: error.message || "Unable to skip token"
            });
        }

        res.json({
            message: "Queue token skipped",
            token: data
        });
        notifyQueueUpdate({
            serviceId: data?.service_id,
            changeType: "token_skipped",
            studentId: existingToken?.student_id || data?.student_id || null
        });
    } catch (error) {
        res.status(500).json({
            error: "Failed to skip queue token"
        });
    }
});

module.exports = router;
