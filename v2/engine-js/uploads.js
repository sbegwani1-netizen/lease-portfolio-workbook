/* Uploaded files: agreements on a lease, payment and sales imports. Port of the upload routes in api_lease.py. */
import { D } from "./decimal.js";
import { per, pend } from "./ledger.js";
import { sha256 } from "./sha256.js";
import { readWorkbook, DateCell } from "./xlsx.js";
import { bad, row, total, dayMonth, pdate, Failure } from "./common.js";
import { dues, settle } from "./month.js";

export const toBase64 = bytes => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
export const fromBase64 = text => Uint8Array.from(atob(text), ch => ch.charCodeAt(0));

export const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const MEDIA = { ".pdf": "application/pdf", ".docx": DOCX, ".xlsx": XLSX, ".csv": "text/csv", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".zip": "application/zip" };
// A reply that is a file to download rather than data.
export const file = (bytes, name, type = XLSX) => ({ download: { name, type, bytes } });

const MAGIC = { ".pdf": "%PDF", ".docx": "PK", ".xlsx": "PK", ".png": "\x89PNG", ".jpg": "\xff\xd8", ".jpeg": "\xff\xd8", ".csv": null };
const MAX = 15 * 1024 * 1024;

// body.file = { name, bytes }
export function take(body, extensions) {
  const name = body.file?.name || "";
  const base = name.split(/[\\/]/).pop(), dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot).toLowerCase() : "";
  if (!extensions.includes(ext)) bad(`File type ${ext || "unknown"} is not accepted. Use ${extensions.join(", ")}`);
  const raw = body.file.bytes;
  if (raw.length > MAX) bad("File is larger than 15 MB");
  if (!raw.length) bad("File is empty");
  if (MAGIC[ext] && ![...MAGIC[ext]].every((ch, i) => raw[i] === ch.charCodeAt(0))) bad("File content does not match its type");
  if (ext === ".csv" && raw.includes(0)) bad("CSV file contains binary data");
  return [ext, raw, name];
}

export const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function readCsv(text) {
  const rows = [];
  let cell = "", cells = [], quoted = false, any = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && !cell) { quoted = true; any = true; }
    else if (ch === ",") { cells.push(cell); cell = ""; any = true; }
    else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      rows.push(any ? [...cells, cell] : []);
      cell = ""; cells = []; any = false;
    } else { cell += ch; any = true; }
  }
  if (any) rows.push([...cells, cell]);
  return rows;
}

// -> [column headings, [[row number, values]], rows of the rent schedule tab]
export function parseFile(name, raw) {
  let rows, schedule = [];
  if (name.toLowerCase().endsWith(".csv")) rows = readCsv(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  else {
    const sheets = readWorkbook(raw);
    const main = sheets.find(s => ["leases", "lease register", "data"].includes(norm(s.name))) || sheets[0];
    rows = main.rows;
    const extra = sheets.find(s => ["rent schedule", "rentschedule"].includes(norm(s.name)));
    schedule = extra ? extra.rows.slice(1) : [];
  }
  // the heading row is the one among the first fifteen with the most text
  const score = r => r.filter(c => typeof c === "string" && c.trim()).length;
  let head = 0;
  for (let i = 1; i < Math.min(15, rows.length); i++) if (score(rows[i]) > score(rows[head])) head = i;
  const headings = (rows[head] || []).map((h, i) => h === null || h === "" ? `Column ${i + 1}` : String(h).trim());
  const data = rows.slice(head + 1).map((r, i) => [head + 2 + i, r]).filter(([, r]) => r.some(c => c !== null && c !== ""));
  return [headings, data, schedule];
}

const MONTH = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DATES = [[/^(\d{4})-(\d{1,2})-(\d{1,2})$/, 1, 2, 3], [/^(\d{1,2})-(\d{1,2})-(\d{4})$/, 3, 2, 1], [/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/, 3, 2, 1],
  [/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/, 3, 2, 1], [/^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/, 3, 2, 1], [/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/, 3, 2, 1]];
export class Invalid extends Error {}

// A cell as a string ("s"), an ISO date ("d") or a decimal number ("n"); null if empty.
export function conv(v, type) {
  if (v === null || v === undefined || (typeof v === "string" && !v.trim())) return null;
  if (type === "s") return String(v).trim();
  if (type === "d") {
    if (v instanceof DateCell) return v.iso.slice(0, 10);
    const text = String(v).trim();
    for (const [pattern, y, m, d] of DATES) {
      const found = pattern.exec(text);
      if (!found) continue;
      const month = /^\d+$/.test(found[m]) ? +found[m] : MONTH.indexOf(found[m].toLowerCase()) + 1;
      const iso = `${found[y]}-${String(month).padStart(2, "0")}-${found[d].padStart(2, "0")}`;
      const day = new Date(`${iso}T00:00:00Z`);
      if (!isNaN(day) && day.toISOString().slice(0, 10) === iso) return iso;
    }
    throw new Invalid(`'${v}' is not a date (use DD-MM-YYYY)`);
  }
  let s = String(v).replace(/[,₹%]/g, "").trim();
  if (s.startsWith("(") && s.endsWith(")")) s = "-" + s.slice(1, -1);
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d{1,3})?$/.test(s)) throw new Invalid(`'${v}' is not a number`);
  return D(s).text();
}

const paise = v => Math.trunc(Number(D(v).mul(100).toString()));

// ------------------------------------------------------------ documents
const KINDS = ["AGREEMENT", "AMENDMENT", "IBR", "JUDGEMENT", "CORRESPONDENCE", "OTHER"];

