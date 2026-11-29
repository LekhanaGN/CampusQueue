const express = require("express");
const router = express.Router();

const { authenticate, authorize } = require("../middleware/auth");
const studentRoutes = require("./student");

// Middleware stack requiring a verified student session
const requireStudent = [authenticate, authorize("student")];

/**
 * Parses a positive integer ID from query, params, or request body.
 */
function parsePositiveInt(value) {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed <= 0) {
        return null;
    }
    return parsed;
}

/**
 * Returns today's date in YYYY-MM-DD format (UTC, matching SQL DATE comparisons).
 */
function getTodayDateString() {
    return new Date().toISOString().slice(0, 10);
}

/**
 * Validates that a date string is YYYY-MM-DD and represents a real calendar date.
 */
function isValidDateString(dateStr) {
    if (typeof dateStr !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        return false;
    }
    const parsed = new Date(`${dateStr}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime())) {
        return false;
    }
    return parsed.toISOString().slice(0, 10) === dateStr;
}

/**
 * Maps PostgreSQL RPC error messages to appropriate HTTP status codes.
 */
function mapBookingErrorStatus(message) {
    if (!message) return 500;
    const lower = message.toLowerCase();
    if (lower.includes("full") || lower.includes("already booked") || lower.includes("duplicate")) {
        return 409;
    }
    if (lower.includes("only students")) {
        return 403;
    }
    if (
        lower.includes("past") ||
        lower.includes("not found") ||
        lower.includes("does not belong")
    ) {
        return 400;
    }
    return 500;
}

// GET /api/slots/dates?serviceId=... - Upcoming dates with configured slots for a service
router.get("/slots/dates", ...requireStudent, async (req, res) => {
    const serviceId = parsePositiveInt(req.query.serviceId);
    if (!serviceId) {
        return res.status(400).json({ error: "Valid serviceId is required" });
    }

    try {
        const { data: service, error: serviceError } = await req.supabase
            .from("services")
            .select("id")
            .eq("id", serviceId)
            .eq("is_active", true)
            .maybeSingle();

        if (serviceError) throw serviceError;
        if (!service) {
            return res.status(404).json({ error: "Service not found or inactive" });
        }

        const nowIso = new Date().toISOString();
        const { data: slots, error: slotsError } = await req.supabase
            .from("time_slots")
            .select("start_time")
            .eq("service_id", serviceId)
            .gt("start_time", nowIso)
            .order("start_time", { ascending: true });

        if (slotsError) throw slotsError;

        const dates = [];
        const seen = new Set();
        (slots || []).forEach((slot) => {
            const datePart = new Date(slot.start_time).toISOString().slice(0, 10);
            if (!seen.has(datePart)) {
                seen.add(datePart);
                dates.push(datePart);
            }
        });

        res.json({ serviceId, dates });
    } catch (error) {
        res.status(500).json({ error: "Failed to load available dates" });
    }
});

// GET /api/slots?serviceId=...&date=YYYY-MM-DD - Time slots and remaining capacity
router.get("/slots", ...requireStudent, async (req, res) => {
    const serviceId = parsePositiveInt(req.query.serviceId);
    const date = req.query.date;

    if (!serviceId) {
        return res.status(400).json({ error: "Valid serviceId is required" });
    }
    if (!isValidDateString(date)) {
        return res.status(400).json({ error: "Valid date (YYYY-MM-DD) is required" });
    }
    if (date < getTodayDateString()) {
        return res.status(400).json({ error: "Cannot select a past date" });
    }

    try {
        const { data: rawSlots, error: rpcError } = await req.supabase.rpc(
            "get_service_slots",
            {
                p_service_id: serviceId,
                p_date: date
            }
        );

        if (rpcError) throw rpcError;

        const slotRows = rawSlots || [];
        const slotIds = slotRows.map((slot) => slot.id);
        let bookedSlotIds = new Set();

        if (slotIds.length > 0) {
            const { data: myBooked, error: myBookedError } = await req.supabase
                .from("appointments")
                .select("slot_id")
                .eq("student_id", req.user.id)
                .eq("status", "booked")
                .in("slot_id", slotIds);

            if (myBookedError) throw myBookedError;
            bookedSlotIds = new Set((myBooked || []).map((row) => row.slot_id));
        }

        const now = new Date();
        const slots = slotRows.map((slot) => {
            const remainingCapacity = Number(slot.remaining_capacity) || 0;
            const isPast = new Date(slot.start_time) <= now;
            const alreadyBooked = bookedSlotIds.has(slot.id);
            const isAvailable = !isPast && remainingCapacity > 0 && !alreadyBooked;

            return {
                id: slot.id,
                service_id: slot.service_id,
                start_time: slot.start_time,
                end_time: slot.end_time,
                capacity: slot.capacity,
                booked_count: Number(slot.booked_count) || 0,
                remaining_capacity: remainingCapacity,
                is_past: isPast,
                already_booked: alreadyBooked,
                is_available: isAvailable
            };
        });

        res.json({ serviceId, date, slots });
    } catch (error) {
        res.status(500).json({ error: "Failed to load time slots" });
    }
});

// POST /api/appointments - Book an appointment atomically via PostgreSQL RPC
router.post("/appointments", ...requireStudent, async (req, res) => {
    const serviceId = parsePositiveInt(req.body?.serviceId);
    const slotId = parsePositiveInt(req.body?.slotId);

    if (!serviceId || !slotId) {
        return res.status(400).json({
            error: "Valid serviceId and slotId are required"
        });
    }

    try {
        // Student identity is derived strictly inside Supabase from the verified JWT (auth.uid())
        const { data: bookedRow, error: rpcError } = await req.supabase.rpc(
            "book_appointment",
            {
                p_service_id: serviceId,
                p_slot_id: slotId
            }
        );

        if (rpcError) {
            const statusCode = mapBookingErrorStatus(rpcError.message);
            return res.status(statusCode).json({
                error: rpcError.message || "Unable to book appointment"
            });
        }

        // Load formatted appointment details for immediate UI update
        const { data: fullAppt, error: fetchError } = await req.supabase
            .from("appointments")
            .select(`
                id,
                status,
                created_at,
                time_slots (
                    id,
                    start_time,
                    end_time,
                    services (
                        id,
                        name,
                        description,
                        avg_service_time
                    )
                )
            `)
            .eq("id", bookedRow.id)
            .single();

        if (fetchError) {
            return res.status(201).json({
                message: "Appointment booked successfully",
                appointment: bookedRow
            });
        }

        res.status(201).json({
            message: "Appointment booked successfully",
            appointment: studentRoutes.formatAppointment(fullAppt)
        });
    } catch (error) {
        res.status(500).json({ error: "Failed to book appointment" });
    }
});

// GET /api/appointments/my - Retrieve all appointments for the logged-in student
router.get("/appointments/my", ...requireStudent, async (req, res) => {
    try {
        const appointments = await studentRoutes.fetchStudentAppointments(
            req.supabase,
            req.user.id
        );
        res.json({ appointments });
    } catch (error) {
        res.status(500).json({ error: "Failed to load your appointments" });
    }
});

// DELETE /api/appointments/:id - Soft-cancel a student's eligible ('booked') appointment
router.delete("/appointments/:id", ...requireStudent, async (req, res) => {
    const appointmentId = parsePositiveInt(req.params.id);
    if (!appointmentId) {
        return res.status(400).json({ error: "Valid appointment ID is required" });
    }

    try {
        const { data: existing, error: findError } = await req.supabase
            .from("appointments")
            .select("id, student_id, status")
            .eq("id", appointmentId)
            .eq("student_id", req.user.id)
            .maybeSingle();

        if (findError) throw findError;

        if (!existing) {
            return res.status(404).json({ error: "Appointment not found" });
        }

        if (existing.status === "cancelled") {
            return res.status(400).json({
                error: "Appointment is already cancelled"
            });
        }

        if (existing.status === "completed") {
            return res.status(400).json({
                error: "Completed appointments cannot be cancelled"
            });
        }

        const { data: updated, error: updateError } = await req.supabase
            .from("appointments")
            .update({ status: "cancelled" })
            .eq("id", appointmentId)
            .eq("student_id", req.user.id)
            .eq("status", "booked")
            .select("id, status, slot_id, created_at")
            .single();

        if (updateError) throw updateError;

        res.json({
            message: "Appointment cancelled successfully",
            appointment: updated
        });
    } catch (error) {
        res.status(500).json({ error: "Failed to cancel appointment" });
    }
});

router._helpers = {
    parsePositiveInt,
    getTodayDateString,
    isValidDateString,
    mapBookingErrorStatus
};

module.exports = router;
