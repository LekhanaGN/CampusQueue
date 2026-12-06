// Student Dashboard client-side logic (Phase 4 + Phase 5 + Phase 6 Queue Management)
// Uses `token` and `logout()` already defined in /js/dashboard.js

let studentDashboardInitialized = false;
let servicesCatalog = [];
let allAppointmentsCache = [];
let currentAppointmentFilter = "all";
let pendingCancelAppointment = null;
let isCancellingAppointment = false;

// Phase 6 queue state
let pendingJoinQueueService = null;   // { id, name, avg_service_time }
let isJoiningQueue = false;
let pendingCancelToken = null;        // { id, token_display, service_name }
let isCancellingToken = false;

const bookingState = {
    step: 1,
    service: null,
    date: "",
    slots: [],
    selectedSlot: null,
    isSubmitting: false
};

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

function isPreviewMode() {
    return Boolean(window.previewDashboardData);
}

let studentRealtimeRefreshTimer = null;

function renderRealtimeStatus(status) {
    const indicator = document.getElementById("realtimeStatus");
    const text = document.getElementById("realtimeStatusText");
    if (!indicator || !text) return;

    indicator.classList.remove(
        "cq-realtime-live",
        "cq-realtime-reconnecting",
        "cq-realtime-offline"
    );

    if (status === "live") {
        indicator.classList.add("cq-realtime-live");
        text.textContent = "Realtime live";
    } else if (status === "reconnecting") {
        indicator.classList.add("cq-realtime-reconnecting");
        text.textContent = "Realtime reconnecting";
    } else {
        indicator.classList.add("cq-realtime-offline");
        text.textContent = "Realtime offline";
    }
}

function initStudentRealtime() {
    if (isPreviewMode() || !window.RealTimeQueue || !token) return;

    window.RealTimeQueue.connect({
        token,
        serviceIds: [],
        onStatusChange: renderRealtimeStatus,
        onQueueUpdate: () => {
            if (studentRealtimeRefreshTimer) {
                clearTimeout(studentRealtimeRefreshTimer);
            }
            studentRealtimeRefreshTimer = setTimeout(async () => {
                await loadStudentDashboardData();
            }, 250);
        },
        onPersonalUpdate: (payload) => {
            if (payload.changeType === "token_completed") {
                setQueueNotice(
                    "success",
                    "Your queue token was completed by staff."
                );
            } else if (payload.changeType === "token_skipped") {
                setQueueNotice(
                    "info",
                    "Your queue token was skipped by staff."
                );
            }
        }
    });

    fetch("/api/services")
        .then((response) => response.ok ? response.json() : [])
        .then((services) => {
            const serviceIds = (services || [])
                .filter((service) => service.is_active !== false)
                .map((service) => Number(service.id))
                .filter((id) => Number.isInteger(id) && id > 0);
            window.RealTimeQueue.setSubscriptions(serviceIds);
        })
        .catch(() => {});
}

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
 * Returns today's date in YYYY-MM-DD format for date input min validation.
 */
function getTodayDateString() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

/**
 * Formats a date string nicely (e.g., "Nov 29, 2026").
 */
