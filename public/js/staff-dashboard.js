let staffDashboardInitialized = false;
let assignedServices = [];
let selectedQueueServiceId = null;
let pendingConfirmAction = null;
let isQueueActionRunning = false;
let staffRealtimeRefreshTimer = null;
let queueLoadRequestId = 0;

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

function initStaffRealtime() {
    if (!window.RealTimeQueue || !token) return;

    window.RealTimeQueue.connect({
        token,
        serviceIds: assignedServices.map((service) => Number(service.id)),
        onStatusChange: renderRealtimeStatus,
        onQueueUpdate: (payload) => {
            if (payload?.serviceId
                && selectedQueueServiceId
                && Number(payload.serviceId) !== Number(selectedQueueServiceId)) {
                return;
            }

            if (staffRealtimeRefreshTimer) {
                clearTimeout(staffRealtimeRefreshTimer);
            }
            staffRealtimeRefreshTimer = setTimeout(async () => {
                await loadQueueForSelectedService();
                await loadStaffDashboard();
            }, 250);
        }
    });
}

function escapeHtml(value) {
    if (value === null || value === undefined) return "";
    return String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function getInitials(fullName) {
    if (!fullName) return "ST";
    const parts = fullName.trim().split(/\s+/);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function getGreetingPrefix() {
    const hour = new Date().getHours();
    if (hour < 12) return "Good morning";
    if (hour < 17) return "Good afternoon";
    return "Good evening";
}

function getTodayDateString() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

function formatDate(dateString) {
    if (!dateString) return "Date unavailable";
    const normalized = /^\d{4}-\d{2}-\d{2}$/.test(dateString)
        ? `${dateString}T00:00:00`
        : dateString;
    const date = new Date(normalized);
    if (Number.isNaN(date.getTime())) return "Date unavailable";
    return date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric"
    });
}

function formatTime(dateString) {
    if (!dateString) return "—";
    const date = new Date(dateString);
    if (Number.isNaN(date.getTime())) return "—";
    return date.toLocaleTimeString("en-US", {
        hour: "numeric",
        minute: "2-digit"
    });
}

function formatTimeSlot(startTime, endTime) {
    return `${formatTime(startTime)} – ${formatTime(endTime)}`;
}

function formatTokenNumber(tokenNumber) {
    return `#${String(tokenNumber).padStart(3, "0")}`;
}

function setStaffError(message) {
    const banner = document.getElementById("staffError");
    const text = document.getElementById("staffErrorText");
    if (!banner || !text) return;

    if (message) {
        text.textContent = message;
        banner.classList.remove("d-none");
    } else {
        banner.classList.add("d-none");
    }
}

function setQueueNotice(type, text) {
    const box = document.getElementById("queueActionNotice");
    const icon = document.getElementById("queueNoticeIcon");
    const textEl = document.getElementById("queueActionNoticeText");
    if (!box || !icon || !textEl) return;

    box.classList.remove("d-none", "cq-notice-success", "cq-notice-error");
    if (type === "success") {
        box.classList.add("cq-notice-success");
        icon.className = "bi bi-check-circle";
    } else if (type === "error") {
        box.classList.add("cq-notice-error");
        icon.className = "bi bi-exclamation-triangle";
    } else {
        icon.className = "bi bi-info-circle";
    }
    textEl.textContent = text;
}

function showLoading(containerId, message) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = `
        <div class="cq-loading-state">
            <div class="spinner-border spinner-border-sm" role="status"></div>
            <span>${escapeHtml(message)}</span>
        </div>
    `;
}

function showEmptyState(containerId, icon, title, text) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = `
        <div class="cq-empty-state">
            <div class="cq-empty-icon"><i class="bi ${escapeHtml(icon)}"></i></div>
            <div class="cq-empty-title">${escapeHtml(title)}</div>
            <p class="cq-empty-text">${escapeHtml(text)}</p>
        </div>
    `;
}

