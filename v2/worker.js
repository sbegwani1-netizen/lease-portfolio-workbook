/* Background thread: loads Python and answers the screens' /api requests. */
const BASE = "https://cdn.jsdelivr.net/pyodide/v0.28.3/full/";
importScripts(BASE + "pyodide.js");
// Exact versions, so an outside release cannot change the engine. The rest come with this Pyodide release.
const PACKAGES = ["fastapi==0.168.5", "starlette==1.11.2", "annotated-doc==0.0.7", "typing-extensions==4.16.0", "typing-inspection==0.4.5", "opentelemetry-api==1.46.2", "openpyxl==3.1.5", "et-xmlfile==2.0.0", "python-docx==1.2.0", "reportlab==4.5.1", "xlsxwriter==3.3.7", "python-multipart==0.0.37", "sqlalchemy"];
let py, host, queue;

async function start({ email, state }) {
  py = await loadPyodide({ indexURL: BASE });
  await py.loadPackage(["micropip", "sqlite3", "pillow", "lxml"]);
  await py.pyimport("micropip").install(PACKAGES);
  for (const file of ["engine.zip", "host.py"]) {
    const data = await (await fetch(file, { cache: "no-cache" })).arrayBuffer();
    if (file.endsWith(".zip")) py.unpackArchive(data, "zip");
    else py.FS.writeFile("host.py", new Uint8Array(data));
  }
  py.runPython("import sys; sys.path.insert(0, '.')");
  host = py.pyimport("host");
  host.start(email, state ? new Uint8Array(state) : undefined);
}

async function request(m) {
  const result = await host.handle(m.method, m.path, m.query, m.type, m.body ? new Uint8Array(m.body) : undefined);
  const [status, headers, body] = result.toJs();
  result.destroy();
  let state = null;
  if (m.method !== "GET" && status < 400 && !m.path.endsWith("/preview")) {
    const snap = host.snapshot();
    state = snap.toJs(); snap.destroy();
  }
  return { status, headers: JSON.parse(headers), body, state };
}

queue = Promise.resolve();
onmessage = ({ data: m }) => {
  queue = queue.then(async () => {
    try {
      const reply = m.cmd === "start" ? (await start(m), {}) : await request(m);
      postMessage({ id: m.id, ...reply });
    } catch (error) {
      console.error(error);
      postMessage({ id: m.id, error: String(error.message || error) });
    }
  });
};
