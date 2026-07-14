/* ============================================================
   AUTHENTICATION INTEGRATION POINT
   ------------------------------------------------------------
   This is the ONLY place authentication should be wired in.

   A static HTML file cannot authenticate anyone. Passwords must be
   verified server-side, over HTTPS, by a real service — Supabase,
   Firebase Auth, Auth0, Clerk, or your own backend. Replace the body
   of this function with that call, keep the returned shape, and the
   rest of the UI will work unchanged.

   Deliberately NOT done anywhere in this file:
     · no hardcoded emails, passwords, tokens or API keys
     · no simulated "successful" login
     · no password written to localStorage, sessionStorage or cookies
     · no persistence of credentials beyond this function's lifetime

   Expected return: { ok: true } | { ok: false, message: '…' }
   
   ============================================================ */

/* ============================================================
   HEADER STATE
   ============================================================ */
const header = document.getElementById('site-header');
const onScroll = () => header.classList.toggle('is-stuck', window.scrollY > 8);
onScroll();
window.addEventListener('scroll', onScroll, { passive: true });

/* ============================================================
   MOBILE NAVIGATION
   ============================================================ */
const navToggle = document.getElementById('nav-toggle');
const mobileMenu = document.getElementById('mobile-menu');

navToggle.addEventListener('click', () => {
  const open = navToggle.getAttribute('aria-expanded') === 'true';
  navToggle.setAttribute('aria-expanded', String(!open));
  navToggle.setAttribute('aria-label', open ? 'Open menu' : 'Close menu');
  mobileMenu.classList.toggle('is-open', !open);
});

// Close the menu after any in-page link is followed.
mobileMenu.querySelectorAll('a[href^="#"]').forEach(link => {
  link.addEventListener('click', closeMobileMenu);
});
function closeMobileMenu() {
  navToggle.setAttribute('aria-expanded', 'false');
  navToggle.setAttribute('aria-label', 'Open menu');
  mobileMenu.classList.remove('is-open');
}

/* ============================================================
   LOGIN MODAL — open, close, focus trap, Escape
   ============================================================ */
const overlay   = document.getElementById('login-overlay');
const modal     = document.getElementById('login-modal');
const closeBtn  = document.getElementById('login-close');
const form      = document.getElementById('login-form');
const emailIn   = document.getElementById('login-email');
const passIn    = document.getElementById('login-password');
const emailErr  = document.getElementById('email-error');
const passErr   = document.getElementById('password-error');
const statusBox = document.getElementById('form-status');
const submitBtn = document.getElementById('login-submit');
const submitTxt = document.getElementById('login-submit-text');
const pwToggle  = document.getElementById('toggle-pw');

let lastTrigger = null;
let submitting  = false;

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

document.querySelectorAll('[data-login-trigger]').forEach(btn => {
  btn.addEventListener('click', () => {
    lastTrigger = btn;          // focus returns here on close
    closeMobileMenu();
    openLogin();
  });
});

function openLogin() {
  overlay.hidden = false;
  document.body.classList.add('is-locked');
  requestAnimationFrame(() => overlay.classList.add('is-open'));
  setTimeout(() => emailIn.focus(), 60);
  document.addEventListener('keydown', onModalKeydown);
}

function closeLogin() {
  overlay.classList.remove('is-open');
  document.body.classList.remove('is-locked');
  document.removeEventListener('keydown', onModalKeydown);
  setTimeout(() => {
    overlay.hidden = true;
    resetForm();
    if (lastTrigger) lastTrigger.focus();   // return focus to the trigger
  }, 200);
}

function onModalKeydown(e) {
  if (e.key === 'Escape') { closeLogin(); return; }
  if (e.key !== 'Tab') return;

  // Focus trap
  const items = [...modal.querySelectorAll(FOCUSABLE)].filter(el => el.offsetParent !== null);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];

  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

closeBtn.addEventListener('click', closeLogin);
overlay.addEventListener('mousedown', e => { if (e.target === overlay) closeLogin(); });

/* ============================================================
   PASSWORD VISIBILITY TOGGLE
   ============================================================ */
pwToggle.addEventListener('click', () => {
  const shown = passIn.type === 'text';
  passIn.type = shown ? 'password' : 'text';
  pwToggle.textContent = shown ? 'Show' : 'Hide';
  pwToggle.setAttribute('aria-label', shown ? 'Show password' : 'Hide password');
  pwToggle.setAttribute('aria-pressed', String(!shown));
});

/* ============================================================
   VALIDATION + SUBMISSION
   ============================================================ */
function setFieldError(input, errorEl, message) {
  const invalid = Boolean(message);
  input.setAttribute('aria-invalid', String(invalid));
  errorEl.textContent = message || '';
  errorEl.classList.toggle('is-shown', invalid);
  return !invalid;
}

function showStatus(message, type) {
  statusBox.textContent = message;
  statusBox.className = 'form-status is-shown ' + type;
}

function clearStatus() {
  statusBox.textContent = '';
  statusBox.className = 'form-status';
}

function resetForm() {
  form.reset();
  clearStatus();
  setFieldError(emailIn, emailErr, '');
  setFieldError(passIn, passErr, '');
  passIn.type = 'password';
  pwToggle.textContent = 'Show';
  pwToggle.setAttribute('aria-pressed', 'false');
  setLoading(false);
}

function setLoading(on) {
  submitting = on;
  submitBtn.dataset.loading = String(on);
  submitBtn.disabled = on;
  submitTxt.textContent = on ? 'Checking…' : 'Log in';
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

form.addEventListener('submit', async e => {
  e.preventDefault();
  if (submitting) return;             // prevents duplicate submission
  clearStatus();

  const email = emailIn.value.trim();
  const password = passIn.value;
  const remember = document.getElementById('remember').checked;

  const emailOk = setFieldError(emailIn, emailErr,
    !email ? 'Enter your email address.'
    : !EMAIL_RE.test(email) ? 'Enter a valid email address.'
    : '');

  const passOk = setFieldError(passIn, passErr,
    !password ? 'Enter your password.' : '');

  if (!emailOk) { emailIn.focus(); return; }
  if (!passOk)  { passIn.focus(); return; }

  setLoading(true);

try {

        const result =
            await login(
                email,
                password
            );

        if (result.success) {

            closeLogin();

            window.location.href = "app.html";

        }
        else {

            showStatus(
                result.message,
                "error"
            );

        }

    }
    catch (err) {

        console.error(err);

        showStatus(

            "Login could not be completed. Please try again shortly.",

            "error"

        );

    }
    finally {

        setLoading(false);

        passIn.value = "";

    }

});

/* ============================================================
   SCROLL REVEAL — additive only; content is visible without it
   ============================================================ */
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const revealables = document.querySelectorAll('.reveal');

if (reduceMotion || !('IntersectionObserver' in window)) {
  revealables.forEach(el => el.classList.add('is-visible'));
} else {
  const io = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        entry.target.classList.add('is-visible');
        io.unobserve(entry.target);
      }
    });
  }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
  revealables.forEach(el => io.observe(el));
}

/* ============================================================
   MISC
   ============================================================ */
document.getElementById('year').textContent = new Date().getFullYear();

// Development preview of the member layout — see the warning in CONFIG.
if (CONFIG.devPreviewMemberView === true) {
  document.getElementById('member-view').hidden = false;
}

document.body.classList.remove("no-js");

// Automatically open login modal if redirected from another page
const params = new URLSearchParams(window.location.search);

if (params.get("login") === "true") {

    openLogin();

}