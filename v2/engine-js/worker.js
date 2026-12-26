/* Background thread for version 2: answers the screens' /api requests with the JavaScript engine. */
let api, store, converter, db;

async function start({ email, state }) {
  [api, store, converter] = await Promise.all([import("./api.js"), import("./db.js"), import("./convert.js")]);
  const bytes = state ? new Uint8Array(state) : null;
  // Data saved by the earlier Python engine is converted once, then saved in the new form.
  const old = bytes && converter.isPythonData(bytes);
  db = api.createWorkspace(email, !bytes ? undefined : old ? converter.convertPython(bytes) : await store.fromBytes(bytes));
  return { state: old ? await store.toBytes(db) : null };
}

async function request(m) {
  const reply = api.handle(db, m.method, m.path, m.query, m.body);
  // The screens offer Approve only on someone else's work, and here there is one person. Approving is recorded
  // under the second, "self-approval" identity, so the button is offered on your own items too.
  if (m.method === "GET" && m.path === "/api/approvals" && reply.status === 200) reply.body = reply.body.map(a => ({ ...a, own: false }));
  // Downloads change the data too, because they are written to the audit log.
  const changed = reply.status < 400 && (reply.file || (m.method !== "GET" && !m.path.endsWith("/preview")));
  return { reply, state: changed ? await store.toBytes(db) : null };
}

let queue = Promise.resolve();
onmessage = ({ data: m }) => {
  queue = queue.then(async () => {
    try {
      postMessage({ id: m.id, ...(m.cmd === "start" ? await start(m) : await request(m)) });
    } catch (error) {
      console.error(error);
      postMessage({ id: m.id, error: String(error.message || error) });
    }
  });
};
