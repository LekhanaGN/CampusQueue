// Student Dashboard client-side logic
// Uses `token` and `logout()` already defined in /js/dashboard.js

let studentDashboardInitialized = false;

// Maps known college service names to a clean line icon and pastel accent class
const SERVICE_VISUALS = {
    "Administrative Office": {
        icon: "bi-building",
        bgClass: "cq-pastel-peach"
    },
    "Examination Section": {
        icon: "bi-journal-check",
        bgClass: "cq-pastel-lavender"
    },
    "Fee Counter": {
        icon: "bi-receipt",
        bgClass: "cq-pastel-pink"
    },
    "Faculty Appointment": {
        icon: "bi-person-workspace",
        bgClass: "cq-pastel-peach"
    }
};

/**
 * Escapes HTML special characters before inserting database text into templates.
 */
function escapeHtml(value) {
    if (value === null || value === undefined) return "";
    return String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/**
 * Returns initials (up to 2 letters) from a student's full name.
 */
function getInitials(fullName) {
    if (!fullName) return "ST";
    const parts = fullName.trim().split(/\s+/);
    if (parts.length === 1) {
        return parts[0].slice(0, 2).toUpperCase();
    }
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Returns a greeting based on the current hour of the day.
 */
function getGreetingPrefix() {
    const hour = new Date().getHours();
    if (hour < 12) return "Good morning";
    if (hour < 17) return "Good afternoon";
    return "Good evening";
}

/**
 * Formats a date string nicely (e.g., "Nov 29, 2026").
 */
function formatDate(dateString) {
    if (!dateString) return "Date not available";
    const date = new Date(dateString);
    if (Number.isNaN(date.getTime())) return "Date not available";
    return date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric"
    });
}

/**
 * Formats a time slot range from start_time and end_time timestamps.
 */
function formatTimeSlot(startTime, endTime) {
    if (!startTime || !endTime) return "Slot details unavailable";
    const start = new Date(startTime);
    const end = new Date(endTime);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
        return "Slot details unavailable";
    }
    const opts = { hour: "numeric", minute: "2-digit" };
    return `${start.toLocaleTimeString("en-US", opts)} – ${end.toLocaleTimeString("en-US", opts)}`;
}

/**
 * Renders a reusable loading state inside a target container.
 */
function showLoading(containerId, message) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = `
        <div class="cq-loading-state">
            <div class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></div>
            <span>${escapeHtml(message)}</span>
        </div>
    `;
}

/**
 * Renders a reusable empty state inside a target container.
 */
function showEmptyState(containerId, iconClass, title, text) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = `
        <div class="cq-empty-state">
            <div class="cq-empty-icon">
                <i class="bi ${escapeHtml(iconClass)}"></i>
            </div>
            <div class="cq-empty-title">${escapeHtml(title)}</div>
            <p class="cq-empty-text">${escapeHtml(text)}</p>
        </div>
    `;
}

/**
 * Shows or hides the top error alert banner.
 */
function setErrorBanner(message) {
    const banner = document.getElementById("dashboardError");
    const textEl = document.getElementById("dashboardErrorText");
    if (!banner || !textEl) return;

    if (message) {
        textEl.textContent = message;
        banner.classList.remove("d-none");
    } else {
        banner.classList.add("d-none");
    }
}

/**
 * Displays a clear notice when a student clicks Book Appointment (coming in Phase 5).
 */