function formatDate(dateString) {
    if (!dateString) return "Date not available";
    const normalized = /^\d{4}-\d{2}-\d{2}$/.test(dateString)
        ? `${dateString}T00:00:00`
        : dateString;
    const date = new Date(normalized);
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
 * Maps database appointment statuses to clear user-facing labels.
 */
function getAppointmentStatusLabel(status) {
    const normalized = (status || "booked").toLowerCase();
    if (normalized === "booked") return "Confirmed";
    return normalized.charAt(0).toUpperCase() + normalized.slice(1);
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
 * Shows or clears the booking feedback banner (info, success, or error).
 */
function setBookingFeedback(type, title, text) {
    const box = document.getElementById("bookingFeedback");
    const icon = document.getElementById("bookingFeedbackIcon");
    const titleEl = document.getElementById("bookingFeedbackTitle");
    const textEl = document.getElementById("bookingFeedbackText");
    if (!box || !icon || !titleEl || !textEl) return;

    box.classList.remove("d-none", "cq-notice-success", "cq-notice-error");

    if (!type) {
        box.classList.add("d-none");
        return;
    }

    if (type === "success") {
        box.classList.add("cq-notice-success");
        icon.className = "bi bi-check-circle mt-1";
    } else if (type === "error") {
        box.classList.add("cq-notice-error");
        icon.className = "bi bi-exclamation-triangle mt-1";
    } else {
        icon.className = "bi bi-info-circle mt-1";
    }

    titleEl.textContent = title;
    textEl.textContent = text;
}

/**
 * Shows or hides the action banner inside My Appointments.
 */
function setAppointmentNotice(type, text) {
    const box = document.getElementById("appointmentActionNotice");
    const textEl = document.getElementById("appointmentActionNoticeText");
    if (!box || !textEl) return;

    box.classList.remove("d-none", "cq-notice-success", "cq-notice-error");
    if (!text) {
        box.classList.add("d-none");
        return;
    }

    if (type === "success") box.classList.add("cq-notice-success");
    if (type === "error") box.classList.add("cq-notice-error");
    textEl.textContent = text;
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

    const editNameInput = document.getElementById("editFullNameInput");
    if (editNameInput && document.getElementById("editProfileNameForm")?.classList.contains("d-none")) {
        editNameInput.value = fullName;
    }
}

function setProfileNotice(type, text) {
    const box = document.getElementById("profileNotice");
    const textEl = document.getElementById("profileNoticeText");
    if (!box || !textEl) return;

    box.classList.remove("d-none", "cq-notice-success", "cq-notice-error");
    if (!text) {
        box.classList.add("d-none");
        return;
    }
    if (type === "success") box.classList.add("cq-notice-success");
    if (type === "error") box.classList.add("cq-notice-error");
    textEl.textContent = text;
}

async function saveStudentProfileName(event) {
    event.preventDefault();
    if (isPreviewMode()) {
        setProfileNotice("info", "Profile editing is disabled in preview mode.");
        return;
    }

    const input = document.getElementById("editFullNameInput");
    const saveBtn = document.getElementById("saveProfileNameBtn");
    const fullName = (input?.value || "").trim();

    if (fullName.length < 2) {
        setProfileNotice("error", "Please enter at least 2 characters.");
        return;
    }

    if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = "Saving...";
    }

    try {
        const response = await fetch("/api/auth/profile", {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`
            },
            body: JSON.stringify({ full_name: fullName })
        });
        const data = await response.json();
        if (!response.ok) {
            throw new Error(data.error || "Unable to update profile name");
        }

        window.currentUser = data.user;
        renderStudentProfile(data.user);
        document.getElementById("editProfileNameForm")?.classList.add("d-none");
        setProfileNotice("success", "Your profile name has been updated.");
    } catch (error) {
        setProfileNotice("error", error.message || "Failed to update profile name.");
    } finally {
        if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.textContent = "Save";
        }
    }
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
function renderServiceCards(containerId, services, buttonLabel = "Book Appointment") {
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
                                    data-service-id="${escapeHtml(service.id)}"
                                    data-service-name="${escapeHtml(service.name)}">
                                ${escapeHtml(buttonLabel)}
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
function renderAppointmentsTable(containerId, appointments, emptyTitle, emptyText, options = {}) {
    const container = document.getElementById(containerId);
    if (!container) return;

    const showBookingDate = Boolean(options.showBookingDate);
    const showCancelAction = Boolean(options.showCancelAction);

    if (!appointments || appointments.length === 0) {
        showEmptyState(containerId, "bi-calendar2-x", emptyTitle, emptyText);
        return;
    }

    const previewDisabledAttr = isPreviewMode()
        ? `disabled title="Cancellation is disabled in preview mode"`
        : "";

    const rowsHtml = appointments
        .map((appt) => {
            const status = (appt.status || "booked").toLowerCase();
            const statusLabel = getAppointmentStatusLabel(status);
            const dateLabel = appt.start_time
                ? formatDate(appt.start_time)
                : formatDate(appt.created_at);
            const timeLabel = formatTimeSlot(appt.start_time, appt.end_time);
            const bookedOnLabel = formatDate(appt.created_at);

            const cancelCell = showCancelAction
                ? `<td>
                        ${
                            status === "booked"
                                ? `<button type="button"
                                           class="btn cq-btn-cancel-sm cq-cancel-trigger"
                                           data-appointment-id="${escapeHtml(appt.id)}"
                                           ${previewDisabledAttr}>
                                       Cancel
                                   </button>`
                                : `<span class="text-muted small">—</span>`
                        }
                   </td>`
                : "";

            return `
                <tr>
                    <td>
                        <div class="fw-semibold">${escapeHtml(appt.service_name)}</div>
                    </td>
                    <td>${escapeHtml(dateLabel)}</td>
                    <td>${escapeHtml(timeLabel)}</td>
                    ${showBookingDate ? `<td>${escapeHtml(bookedOnLabel)}</td>` : ""}
                    <td>
                        <span class="cq-status-badge cq-status-${escapeHtml(status)}">
                            ${escapeHtml(statusLabel)}
                        </span>
                    </td>
                    ${cancelCell}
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
                        ${showBookingDate ? "<th>Booked On</th>" : ""}
                        <th>Status</th>
                        ${showCancelAction ? "<th>Action</th>" : ""}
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
 * Applies the selected status filter and renders the My Appointments table.
 */
function renderFilteredMyAppointments() {
    const filtered =
        currentAppointmentFilter === "all"
            ? allAppointmentsCache
            : allAppointmentsCache.filter(
                  (appt) => (appt.status || "").toLowerCase() === currentAppointmentFilter
              );

    const emptyMessage =
        currentAppointmentFilter === "all"
            ? "Your booked, completed, and cancelled appointments will appear here."
            : `You have no ${getAppointmentStatusLabel(currentAppointmentFilter).toLowerCase()} appointments.`;

    renderAppointmentsTable(
        "allAppointmentsContainer",
        filtered,
        "No appointments found",
        emptyMessage,
        { showBookingDate: true, showCancelAction: true }
    );
}

/**
 * Renders the queue status preview or detailed view.
 * In the detail view (queueDetailContainer) it also shows Join / Cancel controls.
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
        queuePreview.current_serving_token_display
            ? queuePreview.current_serving_token_display
            : queuePreview.current_serving_token !== null &&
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

    // Show token display if available, else fallback to raw number
    const tokenDisplay = queuePreview.token_display
        ? escapeHtml(queuePreview.token_display)
        : `#${escapeHtml(queuePreview.token_number)}`;

    const cancelBtnHtml =
        containerId === "queueDetailContainer" && status === "waiting" && !isPreviewMode()
            ? `<button type="button"
                       class="btn cq-btn-danger-pill btn-sm"
                       id="leaveQueueBtn"
                       data-token-id="${escapeHtml(queuePreview.id)}"
                       data-token-display="${tokenDisplay}"
                       data-service-name="${escapeHtml(queuePreview.service_name)}">
                   <i class="bi bi-x-circle me-1"></i> Leave Queue
               </button>`
            : "";

    container.innerHTML = `
        <div class="cq-queue-card">
            <div class="cq-queue-token-row">
                <div>
                    <div class="cq-eyebrow">Active Token · ${escapeHtml(queuePreview.service_name)}</div>
                    <div class="cq-token-number">${tokenDisplay}</div>
                </div>
                <div class="d-flex flex-column align-items-end gap-2">
                    <span class="cq-status-badge cq-status-${escapeHtml(status)}">
                        ${escapeHtml(status)}
                    </span>
                    ${cancelBtnHtml}
                </div>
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

    // Bind Leave Queue button after rendering
    if (containerId === "queueDetailContainer") {
        const leaveBtn = document.getElementById("leaveQueueBtn");
        if (leaveBtn) {
            leaveBtn.addEventListener("click", () => {
                openCancelTokenModal(
                    leaveBtn.dataset.tokenId,
                    leaveBtn.dataset.tokenDisplay,
                    leaveBtn.dataset.serviceName
                );
            });
        }
    }
}

// ==================== PHASE 5: 4-STEP BOOKING WORKFLOW ====================

function updateStepper(activeStep) {
    bookingState.step = activeStep;
    document.querySelectorAll("[data-step-indicator]").forEach((el) => {
        const stepNum = Number(el.dataset.stepIndicator);
        el.classList.toggle("active", stepNum === activeStep);
        el.classList.toggle("completed", stepNum < activeStep);
    });
}

function showBookingStage(stage) {
    document.getElementById("bookingStep1")?.classList.toggle("d-none", stage !== "step1");
    document.getElementById("bookingStep2And3")?.classList.toggle("d-none", stage !== "step23");
    document.getElementById("bookingStep4")?.classList.toggle("d-none", stage !== "step4");
    document.getElementById("resetBookingBtn")?.classList.toggle("d-none", stage === "step1");
}

function resetBookingWizard() {
    bookingState.service = null;
    bookingState.date = "";
    bookingState.slots = [];
    bookingState.selectedSlot = null;
    bookingState.isSubmitting = false;

    const dateInput = document.getElementById("appointmentDateInput");
    if (dateInput) {
        dateInput.min = getTodayDateString();
        dateInput.value = "";
    }

    document.getElementById("slotProceedBar")?.classList.add("d-none");
    setBookingFeedback(null);
    updateStepper(1);
    showBookingStage("step1");
}

/**
 * Step 1 -> Step 2: Select a service and load its upcoming dates.
 */
async function selectServiceForBooking(serviceId) {
    const service = servicesCatalog.find((item) => Number(item.id) === Number(serviceId));
    if (!service) return;

    bookingState.service = service;
    bookingState.date = "";
    bookingState.slots = [];
    bookingState.selectedSlot = null;

    const visual = SERVICE_VISUALS[service.name] || { icon: "bi-briefcase" };
    const iconEl = document.getElementById("selectedServiceIcon");
    if (iconEl) iconEl.className = `bi ${visual.icon}`;

    document.getElementById("selectedServiceTitle").textContent = service.name;
    document.getElementById("selectedServiceDesc").textContent =
        service.description || "Campus student support counter";

    const dateInput = document.getElementById("appointmentDateInput");
    if (dateInput) {
        dateInput.min = getTodayDateString();
        dateInput.value = "";
    }

    document.getElementById("slotsSubtitle").textContent =
        "Pick a date to view available slots and remaining capacity.";
    document.getElementById("slotProceedBar")?.classList.add("d-none");
    showEmptyState(
        "timeSlotsContainer",
        "bi-calendar3",
        "Select a date first",
        "Choose a date on the left to load available appointment slots."
    );

    setBookingFeedback(null);
    updateStepper(2);
    showBookingStage("step23");

    await loadAvailableDates(service.id);
}

/**
 * Loads upcoming dates that have configured slots for the selected service.
 */
async function loadAvailableDates(serviceId) {
    const container = document.getElementById("availableDatesContainer");
    if (!container) return;

    if (isPreviewMode()) {
        const previewDates = window.previewDashboardData.availableDates || [];
        renderDateChips(previewDates);
        return;
    }

    container.innerHTML = `<span class="text-muted small">Checking available dates...</span>`;

    try {
        const response = await fetch(`/api/slots/dates?serviceId=${encodeURIComponent(serviceId)}`, {
            headers: { Authorization: `Bearer ${token}` }
        });

        if (!response.ok) {
            throw new Error("Unable to load dates");
        }

        const data = await response.json();
        renderDateChips(data.dates || []);
    } catch (error) {
        container.innerHTML = `<span class="text-muted small">Could not load suggested dates. You can still pick a date above.</span>`;
    }
}

function renderDateChips(dates) {
    const container = document.getElementById("availableDatesContainer");
    if (!container) return;

    if (!dates || dates.length === 0) {
        container.innerHTML = `<span class="text-muted small">No upcoming dates with open slots were found for this service.</span>`;
        return;
    }

    container.innerHTML = dates
        .map((dateStr) => {
            const isActive = bookingState.date === dateStr;
            return `
                <button type="button"
                        class="cq-date-chip ${isActive ? "active" : ""}"
                        data-booking-date="${escapeHtml(dateStr)}">
                    ${escapeHtml(formatDate(dateStr))}
                </button>
            `;
        })
        .join("");
}

/**
 * Step 2 -> Step 3: Validate date (not in past) and fetch time slots.
 */
async function selectBookingDate(dateStr) {
    if (!bookingState.service) return;

    if (!dateStr) {
        bookingState.date = "";
        bookingState.slots = [];
        bookingState.selectedSlot = null;
        document.getElementById("slotProceedBar")?.classList.add("d-none");
        return;
    }

    if (dateStr < getTodayDateString()) {
        setBookingFeedback(
            "error",
            "Invalid Date",
            "Past dates cannot be selected. Please choose today or an upcoming date."
        );
        const dateInput = document.getElementById("appointmentDateInput");
        if (dateInput) dateInput.value = "";
        return;
    }

    setBookingFeedback(null);
    bookingState.date = dateStr;
    bookingState.selectedSlot = null;

    const dateInput = document.getElementById("appointmentDateInput");
    if (dateInput) dateInput.value = dateStr;

    document.querySelectorAll(".cq-date-chip").forEach((chip) => {
        chip.classList.toggle("active", chip.dataset.bookingDate === dateStr);
    });

    document.getElementById("slotProceedBar")?.classList.add("d-none");
    document.getElementById("slotsSubtitle").textContent =
        `Available time slots for ${formatDate(dateStr)}`;
    updateStepper(3);

    await loadSlotsForDate(bookingState.service.id, dateStr);
}

/**
 * Fetches slots and remaining capacity for a service and date.
 */
async function loadSlotsForDate(serviceId, dateStr) {
    showLoading("timeSlotsContainer", "Loading available time slots...");

    if (isPreviewMode()) {
        bookingState.slots = window.previewDashboardData.sampleSlots || [];
        renderTimeSlots(bookingState.slots);
        return;
    }

    try {
        const response = await fetch(
            `/api/slots?serviceId=${encodeURIComponent(serviceId)}&date=${encodeURIComponent(dateStr)}`,
            {
                headers: { Authorization: `Bearer ${token}` }
            }
        );

        const data = await response.json();
        if (!response.ok) {
            throw new Error(data.error || "Unable to load time slots");
        }

        bookingState.slots = data.slots || [];
        renderTimeSlots(bookingState.slots);
    } catch (error) {
        showEmptyState(
            "timeSlotsContainer",
            "bi-exclamation-triangle",
            "Unable to load time slots",
            error.message || "Please try selecting another date."
        );
    }
}

/**
 * Renders selectable time slot pill cards with availability and remaining capacity.
 */
function renderTimeSlots(slots) {
    const container = document.getElementById("timeSlotsContainer");
    if (!container) return;

    if (!slots || slots.length === 0) {
        showEmptyState(
            "timeSlotsContainer",
            "bi-clock",
            "No slots available on this date",
            "Please pick another date or choose one of the suggested available dates."
        );
        return;
    }

    const buttonsHtml = slots
        .map((slot) => {
            const isSelected =
                bookingState.selectedSlot &&
                Number(bookingState.selectedSlot.id) === Number(slot.id);

            let statusText = "Available";
            if (slot.already_booked) {
                statusText = "Already booked";
            } else if (slot.is_past) {
                statusText = "Expired";
            } else if (slot.remaining_capacity <= 0) {
                statusText = "Full";
            }

            const capacityText = `${slot.remaining_capacity} of ${slot.capacity} left`;

            return `
                <button type="button"
                        class="cq-slot-btn ${isSelected ? "selected" : ""}"
                        data-slot-id="${escapeHtml(slot.id)}"
                        ${slot.is_available ? "" : "disabled"}>
                    <span class="cq-slot-time">
                        ${escapeHtml(formatTimeSlot(slot.start_time, slot.end_time))}
                    </span>
                    <span class="cq-slot-meta">
                        <span>${escapeHtml(statusText)}</span>
                        <span>${escapeHtml(capacityText)}</span>
                    </span>
                </button>
            `;
        })
        .join("");

    container.innerHTML = `<div class="cq-slots-grid">${buttonsHtml}</div>`;
}

function selectTimeSlot(slotId) {
    const slot = bookingState.slots.find((item) => Number(item.id) === Number(slotId));
    if (!slot || !slot.is_available) return;

    bookingState.selectedSlot = slot;
    document.querySelectorAll(".cq-slot-btn").forEach((btn) => {
        btn.classList.toggle("selected", Number(btn.dataset.slotId) === Number(slotId));
    });

    const summaryEl = document.getElementById("selectedSlotSummary");
    if (summaryEl) {
        summaryEl.textContent = `${formatDate(bookingState.date)} · ${formatTimeSlot(slot.start_time, slot.end_time)}`;
    }
    document.getElementById("slotProceedBar")?.classList.remove("d-none");
}

/**
 * Step 3 -> Step 4: Display booking confirmation summary.
 */
function openConfirmationStep() {
    if (!bookingState.service || !bookingState.date || !bookingState.selectedSlot) {
        setBookingFeedback("error", "Incomplete Selection", "Please choose a service, date, and available time slot.");
        return;
    }

    setBookingFeedback(null);
    const studentName = window.currentUser?.full_name || "Student";
    const studentRole = window.currentUser?.role || "student";

    document.getElementById("confirmServiceName").textContent = bookingState.service.name;
    document.getElementById("confirmDate").textContent = formatDate(bookingState.date);
    document.getElementById("confirmTimeSlot").textContent = formatTimeSlot(
        bookingState.selectedSlot.start_time,
        bookingState.selectedSlot.end_time
    );
    document.getElementById("confirmStudentInfo").textContent = `${studentName} (${studentRole})`;

    document.getElementById("confirmActionsRow")?.classList.remove("d-none");
    document.getElementById("bookingSuccessActions")?.classList.add("d-none");

    const confirmBtn = document.getElementById("confirmBookingBtn");
    if (confirmBtn) {
        if (isPreviewMode()) {
            confirmBtn.disabled = true;
            confirmBtn.innerHTML = `<i class="bi bi-lock me-1"></i> Disabled in Preview Mode`;
            setBookingFeedback(
                "info",
                "Preview Mode Only",
                "Appointment booking is disabled in preview mode so no fake data is written to Supabase. Log in as a student to book."
            );
        } else {
            confirmBtn.disabled = false;
            confirmBtn.innerHTML = `<i class="bi bi-check2-circle me-1"></i> Confirm Booking`;
        }
    }

    updateStepper(4);
    showBookingStage("step4");
}

/**
 * Submits the confirmed booking to POST /api/appointments.
 */
async function submitAppointmentBooking() {
    if (isPreviewMode()) {
        setBookingFeedback(
            "info",
            "Preview Mode",
            "Booking is disabled in development preview mode."
        );
        return;
    }

    if (bookingState.isSubmitting || !bookingState.service || !bookingState.selectedSlot) {
        return;
    }

    const confirmBtn = document.getElementById("confirmBookingBtn");
    bookingState.isSubmitting = true;
    if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span> Booking...`;
    }

    try {
        const response = await fetch("/api/appointments", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`
            },
            body: JSON.stringify({
                serviceId: bookingState.service.id,
                slotId: bookingState.selectedSlot.id
            })
        });

        const data = await response.json();
        if (!response.ok) {
            throw new Error(data.error || "Unable to complete booking");
        }

        setBookingFeedback(
            "success",
            "Appointment Confirmed!",
            `Your appointment for ${bookingState.service.name} on ${formatDate(bookingState.date)} has been booked.`
        );

        document.getElementById("confirmActionsRow")?.classList.add("d-none");
        document.getElementById("bookingSuccessActions")?.classList.remove("d-none");

        // Refresh dashboard appointments, stats, and slot capacity
        await Promise.all([
            loadStudentDashboardData(),
            loadSlotsForDate(bookingState.service.id, bookingState.date)
        ]);
    } catch (error) {
        setBookingFeedback("error", "Booking Failed", error.message);
        if (confirmBtn) {
            confirmBtn.disabled = false;
            confirmBtn.innerHTML = `<i class="bi bi-check2-circle me-1"></i> Confirm Booking`;
        }
        // Refresh slots in case another student took the last spot
        if (bookingState.service && bookingState.date) {
            loadSlotsForDate(bookingState.service.id, bookingState.date);
        }
    } finally {
        bookingState.isSubmitting = false;
    }
}

// ==================== PHASE 5: CANCELLATION WORKFLOW ====================

function openCancelModal(appointmentId) {
    if (isPreviewMode()) {
        setAppointmentNotice("info", "Cancellation is disabled in development preview mode.");
        return;
    }

    const appt = allAppointmentsCache.find((item) => Number(item.id) === Number(appointmentId));
    if (!appt || (appt.status || "").toLowerCase() !== "booked") {
        setAppointmentNotice("error", "Only confirmed upcoming appointments can be cancelled.");
        return;
    }

    pendingCancelAppointment = appt;
    const detailsEl = document.getElementById("cancelModalDetails");
    if (detailsEl) {
        const dateLabel = appt.start_time ? formatDate(appt.start_time) : formatDate(appt.created_at);
        const timeLabel = formatTimeSlot(appt.start_time, appt.end_time);
        detailsEl.innerHTML = `
            <span class="cq-detail-label">${escapeHtml(appt.service_name)}</span>
            <span class="cq-detail-value">${escapeHtml(dateLabel)} · ${escapeHtml(timeLabel)}</span>
        `;
    }

    const confirmBtn = document.getElementById("confirmCancelBtn");
    if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = "Confirm Cancellation";
    }

    document.getElementById("cancelConfirmBackdrop")?.classList.remove("d-none");
}

