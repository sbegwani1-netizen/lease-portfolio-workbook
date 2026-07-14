
/* ============================================================
   CONFIGURATION
   ============================================================ */
const CONFIG = {
  /* Where the request is sent. Until this is a real URL, the form will NOT
     pretend to have submitted anything — it falls back to email instead.

     Easiest working options:
       · Google Apps Script web app writing to a Google Sheet (free)
       · Formspree / Basin / Formsubmit endpoint
       · Your own backend

     It must accept a POST with a JSON body and return a 2xx response. */
  submitEndpoint: 'YOUR_FORM_ENDPOINT',

  /* Fallback used if submitEndpoint is not configured, or if the network
     request fails. The visitor is offered a pre-filled email instead — so the
     form is useful from day one and never silently loses a request. */
  fallbackEmail: 'shreyans@begwanico.com',

  communityLink: 'https://chat.whatsapp.com/EPJLmjKAnJSDp0kwF1mEdE?mode=wwc'
};

document.getElementById('community-btn').href = CONFIG.communityLink;
document.getElementById('year').textContent = new Date().getFullYear();

/* ============================================================
   ELEMENTS
   ============================================================ */
const form       = document.getElementById('access-form');
const formCard   = document.getElementById('form-card');
const confirmEl  = document.getElementById('confirmation');
const statusBox  = document.getElementById('form-status');
const submitBtn  = document.getElementById('submit-btn');
const submitTxt  = document.getElementById('submit-text');
let submitting   = false;

/* Fields that are validated, in tab order. */
const RULES = [
  { id:'name',         msg:'Enter your full name.' },
  { id:'email',        msg:'Enter your work email address.',
                       test:v => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v),
                       bad:'Enter a valid email address.' },
  { id:'phone',        msg:'Enter your WhatsApp number.',
                       test:v => v.replace(/[^\d]/g,'').length >= 8,
                       bad:'Enter a valid number, including the country code.' },
  { id:'role',         msg:'Select your role.' },
  { id:'organisation', msg:'Enter your organisation.' },
  { id:'framework',    msg:'Select the framework you report under.' },
  { id:'linkedin',     msg:'', optional:true,
                       test:v => v === '' || /^https?:\/\/.+\..+/.test(v),
                       bad:'Enter a full URL, starting with https://' },
  { id:'consent',      msg:'Please confirm your consent to continue.', checkbox:true }
];

/* ============================================================
   VALIDATION
   ============================================================ */
function setError(id, message) {
  const input = document.getElementById(id);
  const err   = document.getElementById(id + '-error');
  const bad   = Boolean(message);
  input.setAttribute('aria-invalid', String(bad));
  if (err) {
    err.textContent = message || '';
    err.classList.toggle('is-shown', bad);
  }
  return !bad;
}

function validate() {
  let firstBad = null;

  RULES.forEach(rule => {
    const el = document.getElementById(rule.id);
    const value = rule.checkbox ? el.checked : el.value.trim();
    let message = '';

    if (rule.checkbox) {
      if (!value) message = rule.msg;
    } else if (!value && !rule.optional) {
      message = rule.msg;
    } else if (rule.test && !rule.test(value)) {
      message = rule.bad;
    }

    setError(rule.id, message);
    if (message && !firstBad) firstBad = el;
  });

  return firstBad;
}

/* Clear a field's error as soon as the person starts fixing it. */
RULES.forEach(rule => {
  const el = document.getElementById(rule.id);
  const evt = (rule.checkbox || el.tagName === 'SELECT') ? 'change' : 'input';
  el.addEventListener(evt, () => {
    if (el.getAttribute('aria-invalid') === 'true') setError(rule.id, '');
  });
});

/* ============================================================
   STATUS
   ============================================================ */
