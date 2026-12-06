const express = require("express");
const router = express.Router();

const { authenticate, authorize } = require("../middleware/auth");

// Protect all student dashboard endpoints so only authenticated students can access them
router.use(authenticate, authorize("student"));

/**
 * Formats an appointment row with nested time slot and service details.
 * Safely handles null nested relations if RLS policies restrict joined tables.
 */
function formatAppointment(appt) {
    const slot = appt.time_slots || null;
    const service = slot && slot.services ? slot.services : null;

    return {
        id: appt.id,
        status: appt.status,
        created_at: appt.created_at,
        service_id: service ? service.id : null,
        service_name: service ? service.name : "College Service",
        service_description: service ? service.description : null,
        start_time: slot ? slot.start_time : null,
        end_time: slot ? slot.end_time : null
    };
}

/**
 * Loads the student's appointments joined with time_slots and services.
 */
async function fetchStudentAppointments(supabase, studentId) {
    const { data, error } = await supabase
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
        .eq("student_id", studentId)
        .order("created_at", { ascending: false });

    if (error) {
        throw error;
    }

    return (data || []).map(formatAppointment);
}

function formatTokenDisplay(serviceId, tokenNumber) {
    if (!serviceId || tokenNumber === null || tokenNumber === undefined) return null;
    const letter = String.fromCharCode(64 + Number(serviceId));
    return `${letter}${String(tokenNumber).padStart(3, "0")}`;
}

/**
 * Loads the student's active queue token (waiting or serving) and calculates
 * the current serving token, queue position, and estimated waiting time.
 */
async function buildQueuePreview(supabase, studentId) {
    const { data: activeTokens, error: activeError } = await supabase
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
        .eq("student_id", studentId)
        .in("status", ["waiting", "serving"])
        .order("created_at", { ascending: false });

    if (activeError) {
        throw activeError;
    }

    if (!activeTokens || activeTokens.length === 0) {
        return {
            activeCount: 0,
            queuePreview: null
        };
    }

    const activeToken = activeTokens[0];
    const service = activeToken.services || null;
    const avgServiceTime = service ? service.avg_service_time : 5;

    // Use the SECURITY DEFINER RPC so queue position and serving token reflect
    // all students in the service queue rather than only rows visible via student RLS.
    const { data: statusData, error: statusError } = await supabase.rpc(
        "get_queue_status",
        {
            p_service_id: activeToken.service_id,
            p_date: activeToken.queue_date
        }
    );

    let currentServingToken = null;
    let position = activeToken.status === "serving" ? 0 : 1;
    let estimatedWaitMinutes = activeToken.status === "serving" ? 0 : avgServiceTime;

    if (!statusError && statusData) {
        currentServingToken = statusData.serving_token ?? null;
        if (statusData.my_position !== null && statusData.my_position !== undefined) {
            position = statusData.my_position;
        }
        if (
            statusData.estimated_wait_minutes !== null &&
            statusData.estimated_wait_minutes !== undefined
        ) {
            estimatedWaitMinutes = statusData.estimated_wait_minutes;
        }
    }

    return {
        activeCount: activeTokens.length,
        queuePreview: {
            id: activeToken.id,
            service_id: activeToken.service_id,
            service_name: service ? service.name : "College Service",
            token_number: activeToken.token_number,
            token_display: formatTokenDisplay(activeToken.service_id, activeToken.token_number),
            current_serving_token: currentServingToken,
            current_serving_token_display: formatTokenDisplay(
                activeToken.service_id,
                currentServingToken
            ),
            position,
            estimated_wait_minutes: estimatedWaitMinutes,
            status: activeToken.status,
            queue_date: activeToken.queue_date
        }
    };
}

// GET /api/student/dashboard - Combined overview data for the student dashboard
router.get("/dashboard", async (req, res) => {
    try {
        const [appointments, queueData] = await Promise.all([
            fetchStudentAppointments(req.supabase, req.user.id),
            buildQueuePreview(req.supabase, req.user.id)
        ]);

        const upcomingAppointments = appointments
            .filter((appt) => appt.status === "booked")
            .sort((a, b) => {
                if (!a.start_time || !b.start_time) return 0;
                return new Date(a.start_time) - new Date(b.start_time);
            });

        const completedCount = appointments.filter(
            (appt) => appt.status === "completed"
        ).length;

        res.json({
            profile: req.user,
            stats: {
                upcomingAppointments: upcomingAppointments.length,
                activeQueueTokens: queueData.activeCount,
                completedAppointments: completedCount
            },
            upcomingAppointments,
            allAppointments: appointments,
            queuePreview: queueData.queuePreview
        });
    } catch (error) {
        res.status(500).json({
            error: "Failed to load student dashboard data"
        });
    }
});

// GET /api/student/appointments - Full list of the student's appointments
router.get("/appointments", async (req, res) => {
    try {
        const appointments = await fetchStudentAppointments(req.supabase, req.user.id);
        res.json({ appointments });
    } catch (error) {
        res.status(500).json({
            error: "Failed to load appointments"
        });
    }
});

// GET /api/student/queue - Active queue status for the logged-in student
router.get("/queue", async (req, res) => {
    try {
        const queueData = await buildQueuePreview(req.supabase, req.user.id);
        res.json(queueData);
    } catch (error) {
        res.status(500).json({
            error: "Failed to load queue status"
        });
    }
});

router.fetchStudentAppointments = fetchStudentAppointments;
router.formatAppointment = formatAppointment;

module.exports = router;

