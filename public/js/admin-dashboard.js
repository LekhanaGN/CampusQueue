let adminInitialized = false;
let services = [];
let studentOffset = 0;
let charts = {};
let realtimeRefreshTimer = null;

function escapeHtml(value) {
    if (value === null || value === undefined) return "";
    return String(value).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
}
function todayString() {
    return new Date().toISOString().slice(0, 10);
}
function daysAgoString(days) {
    return new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
}
function formatDate(value) {
    if (!value) return "—";
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric"});
}
function formatTime(value) {
    if (!value) return "—";
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? "—" : d.toLocaleTimeString("en-US",{hour:"numeric",minute:"2-digit"});
}
function initials(name) {
    if (!name) return "AD";
    const p=name.trim().split(/\s+/);
    return p.length===1?p[0].slice(0,2).toUpperCase():((p[0][0]+p[p.length-1][0]).toUpperCase());
}
function setError(message) {
    const box=document.getElementById("adminError");
    const text=document.getElementById("adminErrorText");
    if (!box||!text) return;
    box.classList.toggle("d-none",!message);
    if(message) text.textContent=message;
}
function showLoading(id,message) {
    const el=document.getElementById(id);
    if(el) el.innerHTML=`<div class="cq-loading-state"><div class="spinner-border spinner-border-sm"></div><span>${escapeHtml(message||"Loading...")}</span></div>`;
}
function showEmpty(id,title,text) {
    const el=document.getElementById(id);
    if(el) el.innerHTML=`<div class="cq-admin-empty"><i class="bi bi-inbox fs-3"></i><div class="fw-semibold mt-2">${escapeHtml(title)}</div><div class="small">${escapeHtml(text||"")}</div></div>`;
}
function switchSection(name) {
    document.querySelectorAll(".cq-nav-item[data-section]").forEach(b=>b.classList.toggle("active",b.dataset.section===name));
    document.querySelectorAll(".cq-section").forEach(s=>s.classList.add("d-none"));
    document.getElementById(`section-${name}`)?.classList.remove("d-none");
    document.getElementById("sidebar")?.classList.remove("open");
    document.getElementById("sidebarBackdrop")?.classList.remove("show");
}
async function api(path, options={}) {
    const response=await fetch(path,{...options,headers:{...(options.headers||{}),Authorization:`Bearer ${token}`,...(options.body?{"Content-Type":"application/json"}:{})}});
    const data=await response.json();
    if(!response.ok) throw new Error(data.error||"Request failed");
    return data;
}

