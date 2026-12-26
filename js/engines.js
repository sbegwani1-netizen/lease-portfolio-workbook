document.body.classList.remove('no-js');


/* ------------------------------------------------------------
   SECURITY NOTE — READ BEFORE HOSTING
   ------------------------------------------------------------
   This page is NOT protected. It is a static file. Anyone who knows or
   guesses the URL can open it, whether or not they logged in, because
   there is no server checking anything.

   The login modal on index.html is an interface, not a gate.

   To make this a real member area, the page must be served only after a
   backend has verified a session — for example by placing it behind
   Supabase / Firebase / Auth0 route protection, or serving it from an
   authenticated endpoint. Until then, treat this URL as public.

   meta robots is set to noindex,nofollow so it stays out of search
   results. That is obscurity, not security. It is not a substitute.
   ------------------------------------------------------------ */

/* Lease engine launch */
const leaseLink = document.getElementById('lease-launch');
leaseLink.href = CONFIG.leaseEngineUrl;
if (CONFIG.openEngineInNewTab) {
  leaseLink.target = '_blank';
  leaseLink.rel = 'noopener';
}

const closeBtn = document.getElementById("login-close");

closeBtn.addEventListener("click", () => {

    const overlay = document.getElementById("login-overlay");

    overlay.classList.remove("is-open");

    setTimeout(() => {

        overlay.hidden = true;

    }, 200);

});

/* ============================================================
   SHOW / HIDE PASSWORD
   ============================================================ */

const passwordInput =
    document.getElementById("login-password");

const togglePassword =
    document.getElementById("toggle-pw");

togglePassword.addEventListener("click", () => {

    if (passwordInput.type === "password") {

        passwordInput.type = "text";

        togglePassword.textContent = "Hide";

    }
    else {

        passwordInput.type = "password";

        togglePassword.textContent = "Show";

    }

});

const overlay = document.getElementById("login-overlay");

overlay.addEventListener("click", (event) => {

    if (event.target === overlay) {

        overlay.classList.remove("is-open");

        setTimeout(() => {

            overlay.hidden = true;

        }, 200);

    }

});

/* ============================================================
   FORGOT PASSWORD
   ============================================================ */

const forgotPassword =
    document.getElementById("forgotPassword");

forgotPassword.addEventListener("click", async (event) => {

    event.preventDefault();

    const email =
        document.getElementById("login-email").value.trim();

    if (!email) {

        const status =
            document.getElementById("form-status");

        status.textContent =
            "Please enter your email address first.";

        status.className =
            "form-status is-shown error";

        document.getElementById("login-email").focus();

        return;

    }

    const result =
        await resetPassword(email);

    const status =
        document.getElementById("form-status");

    status.textContent =
        result.message;

    status.className =
        "form-status is-shown " +
        (result.success ? "success" : "error");

});

/* ============================================================
   LOGIN FORM
   ============================================================ */

const form = document.getElementById("login-form");

form.addEventListener("submit", async function (event) {

    event.preventDefault();

    const status =
    document.getElementById("form-status");

    status.textContent = "";

    status.className = "form-status";

    const email =
        document.getElementById("login-email").value.trim();

    const password =
        document.getElementById("login-password").value;

    const result =
        await login(
            email,
            password
        );

    if (result.success) {

    const engine = sessionStorage.getItem("selected-engine");

    if (engine === "fixed-assets") {
        sessionStorage.removeItem("selected-engine");
        window.location.href = "fixed-assest.html";
    } else {
        window.location.href = "app.html";
    }

    }

    else {

    const status =
        document.getElementById("form-status");

    status.textContent = result.message;

    status.className = "form-status is-shown error";

}

});

/* Log out — redirect only; see CONFIG note above */
const authButton =
    document.getElementById("authButton");

async function updateHeader() {

    const {

        data: { session }

    } = await window.supabaseClient.auth.getSession();

    if (!authButton) return;

    if (session) {

        authButton.textContent = "Log Out";

        authButton.onclick = async () => {

            await logout();

        };

    }
    else {

        authButton.textContent = "Log In";

        authButton.onclick = () => {

            const overlay =
                document.getElementById("login-overlay");

            overlay.hidden = false;

            overlay.classList.add("is-open");

        };

    }

}

updateHeader();

/* Dev notice */
if (CONFIG.showDevNotice === true) {
  document.getElementById('dev-notice').hidden = false;
}

/* Scroll reveal — additive only */
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const revealables = document.querySelectorAll('.reveal');
if (reduceMotion || !('IntersectionObserver' in window)) {
  revealables.forEach(el => el.classList.add('is-visible'));
} else {
  const io = new IntersectionObserver(entries => {
    entries.forEach(e => {
      if (e.isIntersecting) { e.target.classList.add('is-visible'); io.unobserve(e.target); }
    });
  }, { threshold: 0.1, rootMargin: '0px 0px -30px 0px' });
  revealables.forEach(el => io.observe(el));
}

document.getElementById('year').textContent = new Date().getFullYear();

const launchButton = document.getElementById("lease-launch");

launchButton.addEventListener("click", async (e) => {

    e.preventDefault();

    const {
        data: { session }
    } = await window.supabaseClient.auth.getSession();

    if (session) {

        window.location.href = "app.html";

    } else {

    const overlay = document.getElementById("login-overlay");

    overlay.hidden = false;

    overlay.classList.add("is-open");

}

});

const fixedAssetsButton = document.getElementById("fixed-assets-launch");

fixedAssetsButton.addEventListener("click", async (e) => {
    e.preventDefault();

    const { data: { session } } = await window.supabaseClient.auth.getSession();

    if (session) {
    window.location.href = "fixed-assest.html";
    } 
    
    else {
    sessionStorage.setItem("selected-engine", "fixed-assets");

    const overlay = document.getElementById("login-overlay");
    overlay.hidden = false;
    overlay.classList.add("is-open");
    
    }
});