const token = sessionStorage.getItem("token");

async function checkAuth() {
    const params = new URLSearchParams(window.location.search);
    const isStudentPreviewRequested =
        params.get("preview") === "true" &&
        document.body.dataset.role === "student";

    if (!token && isStudentPreviewRequested) {
        try {
            const previewResponse = await fetch("/api/dev/student-preview");
            if (previewResponse.ok) {
                const previewData = await previewResponse.json();
                window.previewDashboardData = previewData;
                window.currentUser = previewData.profile;

                document.dispatchEvent(
                    new CustomEvent("dashboardReady", { detail: previewData.profile })
                );
                return;
            }
        } catch (error) {
            // Fall through to standard authentication redirect
        }
    }

    if (!token) {
        const requiredRole = document.body.dataset.role;
        window.location.replace(
            requiredRole
                ? `/login.html?role=${encodeURIComponent(requiredRole)}`
                : "/login.html"
        );
        return;
    }

    try {
        const response = await fetch("/api/auth/me", {
            headers: {
                Authorization: `Bearer ${token}`
            }
        });

        if (!response.ok) {
            sessionStorage.clear();
            const requiredRole = document.body.dataset.role;
            window.location.replace(
                requiredRole
                    ? `/login.html?role=${encodeURIComponent(requiredRole)}`
                    : "/login.html"
            );
            return;
        }

        const user = await response.json();
        const requiredRole = document.body.dataset.role;

        if (user.role !== requiredRole) {
            window.location.replace(`/login.html?role=${encodeURIComponent(user.role)}`);
            return;
        }

        window.currentUser = user;

        const welcomeEl = document.getElementById("welcome");
        if (welcomeEl) {
            welcomeEl.textContent = `Welcome, ${user.full_name}`;
        }

        document.dispatchEvent(
            new CustomEvent("dashboardReady", { detail: user })
        );

    } catch (error) {
        window.location.replace("/login.html");
    }
}

async function logout() {
    if (window.RealTimeQueue) {
        window.RealTimeQueue.disconnect();
    }

    if (!token) {
        sessionStorage.clear();
        window.location.replace("/");
        return;
    }

    try {
        await fetch("/api/auth/logout", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${token}`
            }
        });
    } finally {
        sessionStorage.clear();
        window.location.replace("/");
    }
}

checkAuth();