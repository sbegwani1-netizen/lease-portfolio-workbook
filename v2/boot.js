/* Version 2 of the lease engine: sign-in check, saving, and routing /api calls to the worker. */
(async () => {
  const note = document.getElementById("boot");
  const { data: { session } } = await window.supabaseClient.auth.getSession();
  if (!session) { location.replace("login.html"); return; }
  const user = session.user;

  const worker = new Worker("v2/worker.js");
  const waiting = new Map();
  let next = 0;
  const ask = message => new Promise((ok, no) => {
    const id = ++next;
    waiting.set(id, { ok, no });
    worker.postMessage({ ...message, id });
  });
  worker.onmessage = ({ data }) => {
    if (data.progress) { if (note.isConnected) note.textContent = data.progress + "…"; return; }
    const wait = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) wait.no(new Error(data.error));
    else wait.ok(data);
  };

  const warming = ask({ cmd: "warm" });
  warming.catch(() => {});

  const status = document.getElementById("saved");
  const store = await window.openStore(window.supabaseClient, user, (text, problem) => {
    status.textContent = text;
    status.classList.toggle("problem", !!problem);
  });

  const json = (status, value) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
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
    const body = method === "GET" ? null : await request.arrayBuffer();
    const reply = await ask({ method, path: url.pathname, query: url.search.slice(1), type: request.headers.get("content-type"), body });
    if (reply.state) await store.save(reply.state).catch(() => alert("Your last change could not be saved in this browser."));
    return new Response([204, 304].includes(reply.status) ? null : reply.body, { status: reply.status, headers: reply.headers });
  };

  try {
    await warming;
    await ask({ cmd: "start", email: user.email, state: store.state() });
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