function closeCancelModal() {
    pendingCancelAppointment = null;
    isCancellingAppointment = false;
    document.getElementById("cancelConfirmBackdrop")?.classList.add("d-none");
}

async function confirmAppointmentCancellation() {
    if (isPreviewMode() || isCancellingAppointment || !pendingCancelAppointment) {
        return;
    }

    const apptId = pendingCancelAppointment.id;
    const confirmBtn = document.getElementById("confirmCancelBtn");
    isCancellingAppointment = true;
    if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.textContent = "Cancelling...";
    }

    try {
        const response = await fetch(`/api/appointments/${encodeURIComponent(apptId)}`, {
            method: "DELETE",
            headers: {
                Authorization: `Bearer ${token}`
            }
        });

        const data = await response.json();
        if (!response.ok) {
            throw new Error(data.error || "Unable to cancel appointment");
        }

        closeCancelModal();
        setAppointmentNotice("success", "Appointment cancelled and slot capacity released.");

        await loadStudentDashboardData();
        if (bookingState.service && bookingState.date) {
            await loadSlotsForDate(bookingState.service.id, bookingState.date);
        }
    } catch (error) {
        closeCancelModal();
        setAppointmentNotice("error", error.message || "Failed to cancel appointment.");
    }
}

// ==================== DATA LOADERS ====================