function showBookingNotice(serviceName) {
    const notice = document.getElementById("bookingPhaseNotice");
    const title = document.getElementById("bookingNoticeTitle");
    const text = document.getElementById("bookingNoticeText");
    if (!notice || !title || !text) return;

    title.textContent = `${serviceName} — Booking Opens Next Phase`;
    text.textContent =
        "Online time-slot selection and appointment booking will be implemented in Phase 5. Right now you can review available services and track existing records.";
    notice.classList.remove("d-none");
    notice.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

/**
 * Populates all student profile fields using data from the `profiles` table.
 */
function renderStudentProfile(profile) {
    const fullName = profile.full_name || "Student";
    const initials = getInitials(fullName);
    const role = profile.role || "student";
    const joinedDate = formatDate(profile.created_at);

    document.getElementById("todayDate").textContent = new Date().toLocaleDateString("en-US", {
        weekday: "long",
        month: "long",
        day: "numeric"
    });
    document.getElementById("greetingHeading").textContent =
        `${getGreetingPrefix()}, ${fullName}`;

    document.getElementById("sidebarUserName").textContent = fullName;
    document.getElementById("sidebarUserRole").textContent = role;
    document.getElementById("sidebarAvatar").textContent = initials;
    document.getElementById("mobileAvatar").textContent = initials;

    document.getElementById("welcomeAvatar").textContent = initials;
    document.getElementById("welcomeProfileName").textContent = fullName;
    document.getElementById("welcomeProfileRole").textContent = role;
    document.getElementById("welcomeMemberSince").textContent = `Joined ${joinedDate}`;

    // My Profile section
    document.getElementById("profileSectionAvatar").textContent = initials;
    document.getElementById("profileNameHeading").textContent = fullName;
    document.getElementById("profileRoleBadge").textContent = role;
    document.getElementById("profileFullName").textContent = fullName;
    document.getElementById("profileRole").textContent =
        role.charAt(0).toUpperCase() + role.slice(1);
    document.getElementById("profileId").textContent = profile.id || "—";
    document.getElementById("profileCreatedAt").textContent = joinedDate;
}

/**
 * Updates the three overview statistic cards.
 */
function renderOverviewStats(stats) {
    const upcoming = stats.upcomingAppointments ?? 0;
    const tokens = stats.activeQueueTokens ?? 0;
    const completed = stats.completedAppointments ?? 0;

    document.getElementById("statUpcoming").textContent = upcoming;
    document.getElementById("statUpcomingHint").textContent =
        upcoming === 0 ? "No upcoming visits scheduled" : `${upcoming} booked visit(s)`;

    document.getElementById("statTokens").textContent = tokens;
    document.getElementById("statTokensHint").textContent =
        tokens === 0 ? "No active queue token right now" : `${tokens} active token(s) today`;

    document.getElementById("statCompleted").textContent = completed;
    document.getElementById("statCompletedHint").textContent =
        completed === 0 ? "No completed visits yet" : `${completed} completed visit(s)`;
}

/**
 * Renders service cards into a target grid container.
 */
function renderServiceCards(containerId, services) {
    const container = document.getElementById(containerId);
    if (!container) return;

    if (!services || services.length === 0) {
        container.innerHTML = `<div class="col-12"></div>`;
        showEmptyState(
            containerId,
            "bi-grid",
            "No services available",
            "Active college services will appear here once configured."
        );
        return;
    }

    container.innerHTML = services
        .map((service) => {
            const visual = SERVICE_VISUALS[service.name] || {
                icon: "bi-briefcase",
                bgClass: "cq-pastel-lavender"
            };
            const desc = service.description || "Campus student support counter";
            const avgTime = service.avg_service_time || 5;

            return `
                <div class="col-12 col-sm-6 col-xl-3">
                    <div class="cq-service-card">
                        <div>
                            <div class="cq-service-icon ${visual.bgClass}">
                                <i class="bi ${visual.icon}"></i>
                            </div>
                            <h3 class="cq-service-title">${escapeHtml(service.name)}</h3>
                            <p class="cq-service-desc">${escapeHtml(desc)}</p>
                        </div>
                        <div class="cq-service-footer">
                            <span class="cq-service-time">
                                <i class="bi bi-clock"></i> ~${escapeHtml(avgTime)} min
                            </span>
                            <button type="button"
                                    class="btn cq-btn-pill btn-sm cq-book-trigger"
                                    data-service-name="${escapeHtml(service.name)}">
                                Book Appointment
                            </button>
                        </div>
                    </div>
                </div>
            `;
        })
        .join("");
}

/**
 * Renders an appointments table inside a container, or an empty state if none exist.
 */
function renderAppointmentsTable(containerId, appointments, emptyTitle, emptyText) {
    const container = document.getElementById(containerId);
    if (!container) return;

    if (!appointments || appointments.length === 0) {
        showEmptyState(containerId, "bi-calendar2-x", emptyTitle, emptyText);
        return;
    }

    const rowsHtml = appointments
        .map((appt) => {
            const status = (appt.status || "booked").toLowerCase();
            const dateLabel = appt.start_time
                ? formatDate(appt.start_time)
                : formatDate(appt.created_at);
            const timeLabel = formatTimeSlot(appt.start_time, appt.end_time);

            return `
                <tr>
                    <td>
                        <div class="fw-semibold">${escapeHtml(appt.service_name)}</div>
                    </td>
                    <td>${escapeHtml(dateLabel)}</td>
                    <td>${escapeHtml(timeLabel)}</td>
                    <td>
                        <span class="cq-status-badge cq-status-${escapeHtml(status)}">
                            ${escapeHtml(status)}
                        </span>
                    </td>
                </tr>
            `;
        })
        .join("");

    container.innerHTML = `
        <div class="table-responsive">
            <table class="cq-table">
                <thead>
                    <tr>
                        <th>Service</th>
                        <th>Date</th>
                        <th>Time Slot</th>
                        <th>Status</th>
                    </tr>
                </thead>
                <tbody>
                    ${rowsHtml}
                </tbody>
            </table>
        </div>
    `;
}

/**
 * Renders the queue status preview or detailed view.
 */
function renderQueueSection(containerId, queuePreview) {
    const container = document.getElementById(containerId);
    if (!container) return;

    if (!queuePreview) {
        showEmptyState(
            containerId,
            "bi-ticket-perforated",
            "No active queue token",
            "You are not currently in any queue. Your active token number, serving counter, and wait estimate will appear here."
        );
        return;
    }

    const status = (queuePreview.status || "waiting").toLowerCase();
    const currentServing =
        queuePreview.current_serving_token !== null &&
        queuePreview.current_serving_token !== undefined
            ? `#${queuePreview.current_serving_token}`
            : "Not started";
    const positionLabel =
        queuePreview.position === 0
            ? "Now Serving"
            : `#${queuePreview.position}`;
    const waitLabel =
        queuePreview.estimated_wait_minutes === 0
            ? "Your turn"
            : `~${queuePreview.estimated_wait_minutes} min`;

    container.innerHTML = `
        <div class="cq-queue-card">
            <div class="cq-queue-token-row">
                <div>
                    <div class="cq-eyebrow">Active Token · ${escapeHtml(queuePreview.service_name)}</div>
                    <div class="cq-token-number">#${escapeHtml(queuePreview.token_number)}</div>
                </div>
                <span class="cq-status-badge cq-status-${escapeHtml(status)}">
                    ${escapeHtml(status)}
                </span>
            </div>
            <div class="cq-queue-metrics">
                <div class="cq-queue-metric">
                    <span class="cq-queue-metric-label">Now Serving</span>
                    <span class="cq-queue-metric-value">${escapeHtml(currentServing)}</span>
                </div>
                <div class="cq-queue-metric">
                    <span class="cq-queue-metric-label">Your Position</span>
                    <span class="cq-queue-metric-value">${escapeHtml(positionLabel)}</span>
                </div>
                <div class="cq-queue-metric">
                    <span class="cq-queue-metric-label">Est. Wait</span>
                    <span class="cq-queue-metric-value">${escapeHtml(waitLabel)}</span>
                </div>
            </div>
        </div>
    `;
}

/**
 * Applies a dashboard payload (live or dev preview) to all UI widgets.
 */
function renderDashboardPayload(data) {
    if (data.profile) {
        renderStudentProfile(data.profile);
    }
    renderOverviewStats(data.stats || {});

    renderAppointmentsTable(
        "upcomingAppointmentsContainer",
        data.upcomingAppointments || [],
        "No upcoming appointments",
        "You have no upcoming appointments scheduled yet. Browse the services above to get started."
    );

    renderAppointmentsTable(
        "allAppointmentsContainer",
        data.allAppointments || [],
        "No appointment history",
        "Your booked, completed, and cancelled appointments will appear here."
    );

    renderQueueSection("queuePreviewContainer", data.queuePreview || null);
    renderQueueSection("queueDetailContainer", data.queuePreview || null);
}

/**
 * Fetches active college services from Express -> Supabase.
 */
async function loadServices() {
    showLoading("servicesGrid", "Loading college services...");
    showLoading("bookingServicesGrid", "Loading college services...");

    try {
        const response = await fetch("/api/services");
        if (!response.ok) {
            throw new Error("Could not load college services");
        }

        const services = await response.json();
        services.sort((a, b) => a.id - b.id);

        const badge = document.getElementById("servicesCountBadge");
        if (badge) {
            badge.textContent = `${services.length} Service${services.length === 1 ? "" : "s"}`;
        }

        renderServiceCards("servicesGrid", services);
        renderServiceCards("bookingServicesGrid", services);
        return true;
    } catch (error) {
        if (window.previewDashboardData?.services) {
            const previewServices = window.previewDashboardData.services;
            const badge = document.getElementById("servicesCountBadge");
            if (badge) {
                badge.textContent = `${previewServices.length} Services`;
            }
            renderServiceCards("servicesGrid", previewServices);
            renderServiceCards("bookingServicesGrid", previewServices);
            return true;
        }

        showEmptyState(
            "servicesGrid",
            "bi-exclamation-triangle",
            "Unable to load services",
            "Please check your connection and click Retry."
        );
        showEmptyState(
            "bookingServicesGrid",
            "bi-exclamation-triangle",
            "Unable to load services",
            "Please check your connection and click Retry."
        );
        return false;
    }
}

/**
 * Fetches student stats, appointments, and queue status from Express.
 */
async function loadStudentDashboardData() {
    if (window.previewDashboardData) {
        renderDashboardPayload(window.previewDashboardData);
        return true;
    }

    showLoading("upcomingAppointmentsContainer", "Loading appointments...");
    showLoading("allAppointmentsContainer", "Loading appointments...");
    showLoading("queuePreviewContainer", "Checking queue status...");
    showLoading("queueDetailContainer", "Checking queue status...");

    try {
        const response = await fetch("/api/student/dashboard", {
            headers: {
                Authorization: `Bearer ${token}`
            }
        });

        if (response.status === 401 || response.status === 403) {
            sessionStorage.clear();
            window.location.replace("/");
            return true;
        }

        if (!response.ok) {
            throw new Error("Could not load student dashboard data");
        }

        const data = await response.json();
        renderDashboardPayload(data);
        return true;
    } catch (error) {
        showEmptyState(
            "upcomingAppointmentsContainer",
            "bi-exclamation-triangle",
            "Unable to load appointments",
            "Please check your connection and try again."
        );
        showEmptyState(
            "allAppointmentsContainer",
            "bi-exclamation-triangle",
            "Unable to load appointments",
            "Please check your connection and try again."
        );
        showEmptyState(
            "queuePreviewContainer",
            "bi-exclamation-triangle",
            "Unable to load queue status",
            "Please check your connection and try again."
        );
        showEmptyState(
            "queueDetailContainer",
            "bi-exclamation-triangle",
            "Unable to load queue status",
            "Please check your connection and try again."
        );
        return false;
    }
}

/**
 * Refreshes only the appointments list (used by My Appointments Refresh button).
 */
async function refreshAppointmentsOnly() {
    if (window.previewDashboardData) {
        renderAppointmentsTable(
            "allAppointmentsContainer",
            window.previewDashboardData.allAppointments || [],
            "No appointment history",
            "Your booked, completed, and cancelled appointments will appear here."
        );
        return;
    }

    showLoading("allAppointmentsContainer", "Refreshing appointments...");
    try {
        const response = await fetch("/api/student/appointments", {
            headers: { Authorization: `Bearer ${token}` }
        });
        if (!response.ok) throw new Error("Failed to refresh appointments");
        const data = await response.json();
        renderAppointmentsTable(
            "allAppointmentsContainer",
            data.appointments || [],
            "No appointment history",
            "Your booked, completed, and cancelled appointments will appear here."
        );
    } catch (error) {
        setErrorBanner("Unable to refresh appointments right now.");
    }
}

/**
 * Refreshes only the queue status (used by Queue Status Refresh button).
 */
async function refreshQueueOnly() {
    if (window.previewDashboardData) {
        renderQueueSection("queueDetailContainer", window.previewDashboardData.queuePreview || null);
        renderQueueSection("queuePreviewContainer", window.previewDashboardData.queuePreview || null);
        return;
    }

    showLoading("queueDetailContainer", "Refreshing queue status...");
    try {
        const response = await fetch("/api/student/queue", {
            headers: { Authorization: `Bearer ${token}` }
        });
        if (!response.ok) throw new Error("Failed to refresh queue status");
        const data = await response.json();
        renderQueueSection("queueDetailContainer", data.queuePreview || null);
        renderQueueSection("queuePreviewContainer", data.queuePreview || null);
    } catch (error) {
        setErrorBanner("Unable to refresh queue status right now.");
    }
}

/**
 * Switches the visible dashboard section and updates the active sidebar button.
 */
function switchSection(sectionName) {
    const sections = document.querySelectorAll(".cq-section");
    sections.forEach((section) => {
        const isMatch = section.id === `section-${sectionName}`;
        section.classList.toggle("d-none", !isMatch);
    });

    const navItems = document.querySelectorAll(".cq-nav-item[data-section]");
    navItems.forEach((item) => {
        const isActive = item.dataset.section === sectionName;
        item.classList.toggle("active", isActive);
        if (isActive) {
            item.setAttribute("aria-current", "page");
        } else {
            item.removeAttribute("aria-current");
        }
    });

    closeMobileSidebar();
}

function openMobileSidebar() {
    document.getElementById("sidebar")?.classList.add("open");
    document.getElementById("sidebarBackdrop")?.classList.add("show");
}

function closeMobileSidebar() {
    document.getElementById("sidebar")?.classList.remove("open");
    document.getElementById("sidebarBackdrop")?.classList.remove("show");
}

/**
 * Binds sidebar navigation, mobile drawer toggles, and action buttons.
 */
function setupEventListeners() {
    document.querySelectorAll(".cq-nav-item[data-section]").forEach((button) => {
        button.addEventListener("click", () => {
            switchSection(button.dataset.section);
        });
    });

    document.querySelectorAll("[data-jump-section]").forEach((button) => {
        button.addEventListener("click", () => {
            switchSection(button.dataset.jumpSection);
        });
    });

    document.getElementById("sidebarToggleBtn")?.addEventListener("click", openMobileSidebar);
    document.getElementById("sidebarCloseBtn")?.addEventListener("click", closeMobileSidebar);
    document.getElementById("sidebarBackdrop")?.addEventListener("click", closeMobileSidebar);

    document.getElementById("dismissNoticeBtn")?.addEventListener("click", () => {
        document.getElementById("bookingPhaseNotice")?.classList.add("d-none");
    });

    document.getElementById("retryDashboardBtn")?.addEventListener("click", loadAllDashboardData);
    document.getElementById("refreshAppointmentsBtn")?.addEventListener("click", refreshAppointmentsOnly);
    document.getElementById("refreshQueueBtn")?.addEventListener("click", refreshQueueOnly);

    // Event delegation for dynamically rendered "Book Appointment" buttons
    document.addEventListener("click", (event) => {
        const bookBtn = event.target.closest(".cq-book-trigger");
        if (bookBtn) {
            const serviceName = bookBtn.dataset.serviceName || "College Service";
            showBookingNotice(serviceName);
        }
    });
}

/**
 * Loads all dashboard data concurrently and displays errors if any request fails.
 */
async function loadAllDashboardData() {
    setErrorBanner(null);
    const [servicesOk, dashboardOk] = await Promise.all([
        loadServices(),
        loadStudentDashboardData()
    ]);

    if (!servicesOk || !dashboardOk) {
        setErrorBanner(
            "Unable to load some dashboard information. Please check your connection and try again."
        );
    }
}

/**
 * Entry point called once /js/dashboard.js finishes verifying authentication.
 */
function initStudentDashboard(user) {
    if (studentDashboardInitialized) return;
    studentDashboardInitialized = true;

    if (window.previewDashboardData) {
        const notice = document.getElementById("bookingPhaseNotice");
        const title = document.getElementById("bookingNoticeTitle");
        const text = document.getElementById("bookingNoticeText");
        if (notice && title && text) {
            title.textContent = "Development Preview Mode";
            text.textContent =
                "Showing sample read-only UI data. Authentication, RBAC, and API routes remain enforced for normal sessions.";
            notice.classList.remove("d-none");
        }
    }

    renderStudentProfile(user);
    setupEventListeners();
    loadAllDashboardData();
}

document.addEventListener("dashboardReady", (event) => {
    initStudentDashboard(event.detail);
});

// Fallback in case dashboardReady fired before this script loaded
if (window.currentUser) {
    initStudentDashboard(window.currentUser);
}