function showStatus(html, type) {
  statusBox.innerHTML = html;
  statusBox.className = 'form-status is-shown ' + type;
  statusBox.scrollIntoView({ block:'nearest', behavior:'smooth' });
}
function clearStatus() {
  statusBox.innerHTML = '';
  statusBox.className = 'form-status';
}
function setLoading(on) {
  submitting = on;
  submitBtn.dataset.loading = String(on);
  submitBtn.disabled = on;
  submitTxt.textContent = on ? 'Sending…' : 'Submit request';
}

/* A short reference, generated with the request and sent along with it,
   so the person and the record share the same identifier. */
function makeRef() {
  const y = new Date().getFullYear();
  const r = Math.random().toString(36).slice(2, 6).toUpperCase();
  return 'NZ-' + y + '-' + r;
}

function collect(ref) {
  return {
    ref,
    name:         document.getElementById('name').value.trim(),
    email:        document.getElementById('email').value.trim(),
    phone:        document.getElementById('phone').value.trim(),
    role:         document.getElementById('role').value,
    organisation: document.getElementById('organisation').value.trim(),
    framework:    document.getElementById('framework').value,
    experience:   document.getElementById('experience').value,
    linkedin:     document.getElementById('linkedin').value.trim(),
    question:     document.getElementById('question').value.trim(),
    community:    document.getElementById('community').value,
    submittedAt:  new Date().toISOString(),
    source:       'note-zero / request-access'
  };
}

/* Pre-filled email fallback — used when no endpoint is connected. */
function mailtoFor(data) {
  const lines = [
    'Request reference: ' + data.ref, '',
    'Name: '          + data.name,
    'Work email: '    + data.email,
    'WhatsApp: '      + data.phone,
    'Role: '          + data.role,
    'Organisation: '  + data.organisation,
    'Framework: '     + data.framework,
    'Experience: '    + (data.experience || '—'),
    'LinkedIn: '      + (data.linkedin || '—'),
    'In community: '  + (data.community || '—'), '',
    'Question they want answered:',
    (data.question || '—')
  ].join('\n');

  return 'mailto:' + CONFIG.fallbackEmail
       + '?subject=' + encodeURIComponent('Note Zero — member access request ' + data.ref)
       + '&body='    + encodeURIComponent(lines);
}

function showConfirmation(ref) {
  document.getElementById('ref-code').textContent = ref;
  formCard.hidden = true;
  confirmEl.hidden = false;
  document.getElementById('confirm-focus').focus();   // move screen readers to it
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ============================================================
   SUBMISSION
   ============================================================ */
form.addEventListener('submit', async e => {
  e.preventDefault();
  if (submitting) return;                       // no duplicate submissions
  clearStatus();

  /* Honeypot — a person never fills this. A bot usually does. */
  if (document.getElementById('company-website').value !== '') return;

  const firstBad = validate();
  if (firstBad) {
    showStatus('<strong>Some details are missing.</strong> Please check the highlighted fields.', 'error');
    firstBad.focus();
    return;
  }

  const ref  = makeRef();
  const data = collect(ref);

  /* Not connected yet — do NOT fake a submission. Offer email instead. */
  if (!CONFIG.submitEndpoint || CONFIG.submitEndpoint === 'YOUR_FORM_ENDPOINT') {
    showStatus(
      '<strong>The request form is not connected yet.</strong> Nothing has been sent. ' +
      'Send the same details by email instead — everything you typed is already filled in.' +
      '<br><a class="btn btn-outline" href="' + mailtoFor(data) + '">Send by email</a>',
      'notice'
    );
    return;
  }

  setLoading(true);
  try {
    const res = await fetch(CONFIG.submitEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });

    if (!res.ok) throw new Error('HTTP ' + res.status);

    showConfirmation(ref);                      // only ever shown on a real 2xx

  } catch (err) {
    showStatus(
      '<strong>That did not go through.</strong> Nothing was lost — send the same details by ' +
      'email and we will pick it up from there.' +
      '<br><a class="btn btn-outline" href="' + mailtoFor(data) + '">Send by email</a>',
      'error'
    );
  } finally {
    setLoading(false);
  }
});