/**
 * Applies a dashboard payload (live or dev preview) to all UI widgets.
 */
function renderDashboardPayload(data) {
    if (data.profile) {
        renderStudentProfile(data.profile);
    }
    renderOverviewStats(data.stats || {});

    allAppointmentsCache = data.allAppointments || [];

    renderAppointmentsTable(
        "upcomingAppointmentsContainer",
        data.upcomingAppointments || [],
        "No upcoming appointments",
        "You have no upcoming appointments scheduled yet. Browse the services above to get started.",
        { showBookingDate: false, showCancelAction: true }
    );

    renderFilteredMyAppointments();

    renderQueueSection("queuePreviewContainer", data.queuePreview || null);
    renderQueueSection("queueDetailContainer", data.queuePreview || null);

    // Phase 6: Populate join-queue service grid with current servicesCatalog
    if (servicesCatalog.length > 0) {
        renderServiceCards("joinQueueServicesGrid", servicesCatalog, "Join Queue");
    }
}

/**
 * Fetches active college services from Express -> Supabase.
 */
async function loadServices() {
    showLoading("servicesGrid", "Loading college services...");
    showLoading("bookingServicesGrid", "Loading college services...");
    showLoading("joinQueueServicesGrid", "Loading college services...");

    try {
        const response = await fetch("/api/services");
        if (!response.ok) {
            throw new Error("Could not load college services");
        }

        const services = await response.json();
        services.sort((a, b) => a.id - b.id);
        servicesCatalog = services;

        const badge = document.getElementById("servicesCountBadge");
        if (badge) {
            badge.textContent = `${services.length} Service${services.length === 1 ? "" : "s"}`;
        }

        renderServiceCards("servicesGrid", services, "Book Appointment");
        renderServiceCards("bookingServicesGrid", services, "Select Service");
        renderServiceCards("joinQueueServicesGrid", services, "Join Queue");
        return true;
    } catch (error) {
        if (window.previewDashboardData?.services) {
            const previewServices = window.previewDashboardData.services;
            servicesCatalog = previewServices;
            const badge = document.getElementById("servicesCountBadge");
            if (badge) {
                badge.textContent = `${previewServices.length} Services`;
            }
            renderServiceCards("servicesGrid", previewServices, "Book Appointment");
            renderServiceCards("bookingServicesGrid", previewServices, "Select Service");
            renderServiceCards("joinQueueServicesGrid", previewServices, "Join Queue");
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
        showEmptyState(
            "joinQueueServicesGrid",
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
 * Refreshes appointments using GET /api/appointments/my.
 */
async function refreshAppointmentsOnly() {
    if (window.previewDashboardData) {
        allAppointmentsCache = window.previewDashboardData.allAppointments || [];
        renderFilteredMyAppointments();
        return;
    }

    showLoading("allAppointmentsContainer", "Refreshing appointments...");
    try {
        const response = await fetch("/api/appointments/my", {
            headers: { Authorization: `Bearer ${token}` }
        });
        if (!response.ok) throw new Error("Failed to refresh appointments");
        const data = await response.json();
        allAppointmentsCache = data.appointments || [];
        renderFilteredMyAppointments();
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
 * Binds sidebar navigation, booking wizard controls, cancellation dialog, and filters.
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
    document.getElementById("dismissBookingFeedbackBtn")?.addEventListener("click", () => {
        setBookingFeedback(null);
    });
    document.getElementById("dismissApptNoticeBtn")?.addEventListener("click", () => {
        setAppointmentNotice(null, "");
    });

    document.getElementById("retryDashboardBtn")?.addEventListener("click", loadAllDashboardData);
    document.getElementById("refreshAppointmentsBtn")?.addEventListener("click", refreshAppointmentsOnly);
    document.getElementById("refreshQueueBtn")?.addEventListener("click", refreshQueueOnly);

    // Phase 6: Join Queue modal events
    document.getElementById("closeJoinQueueModalBtn")?.addEventListener("click", closeJoinQueueModal);
    document.getElementById("cancelJoinQueueBtn")?.addEventListener("click", closeJoinQueueModal);
    document.getElementById("confirmJoinQueueBtn")?.addEventListener("click", confirmJoinQueue);
    document.getElementById("joinQueueBackdrop")?.addEventListener("click", (event) => {
        if (event.target.id === "joinQueueBackdrop") closeJoinQueueModal();
    });

    // Phase 6: Cancel Token (Leave Queue) modal events
    document.getElementById("closeCancelTokenModalBtn")?.addEventListener("click", closeCancelTokenModal);
    document.getElementById("keepTokenBtn")?.addEventListener("click", closeCancelTokenModal);
    document.getElementById("confirmCancelTokenBtn")?.addEventListener("click", confirmCancelToken);
    document.getElementById("cancelTokenBackdrop")?.addEventListener("click", (event) => {
        if (event.target.id === "cancelTokenBackdrop") closeCancelTokenModal();
    });

    // Phase 6: Dismiss queue notice
    document.getElementById("dismissQueueNoticeBtn")?.addEventListener("click", () => {
        setQueueNotice(null, "");
    });

    // Profile name edit controls
    document.getElementById("editProfileNameBtn")?.addEventListener("click", () => {
        if (isPreviewMode()) {
            setProfileNotice("info", "Profile editing is disabled in preview mode.");
            return;
        }
        setProfileNotice(null, "");
        const input = document.getElementById("editFullNameInput");
        if (input && window.currentUser?.full_name) {
            input.value = window.currentUser.full_name;
        }
        document.getElementById("editProfileNameForm")?.classList.remove("d-none");
        input?.focus();
    });
    document.getElementById("cancelEditProfileNameBtn")?.addEventListener("click", () => {
        document.getElementById("editProfileNameForm")?.classList.add("d-none");
    });
    document.getElementById("editProfileNameForm")?.addEventListener("submit", saveStudentProfileName);

    // Booking wizard controls
    document.getElementById("resetBookingBtn")?.addEventListener("click", resetBookingWizard);
    document.getElementById("changeServiceBtn")?.addEventListener("click", resetBookingWizard);
    document.getElementById("bookAnotherBtn")?.addEventListener("click", resetBookingWizard);

    document.getElementById("appointmentDateInput")?.addEventListener("change", (event) => {
        selectBookingDate(event.target.value);
    });

    document.getElementById("proceedToConfirmBtn")?.addEventListener("click", openConfirmationStep);
    document.getElementById("backToSlotsBtn")?.addEventListener("click", () => {
        setBookingFeedback(null);
        updateStepper(3);
        showBookingStage("step23");
    });
    document.getElementById("confirmBookingBtn")?.addEventListener("click", submitAppointmentBooking);

    // My Appointments status filter pills
    document.querySelectorAll("[data-appt-filter]").forEach((pill) => {
        pill.addEventListener("click", () => {
            currentAppointmentFilter = pill.dataset.apptFilter || "all";
            document.querySelectorAll("[data-appt-filter]").forEach((btn) => {
                btn.classList.toggle("active", btn === pill);
            });
            renderFilteredMyAppointments();
        });
    });

    // Cancellation confirmation modal
    document.getElementById("closeCancelModalBtn")?.addEventListener("click", closeCancelModal);
    document.getElementById("keepAppointmentBtn")?.addEventListener("click", closeCancelModal);
    document.getElementById("confirmCancelBtn")?.addEventListener("click", confirmAppointmentCancellation);
    document.getElementById("cancelConfirmBackdrop")?.addEventListener("click", (event) => {
        if (event.target.id === "cancelConfirmBackdrop") {
            closeCancelModal();
        }
    });

    // Event delegation for dynamically rendered service, date chip, slot, and cancel buttons
    document.addEventListener("click", (event) => {
        const bookBtn = event.target.closest(".cq-book-trigger");
        if (bookBtn) {
            const serviceId = bookBtn.dataset.serviceId;
            const serviceName = bookBtn.dataset.serviceName;

            // Check if this button lives inside the queue section's join grid
            const inQueueSection = bookBtn.closest("#joinQueueServicesGrid");
            if (inQueueSection) {
                // Phase 6: open Join Queue modal
                const service = servicesCatalog.find((s) => Number(s.id) === Number(serviceId))
                    || { id: Number(serviceId), name: serviceName, avg_service_time: 5 };
                openJoinQueueModal(service);
                return;
            }

            // Phase 5: Book appointment flow
            switchSection("book-appointment");
            selectServiceForBooking(serviceId);
            return;
        }

        const dateChip = event.target.closest(".cq-date-chip");
        if (dateChip) {
            selectBookingDate(dateChip.dataset.bookingDate);
            return;
        }

        const slotBtn = event.target.closest(".cq-slot-btn");
        if (slotBtn && !slotBtn.disabled) {
            selectTimeSlot(slotBtn.dataset.slotId);
            return;
        }

        const cancelBtn = event.target.closest(".cq-cancel-trigger");
        if (cancelBtn && !cancelBtn.disabled) {
            openCancelModal(cancelBtn.dataset.appointmentId);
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

// ==================== PHASE 6: QUEUE MANAGEMENT ====================

/**
 * Shows or clears the action notice inside the Queue Status section.
 */
function setQueueNotice(type, text) {
    const box = document.getElementById("queueActionNotice");
    const textEl = document.getElementById("queueActionNoticeText");
    const icon = document.getElementById("queueNoticeIcon");
    if (!box || !textEl) return;

    box.classList.remove("d-none", "cq-notice-success", "cq-notice-error");
    if (!text) {
        box.classList.add("d-none");
        return;
    }

    if (type === "success") {
        box.classList.add("cq-notice-success");
        if (icon) icon.className = "bi bi-check-circle";
    } else if (type === "error") {
        box.classList.add("cq-notice-error");
        if (icon) icon.className = "bi bi-exclamation-triangle";
    } else {
        if (icon) icon.className = "bi bi-info-circle";
    }
    textEl.textContent = text;
}

/**
 * Formats a token number into an alphanumeric display (e.g. service 1 → "A001").
 */
function formatTokenDisplay(serviceId, tokenNumber) {
    const letter = String.fromCharCode(64 + Number(serviceId));
    return `${letter}${String(tokenNumber).padStart(3, "0")}`;
}

/**
 * Opens the Join Queue confirmation modal for a chosen service.
 */
function openJoinQueueModal(service) {
    if (isPreviewMode()) {
        setQueueNotice("info", "Joining the queue is disabled in development preview mode. Log in as a student to get a real token.");
        return;
    }

    pendingJoinQueueService = service;
    const detailsEl = document.getElementById("joinQueueModalDetails");
    if (detailsEl) {
        detailsEl.innerHTML = `
            <span class="cq-detail-label">${escapeHtml(service.name)}</span>
            <span class="cq-detail-value">Today's queue · ~${escapeHtml(service.avg_service_time || 5)} min avg per student</span>
        `;
    }

    const confirmBtn = document.getElementById("confirmJoinQueueBtn");
    if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.innerHTML = `<i class="bi bi-ticket-perforated me-1"></i> Confirm & Get Token`;
    }

    document.getElementById("joinQueueBackdrop")?.classList.remove("d-none");
}

function closeJoinQueueModal() {
    pendingJoinQueueService = null;
    isJoiningQueue = false;
    document.getElementById("joinQueueBackdrop")?.classList.add("d-none");
}

/**
 * Submits the join-queue request to POST /api/queue/join.
 */
async function confirmJoinQueue() {
    if (isPreviewMode() || isJoiningQueue || !pendingJoinQueueService) return;

    const service = pendingJoinQueueService;
    const confirmBtn = document.getElementById("confirmJoinQueueBtn");
    isJoiningQueue = true;
    if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span> Joining...`;
    }

    try {
        const response = await fetch("/api/queue/join", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`
            },
            body: JSON.stringify({ serviceId: service.id })
        });

        const data = await response.json();
        if (!response.ok) {
            throw new Error(data.error || "Unable to join queue");
        }

        closeJoinQueueModal();
        const t = data.token;
        setQueueNotice(
            "success",
            `You joined the ${t.service_name} queue. Your token is ${t.token_display}. Please wait for your number to be called.`
        );

        // Refresh the full dashboard so stats and queue preview update
        await loadStudentDashboardData();
        // Also reload the join-queue service cards to reflect new state
        renderServiceCards("joinQueueServicesGrid", servicesCatalog, "Join Queue");
    } catch (error) {
        closeJoinQueueModal();
        setQueueNotice("error", error.message || "Failed to join queue. Please try again.");
    }
}

/**
 * Opens the Leave Queue confirmation modal.
 */
function openCancelTokenModal(tokenId, tokenDisplay, serviceName) {
    if (isPreviewMode()) return;

    pendingCancelToken = { id: tokenId, token_display: tokenDisplay, service_name: serviceName };
    const detailsEl = document.getElementById("cancelTokenModalDetails");
    if (detailsEl) {
        detailsEl.innerHTML = `
            <span class="cq-detail-label">${escapeHtml(serviceName)}</span>
            <span class="cq-detail-value">Token ${escapeHtml(tokenDisplay)}</span>
        `;
    }

    const confirmBtn = document.getElementById("confirmCancelTokenBtn");
    if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = "Leave Queue";
    }

    document.getElementById("cancelTokenBackdrop")?.classList.remove("d-none");
}

function closeCancelTokenModal() {
    pendingCancelToken = null;
    isCancellingToken = false;
    document.getElementById("cancelTokenBackdrop")?.classList.add("d-none");
}

/**
 * Submits the cancel-token request to DELETE /api/queue/:id.
 */
async function confirmCancelToken() {
    if (isPreviewMode() || isCancellingToken || !pendingCancelToken) return;

    const { id: tokenId, token_display: tokenDisplay, service_name: serviceName } = pendingCancelToken;
    const confirmBtn = document.getElementById("confirmCancelTokenBtn");
    isCancellingToken = true;
    if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.textContent = "Leaving...";
    }

    try {
        const response = await fetch(`/api/queue/${encodeURIComponent(tokenId)}`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${token}` }
        });

        const data = await response.json();
        if (!response.ok) {
            throw new Error(data.error || "Unable to cancel token");
        }

        closeCancelTokenModal();
        setQueueNotice("success", `You have left the ${serviceName} queue. Token ${tokenDisplay} has been cancelled.`);

        await loadStudentDashboardData();
        renderServiceCards("joinQueueServicesGrid", servicesCatalog, "Join Queue");
    } catch (error) {
        closeCancelTokenModal();
        setQueueNotice("error", error.message || "Failed to leave queue. Please try again.");
    }
}

/**
 * Loads the full queue status panel (detail view) for a specific service.
 * Used for per-service queue status display (future extensibility).
 */
async function loadQueueStatus(serviceId) {
    showLoading("queueDetailContainer", "Loading queue status...");

    try {
        const response = await fetch(`/api/queue/${encodeURIComponent(serviceId)}/status`, {
            headers: { Authorization: `Bearer ${token}` }
        });
        if (!response.ok) throw new Error("Failed to load queue status");
        const data = await response.json();

        if (!data.my_token) {
            showEmptyState(
                "queueDetailContainer",
                "bi-ticket-perforated",
                "No active queue token",
                "You are not currently in any queue. Join a service queue below to get a token."
            );
            return;
        }

        // Shape into the queuePreview format renderQueueSection expects
        const preview = {
            id:                       data.my_token.id,
            service_id:               data.service.id,
            service_name:             data.service.name,
            token_number:             data.my_token.token_number,
            token_display:            data.my_token.token_display,
            current_serving_token:    data.serving_token,
            position:                 data.my_token.position,
            estimated_wait_minutes:   data.my_token.estimated_wait_minutes,
            status:                   data.my_token.status,
            queue_date:               data.queue_date
        };

        renderQueueSection("queueDetailContainer", preview);
    } catch (error) {
        showEmptyState(
            "queueDetailContainer",
            "bi-exclamation-triangle",
            "Unable to load queue status",
            "Please check your connection and try again."
        );
    }
}

// ==================== END OF PHASE 6 ====================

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
                "Showing sample read-only UI data. Booking and cancellation actions are disabled in preview mode.";
            notice.classList.remove("d-none");
        }
    }

    const dateInput = document.getElementById("appointmentDateInput");
    if (dateInput) {
        dateInput.min = getTodayDateString();
    }

    renderStudentProfile(user);
    setupEventListeners();
    loadAllDashboardData();
    initStudentRealtime();
}

document.addEventListener("dashboardReady", (event) => {
    initStudentDashboard(event.detail);
});

// Fallback in case dashboardReady fired before this script loaded
if (window.currentUser) {
    initStudentDashboard(window.currentUser);
}