async function loadOverview() {
    setError("");
    try {
        const [overview, serviceData, queueData, appointmentData, analyticsData]=await Promise.all([
            api(`/api/admin/overview?date=${todayString()}`),
            api("/api/admin/services"),
            api(`/api/admin/queues?date=${todayString()}&limit=8`),
            api(`/api/admin/appointments?date=${todayString()}&limit=8`),
            api(`/api/admin/analytics?from=${daysAgoString(6)}&to=${todayString()}`)
        ]);
        services=serviceData.services||[];
        renderStats(overview.stats||{});
        renderServiceOverview(services);
        renderRecentQueues(queueData.queues||[]);
        renderUpcomingAppointments(appointmentData.appointments||[]);
        populateServiceFilters();
        renderOverviewChart(analyticsData.analytics||{});
    } catch(error) { setError(error.message); }
}
function renderStats(stats) {
    const cards=[
        ["bi-mortarboard","Total Students",stats.total_students,"cq-pastel-peach"],
        ["bi-person-workspace","Total Staff",stats.total_staff,"cq-pastel-lavender"],
        ["bi-building","Active Services",stats.active_services,"cq-pastel-pink"],
        ["bi-calendar-event","Today's Appointments",stats.appointments_today,"cq-pastel-peach"],
        ["bi-ticket","Today's Queue Tokens",stats.queue_tokens_today,"cq-pastel-lavender"],
        ["bi-people","Waiting Students",stats.waiting_students,"cq-pastel-pink"],
        ["bi-check2-circle","Completed Services",stats.completed_services,"cq-pastel-peach"]
    ];
    document.getElementById("adminStatsGrid").innerHTML=cards.map(([icon,label,value,cls])=>`
        <div class="col-12 col-sm-6 col-xl-4"><div class="cq-stat-card ${cls}"><div class="cq-stat-top"><span class="cq-stat-label">${escapeHtml(label)}</span><span class="cq-stat-icon"><i class="bi ${icon}"></i></span></div><div class="cq-stat-value">${Number(value)||0}</div></div></div>`).join("");
}
function renderServiceOverview(items) {
    const el=document.getElementById("serviceOverviewContainer");
    if(!items.length){showEmpty("serviceOverviewContainer","No services","Add a campus service to begin.");return;}
    el.innerHTML=`<div class="row g-3">${items.slice(0,6).map(s=>`<div class="col-12 col-md-6 col-xl-4"><div class="cq-admin-search-card"><strong>${escapeHtml(s.name)}</strong><div class="small text-muted">${escapeHtml(s.description||"College service")}</div><div class="d-flex justify-content-between mt-2"><span>${s.assigned_staff_count||0} staff</span><span>${s.is_active?"Active":"Inactive"}</span></div></div></div>`).join("")}</div>`;
}
function renderRecentQueues(rows) {
    const el=document.getElementById("recentQueueContainer");
    if(!rows.length){showEmpty("recentQueueContainer","No queue activity","No queue activity was found for today.");return;}
    el.innerHTML=`<div class="cq-admin-table-wrap"><table class="table align-middle"><thead><tr><th>Token</th><th>Student</th><th>Service</th><th>Status</th></tr></thead><tbody>${rows.map(q=>`<tr><td>#${String(q.token_number).padStart(3,"0")}</td><td>${escapeHtml(q.student_name)}</td><td>${escapeHtml(q.service_name)}</td><td><span class="cq-status-pill cq-status-${escapeHtml(q.status)}">${escapeHtml(q.status)}</span></td></tr>`).join("")}</tbody></table></div>`;
}
function renderUpcomingAppointments(rows) {
    const el=document.getElementById("upcomingAppointmentsContainer");
    if(!rows.length){showEmpty("upcomingAppointmentsContainer","No appointments","No upcoming appointments were found.");return;}
    el.innerHTML=`<div class="cq-admin-table-wrap"><table class="table align-middle"><thead><tr><th>Student</th><th>Service</th><th>Time</th><th>Status</th></tr></thead><tbody>${rows.map(a=>`<tr><td>${escapeHtml(a.student_name)}</td><td>${escapeHtml(a.service_name)}</td><td>${escapeHtml(formatTime(a.appointment_start))}</td><td><span class="cq-status-pill cq-status-${escapeHtml(a.status)}">${escapeHtml(a.status)}</span></td></tr>`).join("")}</tbody></table></div>`;
}
function renderOverviewChart(analytics) {
    if(!window.Chart)return;
    if(charts.overview)charts.overview.destroy();
    const rows=analytics.weekly_queue||[];
    charts.overview=new Chart(document.getElementById("overviewWeeklyChart"),{
        type:"line",
        data:{labels:rows.map(row=>row.queue_date),datasets:[{label:"Queue activity",data:rows.map(row=>row.count),borderColor:"#382D2C",backgroundColor:"rgba(245,225,210,.8)",tension:.25,fill:true}]},
        options:{responsive:true,maintainAspectRatio:false}
    });
}
function populateServiceFilters() {
    const ids=["appointmentServiceFilter","queueServiceFilter","analyticsService"];
    ids.forEach(id=>{
        const el=document.getElementById(id);if(!el)return;
        const current=el.value;
        el.innerHTML=`<option value="">All services</option>`+services.map(s=>`<option value="${s.id}">${escapeHtml(s.name)}</option>`).join("");
        if([...el.options].some(o=>o.value===current))el.value=current;
    });
}

