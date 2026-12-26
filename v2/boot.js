/* Version 2 of the lease engine: sign-in check, saving, and routing /api calls to the JavaScript engine. */
(async () => {
  const note = document.getElementById("boot");
  const { data: { session } } = await window.supabaseClient.auth.getSession();
  if (!session) { location.replace("login.html"); return; }
  const user = session.user;

  const worker = new Worker("v2/engine-js/worker.js", { type: "module" });
  const waiting = new Map();
  let next = 0;
  const ask = message => new Promise((ok, no) => {
    const id = ++next;
    waiting.set(id, { ok, no });
    worker.postMessage({ ...message, id });
  });
  worker.onmessage = ({ data }) => {
    const wait = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) wait.no(new Error(data.error));
    else wait.ok(data);
  };
  worker.onerror = () => { waiting.forEach(w => w.no(new Error("the engine did not load"))); waiting.clear(); };

  const status = document.getElementById("saved");
  const store = await window.openStore(window.supabaseClient, user, (text, problem) => {
    status.textContent = text;
    status.classList.toggle("problem", !!problem);
  });

  const json = (status, value) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
  const keep = state => store.save(state).catch(() => alert("Your last change could not be saved in this browser."));
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const address = typeof input === "string" ? input : input.url;
    if (!address.startsWith("/api/")) return realFetch(input, init);
    const url = new URL(address, location.origin);
    if (url.pathname === "/api/auth/logout") { await store.leave(); await window.supabaseClient.auth.signOut(); location.replace("/"); return json(200, {}); }
    if (url.pathname === "/api/auth/password") return json(400, { detail: "Change your password from your Note Zero account, not here." });
    const request = new Request(url, init);
    const method = request.method;
    if (method !== "GET" && store.blocked()) return json(409, { detail: "Your leases were changed on another computer. Reload this page before making more changes." });
    let body = {};
    if ((request.headers.get("content-type") || "").startsWith("multipart/")) {
      for (const [key, value] of await request.formData())
        if (value instanceof File) body.file = { name: value.name, bytes: new Uint8Array(await value.arrayBuffer()) };
        else body[key] = value;
    } else if (method !== "GET") body = JSON.parse((await request.text()) || "{}");
    const { reply, state } = await ask({ method, path: url.pathname, query: url.search.slice(1), body });
    if (state && !store.blocked()) await keep(state);
    if (!reply.file) return json(reply.status, reply.body);
    const name = reply.file.name.replace(/[^\x20-\x7e]|"/g, "_");
    return new Response(reply.file.bytes, { headers: { "Content-Type": reply.file.type, "Content-Disposition": `attachment; filename="${name}"` } });
  };

  try {
    const { state, backup } = await ask({ cmd: "start", email: user.email, state: store.state(), keepsBackup: true });
    if (backup) await store.setAside(backup);  // before the save that leaves it out
    if (state) await keep(state);
  } catch (error) {
    note.textContent = "Version 2 could not start: " + error.message + ". Use version 1 for now.";
    return;
  }
  note.remove();
  const app = document.createElement("script");
  app.type = "module";
  app.src = "v2/assets/index-DY4uTkB2.js";
  document.body.appendChild(app);
})();
