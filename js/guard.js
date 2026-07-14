// ======================================================
// Route Guard
// ======================================================

const LOGIN_PAGE = "login.html";

document.addEventListener("DOMContentLoaded", async () => {

    const user = await requireLogin();

    if (user) {

        initializeUserBar(user);

    }

});


async function requireLogin() {

    try {

        const {

            data: { session }

        } = await window.supabaseClient.auth.getSession();

        if (!session) {

            window.location.replace(LOGIN_PAGE);

            return null;

        }

        return session.user;

    }
    catch (err) {

        console.error(err);

        window.location.replace(LOGIN_PAGE);

        return null;

    }

}


function initializeUserBar(user) {

    console.log("initializeUserBar()");
    console.log("User:", user);

    const email = document.getElementById("userEmail");
    const logoutButton = document.getElementById("logoutBtn");

    console.log("Email element:", email);

    if (email) {

        console.log("Setting email to:", user.email);

        email.textContent = user.email;

        console.log("Email after set:", email.textContent);

    }

    if (logoutButton) {

        logoutButton.addEventListener("click", logout);

    }

}

const LANDING_PAGE = "index.html";

async function logout() {

    const confirmed = confirm(
        "Are you sure you want to logout?"
    );

    if (!confirmed)
        return;

    await window.supabaseClient.auth.signOut();

    window.location.replace(LANDING_PAGE);

}

window.initializeUserBar = initializeUserBar;