const express = require("express");
const router = express.Router();

const { authenticate, authorize } = require("../middleware/auth");

router.use(authenticate, authorize("admin"));

function positiveInt(value) {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function validDate(value) {
    if (!value) return true;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function rpcErrorStatus(message) {
    const lower = (message || "").toLowerCase();
    if (lower.includes("admin access")) return 403;
    if (lower.includes("required") || lower.includes("invalid") ||
        lower.includes("not found") || lower.includes("cannot be")) return 400;
    return 500;
}

async function runRpc(req, res, functionName, parameters) {
    try {
        const { data, error } = await req.supabase.rpc(functionName, parameters);
        if (error) {
            return res.status(rpcErrorStatus(error.message)).json({
                error: error.message || "Admin operation failed"
            });
        }
        return data;
    } catch (error) {
        res.status(500).json({ error: "Admin operation failed" });
        return undefined;
    }
}

router.get("/overview", async (req, res) => {
    if (!validDate(req.query.date)) {
        return res.status(400).json({ error: "Valid date (YYYY-MM-DD) is required" });
    }
    const date = req.query.date || new Date().toISOString().slice(0, 10);
    const data = await runRpc(req, res, "admin_overview", { p_date: date });
    if (data !== undefined) {
        res.json({ profile: req.user, date, stats: data || {} });
    }
});

router.get("/students", async (req, res) => {
    const limit = positiveInt(req.query.limit) || 50;
    const offset = Number.isInteger(Number(req.query.offset)) && Number(req.query.offset) >= 0
        ? Number(req.query.offset)
        : 0;
    const data = await runRpc(req, res, "admin_students", {
        p_search: req.query.search || null,
        p_limit: limit,
        p_offset: offset
    });
    if (data !== undefined) res.json({ students: data || [] });
});

router.get("/staff", async (req, res) => {
    const data = await runRpc(req, res, "admin_staff", {
        p_search: req.query.search || null
    });
    if (data !== undefined) res.json({ staff: data || [] });
});

router.get("/services", async (req, res) => {
    const data = await runRpc(req, res, "admin_services", {});
    if (data !== undefined) res.json({ services: data || [] });
});

router.post("/services", async (req, res) => {
    const name = String(req.body?.name || "").trim();
    const description = String(req.body?.description || "").trim();
    const avgServiceTime = Number(req.body?.avgServiceTime);

    if (!name) return res.status(400).json({ error: "Service name is required" });
    if (!Number.isInteger(avgServiceTime) || avgServiceTime <= 0) {
        return res.status(400).json({ error: "Average service time must be positive" });
    }

    const data = await runRpc(req, res, "admin_create_service", {
        p_name: name,
        p_description: description,
        p_avg_service_time: avgServiceTime
    });
    if (data !== undefined) res.status(201).json({ message: "Service created", service: data });
});

router.patch("/services/:id", async (req, res) => {
    const serviceId = positiveInt(req.params.id);
    if (!serviceId) return res.status(400).json({ error: "Valid service ID is required" });

    const name = String(req.body?.name || "").trim();
    const description = String(req.body?.description || "").trim();
    const avgServiceTime = Number(req.body?.avgServiceTime);
    if (!name) return res.status(400).json({ error: "Service name is required" });
    if (!Number.isInteger(avgServiceTime) || avgServiceTime <= 0) {
        return res.status(400).json({ error: "Average service time must be positive" });
    }
    if (typeof req.body?.isActive !== "boolean") {
        return res.status(400).json({ error: "isActive must be a boolean" });
    }

    const data = await runRpc(req, res, "admin_update_service", {
        p_service_id: serviceId,
        p_name: name,
        p_description: description,
        p_avg_service_time: avgServiceTime,
        p_is_active: req.body.isActive
    });
    if (data !== undefined) res.json({ message: "Service updated", service: data });
});

router.post("/staff/assignments", async (req, res) => {
    const staffId = String(req.body?.staffId || "").trim();
    const serviceId = positiveInt(req.body?.serviceId);
    if (!staffId || !serviceId) {
        return res.status(400).json({ error: "Staff ID and service ID are required" });
    }
    const data = await runRpc(req, res, "admin_assign_staff", {
        p_staff_id: staffId,
        p_service_id: serviceId
    });
    if (data !== undefined) res.status(201).json({ message: "Staff assignment added" });
});

router.delete("/staff/assignments", async (req, res) => {
    const staffId = String(req.query.staffId || "").trim();
    const serviceId = positiveInt(req.query.serviceId);
    if (!staffId || !serviceId) {
        return res.status(400).json({ error: "Staff ID and service ID are required" });
    }
    const data = await runRpc(req, res, "admin_remove_staff_assignment", {
        p_staff_id: staffId,
        p_service_id: serviceId
    });
    if (data !== undefined) res.json({ message: "Staff assignment removed" });
});

router.patch("/staff/:id/role", async (req, res) => {
    const staffId = String(req.params.id || "").trim();
    const role = String(req.body?.role || "").trim();
    if (!staffId) return res.status(400).json({ error: "Valid staff ID is required" });
    if (!["student", "staff"].includes(role)) {
        return res.status(400).json({ error: "Role must be student or staff" });
    }
    const data = await runRpc(req, res, "admin_set_staff_role", {
        p_user_id: staffId,
        p_role: role
    });
    if (data !== undefined) res.json({ message: "User role updated", profile: data });
});

router.get("/appointments", async (req, res) => {
    const serviceId = req.query.serviceId ? positiveInt(req.query.serviceId) : null;
    if (req.query.serviceId && !serviceId) {
        return res.status(400).json({ error: "Valid service ID is required" });
    }
    if (!validDate(req.query.date)) {
        return res.status(400).json({ error: "Valid date (YYYY-MM-DD) is required" });
    }
    const status = req.query.status || null;
    if (status && !["booked", "completed", "cancelled"].includes(status)) {
        return res.status(400).json({ error: "Invalid appointment status" });
    }
    const data = await runRpc(req, res, "admin_appointments", {
        p_service_id: serviceId,
        p_date: req.query.date || null,
        p_status: status,
        p_limit: positiveInt(req.query.limit) || 100,
        p_offset: Number.isInteger(Number(req.query.offset)) ? Number(req.query.offset) : 0
    });
    if (data !== undefined) res.json({ appointments: data || [] });
});

router.get("/queues", async (req, res) => {
    const serviceId = req.query.serviceId ? positiveInt(req.query.serviceId) : null;
    if (req.query.serviceId && !serviceId) {
        return res.status(400).json({ error: "Valid service ID is required" });
    }
    if (!validDate(req.query.date)) {
        return res.status(400).json({ error: "Valid date (YYYY-MM-DD) is required" });
    }
    const status = req.query.status || null;
    if (status && !["waiting", "serving", "completed", "skipped", "cancelled"].includes(status)) {
        return res.status(400).json({ error: "Invalid queue status" });
    }
    const data = await runRpc(req, res, "admin_queues", {
        p_service_id: serviceId,
        p_date: req.query.date || null,
        p_status: status,
        p_limit: positiveInt(req.query.limit) || 200,
        p_offset: Number.isInteger(Number(req.query.offset)) ? Number(req.query.offset) : 0
    });
    if (data !== undefined) res.json({ queues: data || [] });
});

router.get("/analytics", async (req, res) => {
    const from = req.query.from || new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
    const to = req.query.to || new Date().toISOString().slice(0, 10);
    const serviceId = req.query.serviceId ? positiveInt(req.query.serviceId) : null;
    if (!validDate(from) || !validDate(to)) {
        return res.status(400).json({ error: "Valid date range is required" });
    }
    if (req.query.serviceId && !serviceId) {
        return res.status(400).json({ error: "Valid service ID is required" });
    }
    const data = await runRpc(req, res, "admin_analytics", {
        p_from: from,
        p_to: to,
        p_service_id: serviceId
    });
    if (data !== undefined) res.json({ analytics: data || {} });
});

module.exports = router;
