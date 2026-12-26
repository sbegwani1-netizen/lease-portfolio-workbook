/* Login form on an engine page: members go straight to that engine. */
(() => {
  const form = document.getElementById("engine-login");
  const app = form.dataset.app;
  const message = document.getElementById("message");

  window.supabaseClient.auth.getSession().then(({ data: { session } }) => {
    if (!session) return;
    if (app === "app.html") window.preloadLeaseEngine?.();
    form.innerHTML = '<p>You are already logged in.</p><a class="btn" href="' + app + '">Open engine</a>';
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const email = document.getElementById("email").value.trim();
    const password = document.getElementById("password").value;
    if (!email || !password) { message.textContent = "Enter your email address and password."; return; }
    message.textContent = "Checking…";
    const result = await login(email, password);
    if (result.success) window.location.href = app;
    else message.textContent = result.message;
  });
})();
