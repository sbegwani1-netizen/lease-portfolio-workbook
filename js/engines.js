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

/* Log out — redirect only; see CONFIG note above */
document.getElementById('logout').addEventListener('click', () => {
  window.location.href = CONFIG.logoutRedirect;
});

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

        window.location.href = "index.html?login=true";

    }

});