function switchStaffSection(sectionName) {
    document.querySelectorAll(".cq-nav-item[data-section]").forEach((item) => {
        item.classList.toggle("active", item.dataset.section === sectionName);
    });

    document.querySelectorAll(".cq-section").forEach((section) => {
        section.classList.add("d-none");
    });

    const section = document.getElementById(`section-${sectionName}`);
    if (section) section.classList.remove("d-none");

    document.getElementById("sidebar")?.classList.remove("open");
    document.getElementById("sidebarBackdrop")?.classList.remove("show");
    window.scrollTo({ top: 0, behavior: "smooth" });
}

async function loadStaffDashboard() {
    setStaffError("");
    const date = getTodayDateString();

    try {
        const [dashboardResponse, servicesResponse] = await Promise.all([
            fetch(`/api/staff/dashboard?date=${encodeURIComponent(date)}`, {
                headers: { Authorization: `Bearer ${token}` }
            }),
            fetch(`/api/staff/services?date=${encodeURIComponent(date)}`, {
                headers: { Authorization: `Bearer ${token}` }
            })
        ]);

        if (dashboardResponse.status === 401 || dashboardResponse.status === 403
            || servicesResponse.status === 401 || servicesResponse.status === 403) {
            sessionStorage.clear();
            window.location.replace("/");
            return;
        }

        if (!dashboardResponse.ok || !servicesResponse.ok) {
            throw new Error("Unable to load staff dashboard");
        }

        const dashboardData = await dashboardResponse.json();
        const servicesData = await servicesResponse.json();
        assignedServices = servicesData.services || [];

        renderStats(dashboardData.stats || {});
        renderAssignedServices(assignedServices);
        populateServiceSelectors(assignedServices);
        if (window.RealTimeQueue) {
            window.RealTimeQueue.setSubscriptions(
                assignedServices.map((service) => Number(service.id))
            );
        }

        if (!selectedQueueServiceId && assignedServices.length > 0) {
            selectedQueueServiceId = assignedServices[0].id;
        }

        if (selectedQueueServiceId) {
            await loadQueueForSelectedService();
        } else {
            showEmptyState(
                "servingTokenContainer",
                "bi-person-workspace",
                "No assigned services",
                "Ask an administrator to assign a service to your staff account."
            );
            showEmptyState(
                "waitingQueueContainer",
                "bi-ticket-perforated",
                "Queue unavailable",
                "No assigned service is available."
            );
        }

        await loadAppointments();
    } catch (error) {
        setStaffError(error.message || "Unable to load staff data.");
    }
}

function renderStats(stats) {
    document.getElementById("statAssignedServices").textContent =
        stats.assigned_services ?? 0;
    document.getElementById("statAppointments").textContent =
        stats.appointments_today ?? 0;
    document.getElementById("statWaiting").textContent =
        stats.waiting_students ?? 0;
    document.getElementById("statServing").textContent =
        stats.serving_students ?? 0;
    document.getElementById("statCompleted").textContent =
        stats.completed_tokens_today ?? 0;
}

function renderAssignedServices(services) {
    const container = document.getElementById("assignedServicesContainer");
    if (!container) return;

    if (!services || services.length === 0) {
        container.innerHTML = "";
        showEmptyState(
            "assignedServicesContainer",
            "bi-building",
            "No assigned services",
            "There are no campus services assigned to this staff account."
        );
        return;
    }

    container.innerHTML = services.map((service) => `
        <div class="col-12 col-md-6">
            <article class="cq-service-card">
                <div class="d-flex align-items-center gap-3 mb-3">
                    <span class="cq-service-card-icon">
                        <i class="bi bi-building"></i>
                    </span>
                    <div>
                        <h3 class="cq-section-title mb-1">${escapeHtml(service.name)}</h3>
                        <p class="text-muted small mb-0">
                            ${escapeHtml(service.description || "College service")}
                        </p>
                    </div>
                </div>
                <div class="cq-service-meta">
                    <div class="cq-service-metric">
                        <strong>${Number(service.waiting_count) || 0}</strong>
                        <span>Waiting</span>
                    </div>
                    <div class="cq-service-metric">
                        <strong>${service.serving_token != null
                            ? escapeHtml(formatTokenNumber(service.serving_token))
                            : "—"}</strong>
                        <span>Serving</span>
                    </div>
                    <div class="cq-service-metric">
                        <strong>${Number(service.appointment_count) || 0}</strong>
                        <span>Appointments</span>
                    </div>
                </div>
                <button type="button"
                        class="btn cq-btn-primary w-100 manage-service-btn"
                        data-service-id="${escapeHtml(service.id)}">
                    Manage Queue
                </button>
            </article>
        </div>
    `).join("");
}