async function loadStudents() {
    showLoading("studentsContainer","Loading students...");
    try {
        const search=document.getElementById("studentSearch").value.trim();
        const data=await api(`/api/admin/students?search=${encodeURIComponent(search)}&limit=50&offset=${studentOffset}`);
        const rows=data.students||[];
        if(!rows.length){showEmpty("studentsContainer","No students found","No registered students match this view.");return;}
        document.getElementById("studentsContainer").innerHTML=`<div class="cq-admin-panel"><div class="cq-admin-table-wrap"><table class="table align-middle"><thead><tr><th>Name</th><th>Role</th><th>Created</th><th>ID</th><th>Action</th></tr></thead><tbody>${rows.map(p=>`<tr><td>${escapeHtml(p.full_name)}</td><td>${escapeHtml(p.role)}</td><td>${escapeHtml(formatDate(p.created_at))}</td><td class="cq-mono small">${escapeHtml(p.id)}</td><td><button type="button" class="btn cq-btn-outline btn-sm promote-student-btn" data-user-id="${escapeHtml(p.id)}" data-user-name="${escapeHtml(p.full_name)}">Promote to Staff</button></td></tr>`).join("")}</tbody></table></div></div>`;
    } catch(error){showEmpty("studentsContainer","Unable to load students",error.message);}
}
async function loadStaff() {
    showLoading("staffContainer","Loading staff...");
    try {
        const search=document.getElementById("staffSearch").value.trim();
        const data=await api(`/api/admin/staff?search=${encodeURIComponent(search)}`);
        const rows=data.staff||[];
        if(!rows.length){showEmpty("staffContainer","No staff found","No staff accounts match this view.");return;}
        document.getElementById("staffContainer").innerHTML=`<div class="row g-3">${rows.map(s=>`<div class="col-12 col-lg-6"><article class="cq-admin-panel"><h3 class="cq-section-title">${escapeHtml(s.full_name)}</h3><div class="small text-muted mb-3">${escapeHtml(s.id)}</div><div class="mb-3">${(s.services||[]).length? s.services.map(x=>`<span class="cq-status-pill me-1">${escapeHtml(x.name)}</span>`).join(""):"<span class='text-muted'>No assigned services</span>"}</div><div class="cq-service-actions"><button type="button" class="btn cq-btn-outline btn-sm assign-staff-btn" data-staff-id="${escapeHtml(s.id)}" data-staff-name="${escapeHtml(s.full_name)}">Assign Service</button><button type="button" class="btn cq-btn-danger-soft btn-sm demote-staff-btn" data-staff-id="${escapeHtml(s.id)}" data-staff-name="${escapeHtml(s.full_name)}">Make Student</button></div></article></div>`).join("")}</div>`;
    } catch(error){showEmpty("staffContainer","Unable to load staff",error.message);}
}
async function loadServices() {
    showLoading("servicesContainer","Loading services...");
    try {
        const data=await api("/api/admin/services");
        services=data.services||[];
        populateServiceFilters();
        if(!services.length){showEmpty("servicesContainer","No services","Create a campus service to begin.");return;}
        document.getElementById("servicesContainer").innerHTML=`<div class="row g-3">${services.map(s=>`<div class="col-12 col-md-6"><article class="cq-admin-service-card"><h3 class="cq-section-title">${escapeHtml(s.name)}</h3><p class="text-muted small">${escapeHtml(s.description||"College service")}</p><div class="d-flex justify-content-between mb-3"><span>${s.avg_service_time} min average</span><span>${s.is_active?"Active":"Inactive"}</span></div><div class="cq-service-actions"><button type="button" class="btn cq-btn-outline btn-sm edit-service-btn" data-service-id="${s.id}">Edit</button><button type="button" class="btn cq-btn-danger-soft btn-sm toggle-service-btn" data-service-id="${s.id}" data-active="${s.is_active}">${s.is_active?"Deactivate":"Activate"}</button></div></article></div>`).join("")}</div>`;
    } catch(error){showEmpty("servicesContainer","Unable to load services",error.message);}
}
async function loadAppointments() {
    showLoading("adminAppointmentsContainer","Loading appointments...");
    try {
        const params=new URLSearchParams();
        const service=document.getElementById("appointmentServiceFilter").value;
        const date=document.getElementById("appointmentDateFilter").value;
        const status=document.getElementById("appointmentStatusFilter").value;
        if(service)params.set("serviceId",service);if(date)params.set("date",date);if(status)params.set("status",status);
        const data=await api(`/api/admin/appointments${params.size?`?${params}`:""}`);
        const rows=data.appointments||[];
        if(!rows.length){showEmpty("adminAppointmentsContainer","No appointments found","No appointments match the selected filters.");return;}
        document.getElementById("adminAppointmentsContainer").innerHTML=`<div class="cq-admin-panel"><div class="cq-admin-table-wrap"><table class="table align-middle"><thead><tr><th>Student</th><th>Service</th><th>Date</th><th>Time</th><th>Status</th></tr></thead><tbody>${rows.map(a=>`<tr><td>${escapeHtml(a.student_name)}</td><td>${escapeHtml(a.service_name)}</td><td>${escapeHtml(formatDate(a.appointment_start))}</td><td>${escapeHtml(formatTime(a.appointment_start))} – ${escapeHtml(formatTime(a.appointment_end))}</td><td><span class="cq-status-pill cq-status-${escapeHtml(a.status)}">${escapeHtml(a.status)}</span></td></tr>`).join("")}</tbody></table></div></div>`;
    } catch(error){showEmpty("adminAppointmentsContainer","Unable to load appointments",error.message);}
}
async function loadQueues() {
    showLoading("adminQueuesContainer","Loading queues...");
    try {
        const params=new URLSearchParams();
        const service=document.getElementById("queueServiceFilter").value;
        const date=document.getElementById("queueDateFilter").value;
        const status=document.getElementById("queueStatusFilter").value;
        if(service)params.set("serviceId",service);if(date)params.set("date",date);if(status)params.set("status",status);
        const data=await api(`/api/admin/queues${params.size?`?${params}`:""}`);
        const rows=data.queues||[];
        if(!rows.length){showEmpty("adminQueuesContainer","No queue entries found","No queue entries match the selected filters.");return;}
        document.getElementById("adminQueuesContainer").innerHTML=`<div class="cq-admin-panel"><div class="cq-admin-table-wrap"><table class="table align-middle"><thead><tr><th>Token</th><th>Student</th><th>Service</th><th>Date</th><th>Status</th></tr></thead><tbody>${rows.map(q=>`<tr><td>#${String(q.token_number).padStart(3,"0")}</td><td>${escapeHtml(q.student_name)}</td><td>${escapeHtml(q.service_name)}</td><td>${escapeHtml(formatDate(q.queue_date))}</td><td><span class="cq-status-pill cq-status-${escapeHtml(q.status)}">${escapeHtml(q.status)}</span></td></tr>`).join("")}</tbody></table></div></div>`;
    } catch(error){showEmpty("adminQueuesContainer","Unable to load queues",error.message);}
}

