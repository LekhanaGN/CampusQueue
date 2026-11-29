const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
require("dotenv").config();

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json());
const authRoutes = require("./routes/auth");
const studentRoutes = require("./routes/student");

app.use("/api/auth", authRoutes);
app.use("/api/student", studentRoutes);
app.use(express.static("public"));

io.on("connection", (socket) => {
    console.log("Client connected");

    socket.on("disconnect", () => {
        console.log("Client disconnected");
    });
});

const PORT = process.env.PORT || 3000;

const supabase = require("./config/supabase");

app.get("/api/services", async (req, res) => {
    const { data, error } = await supabase
        .from("services")
        .select("*");

    if (error) {
        return res.status(500).json({
            error: error.message
        });
    }

    res.json(data);
});

// Development-only UI preview endpoint (strictly disabled in production)
app.get("/api/dev/student-preview", (req, res) => {
    const isDev = process.env.NODE_ENV !== "production";
    const isPreviewEnabled = process.env.ALLOW_UI_PREVIEW === "true";
    const isLocalhost =
        req.hostname === "localhost" || req.hostname === "127.0.0.1";

    if (!isDev || !isPreviewEnabled || !isLocalhost) {
        return res.status(404).json({ error: "Not found" });
    }

    const now = Date.now();
    const today = new Date().toISOString().split("T")[0];

    res.json({
        preview: true,
        profile: {
            id: "00000000-0000-0000-0000-000000000000",
            full_name: "Aarav Sharma (Preview)",
            role: "student",
            created_at: new Date(now - 30 * 86400000).toISOString()
        },
        stats: {
            upcomingAppointments: 2,
            activeQueueTokens: 1,
            completedAppointments: 3
        },
        services: [
            {
                id: 1,
                name: "Administrative Office",
                description: "Certificates and documents",
                avg_service_time: 5,
                is_active: true
            },
            {
                id: 2,
                name: "Examination Section",
                description: "Exam-related queries",
                avg_service_time: 10,
                is_active: true
            },
            {
                id: 3,
                name: "Fee Counter",
                description: "Fee-related services",
                avg_service_time: 5,
                is_active: true
            },
            {
                id: 4,
                name: "Faculty Appointment",
                description: "Meet faculty members",
                avg_service_time: 15,
                is_active: true
            }
        ],
        upcomingAppointments: [
            {
                id: 101,
                status: "booked",
                created_at: new Date(now - 86400000).toISOString(),
                service_id: 1,
                service_name: "Administrative Office",
                start_time: new Date(now + 3600000).toISOString(),
                end_time: new Date(now + 5400000).toISOString()
            },
            {
                id: 102,
                status: "booked",
                created_at: new Date(now - 43200000).toISOString(),
                service_id: 2,
                service_name: "Examination Section",
                start_time: new Date(now + 90000000).toISOString(),
                end_time: new Date(now + 91800000).toISOString()
            }
        ],
        allAppointments: [
            {
                id: 101,
                status: "booked",
                created_at: new Date(now - 86400000).toISOString(),
                service_id: 1,
                service_name: "Administrative Office",
                start_time: new Date(now + 3600000).toISOString(),
                end_time: new Date(now + 5400000).toISOString()
            },
            {
                id: 102,
                status: "booked",
                created_at: new Date(now - 43200000).toISOString(),
                service_id: 2,
                service_name: "Examination Section",
                start_time: new Date(now + 90000000).toISOString(),
                end_time: new Date(now + 91800000).toISOString()
            },
            {
                id: 99,
                status: "completed",
                created_at: new Date(now - 5 * 86400000).toISOString(),
                service_id: 3,
                service_name: "Fee Counter",
                start_time: new Date(now - 4 * 86400000).toISOString(),
                end_time: new Date(now - 4 * 86400000 + 1800000).toISOString()
            }
        ],
        queuePreview: {
            id: 12,
            service_id: 1,
            service_name: "Administrative Office",
            token_number: 14,
            current_serving_token: 11,
            position: 3,
            estimated_wait_minutes: 15,
            status: "waiting",
            queue_date: today
        }
    });
});

server.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
});