function populateServiceSelectors(services) {
    const queueSelect = document.getElementById("queueServiceSelect");
    const appointmentSelect = document.getElementById("appointmentServiceFilter");

    if (queueSelect) {
        if (!services.length) {
            queueSelect.innerHTML = `<option value="">No assigned services</option>`;
            queueSelect.disabled = true;
        } else {
            queueSelect.disabled = false;
            queueSelect.innerHTML = services.map((service) =>
                `<option value="${escapeHtml(service.id)}">${escapeHtml(service.name)}</option>`
            ).join("");
            if (selectedQueueServiceId) queueSelect.value = String(selectedQueueServiceId);
        }
    }

    if (appointmentSelect) {
        const currentValue = appointmentSelect.value;
        appointmentSelect.innerHTML =
            `<option value="">All assigned services</option>` +
            services.map((service) =>
                `<option value="${escapeHtml(service.id)}">${escapeHtml(service.name)}</option>`
            ).join("");
        if (services.some((service) => String(service.id) === currentValue)) {
            appointmentSelect.value = currentValue;
        }
    }
}

async function loadQueueForSelectedService() {
    if (!selectedQueueServiceId) return;
    const date = getTodayDateString();
    const serviceId = selectedQueueServiceId;
    const requestId = ++queueLoadRequestId;

    showLoading("servingTokenContainer", "Loading serving token...");
    showLoading("waitingQueueContainer", "Loading waiting queue...");

    try {
        const response = await fetch(
            `/api/staff/queue/${encodeURIComponent(serviceId)}?date=${encodeURIComponent(date)}`,
            { headers: { Authorization: `Bearer ${token}` } }
        );
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load queue");
        if (requestId !== queueLoadRequestId || selectedQueueServiceId !== serviceId) return;
        renderQueue(data);
    } catch (error) {
        showEmptyState(
            "servingTokenContainer",
            "bi-exclamation-triangle",
            "Unable to load queue",
            error.message || "Please try again."
        );
        showEmptyState(
            "waitingQueueContainer",
            "bi-exclamation-triangle",
            "Queue unavailable",
            "Please refresh and try again."
        );
    }
}