function destroyCharts(){Object.values(charts).forEach(c=>c?.destroy());charts={};}
async function loadAnalytics() {
    if(!window.Chart)return;
    try {
        const params=new URLSearchParams();
        params.set("from",document.getElementById("analyticsFrom").value||todayString());
        params.set("to",document.getElementById("analyticsTo").value||todayString());
        const service=document.getElementById("analyticsService").value;if(service)params.set("serviceId",service);
        const data=await api(`/api/admin/analytics?${params}`);
        const a=data.analytics||{};
        document.getElementById("averageWaitValue").textContent=
            `${Number(a.average_wait_minutes)||0} min`;
        destroyCharts();
        charts.weekly=new Chart(document.getElementById("weeklyQueueChart"),{type:"line",data:{labels:(a.weekly_queue||[]).map(x=>x.queue_date),datasets:[{label:"Queue activity",data:(a.weekly_queue||[]).map(x=>x.count),borderColor:"#382D2C",backgroundColor:"rgba(245,225,210,.8)",tension:.25,fill:true}]},options:{responsive:true,maintainAspectRatio:false}});
        charts.appointments=new Chart(document.getElementById("appointmentStatusChart"),{type:"doughnut",data:{labels:(a.appointment_status||[]).map(x=>x.status),datasets:[{data:(a.appointment_status||[]).map(x=>x.count),backgroundColor:["#F5E1D2","#DDECE2","#F4DCE2"]}]},options:{responsive:true,maintainAspectRatio:false}});
        charts.queue=new Chart(document.getElementById("queueStatusChart"),{type:"bar",data:{labels:(a.queue_status||[]).map(x=>x.status),datasets:[{label:"Queue tokens",data:(a.queue_status||[]).map(x=>x.count),backgroundColor:"#EBDCEB"}]},options:{responsive:true,maintainAspectRatio:false}});
        charts.services=new Chart(document.getElementById("serviceUsageChart"),{type:"bar",data:{labels:(a.service_usage||[]).map(x=>x.service_name),datasets:[{label:"Usage",data:(a.service_usage||[]).map(x=>x.count),backgroundColor:"#F4DCE2"}]},options:{indexAxis:"y",responsive:true,maintainAspectRatio:false}});
    } catch(error){setError(error.message);}
}

