/* Helpers shared by the request handlers. Port of backend/app/common.py, security.py and the sums in ledger.py. */
import { USER_ROLES } from "./rules.js";
import { MONTHS, plain } from "./ledger.js";
import { sha256 } from "./sha256.js";

export const CAN = { read: Object.keys(USER_ROLES), make: ["PREPARER", "REVIEWER", "CFO"], approve: ["REVIEWER", "CFO"],
              admin: ["ADMIN", "CFO"], export: Object.keys(USER_ROLES) };  // one member, so the CFO also administers

export class Failure extends Error {
  constructor(status, detail) { super(typeof detail === "string" ? detail : detail.message); this.status = status; this.detail = detail; }
}
export const bad = (message, status = 422, extra) => { throw new Failure(status, extra ? { message, ...extra } : message); };

export const filled = x => Array.isArray(x) ? x.length > 0 : x && typeof x === "object" ? Object.keys(x).length > 0 : !!x;
export const blank = x => x === "" || x === null || x === undefined;
export const compare = (...keys) => (a, b) => {
  for (const key of keys) {
    const x = key(a) ?? "", y = key(b) ?? "";
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
};
export const total = (rows, f) => rows.reduce((n, r) => n + (f(r) || 0), 0);
export const pyFloat = x => Number.isInteger(x) ? `${x}.0` : String(x);
export const dayMonth = iso => `${iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1].slice(0, 3)} ${iso.slice(0, 4)}`;
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
export const hex = bytes => [...crypto.getRandomValues(new Uint8Array(bytes))].map(b => b.toString(16).padStart(2, "0")).join("");

export function pdate(x, name = "Date") {
  if (!x) return null;
  const iso = String(x).slice(0, 10);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00Z`) : null;
  if (!day || isNaN(day) || day.toISOString().slice(0, 10) !== iso) bad(`${name} is not a valid date`);
  return iso;
}

// A row as the screens receive it: without the tenant key and any dropped columns.
export function row(record, ...drop) {
  const out = {};
  for (const [k, v] of Object.entries(record)) if (k !== "company_id" && !drop.includes(k)) out[k] = v;
  return out;
}

export const same = (a, b) => {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => k in b && same(a[k], b[k]));
};
export function diff(before, after) {
  const keys = Object.keys(after).filter(k => !same(before[k] ?? null, after[k] ?? null));
  return [Object.fromEntries(keys.map(k => [k, before[k] ?? null])), Object.fromEntries(keys.map(k => [k, after[k]]))];
}

// ------------------------------------------------------------ audit trail
export const chainHash = (prev, r) => sha256((prev || "") + JSON.stringify(
  [r.company_id, r.at, r.user_id, r.user_name, r.action, r.object, r.object_id, r.label, r.before, r.after, r.reason, r.impact]));

export function audit(db, cid, user, action, object, objectId, label = "", { before, after, reason, impact } = {}) {
  const last = db.tables.audit.filter(a => a.company_id === cid).pop();
  const entry = db.add("audit", { company_id: cid, user_id: user.id, user_name: user.name, action, object, object_id: String(objectId),
                                  label: (label || "").slice(0, 300), before: plain(before), after: plain(after), reason: reason ?? null,
                                  impact: plain(impact), prev_hash: last ? last.hash : null });
  entry.hash = chainHash(entry.prev_hash, entry);
}

export function verifyChain(db, cid) {
  let prev = null, n = 0;
  for (const r of db.tables.audit.filter(a => a.company_id === cid)) {
    if (r.prev_hash !== prev || chainHash(prev, r) !== r.hash) return { ok: false, checked: n, broken_at: r.id };
    prev = r.hash; n++;
  }
  return { ok: true, checked: n, head: prev };
}

// ------------------------------------------------------------ request context
export function context(db, userId) {
  const user = db.byId("user", userId);
  const membership = db.find("membership", m => m.user_id === user.id);
  const company = db.byId("company", membership.company_id);
  const c = {
    db, user, company, cid: company.id, role: membership.role,
    need(what) { if (!CAN[what].includes(this.role)) bad(`Your role (${USER_ROLES[this.role] || "none"}) cannot do this`, 403); },
    get(table, id) {
      const record = db.byId(table, id);
      if (!record || record.company_id !== this.cid) bad("Not found", 404);
      return record;
    },
    own(table, test) { return db.all(table, r => r.company_id === this.cid && (!test || test(r))); },
    log(action, object, objectId, label, extra) { audit(db, this.cid, user, action, object, objectId, label, extra); },
    users() { return Object.fromEntries(this.own("membership").map(m => [m.user_id, db.byId("user", m.user_id).name])); },
  };
  return c;
}

export const nameOf = (users, id) => users[id] ?? null;

export function submit(c, kind, refId, title, payload, reason) {
  if (refId && c.own("approval", a => a.kind === kind && a.ref_id === refId && a.status === "PENDING").length) bad("This is already waiting for approval", 409);
  const approval = c.db.add("approval", { company_id: c.cid, kind, ref_id: refId, title: title.slice(0, 300), payload: plain(payload || {}), reason, maker_id: c.user.id });
  c.log("SUBMITTED", kind, refId || approval.id, title, { after: payload, reason });
  return approval;
}

export const entity = (c, id) => id ? c.get("entity", id) : bad("Choose a legal entity");

// ------------------------------------------------------------ filters and sums
export const FILTERS = ["entity_id", "brand", "region", "state", "store_id", "lease_id", "asset_class", "format", "exemption"];
export function filters(query) {
  const f = {};
  for (const k of FILTERS) {
    const v = query.get(k);
    if (v) f[k] = ["entity_id", "store_id", "lease_id"].includes(k) && /^\d+$/.test(v) ? +v : v;
  }
  return f;
}
export function matches(f, lease, store) {
  for (const k of ["entity_id", "store_id", "asset_class"]) if (f[k] && lease[k] !== f[k]) return false;
  for (const k of ["brand", "region", "state", "format"]) if (f[k] && store[k] !== f[k]) return false;
  if (f.lease_id && lease.id !== Number(f.lease_id)) return false;
  if (f.exemption && (f.exemption === "NONE" ? lease.exemption !== null : lease.exemption !== f.exemption)) return false;
  return true;
}


// ------------------------------------------------------------ ledger sums
// Leases that pass the screen's filters, by id, with their store.
export function scoped(c, f) {
  const stores = new Map(c.own("store").map(s => [s.id, s]));
  return new Map(c.own("lease").map(l => [l.id, { lease: l, store: stores.get(l.store_id) }]).filter(([, x]) => matches(f, x.lease, x.store)));
}

// Sum of ledger movements, frm and to being YYYYMM inclusive. Keys are the `by` values joined with "|".
export function sums(c, f, { frm, to, by = ["role"], roles } = {}) {
  const leases = scoped(c, f), out = {};
  for (const m of c.db.tables.movement) {
    const x = leases.get(m.lease_id);
    if (!x || m.company_id !== c.cid || (frm && m.period < frm) || (to && m.period > to) || (roles && !roles.includes(m.role))) continue;
    const key = by.map(b => b === "asset_class" ? x.lease.asset_class : m[b]).join("|");
    out[key] = (out[key] || 0) + m.amount;
  }
  return out;
}

const BALANCE = ["liability", "current", "rou", "b1", "b2", "b3", "b4", "b5", "b6", "exempt_commit", "dep_face", "dep_ac", "dep_current", "dep_overdue"];
export function lastBalances(c, upTo) {
  const last = new Map();
  for (const b of c.own("balance")) if ((!upTo || b.period <= upTo) && (!last.has(b.lease_id) || b.period > last.get(b.lease_id).period)) last.set(b.lease_id, b);
  return last;
}
export function balances(c, f, period) {
  const leases = scoped(c, f);
  const rows = c.own("balance", b => b.period === period && leases.has(b.lease_id));
  const o = Object.fromEntries(BALANCE.map(k => [k, total(rows, r => r[k])]));
  o.wavg_rate = o.liability ? total(rows, r => r.liability * r.rate) / o.liability : null;
  // deposits still held after the lease schedule has run out
  for (const [id, b] of lastBalances(c)) if (b.period < period && leases.has(id)) {
    o.dep_face += b.dep_face; o.dep_ac += b.dep_ac; o.dep_current += b.dep_ac; o.dep_overdue += b.dep_face;
  }
  return o;
}

// ------------------------------------------------------------ Python's rounding and number formats
// Round a float to `places`, ties to even on its exact binary value, as Python's round() does.
export function pyRound(x, places = 0) {
  const [whole, fraction = ""] = Math.abs(x).toFixed(40).split(".");
  const kept = BigInt(whole + fraction.slice(0, places).padEnd(places, "0"));
  const rest = fraction.slice(places), half = "5".padEnd(rest.length, "0");
  const up = rest > half || (rest === half && kept % 2n === 1n);
  return (x < 0 ? -1 : 1) * Number(kept + (up ? 1n : 0n)) / 10 ** places;
}

export const SCALES = { INR: [100, "₹"], K: [100000, "₹ thousand"], L: [10000000, "₹ lakh"], CR: [1000000000, "₹ crore"] };
// Indian digit grouping.
export function fmt(v, scale = "L") {
  let x = pyRound((v || 0) / SCALES[scale][0], scale === "INR" ? 0 : 2);
  if (x === 0) return "-";
  const negative = x < 0;
  let [whole, fraction] = Math.abs(x).toFixed(2).split(".");
  if (whole.length > 3) whole = whole.slice(0, -3).replace(/\B(?=(\d{2})+$)/g, ",") + "," + whole.slice(-3);
  const s = scale === "INR" ? whole : `${whole}.${fraction}`;
  return negative ? `(${s})` : s;
}
export const rup = paise => "₹" + fmt(paise, "INR").replace("-", "0");
export const monYear = iso => `${MONTHS[+iso.slice(5, 7) - 1].slice(0, 3)} ${iso.slice(0, 4)}`;
export const monthYear = period => `${MONTHS[period % 100 - 1]} ${Math.floor(period / 100)}`;
export const pstart = period => `${Math.floor(period / 100)}-${String(period % 100).padStart(2, "0")}-01`;
export const fyStart = period => (period % 100 >= 4 ? Math.floor(period / 100) : Math.floor(period / 100) - 1) * 100 + 4;
export const whole = x => { if (!/^-?\d+$/.test(String(x).trim())) throw new Error(`Not a whole number: ${x}`); return Number(x); };