function renderQueue(queue) {
    const servingContainer = document.getElementById("servingTokenContainer");
    const waitingContainer = document.getElementById("waitingQueueContainer");
    if (!servingContainer || !waitingContainer) return;

    if (queue.serving) {
        const serving = queue.serving;
        servingContainer.innerHTML = `
            <div class="cq-serving-card">
                <div class="d-flex flex-wrap justify-content-between align-items-center gap-3">
                    <div>
                        <p class="cq-eyebrow mb-2">Currently Serving</p>
                        <div class="cq-serving-token">${escapeHtml(formatTokenNumber(serving.token_number))}</div>
                        <h3 class="cq-section-title mt-3 mb-1">
                            ${escapeHtml(serving.student_name)}
                        </h3>
                        <p class="text-muted mb-0">
                            Started ${escapeHtml(formatTime(serving.started_at))}
                            · ${escapeHtml(queue.service.name)}
                        </p>
                    </div>
                    <div class="cq-serving-actions">
                        <button type="button"
                                class="btn cq-btn-primary complete-token-btn"
                                data-token-id="${escapeHtml(serving.id)}"
                                data-token-number="${escapeHtml(formatTokenNumber(serving.token_number))}">
                            <i class="bi bi-check2-circle me-1"></i> Complete
                        </button>
                        <button type="button"
                                class="btn cq-btn-danger-soft skip-token-btn"
                                data-token-id="${escapeHtml(serving.id)}"
                                data-token-number="${escapeHtml(formatTokenNumber(serving.token_number))}">
                            <i class="bi bi-forward me-1"></i> Skip
                        </button>
                    </div>
                </div>
            </div>
        `;
    } else {
        servingContainer.innerHTML = `
            <div class="cq-serving-card empty">
                <div class="d-flex flex-wrap justify-content-between align-items-center gap-3">
                    <div>
                        <p class="cq-eyebrow mb-2">Currently Serving</p>
                        <h3 class="cq-section-title mb-1">No one is being served</h3>
                        <p class="text-muted mb-0">
                            ${Number(queue.waiting_count) || 0} student(s) are waiting.
                        </p>
                    </div>
                    <button type="button"
                            id="callNextBtn"
                            class="btn cq-btn-primary"
                            ${Number(queue.waiting_count) === 0 ? "disabled" : ""}>
                        <i class="bi bi-arrow-right-circle me-1"></i> Call Next
                    </button>
                </div>
            </div>
        `;
    }

    const waiting = queue.waiting || [];
    if (waiting.length === 0) {
        waitingContainer.innerHTML = `
            <div class="cq-queue-panel">
                <div class="cq-empty-state">
                    <div class="cq-empty-icon"><i class="bi bi-ticket-perforated"></i></div>
                    <div class="cq-empty-title">Waiting queue is empty</div>
                    <p class="cq-empty-text">No students are waiting for this service today.</p>
                </div>
            </div>
        `;
        return;
    }

    waitingContainer.innerHTML = `
        <div class="cq-queue-panel">
            <div class="d-flex justify-content-between align-items-center mb-3">
                <h3 class="cq-section-title mb-0">Waiting Queue</h3>
                <span class="cq-pill-tag">${waiting.length} Waiting</span>
            </div>
            <div class="cq-table-wrap">
                <table class="table align-middle">
                    <thead>
                        <tr>
                            <th>Token</th>
                            <th>Student</th>
                            <th>Joining time</th>
                            <th>Position</th>
                            <th>Status</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${waiting.map((token) => `
                            <tr>
                                <td><strong>${escapeHtml(formatTokenNumber(token.token_number))}</strong></td>
                                <td>${escapeHtml(token.student_name)}</td>
                                <td>${escapeHtml(formatTime(token.joining_time))}</td>
                                <td>${escapeHtml(token.queue_position)}</td>
                                <td><span class="cq-status-pill cq-status-waiting">Waiting</span></td>
                            </tr>
                        `).join("")}
                    </tbody>
                </table>
            </div>
        </div>
    `;
}

async function callNext() {
    if (isQueueActionRunning || !selectedQueueServiceId) return;
    isQueueActionRunning = true;
    const button = document.getElementById("callNextBtn");
    if (button) {
        button.disabled = true;
        button.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span> Calling...`;
    }

    try {
        const response = await fetch(
            `/api/staff/queue/${encodeURIComponent(selectedQueueServiceId)}/call-next`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${token}`
                },
                body: JSON.stringify({ date: getTodayDateString() })
            }
        );
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to call next token");
        setQueueNotice("success", `${formatTokenNumber(data.token.token_number)} is now being served.`);
        await refreshStaffData();
    } catch (error) {
        setQueueNotice("error", error.message || "Unable to call next token.");
        if (button) {
            button.disabled = false;
            button.textContent = "Call Next";
        }
    } finally {
        isQueueActionRunning = false;
    }
}

function openStaffConfirmation(title, text, action) {
    pendingConfirmAction = action;
    document.getElementById("staffConfirmTitle").textContent = title;
    document.getElementById("staffConfirmText").textContent = text;
    document.getElementById("staffConfirmBackdrop").classList.remove("d-none");
    document.getElementById("staffConfirmBtn").disabled = false;
    document.getElementById("staffConfirmBtn").textContent = "Confirm";
}

function closeStaffConfirmation() {
    pendingConfirmAction = null;
    document.getElementById("staffConfirmBackdrop").classList.add("d-none");
}

