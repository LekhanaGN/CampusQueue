const loginForm = document.getElementById("loginForm");
const registerForm = document.getElementById("registerForm");
const message = document.getElementById("message");
const params = new URLSearchParams(window.location.search);
const selectedRole = ["student", "staff", "admin"].includes(params.get("role"))
    ? params.get("role")
    : null;

const loginHeadings = {
    student: ["Student Portal", "Welcome back, student."],
    staff: ["Staff Portal", "Manage your campus services."],
    admin: ["Admin Portal", "Campus administration."]
};

if (selectedRole) {
    const heading = document.getElementById("loginHeading");
    const description = document.getElementById("loginDescription");
    if (heading) heading.textContent = loginHeadings[selectedRole][0];
    if (description) description.textContent = loginHeadings[selectedRole][1];
}

if (selectedRole === "student") {
    document.getElementById("studentRegistration")?.classList.remove("d-none");
}

// Registration
if (registerForm) {
    registerForm.addEventListener("submit", async (e) => {
        e.preventDefault();

        try {
            const response = await fetch("/api/auth/register", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    full_name: document.getElementById("full_name").value,
                    email: document.getElementById("email").value,
                    password: document.getElementById("password").value
                })
            });

            let data = {};
            try {
                data = await response.json();
            } catch (parseError) {
                data = {};
            }

            if (!response.ok) {
                message.textContent = data.error || "Registration failed";
                message.className = "text-danger mt-3";
                return;
            }

            message.textContent = data.message;
            message.className = "text-success mt-3";

            setTimeout(() => {
                window.location.href = "/login.html?role=student";
            }, 2000);

        } catch (error) {
            message.textContent = "Unable to connect to server";
            message.className = "text-danger mt-3";
        }
    });
}

// Login
if (loginForm) {
    loginForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        message.textContent = "";

        const email = document.getElementById("email").value.trim();
        const password = document.getElementById("password").value;

        if (!email || !password) {
            message.textContent = "Email and password are required";
            message.className = "text-danger mt-3";
            return;
        }

        try {
            const response = await fetch("/api/auth/login", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({ email, password })
            });

            let data = {};
            try {
                data = await response.json();
            } catch (parseError) {
                data = {};
            }

            if (!response.ok) {
                message.textContent = data.error || "Unable to sign in";
                message.className = "text-danger mt-3";
                return;
            }

            sessionStorage.setItem("token", data.token);
            sessionStorage.setItem("userRole", data.user.role);

            if (selectedRole && selectedRole !== data.user.role) {
                sessionStorage.removeItem("token");
                sessionStorage.removeItem("userRole");
                const correctName = data.user.role.charAt(0).toUpperCase() + data.user.role.slice(1);
                message.textContent =
                    `This account belongs to the ${correctName} portal, not the ${selectedRole} portal.`;
                message.className = "text-danger mt-3";
                message.innerHTML += `<br><a href="/login.html?role=${encodeURIComponent(data.user.role)}">Open ${correctName} Login</a>`;
                return;
            }

            window.location.href = `/${data.user.role}.html`;

        } catch (error) {
            message.textContent = "Unable to connect to server";
            message.className = "text-danger mt-3";
        }
    });
}