function addDocument(c, id, body) {
  c.need("make");
  const l = c.get("lease", id), kind = body.kind || "AGREEMENT";
  if (!KINDS.includes(kind)) bad("Unknown document type");
  const [, raw, filename] = take(body, [".pdf", ".docx", ".xlsx", ".png", ".jpg", ".jpeg"]);
  const hash = sha256(raw);
  const name = filename.split(/[\\/]/).pop().replace(/[^\p{L}\p{N}_ .()-]/gu, "_").slice(0, 200);
  const x = c.db.add("document", { company_id: c.cid, lease_id: l.id, kind, name, sha256: hash, size: raw.length, content: toBase64(raw), uploaded_by: c.user.id });
  c.log("UPLOADED", "DOCUMENT", x.id, `${kind}: ${name} for ${l.ref}`, { after: { sha256: hash, size: raw.length } });
  return row(x, "content");
}

function showDocument(c, id) {
  const x = c.get("document", id);
  const raw = fromBase64(x.content);
  if (sha256(raw) !== x.sha256) bad("The stored file no longer matches its recorded fingerprint. Contact your administrator", 409);
  const ext = x.name.slice(x.name.lastIndexOf(".")).toLowerCase();
  return file(raw, x.name, MEDIA[ext] || "application/octet-stream");
}

// ------------------------------------------------------------ imports
const message = error => error instanceof Failure ? String(error.detail) : error.message;

function importPayments(c, body) {
  c.need("make");
  const [, raw, filename] = take(body, [".csv", ".xlsx"]);
  const [headings, data] = parseFile(filename, raw);
  const h = Object.fromEntries(headings.map((x, i) => [norm(x), i]));
  const needed = { lease: ["lease reference", "lease"], due: ["due date"], paid: ["paid date", "payment date"], amount: ["amount", "amount paid"], utr: ["utr", "bank reference"] };
  const ix = Object.fromEntries(Object.entries(needed).map(([k, names]) => [k, names.map(n => h[n]).find(i => i !== undefined)]));
  if (["lease", "due", "paid", "amount"].some(k => ix[k] === undefined)) bad("The file needs columns: Lease reference, Due date, Paid date, Amount, UTR");
  const leases = new Map(c.own("lease").map(l => [l.ref, l]));
  const items = [], errors = [], totals = {}, due = {};
  for (const [no, q] of data) {
    try {
      const l = leases.get(String(q[ix.lease] ?? "").trim()) || bad("lease not found");
      const dd = pdate(conv(q[ix.due], "d")), pd = pdate(conv(q[ix.paid], "d")), value = conv(q[ix.amount], "n");
      if (!dd || !pd || value === null) bad("due date, paid date and amount are all needed");
      const amount = paise(value);
      due[per(dd)] ||= Object.fromEntries(dues(c, {}, per(dd), per(dd)).map(x => [`${x.lease_id} ${x.date}`, x]));
      const x = due[per(dd)][`${l.id} ${dd}`] || bad(`no rent is due on ${dayMonth(dd)}`);
      const key = `${l.id} ${dd}`;
      totals[key] = (totals[key] ?? x.paid) + amount;
      if (amount <= 0 || totals[key] > x.net) bad(`would exceed the amount due of ${(x.net / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`);
      items.push([l, dd, pd, amount, ix.utr !== undefined && q[ix.utr] ? String(q[ix.utr]) : null]);
    } catch (error) {
      errors.push({ row: no, message: message(error) });
    }
  }
  if (errors.length) bad(`${errors.length} rows have problems. Nothing was imported`, 422, { errors: errors.slice(0, 100) });
  const tag = settle(c, items, "IMPORT");
  c.log("IMPORTED PAYMENTS", "PAYMENT", tag, `${items.length} payments from ${filename}`, { after: { sha256: sha256(raw), amount: total(items, x => x[3]) } });
  return { count: items.length, message: `${items.length} payments imported` };
}

function importSales(c, body) {
  c.need("make");
  const [, raw, filename] = take(body, [".csv", ".xlsx"]);
  const [, data] = parseFile(filename, raw);
  const stores = new Map(c.own("store").map(s => [s.code, s.id]));
  const have = new Map(c.own("sales").map(s => [`${s.store_id} ${s.period}`, s]));
  const errors = [];
  let n = 0;
  for (const [no, q] of data) {
    try {
      const store = stores.get(String(q[0] ?? "").trim()), text = String(q[1] ?? "").trim(), value = conv(q[2], "n");
      const period = +text;
      if (!store || !/^\d+$/.test(text) || period % 100 < 1 || period % 100 > 12 || period < 100 || value === null) throw new Invalid();
      const key = `${store} ${period}`;
      if (have.has(key)) have.get(key).amount = paise(value);
      else have.set(key, c.db.add("sales", { company_id: c.cid, store_id: store, period, amount: paise(value) }));
      n++;
    } catch (error) {
      errors.push({ row: no, message: "Expected store code, period as YYYYMM and sales amount" });
    }
  }
  if (errors.length) bad(`${errors.length} rows have problems. Nothing was imported`, 422, { errors: errors.slice(0, 100) });
  c.log("IMPORTED SALES", "SALES", "-", `${n} store-months from ${filename}`);
  return { count: n, message: `${n} store-months of sales imported` };
}

export const uploadRoutes = [
  ["POST", "leases/#/documents", (c, [id], q, d) => addDocument(c, id, d)],
  ["GET", "documents/#", (c, [id]) => showDocument(c, id)],
  ["POST", "payments/import", (c, _, q, d) => importPayments(c, d)],
  ["POST", "sales/import", (c, _, q, d) => importSales(c, d)],
];