function openModal(title,bodyHtml,confirmText,confirmCallback) {
    document.getElementById("adminModalTitle").textContent=title;
    document.getElementById("adminModalBody").innerHTML=bodyHtml;
    document.getElementById("adminModalConfirm").textContent=confirmText||"Confirm";
    document.getElementById("adminModalConfirm").onclick=confirmCallback;
    document.getElementById("adminModalBackdrop").classList.remove("d-none");
}
function closeModal(){document.getElementById("adminModalBackdrop").classList.add("d-none");}

function renderProfile(user) {
    const value=user.full_name||"Admin";const letters=initials(value);
    document.getElementById("sidebarAvatar").textContent=letters;
    document.getElementById("sidebarUserName").textContent=value;
    document.getElementById("mobileAvatar").textContent=letters;
    document.getElementById("welcomeAvatar").textContent=letters;
    document.getElementById("welcomeProfileName").textContent=value;
    document.getElementById("profileSectionAvatar").textContent=letters;
    document.getElementById("profileNameHeading").textContent=value;
    document.getElementById("profileFullName").textContent=value;
    document.getElementById("profileRole").textContent="Admin";
    document.getElementById("profileId").textContent=user.id||"—";
    document.getElementById("profileCreatedAt").textContent=user.created_at?formatDate(user.created_at):"—";
}
function realtimeStatus(status) {
    const el=document.getElementById("realtimeStatus"),text=document.getElementById("realtimeStatusText");
    el.className="cq-realtime-status cq-realtime-"+status;
    text.textContent=status==="live"?"Realtime live":status==="reconnecting"?"Realtime reconnecting":"Realtime offline";
}
function initRealtime() {
    if(!window.RealTimeQueue||!token)return;
    window.RealTimeQueue.connect({token,serviceIds:[],onStatusChange:realtimeStatus,onQueueUpdate:(payload)=>{
        if(realtimeRefreshTimer)clearTimeout(realtimeRefreshTimer);
        realtimeRefreshTimer=setTimeout(()=>{loadOverview();loadQueues();loadAnalytics();},300);
    }});
    if(window.RealTimeQueue){
        window.RealTimeQueue.setSubscriptions(
            services.map((service)=>Number(service.id)).filter((id)=>Number.isInteger(id)&&id>0)
        );
    }
}

