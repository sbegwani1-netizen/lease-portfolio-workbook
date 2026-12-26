/* Background thread: loads Python and answers the screens' /api requests. */
const BASE = "https://cdn.jsdelivr.net/pyodide/v0.28.3/full/";
importScripts(BASE + "pyodide.js");
// Exact files, so an outside release cannot change the engine and no package index is consulted.
const BUNDLED = ["micropip", "sqlite3", "pillow", "lxml", "sqlalchemy", "pydantic", "anyio", "sniffio", "charset-normalizer"];
const WHEELS = [
  "53/a8/a3e5c64bf73a47ed5dcaebffa8f870e141cb764cc77315a99f88cf3e2962/fastapi-0.168.5-py3-none-any.whl",
  "4f/c5/fe416a5a1e7666ad242bfe3fc875a3e0bc41636d0dbe55392ea6cabdda36/starlette-1.11.2-py3-none-any.whl",
  "5e/b1/9530d6bee606979d54501adcc767d958a38929827f11a524b0d93429d2ad/annotated_doc-0.0.7-py3-none-any.whl",
  "49/d3/b8441a820a491ddfc024b0b0cf0393375b75ea13866d9c66727e54c2fc80/typing_extensions-4.16.0-py3-none-any.whl",
  "de/0c/ea2544850a7c135e15033a5c7a8e7211136184b7ae63e2239d557c2b3019/typing_inspection-0.4.5-py3-none-any.whl",
  "df/7a/5fb1f2575720f2eede57a24fa0b30a44b12e38d3ca1ca1268a4df2b6475b/opentelemetry_api-1.46.2-py3-none-any.whl",
  "c0/da/977ded879c29cbd04de313843e76868e6e13408a94ed6b987245dc7c8506/openpyxl-3.1.5-py2.py3-none-any.whl",
  "c1/8b/5fe2cc11fee489817272089c4203e679c63b570a5aaeb18d852ae3cbba6a/et_xmlfile-2.0.0-py3-none-any.whl",
  "d0/00/1e03a4989fa5795da308cd774f05b704ace555a70f9bf9d3be057b680bcf/python_docx-1.2.0-py3-none-any.whl",
  "a7/45/ea7fad10122440de6e845568d106bffdc456ca0e8a1d8ae10b46016087e4/reportlab-4.5.1-py3-none-any.whl",
  "ec/ae/fff452ce6310e87e8b94ea9b941123320b0b1567367466afab7c9ef8d60c/xlsxwriter-3.3.7-py3-none-any.whl",
  "ba/0c/7cac656d268ae5b1c7626759d5481e1235656c6dfd21db32d0c8cdd9f066/python_multipart-0.0.37-py3-none-any.whl",
].map(path => "https://files.pythonhosted.org/packages/" + path);
let py, host, queue, loading;

const step = text => postMessage({ progress: text });

// Everything that can be fetched before we know who is signed in.
function load() {
  return loading ||= (async () => {
    step("Loading Python (1 of 3)");
    py = await loadPyodide({ indexURL: BASE });
    step("Adding libraries (2 of 3)");
    await py.loadPackage(BUNDLED);
    await py.pyimport("micropip").install.callKwargs(WHEELS, { deps: false });
  })();
}

async function start({ email, state }) {
  await load();
  step("Opening your leases (3 of 3)");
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
      const reply = m.cmd === "warm" ? (await load(), {}) : m.cmd === "start" ? (await start(m), {}) : await request(m);
      postMessage({ id: m.id, ...reply });
    } catch (error) {
      console.error(error);
      postMessage({ id: m.id, error: String(error.message || error) });
    }
  });
};