async function confirmStaffAction() {
    if (!pendingConfirmAction || isQueueActionRunning) return;
    isQueueActionRunning = true;
    const confirmBtn = document.getElementById("staffConfirmBtn");
    confirmBtn.disabled = true;
    confirmBtn.textContent = "Working...";

    const action = pendingConfirmAction;
    try {
        const response = await fetch(action.url, {
            method: action.method,
            headers: { Authorization: `Bearer ${token}` }
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Queue operation failed");
        closeStaffConfirmation();
        setQueueNotice("success", data.message);
        await refreshStaffData();
    } catch (error) {
        closeStaffConfirmation();
        setQueueNotice("error", error.message || "Queue operation failed.");
    } finally {
        isQueueActionRunning = false;
    }
}

async function refreshStaffData() {
    await loadStaffDashboard();
}

async function loadAppointments() {
    const container = document.getElementById("staffAppointmentsContainer");
    if (!container) return;

    showLoading("staffAppointmentsContainer", "Loading appointments...");

    const serviceId = document.getElementById("appointmentServiceFilter")?.value || "";
    const date = document.getElementById("appointmentDateFilter")?.value || "";
    const status = document.getElementById("appointmentStatusFilter")?.value || "";

    const params = new URLSearchParams();
    if (serviceId) params.set("serviceId", serviceId);
    if (date) params.set("date", date);
    if (status) params.set("status", status);

    try {
        const response = await fetch(`/api/staff/appointments${params.size ? `?${params}` : ""}`, {
            headers: { Authorization: `Bearer ${token}` }
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load appointments");
        renderAppointments(data.appointments || []);
    } catch (error) {
        showEmptyState(
            "staffAppointmentsContainer",
            "bi-exclamation-triangle",
            "Unable to load appointments",
            error.message || "Please try again."
        );
    }
}

function renderAppointments(appointments) {
    const container = document.getElementById("staffAppointmentsContainer");
    if (!container) return;

    if (appointments.length === 0) {
        container.innerHTML = "";
        showEmptyState(
            "staffAppointmentsContainer",
            "bi-calendar2-x",
            "No appointments found",
            "No appointments match the selected filters."
        );
        return;
    }

    container.innerHTML = `
        <div class="cq-queue-panel">
            <div class="cq-table-wrap">
                <table class="table align-middle">
                    <thead>
                        <tr>
                            <th>Student</th>
                            <th>Service</th>
                            <th>Appointment date</th>
                            <th>Time slot</th>
                            <th>Status</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${appointments.map((appointment) => `
                            <tr>
                                <td>${escapeHtml(appointment.student_name)}</td>
                                <td>${escapeHtml(appointment.service_name)}</td>
                                <td>${escapeHtml(formatDate(
                                    /^\d{4}-\d{2}-\d{2}/.test(String(appointment.appointment_start))
                                        ? String(appointment.appointment_start).slice(0, 10)
                                        : appointment.appointment_start
                                ))}</td>
                                <td>${escapeHtml(formatTimeSlot(
                                    appointment.appointment_start,
                                    appointment.appointment_end
                                ))}</td>
                                <td>
                                    <span class="cq-status-pill cq-status-${escapeHtml(appointment.status)}">
                                        ${escapeHtml(appointment.status)}
                                    </span>
                                </td>
                            </tr>
                        `).join("")}
                    </tbody>
                </table>
            </div>
        </div>
    `;
}

function renderProfile(user) {
    if (!user) return;
    const initials = getInitials(user.full_name);
    const createdAt = user.created_at
        ? new Date(user.created_at).toLocaleDateString("en-US", {
            month: "long",
            day: "numeric",
            year: "numeric"
        })
        : "—";

    document.getElementById("sidebarAvatar").textContent = initials;
    document.getElementById("sidebarUserName").textContent = user.full_name || "Staff";
    document.getElementById("mobileAvatar").textContent = initials;
    document.getElementById("welcomeAvatar").textContent = initials;
    document.getElementById("welcomeProfileName").textContent = user.full_name || "Staff";
    document.getElementById("staffGreetingHeading").textContent =
        `${getGreetingPrefix()}, ${user.full_name || "Staff"}`;
    document.getElementById("todayDate").textContent =
        `Staff Overview · ${new Date().toLocaleDateString("en-US", {
            weekday: "long",
            month: "long",
            day: "numeric"
        })}`;

    document.getElementById("profileSectionAvatar").textContent = initials;
    document.getElementById("profileNameHeading").textContent = user.full_name || "Staff";
    document.getElementById("profileFullName").textContent = user.full_name || "—";
    document.getElementById("profileRole").textContent =
        user.role ? user.role.charAt(0).toUpperCase() + user.role.slice(1) : "Staff";
    document.getElementById("profileId").textContent = user.id || "—";
    document.getElementById("profileCreatedAt").textContent = createdAt;
}

document.addEventListener("dashboardReady", async (event) => {
    if (staffDashboardInitialized) return;
    staffDashboardInitialized = true;

    renderProfile(event.detail);
    await loadStaffDashboard();
    initStaffRealtime();

    document.querySelectorAll(".cq-nav-item[data-section]").forEach((item) => {
        item.addEventListener("click", () => switchStaffSection(item.dataset.section));
    });

    document.getElementById("sidebarToggleBtn")?.addEventListener("click", () => {
        document.getElementById("sidebar")?.classList.add("open");
        document.getElementById("sidebarBackdrop")?.classList.add("show");
    });
    document.getElementById("sidebarCloseBtn")?.addEventListener("click", () => {
        document.getElementById("sidebar")?.classList.remove("open");
        document.getElementById("sidebarBackdrop")?.classList.remove("show");
    });
    document.getElementById("sidebarBackdrop")?.addEventListener("click", () => {
        document.getElementById("sidebar")?.classList.remove("open");
        document.getElementById("sidebarBackdrop")?.classList.remove("show");
    });

    document.getElementById("staffRetryBtn")?.addEventListener("click", loadStaffDashboard);
    document.getElementById("overviewRefreshBtn")?.addEventListener("click", loadStaffDashboard);
    document.getElementById("refreshServicesBtn")?.addEventListener("click", loadStaffDashboard);
    document.getElementById("refreshQueueBtn")?.addEventListener("click", loadQueueForSelectedService);
    document.getElementById("refreshAppointmentsBtn")?.addEventListener("click", loadAppointments);
    document.getElementById("dismissQueueNoticeBtn")?.addEventListener("click", () => {
        document.getElementById("queueActionNotice")?.classList.add("d-none");
    });

    document.getElementById("queueServiceSelect")?.addEventListener("change", (event) => {
        selectedQueueServiceId = parsePositiveIntForStaff(event.target.value);
        loadQueueForSelectedService();
    });

    document.getElementById("assignedServicesContainer")?.addEventListener("click", (event) => {
        const button = event.target.closest(".manage-service-btn");
        if (!button) return;
        selectedQueueServiceId = parsePositiveIntForStaff(button.dataset.serviceId);
        document.getElementById("queueServiceSelect").value = String(selectedQueueServiceId);
        switchStaffSection("queue-management");
        loadQueueForSelectedService();
    });

    document.getElementById("servingTokenContainer")?.addEventListener("click", (event) => {
        if (event.target.closest("#callNextBtn")) {
            callNext();
            return;
        }

        const completeButton = event.target.closest(".complete-token-btn");
        if (completeButton) {
            openStaffConfirmation(
                "Complete this token?",
                `Mark ${completeButton.dataset.tokenNumber} as completed?`,
                {
                    url: `/api/staff/queue/${encodeURIComponent(completeButton.dataset.tokenId)}/complete`,
                    method: "PATCH"
                }
            );
            return;
        }

        const skipButton = event.target.closest(".skip-token-btn");
        if (skipButton) {
            openStaffConfirmation(
                "Skip this token?",
                `Mark ${skipButton.dataset.tokenNumber} as skipped?`,
                {
                    url: `/api/staff/queue/${encodeURIComponent(skipButton.dataset.tokenId)}/skip`,
                    method: "PATCH"
                }
            );
        }
    });

    document.getElementById("staffConfirmCancelBtn")?.addEventListener("click", closeStaffConfirmation);
    document.getElementById("staffConfirmBtn")?.addEventListener("click", confirmStaffAction);
    document.getElementById("staffConfirmBackdrop")?.addEventListener("click", (event) => {
        if (event.target.id === "staffConfirmBackdrop") closeStaffConfirmation();
    });

    document.getElementById("appointmentServiceFilter")?.addEventListener("change", loadAppointments);
    document.getElementById("appointmentDateFilter")?.addEventListener("change", loadAppointments);
    document.getElementById("appointmentStatusFilter")?.addEventListener("change", loadAppointments);
});

function parsePositiveIntForStaff(value) {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}