document.addEventListener("dashboardReady",async(event)=>{
    if(adminInitialized)return;adminInitialized=true;
    renderProfile(event.detail);
    const now=new Date();
    document.getElementById("todayDate").textContent=`Admin Overview · ${now.toLocaleDateString("en-US",{weekday:"long",month:"long",day:"numeric"})}`;
    document.getElementById("adminGreetingHeading").textContent=`Good ${now.getHours()<12?"morning":now.getHours()<17?"afternoon":"evening"}, ${event.detail.full_name||"Admin"}`;
    document.getElementById("analyticsFrom").value=daysAgoString(6);document.getElementById("analyticsTo").value=todayString();document.getElementById("queueDateFilter").value=todayString();
    await loadOverview();await loadStudents();await loadStaff();await loadServices();await loadAppointments();await loadQueues();await loadAnalytics();initRealtime();

    document.querySelectorAll(".cq-nav-item[data-section]").forEach(b=>b.addEventListener("click",()=>switchSection(b.dataset.section)));
    document.getElementById("sidebarToggleBtn")?.addEventListener("click",()=>{document.getElementById("sidebar").classList.add("open");document.getElementById("sidebarBackdrop").classList.add("show");});
    document.getElementById("sidebarCloseBtn")?.addEventListener("click",()=>{document.getElementById("sidebar").classList.remove("open");document.getElementById("sidebarBackdrop").classList.remove("show");});
    document.getElementById("sidebarBackdrop")?.addEventListener("click",()=>{document.getElementById("sidebar").classList.remove("open");document.getElementById("sidebarBackdrop").classList.remove("show");});
    document.getElementById("adminRetryBtn")?.addEventListener("click",loadOverview);
    document.getElementById("refreshStudentsBtn")?.addEventListener("click",loadStudents);
    document.getElementById("refreshStaffBtn")?.addEventListener("click",loadStaff);
    document.getElementById("refreshAppointmentsBtn")?.addEventListener("click",loadAppointments);
    document.getElementById("refreshQueuesBtn")?.addEventListener("click",loadQueues);
    let studentTimer;
    document.getElementById("studentSearch")?.addEventListener("input",()=>{clearTimeout(studentTimer);studentTimer=setTimeout(()=>{studentOffset=0;loadStudents();},300);});
    document.getElementById("staffSearch")?.addEventListener("input",(e)=>{clearTimeout(window.staffSearchTimer);window.staffSearchTimer=setTimeout(loadStaff,300);});
    document.getElementById("appointmentServiceFilter")?.addEventListener("change",loadAppointments);
    document.getElementById("appointmentDateFilter")?.addEventListener("change",loadAppointments);
    document.getElementById("appointmentStatusFilter")?.addEventListener("change",loadAppointments);
    document.getElementById("queueServiceFilter")?.addEventListener("change",loadQueues);
    document.getElementById("queueDateFilter")?.addEventListener("change",loadQueues);
    document.getElementById("queueStatusFilter")?.addEventListener("change",loadQueues);
    ["analyticsFrom","analyticsTo","analyticsService"].forEach(id=>document.getElementById(id)?.addEventListener("change",loadAnalytics));
    document.getElementById("studentsPrevBtn")?.addEventListener("click",()=>{studentOffset=Math.max(0,studentOffset-50);loadStudents();});
    document.getElementById("studentsNextBtn")?.addEventListener("click",()=>{studentOffset+=50;loadStudents();});

    document.getElementById("addServiceBtn")?.addEventListener("click",()=>{
        openModal("Add service",`<div class="cq-admin-form-grid"><label>Name<input id="modalServiceName" class="form-control cq-form-control"></label><label>Description<textarea id="modalServiceDescription" class="form-control cq-form-control"></textarea></label><label>Average time (minutes)<input id="modalServiceTime" type="number" min="1" value="5" class="form-control cq-form-control"></label></div>`,"Create",async()=>{
            try{await api("/api/admin/services",{method:"POST",body:JSON.stringify({name:document.getElementById("modalServiceName").value,description:document.getElementById("modalServiceDescription").value,avgServiceTime:Number(document.getElementById("modalServiceTime").value)})});closeModal();await loadServices();await loadOverview();}catch(e){setError(e.message);}
        });
    });
    document.getElementById("servicesContainer")?.addEventListener("click",(event)=>{
        const edit=event.target.closest(".edit-service-btn"),toggle=event.target.closest(".toggle-service-btn");
        if(edit){const s=services.find(x=>String(x.id)===edit.dataset.serviceId);if(!s)return;openModal("Edit service",`<div class="cq-admin-form-grid"><label>Name<input id="editServiceName" class="form-control cq-form-control" value="${escapeHtml(s.name)}"></label><label>Description<textarea id="editServiceDescription" class="form-control cq-form-control">${escapeHtml(s.description||"")}</textarea></label><label>Average time (minutes)<input id="editServiceTime" type="number" min="1" value="${s.avg_service_time}" class="form-control cq-form-control"></label><label>Active<select id="editServiceActive" class="form-select cq-form-control"><option value="true" ${s.is_active?"selected":""}>Active</option><option value="false" ${!s.is_active?"selected":""}>Inactive</option></select></label></div>`,"Save",async()=>{try{await api(`/api/admin/services/${s.id}`,{method:"PATCH",body:JSON.stringify({name:document.getElementById("editServiceName").value,description:document.getElementById("editServiceDescription").value,avgServiceTime:Number(document.getElementById("editServiceTime").value),isActive:document.getElementById("editServiceActive").value==="true"})});closeModal();await loadServices();await loadOverview();}catch(e){setError(e.message);}});}
        if(toggle){const s=services.find(x=>String(x.id)===toggle.dataset.serviceId);if(!s)return;openModal(s.is_active?"Deactivate service":"Activate service",`<p>${s.is_active?"Deactivate":"Activate"} <strong>${escapeHtml(s.name)}</strong>?</p>`,"Confirm",async()=>{try{await api(`/api/admin/services/${s.id}`,{method:"PATCH",body:JSON.stringify({name:s.name,description:s.description||"",avgServiceTime:s.avg_service_time,isActive:!s.is_active})});closeModal();await loadServices();await loadOverview();}catch(e){setError(e.message);}});}
    });
    document.getElementById("staffContainer")?.addEventListener("click",(event)=>{
        const assign=event.target.closest(".assign-staff-btn"),demote=event.target.closest(".demote-staff-btn");
        if(assign){openModal("Assign service",`<label class="form-label">Service<select id="modalAssignmentService" class="form-select cq-form-control">${services.map(s=>`<option value="${s.id}">${escapeHtml(s.name)}</option>`).join("")}</select></label>`,"Assign",async()=>{try{await api("/api/admin/staff/assignments",{method:"POST",body:JSON.stringify({staffId:assign.dataset.staffId,serviceId:Number(document.getElementById("modalAssignmentService").value)})});closeModal();await loadStaff();}catch(e){setError(e.message);}});}
        if(demote){openModal("Change staff role",`<p>Change <strong>${escapeHtml(demote.dataset.staffName)}</strong> to student? Existing assignments will be removed.</p>`,"Confirm",async()=>{try{await api(`/api/admin/staff/${encodeURIComponent(demote.dataset.staffId)}/role`,{method:"PATCH",body:JSON.stringify({role:"student"})});closeModal();await loadStaff();await loadOverview();}catch(e){setError(e.message);}});}
    });
    document.getElementById("studentsContainer")?.addEventListener("click",(event)=>{
        const promote=event.target.closest(".promote-student-btn");
        if(!promote)return;
        openModal("Promote student to staff",`<p>Change <strong>${escapeHtml(promote.dataset.userName)}</strong> to staff? This is an administrator role change.</p>`,"Promote",async()=>{
            try{
                await api(`/api/admin/staff/${encodeURIComponent(promote.dataset.userId)}/role`,{method:"PATCH",body:JSON.stringify({role:"staff"})});
                closeModal();
                await loadStudents();
                await loadStaff();
                await loadOverview();
            }catch(error){setError(error.message);}
        });
    });
    document.getElementById("adminModalCancel")?.addEventListener("click",closeModal);
    document.getElementById("adminModalBackdrop")?.addEventListener("click",e=>{if(e.target.id==="adminModalBackdrop")closeModal();});
});
