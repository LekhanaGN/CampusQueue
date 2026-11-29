const express = require("express");
const router = express.Router();

const { authenticate, authorize } = require("../middleware/auth");

// All queue routes require an authenticated student session
const requireStudent = [authenticate, authorize("student")];

/**
 * Maps known error messages from Supabase RPCs to HTTP status codes.
 */
function mapQueueErrorStatus(message) {
    if (!message) return 500;
    const lower = message.toLowerCase();
    if (lower.includes("unique") || lower.includes("duplicate") || lower.includes("already")) {
        return 409;
    }
    if (lower.includes("only students")) {
        return 403;
    }
    if (
        lower.includes("not found") ||
        lower.includes("inactive") ||
        lower.includes("past date")
    ) {
        return 400;
    }
    return 500;
}

/**
 * Formats a token number as an alphanumeric display string.
 * Service 1 → "A001", Service 2 → "B003", etc.
 */
function formatTokenDisplay(serviceId, tokenNumber) {
    const letter = String.fromCharCode(64 + Number(serviceId));
    return `${letter}${String(tokenNumber).padStart(3, "0")}`;
}

// ----------------------------------------------------------------
// POST /api/queue/join
// Student joins a service queue for today (or a specified date).
// Body: { serviceId: number, date?: "YYYY-MM-DD" }
// ----------------------------------------------------------------
router.post("/join", ...requireStudent, async (req, res) => {
    const serviceId = Number(req.body?.serviceId);
    if (!Number.isInteger(serviceId) || serviceId <= 0) {
        return res.status(400).json({ error: "Valid serviceId is required" });
    }

    // Default to today; validate if provided
    let queueDate = new Date().toISOString().slice(0, 10);
    if (req.body?.date) {
        const supplied = req.body.date;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(supplied)) {
            return res.status(400).json({ error: "date must be YYYY-MM-DD" });
        }
        if (supplied < queueDate) {
            return res.status(400).json({ error: "Cannot join queue for a past date" });
        }
        queueDate = supplied;
    }

    try {
        const { data: newRow, error: rpcError } = await req.supabase.rpc(
            "book_queue_token",
            {
                p_service_id: serviceId,
                p_date:       queueDate
            }
        );

        if (rpcError) {
            const statusCode = mapQueueErrorStatus(rpcError.message);
            return res.status(statusCode).json({
                error: rpcError.message || "Unable to join queue"
            });
        }

        // Fetch service name for the response
        const { data: service } = await req.supabase
            .from("services")
            .select("name, avg_service_time")
            .eq("id", serviceId)
            .maybeSingle();

        res.status(201).json({
            message: "Successfully joined the queue",
            token: {
                id:            newRow.id,
                service_id:    newRow.service_id,
                service_name:  service ? service.name : "College Service",
                token_number:  newRow.token_number,
                token_display: formatTokenDisplay(newRow.service_id, newRow.token_number),
                queue_date:    newRow.queue_date,
                status:        newRow.status,
                created_at:    newRow.created_at
            }
        });
    } catch (error) {
        res.status(500).json({ error: "Failed to join queue" });
    }
});

// ----------------------------------------------------------------
// GET /api/queue/my
// Returns the authenticated student's active queue entries
// (waiting or serving) for today.
// ----------------------------------------------------------------
router.get("/my", ...requireStudent, async (req, res) => {
    const today = new Date().toISOString().slice(0, 10);

    try {
        const { data, error } = await req.supabase
            .from("queue")
            .select(`
                id,
                service_id,
                token_number,
                queue_date,
                status,
                created_at,
                services (
                    id,
                    name,
                    avg_service_time
                )
            `)
            .eq("student_id", req.user.id)
            .gte("queue_date", today)
            .in("status", ["waiting", "serving"])
            .order("created_at", { ascending: false });

        if (error) throw error;

        const tokens = (data || []).map((row) => ({
            id:            row.id,
            service_id:    row.service_id,
            service_name:  row.services ? row.services.name : "College Service",
            token_number:  row.token_number,
            token_display: formatTokenDisplay(row.service_id, row.token_number),
            queue_date:    row.queue_date,
            status:        row.status,
            created_at:    row.created_at
        }));

        res.json({ tokens });
    } catch (error) {
        res.status(500).json({ error: "Failed to load your queue tokens" });
    }
});

