/* Turns what the Python engine saved (a zip of its database and uploaded files) into this engine's tables.
   The original is kept inside the new saved data, so nothing is lost. */
import { unzip } from "./zip.js";
import { readSqlite } from "./sqlite.js";
import { sha256 } from "./sha256.js";
import { DB } from "./db.js";
import { audit, verifyChain, chainHash } from "./common.js";
import { toBase64 } from "./uploads.js";

export const isPythonData = bytes => bytes[0] === 0x50 && bytes[1] === 0x4b;  // a zip file

// ------------------------------------------------------------ the old audit fingerprints
const ascii = s => JSON.stringify(s).replace(/[\u0080-\uffff]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

// JSON text rewritten as Python's json.dumps(value, sort_keys=True) writes it, keeping numbers as written (10.0 stays 10.0).
function sorted(source) {
  let at = 0;
  const space = () => { while (" \n\r\t".includes(source[at])) at++; };
  const string = () => {
    const from = at++;
    while (source[at] !== '"') at += source[at] === "\\" ? 2 : 1;
    return source.slice(from, ++at);
  };
  function value() {
    space();
    const ch = source[at];
    if (ch === '"') return string();
    if (ch === "{" || ch === "[") {
      const close = ch === "{" ? "}" : "]", items = [];
      at++; space();
      while (source[at] !== close) {
        if (ch === "{") {
          const key = string();
          space(); at++;
          items.push([JSON.parse(key), `${key}: ${value()}`]);
        } else items.push(value());
        space();
        if (source[at] === ",") { at++; space(); }
      }
      at++;
      // Python orders keys by code point
      if (ch === "{") return `{${items.sort((a, b) => compareCodePoints(a[0], b[0])).map(x => x[1]).join(", ")}}`;
      return `[${items.join(", ")}]`;
    }
    const from = at;
    while (at < source.length && !",]} \n\r\t".includes(source[at])) at++;
    return source.slice(from, at);
  }
  return value();
}
function compareCodePoints(a, b) {
  const x = [...a], y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i].codePointAt(0) - y[i].codePointAt(0);
  return x.length - y.length;
}

const stamp = v => v === null ? null : String(v).replace(" ", "T").replace(/\.000000$/, "");

function chainBroken(rows) {
  const last = new Map();
  for (const r of rows) {
    const prev = last.get(r.company_id) ?? null;
    const plain = v => v === null ? "null" : ascii(v);
    const json = v => v === null ? "null" : sorted(v);
    const body = `[${[r.company_id, plain(stamp(r.at)), r.user_id ?? "null", plain(r.user_name), plain(r.action), plain(r.object), plain(r.object_id),
                     plain(r.label), json(r.before), json(r.after), plain(r.reason), json(r.impact)].join(", ")}]`;
    if (r.prev_hash !== prev || sha256((prev || "") + body) !== r.hash) return r.id;
    last.set(r.company_id, r.hash);
  }
  return null;
}

// ------------------------------------------------------------ tables
const NAMES = { company: "company", user: "app_user", membership: "membership", entity: "entity", store: "store", lease: "lease", event: "lease_event",
  version: "lease_version", movement: "movement", balance: "balance", due: "payment_due", ibr: "ibr_rate", gl: "gl_map", approval: "approval",
  settlement: "settlement", charge: "charge", period: "period", batch: "journal_batch", jline: "journal_line", sales: "sales", narrative: "narrative",
  scenario: "scenario", document: "document", migration: "migration", mrow: "migration_row", audit: "audit_log" };
const JSON_COLUMNS = { company: ["policy"], lease: ["terms", "judgement"], event: ["data", "impact"], version: ["terms", "events", "segments", "trace", "warnings", "initial", "schedule"],
  approval: ["payload"], migration: ["mapping", "headers", "tb", "log"], mrow: ["raw", "data", "errors", "warnings", "calc"], period: ["steps", "gl", "snapshot", "history"],
  scenario: ["input", "result"], audit: ["before", "after", "impact"] };
const DATE_TIMES = ["created_at", "approved_at", "decided_at", "locked_at", "uploaded_at", "at"];
const BOOLEANS = { company: ["is_demo"], narrative: ["done"] };

export function convertPython(bytes) {
  const files = unzip(bytes);
  if (!files["notezero.db"]) throw new Error("The saved data does not hold a database");
  const source = readSqlite(files["notezero.db"]());
  if (!source.app_user?.length) throw new Error("The saved database is empty");
  const brokenAt = chainBroken(source.audit_log);
  const db = new DB();
  const attached = path => {
    const read = files[String(path).replace(/^\/data\//, "")];
    return read ? toBase64(read()) : null;
  };
  for (const [table, name] of Object.entries(NAMES)) {
    for (const record of source[name] || []) {
      const out = { ...record };
      if (table === "user") { delete out.pw; delete out.active; delete out.failed; delete out.locked_until; delete out.must_change; }
      for (const k of JSON_COLUMNS[table] || []) out[k] = out[k] === null ? null : JSON.parse(out[k]);
      for (const k of DATE_TIMES) if (k in out) out[k] = stamp(out[k]);
      for (const k of BOOLEANS[table] || []) out[k] = !!out[k];
      if (table === "document") { out.content = attached(out.path); delete out.path; }
      if (table === "migration") { out.source = attached(out.path); delete out.path; }
      db.tables[table].push(out);
    }
  }
  // This engine writes fingerprints its own way. Once the old chain has been checked, it is chained again,
  // and the last old fingerprint is recorded. A chain that did not check out is left as it was, so it still shows as broken.
  const user = db.tables.user[0];
  for (const company of db.tables.company) {
    const rows = db.tables.audit.filter(a => a.company_id === company.id);
    const oldHead = rows.length ? rows[rows.length - 1].hash : null;
    if (brokenAt === null) rechain(rows);
    audit(db, company.id, user, "CONVERTED", "DATA", company.id,
          brokenAt === null ? `Moved to the JavaScript engine. Earlier trail checked; last fingerprint ${oldHead}` : `Moved to the JavaScript engine. Earlier trail did NOT check out at entry ${brokenAt}`);
    if (brokenAt === null && !verifyChain(db, company.id).ok) throw new Error("The audit trail could not be carried over");
  }
  db.legacy = toBase64(bytes);
  return db;
}

function rechain(rows) {
  let prev = null;
  for (const r of rows) {
    r.prev_hash = prev;
    r.hash = chainHash(prev, r);
    prev = r.hash;
  }
}