// ----------------------------------------------------------------
// GET /api/queue/:serviceId/status
// Returns the full queue status for a service on a date,
// including the student's own token position and estimated wait.
// Query: ?date=YYYY-MM-DD  (defaults to today)
// ----------------------------------------------------------------
router.get("/:serviceId/status", ...requireStudent, async (req, res) => {
    const serviceId = Number(req.params.serviceId);
    if (!Number.isInteger(serviceId) || serviceId <= 0) {
        return res.status(400).json({ error: "Valid serviceId is required" });
    }

    const today = new Date().toISOString().slice(0, 10);
    const queueDate = req.query.date || today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(queueDate)) {
        return res.status(400).json({ error: "date must be YYYY-MM-DD" });
    }

    try {
        const { data: statusJson, error: rpcError } = await req.supabase.rpc(
            "get_queue_status",
            {
                p_service_id: serviceId,
                p_date:       queueDate
            }
        );

        if (rpcError) throw rpcError;

        const status = statusJson || {};

        // Fetch service details for the response
        const { data: service } = await req.supabase
            .from("services")
            .select("id, name, description, avg_service_time")
            .eq("id", serviceId)
            .maybeSingle();

        const myTokenDisplay =
            status.my_token_number != null
                ? formatTokenDisplay(serviceId, status.my_token_number)
                : null;

        const servingDisplay =
            status.serving_token != null
                ? formatTokenDisplay(serviceId, status.serving_token)
                : null;

        res.json({
            service: service || { id: serviceId, name: "College Service" },
            queue_date:            queueDate,
            serving_token:         status.serving_token,
            serving_token_display: servingDisplay,
            waiting_count:         status.waiting_count || 0,
            avg_service_time:      status.avg_service_time || 5,
            my_token: status.my_token_id
                ? {
                    id:                    status.my_token_id,
                    token_number:          status.my_token_number,
                    token_display:         myTokenDisplay,
                    status:                status.my_token_status,
                    position:              status.my_position,
                    estimated_wait_minutes: status.estimated_wait_minutes
                  }
                : null
        });
    } catch (error) {
        res.status(500).json({ error: "Failed to load queue status" });
    }
});

// ----------------------------------------------------------------
// DELETE /api/queue/:id
// Student cancels their own waiting queue token.
// Only tokens with status 'waiting' can be cancelled.
// ----------------------------------------------------------------
router.delete("/:id", ...requireStudent, async (req, res) => {
    const tokenId = Number(req.params.id);
    if (!Number.isInteger(tokenId) || tokenId <= 0) {
        return res.status(400).json({ error: "Valid token ID is required" });
    }

    try {
        // Fetch and verify ownership + status before mutating
        const { data: existing, error: findError } = await req.supabase
            .from("queue")
            .select("id, student_id, status, service_id, token_number")
            .eq("id", tokenId)
            .eq("student_id", req.user.id)
            .maybeSingle();

        if (findError) throw findError;

        if (!existing) {
            return res.status(404).json({ error: "Queue token not found" });
        }

        if (existing.status === "serving") {
            return res.status(400).json({
                error: "Cannot cancel a token that is currently being served"
            });
        }

        if (existing.status !== "waiting") {
            return res.status(400).json({
                error: `Token cannot be cancelled (current status: ${existing.status})`
            });
        }

        const { data: updated, error: updateError } = await req.supabase
            .from("queue")
            .update({ status: "cancelled" })
            .eq("id", tokenId)
            .eq("student_id", req.user.id)
            .eq("status", "waiting")
            .select("id, status, service_id, token_number, queue_date")
            .single();

        if (updateError) throw updateError;

        res.json({
            message: "Queue token cancelled successfully",
            token: {
                ...updated,
                token_display: formatTokenDisplay(updated.service_id, updated.token_number)
            }
        });
    } catch (error) {
        res.status(500).json({ error: "Failed to cancel queue token" });
    }
});

module.exports = router;
