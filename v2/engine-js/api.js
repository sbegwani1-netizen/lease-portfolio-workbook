/* The /api requests of version 2, answered in the browser as the Python server answers them.
 * Port of backend/app/api_lease.py, api_core.py, common.py and security.py. Uploads arrive as
 * { file: { name, bytes }, ...fields }; downloads are returned as { file: { name, type, bytes } }. */
import { compute } from "./core.js";
import { addMonths, toOrdinal } from "./schedule.js";
import { D } from "./decimal.js";
import { ACCOUNTS, PL_ROLES, LEASE_COST, MTYPES, EVENT_GUIDE, DEFAULT_POLICY, USER_ROLES } from "./rules.js";
import { recalc, approvedEvents, per, pend, padd, fyLabel, policy, plain, MONTHS } from "./ledger.js";
import { DB, now } from "./db.js";
import { CAN, Failure, bad, filled, blank, compare, total, pyFloat, dayMonth, today, hex, pdate, row, diff, verifyChain, context, nameOf, submit, entity, filters, matches, monYear } from "./common.js";
import { monthRoutes, applyMonth } from "./month.js";
import { reportRoutes } from "./reports.js";
import { uploadRoutes } from "./uploads.js";
import { migrationRoutes, approveMigration } from "./migration.js";
import { exportRoutes } from "./exports.js";



// ------------------------------------------------------------ stores
const STORE_FIELDS = ["code", "name", "brand", "format", "region", "state", "city", "cost_centre", "profit_centre", "status", "opened", "closed", "carpet_area", "chargeable_area", "address", "owner", "entity_id"];

function storeValues(d) {
  const o = Object.fromEntries(STORE_FIELDS.filter(k => k in d).map(k => [k, d[k]]));
  for (const k of ["opened", "closed"]) if (k in o) o[k] = pdate(o[k], k);
  for (const k of ["carpet_area", "chargeable_area"]) {
    if (!(k in d)) continue;
    if (blank(o[k])) o[k] = null;
    else {
      const n = Number(o[k]);
      if (!Number.isFinite(n)) throw new Error("Area is not a number");
      if (n < 0) bad("Area cannot be negative");
      o[k] = Math.trunc(n);
    }
  }
  return o;
}

function listStores(c, query) {
  const period = +query.get("period") || 0;
  const balances = period ? c.own("balance", b => b.period === period) : [];
  return c.own("store").sort(compare(s => s.code)).map(s => {
    const mine = new Set(c.own("lease", l => l.store_id === s.id).map(l => l.id));
    const b = balances.filter(x => mine.has(x.lease_id));
    return { ...row(s), leases: c.own("lease", l => l.store_id === s.id && l.status === "ACTIVE").length,
             liability: total(b, x => x.liability), rou: total(b, x => x.rou), deposit: total(b, x => x.dep_face) };
  });
}

function showStore(c, id) {
  const s = c.get("store", id);
  return { ...row(s), lease_list: c.own("lease", l => l.store_id === s.id).sort(compare(l => l.commencement)).map(l => row(l, "terms", "judgement")),
           pending: c.own("approval", a => a.kind === "STORE_CHANGE" && a.ref_id === s.id && a.status === "PENDING").map(a => row(a)) };
}

function newStore(c, d) {
  c.need("make");
  const o = storeValues(d);
  if (!o.code || !o.name) bad("Store code and name are required");
  const owner = entity(c, o.entity_id);
  if (c.own("store", s => s.code === o.code).length) bad(`Store code ${o.code} already exists`, 409);
  const s = c.db.add("store", { company_id: c.cid, ...o, entity_id: owner.id });
  c.log("CREATED", "STORE", s.id, `${s.code} ${s.name}`, { after: o });
  return row(s);
}

function editStore(c, id, d) {
  c.need("make");
  const s = c.get("store", id);
  const [before, after] = diff(Object.fromEntries(STORE_FIELDS.map(k => [k, s[k]])), storeValues(d));
  if (!filled(after)) bad("Nothing has changed");
  if ("entity_id" in after) bad("A store cannot be moved between entities here: terminate and re-create its leases in the new entity");
  submit(c, "STORE_CHANGE", s.id, `Change store ${s.code}: ${Object.keys(after).join(", ")}`, { before, after }, d.reason);
  return { ok: true, message: "Sent for approval" };
}

// ------------------------------------------------------------ leases
export function listLeases(c, query) {
  const period = +query.get("period") || 0, status = query.get("status") || "", f = filters(query);
  const rent = {};
  if (period) for (const d of c.own("due", d => d.period === period && d.category !== "CAM")) rent[d.lease_id] = (rent[d.lease_id] || 0) + d.amount;
  // deposits still held after the lease schedule has run out
  const depositOnly = {};
  if (period) {
    const last = {};
    for (const b of c.own("balance")) if (!last[b.lease_id] || b.period > last[b.lease_id].period) last[b.lease_id] = b;
    for (const [id, b] of Object.entries(last)) if (b.period < period && b.dep_face > 0) depositOnly[id] = b.dep_face;
  }
  const balance = Object.fromEntries(c.own("balance", b => b.period === period).map(b => [b.lease_id, b]));
  const agreements = new Set(c.own("document", x => x.kind === "AGREEMENT").map(x => x.lease_id));
  return c.own("lease").map(l => [l, c.db.byId("store", l.store_id)])
    .filter(([l, s]) => matches(f, l, s) && (!status || l.status === status))
    .sort(compare(([l]) => l.ref))
    .map(([l, s]) => {
      const b = balance[l.id];
      return { id: l.id, ref: l.ref, store_id: s.id, store: s.code, store_name: s.name, brand: s.brand, region: s.region, state: s.state, city: s.city,
               entity_id: l.entity_id, landlord: l.landlord, asset_class: l.asset_class, status: l.status, exemption: l.exemption,
               commencement: l.commencement, end: l.end, lock_in_end: l.lock_in_end, ibr: l.ibr, area: l.area, source: l.source, version: l.version,
               renewal_status: l.renewal_status, rent: rent[l.id] || 0, liability: b ? b.liability : 0, current: b ? b.current : 0, rou: b ? b.rou : 0,
               deposit: b ? b.dep_face : depositOnly[l.id] || 0, agreement: agreements.has(l.id) };
    });
}

function showLease(c, id) {
  const l = c.get("lease", id);
  const users = c.users();
  const versions = c.own("version", v => v.lease_id === l.id).sort((a, b) => b.version - a.version);
  const events = c.own("event", e => e.lease_id === l.id).sort(compare(e => e.date, e => e.id));
  const eventIds = new Set(events.map(e => e.id));
  const latest = versions[0];
  return { ...row(l), store: row(c.db.byId("store", l.store_id)), entity: row(c.db.byId("entity", l.entity_id)),
           maker: nameOf(users, l.maker_id), checker: nameOf(users, l.checker_id),
           events: events.map(e => ({ ...row(e), guide: EVENT_GUIDE[e.type] ?? null, maker: nameOf(users, e.maker_id), checker: nameOf(users, e.checker_id) })),
           versions: versions.map(v => ({ version: v.version, reason: v.reason, engine: v.engine, input_hash: v.input_hash, created_at: v.created_at,
                                          by: nameOf(users, v.created_by), warnings: v.warnings, archived: filled(v.schedule) })),
           warnings: latest ? latest.warnings : [], trace: latest ? latest.trace : [], initial: latest ? latest.initial : null,
           documents: c.own("document", x => x.lease_id === l.id).map(x => ({ ...row(x, "content"), by: nameOf(users, x.uploaded_by) })),
           parent: l.parent_id ? c.db.byId("lease", l.parent_id)?.ref ?? null : null,
           approvals: c.own("approval", a => (a.kind === "LEASE" && a.ref_id === l.id) || (a.kind === "EVENT" && eventIds.has(a.ref_id)))
             .sort((a, b) => a.id - b.id).map(a => ({ ...row(a), maker: nameOf(users, a.maker_id), checker: nameOf(users, a.checker_id) })) };
}

function leaseSchedule(c, id, query) {
  const l = c.get("lease", id);
  const version = +query.get("version") || 0;
  if (version && version !== l.version) {
    const v = c.own("version", v => v.lease_id === l.id && v.version === version)[0] || bad("No such version", 404);
    return { archived: true, version, rows: (v.schedule || []).map(x => ({ period: x[0], liability: x[1], current: x[2], rou: x[3], dep_ac: x[4] })) };
  }
  const byPeriod = {};
  for (const m of c.own("movement", m => m.lease_id === l.id)) (byPeriod[m.period] ||= []).push(m);
  const rows = c.own("balance", b => b.lease_id === l.id).sort((a, b) => a.period - b.period).map(b => {
    const lines = byPeriod[b.period] || [];
    const only = (role, ...types) => total(lines.filter(m => m.role === role && (!types.length || types.includes(m.mtype))), m => m.amount);
    const except = (role, ...types) => total(lines.filter(m => m.role === role && !types.includes(m.mtype)), m => m.amount);
    const buckets = [b.b1, b.b2, b.b3, b.b4, b.b5, b.b6];
    return { period: b.period, liability: b.liability, current: b.current, rou: b.rou, dep_ac: b.dep_ac, dep_face: b.dep_face, rate: b.rate,
             interest: -only("LEASE_LIAB", "INTEREST") || 0, payment: only("LEASE_LIAB", "LEASE_PAYMENT"),
             liab_adj: -except("LEASE_LIAB", "INTEREST", "LEASE_PAYMENT") || 0, depreciation: only("DEP_EXP"),
             rou_adj: except("ROU_GROSS") + except("ROU_ACCDEP", "DEPRECIATION") + except("ROU_ACCIMP"),
             dep_income: -only("INT_INC_DEP") || 0, dep_adj: except("DEPOSIT", "DEPOSIT_INCOME"), expense: only("RENT_ST") + only("RENT_LV"),
             undiscounted: buckets.reduce((a, v) => a + v, 0), buckets };
  });
  const payments = c.own("due", d => d.lease_id === l.id).sort(compare(d => d.date)).map(x => (
    { date: x.date, ps: x.ps, pe: x.pe, amount: x.amount, category: x.category, kind: x.kind, interest: x.interest, principal: x.principal, gst: x.gst, tds: x.tds }));
  return { archived: false, version: l.version, rows, payments };
}

function leaseEntries(c, id, query) {
  const l = c.get("lease", id);
  const frm = +query.get("frm") || 0, to = query.has("to") ? +query.get("to") : 999999;
  const gl = Object.fromEntries(c.own("gl").map(g => [g.role, g]));
  return c.own("movement", m => m.lease_id === l.id && m.period >= frm && m.period <= to)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || a.grp - b.grp || b.amount - a.amount || a.id - b.id)
    .map(m => ({ date: m.date, period: m.period, mtype: m.mtype, label: MTYPES[m.mtype] || m.mtype, role: m.role, gl: gl[m.role]?.code ?? "",
                 account: gl[m.role]?.name ?? m.role, amount: m.amount, src: m.src, ref: m.ref }));
}

// Field-level validation. level: error blocks submission; warn does not.
function checkLease(c, d, final) {
  const out = [];
  const E = (field, message, level = "error") => out.push({ field, message, level });
  const t = d.terms || {}, j = d.judgement || {};
  for (const [k, label] of [["store_id", "Store"], ["landlord", "Landlord"], ["ref", "Agreement reference"], ["commencement", "Accounting commencement date"], ["end", "Accounting lease term end"]])
    if (!d[k]) E(k, `${label} is required`);
  let com, end, lock, rentStart, possession;
  try {
    [com, end, lock, rentStart, possession] = ["commencement", "end", "lock_in_end", "rent_start", "possession_date"].map(k => pdate(d[k]));
  } catch (error) {
    E("commencement", error.detail);
    return out;
  }
  const ex = d.exemption || null;
  if (com && end) {
    if (end <= com) E("end", "Lease term end must be after commencement");
    else if (ex === "SHORT_TERM" && end >= addMonths(com, 12)) E("exemption", "A short-term lease must have a term of 12 months or less at commencement (Appendix A)");
    else if (!ex && end < addMonths(com, 12)) E("exemption", "Term is 12 months or less. Confirm that the short-term exemption is not elected for this asset class", "warn");
  }
  if (ex === "SHORT_TERM" && (t.payments || []).some(p => p.category === "PURCHASE")) E("exemption", "A lease with a purchase option is not a short-term lease (Appendix A)");
  if (com && rentStart && com === rentStart && !j.commencement_basis) E("commencement_basis", "Explain why accounting commencement is the rent commencement date. Commencement is when the asset is available for use");
  if (com && possession && com > possession) E("commencement", "Commencement is later than possession. Rent-free or fit-out time does not delay commencement once the store is available for use", "warn");
  if (final) {
    if (!["yes", "true"].includes(String(j.contains_lease ?? "").toLowerCase())) E("contains_lease", "Complete the lease identification assessment");
    if (!j.commencement_basis) E("commencement_basis", "Record the basis for the commencement date");
    if ((j.term_rationale || "").length < 15) E("term_rationale", "Record why this is the lease term, covering renewal and termination options");
    if (lock && end === lock && !j.lock_in_note) E("lock_in_note", "Lease term equals the lock-in period. Confirm this is a conclusion, not a default");
    if (!ex) {
      const rate = /^\d+$/.test(String(j.ibr_id || "")) ? c.db.byId("ibr", j.ibr_id) : null;
      if (j.rate_type === "IMPLICIT") {
        if ((j.ibr_basis || "").length < 15) E("ibr", "Explain how the rate implicit in the lease was determined");
      } else if (!rate || rate.company_id !== c.cid || rate.status !== "APPROVED") E("ibr", "Choose an approved rate from the IBR master, or use the implicit rate with its basis");
      else if (Math.abs(Number(t.ibr || 0) - rate.rate) > 1e-9) E("ibr", `Rate differs from the approved IBR of ${pyFloat(rate.rate)}%`);
    }
    if (filled(t.deposits) && !j.deposit_basis) E("deposit_basis", "Record how the deposit's initial difference is treated and why");
    if (ex && !j.exemption_basis) E("exemption_basis", "Record the basis for the exemption");
  }
  if (!(filled(t.rent_lines) || filled(t.payments))) E("rent_lines", "Add at least one rent line");
  for (const line of t.rent_lines || []) {
    try {
      if (D(line.amount || 0).lte(0)) E("rent_lines", "Rent amount must be more than zero");
    } catch { E("rent_lines", "Rent amount is not a number"); }
    if (!line.start) E("rent_lines", "Each rent line needs a start date");
  }
  for (const x of t.deposits || []) if (x.amount && blank(x.rate)) E("deposits", "Enter the deposit's own market rate. It is not assumed to equal the IBR");
  const other = d.ref ? c.own("lease", l => l.ref === d.ref)[0] : null;
  if (other && other.id !== d.id) E("ref", "This agreement reference is already used");
  return out;
}

function leaseTerms(c, d) {
  const t = { ...(d.terms || {}), commencement: d.commencement ?? null, end: d.end ?? null, exemption: d.exemption || null };
  if (!("convention" in t)) t.convention = policy(c.company).convention;
  return structuredClone(t);
}

function previewOf(res) {
  const years = {}, paid = {};
  for (const m of res.movements) {
    if (!PL_ROLES.includes(m.role)) continue;
    const fy = fyLabel(per(m.date));
    years[fy] ||= {};
    years[fy][m.role] = (years[fy][m.role] || 0) + m.amount;
  }
  for (const q of res.payments) paid[fyLabel(per(q.date))] = (paid[fyLabel(per(q.date))] || 0) + q.amount;
  const entries = res.movements.filter(m => m.mtype.startsWith("INITIAL") || m.mtype === "DEPOSIT_PAID" || m.mtype === "ADVANCE_PAID")
    .map(m => ({ date: m.date, label: MTYPES[m.mtype] || m.mtype, role: m.role, account: ACCOUNTS[m.role][1], amount: m.amount }));
  const initial = res.initial || {};
  return { liability: String(initial.liability ?? 0), rou: String(initial.rou ?? 0), entries, warnings: res.warnings,
           years: Object.keys(years).sort().map(fy => ({ fy, pl: years[fy], payments: paid[fy] || 0 })),
           total_payments: total(res.payments.filter(q => q.kind !== "EXPENSE"), q => q.amount),
           balances: res.balances.map(b => ({ period: b.period, liability: b.liability, rou: b.rou })).filter((_, i) => i % 3 === 0) };
}

function preview(c, d) {
  const validation = checkLease(c, d, !!d.final);
  let result = null;
  if (d.commencement && d.end && (filled(d.terms?.rent_lines) || filled(d.terms?.payments))) {
    try { result = previewOf(compute(leaseTerms(c, d))); }
    catch (error) { validation.push({ field: "calculation", message: error.message || "Inputs are incomplete", level: "error" }); }
  }
  return { validation, preview: result };
}

const LEASE_FIELDS = ["ref", "landlord", "landlord_pan", "asset_class", "description", "notice_months", "exemption", "area", "parent_id", "renewal_status"];
const LEASE_DATES = ["agreement_date", "possession_date", "available_date", "rent_start", "commencement", "end", "lock_in_end"];
const WHOLE = ["notice_months", "area", "parent_id"];

function saveLease(c, d) {
  c.need("make");
  let l = d.id ? c.get("lease", d.id) : null;
  if (l && !["DRAFT", "REJECTED"].includes(l.status)) bad("Approved leases change only through lease events", 409);
  if (!d.store_id) bad("Choose a store first");
  const s = c.get("store", d.store_id);
  const ref = d.ref || `DRAFT-${hex(3).toUpperCase()}`;
  const taken = c.own("lease", x => x.ref === ref)[0];
  if (taken && (!l || taken.id !== l.id)) bad("This agreement reference is already used", 409);
  if (d.parent_id) c.get("lease", d.parent_id);
  const before = l ? { terms: l.terms, judgement: l.judgement } : null;
  const values = {};
  for (const k of LEASE_FIELDS) if (k in d) values[k] = d[k] === "" ? null : WHOLE.includes(k) && d[k] !== null ? Number(d[k]) : d[k];
  for (const k of LEASE_DATES) if (k in d) values[k] = pdate(d[k], k);
  Object.assign(values, { store_id: s.id, entity_id: s.entity_id, status: "DRAFT", maker_id: c.user.id, ref, terms: leaseTerms(c, d),
                          judgement: structuredClone(d.judgement || {}), ibr: Number(d.terms?.ibr || 0) || null });
  if (l) Object.assign(l, values);
  else l = c.db.add("lease", { company_id: c.cid, source: "NEW", ...values });
  c.log("SAVED DRAFT", "LEASE", l.id, l.ref, { before, after: { terms: l.terms, judgement: l.judgement } });
  let message = "Draft saved";
  if (d.submit) {
    const problems = checkLease(c, { ...d, id: l.id }, true);
    if (problems.some(x => x.level === "error")) bad("Complete the items marked before submitting", 422, { validation: problems });
    let pr;
    try { pr = previewOf(compute(l.terms)); }
    catch (error) { bad(error.message); }
    l.status = "PENDING";
    submit(c, "LEASE", l.id, `New lease ${l.ref} for ${s.code} ${s.name}`, { liability: pr.liability, rou: pr.rou });
    message = "Submitted for approval";
  }
  return { id: l.id, ref: l.ref, status: l.status, message };
}

function dropLease(c, id) {
  c.need("make");
  const l = c.get("lease", id);
  if (!["DRAFT", "REJECTED"].includes(l.status) || l.version) bad("Only drafts can be deleted", 409);
  c.log("DELETED DRAFT", "LEASE", l.id, l.ref);
  c.db.remove("document", x => x.lease_id === l.id);
  c.db.remove("lease", x => x.id === l.id);
  return { ok: true };
}

function leaseNote(c, id, d) {
  c.need("make");
  const l = c.get("lease", id);
  if (!["NOT_DUE", "IN_DISCUSSION", "RENEWED", "NOT_RENEWING"].includes(d.renewal_status)) bad("Unknown renewal status");
  c.log("CHANGED", "LEASE", l.id, l.ref, { before: { renewal_status: l.renewal_status }, after: { renewal_status: d.renewal_status }, reason: d.reason });
  l.renewal_status = d.renewal_status;
  return { ok: true };
}

// ------------------------------------------------------------ events
const ROUTINE = ["LEASE_PAYMENT", "INTEREST", "DEPRECIATION", "DEPOSIT_INCOME", "GST", "TDS", "RESTORATION_UNWIND", "CAM", "EXEMPT_EXPENSE", "EXEMPT_RENT_DUE", "VARIABLE_RENT"];

function simulate(c, l, type, date, data) {
  if (!EVENT_GUIDE[type]) bad("Unknown event type");
  if (!date) bad("Effective date is required");
  if (!["ACTIVE", "TERMINATED", "EXPIRED"].includes(l.status) && !l.version) bad("The lease must be approved before events are recorded");
  const base = approvedEvents(c.db, l.id);
  const event = { ...(data || {}), type, date, id: "NEW", seq: 1e9 };
  if (filled(event.rent_lines)) event.rent_lines = event.rent_lines.map(x => ({ ...x, start: x.start || date }));
  let a, b;
  try { a = compute(l.terms, base); b = compute(l.terms, [...base, event]); }
  catch (error) { bad(error.message); }
  const key = m => `${m.date}|${m.mtype}|${m.role}|${m.ref}`;
  const baseline = {};
  for (const m of a.movements) baseline[key(m)] = (baseline[key(m)] || 0) + m.amount;
  const day = pdate(date);
  const entries = b.movements.filter(m => m.date === day && !ROUTINE.includes(m.mtype) && (baseline[key(m)] || 0) !== m.amount)
    .map(m => ({ label: MTYPES[m.mtype] || m.mtype, role: m.role, account: ACCOUNTS[m.role][1], amount: m.amount }));
  const trace = [...b.trace].reverse().find(t => t.id === "NEW");
  const byYear = pr => Object.fromEntries(pr.years.map(y => [y.fy, y]));
  const fya = byYear(previewOf(a)), fyb = byYear(previewOf(b));
  const cost = y => total(Object.entries(y?.pl || {}).filter(([role]) => LEASE_COST.includes(role)), ([, v]) => v);
  const current = fyLabel(per(day));
  const years = [...new Set([...Object.keys(fya), ...Object.keys(fyb)])].sort().filter(k => k >= current)
    .map(k => ({ fy: k, before: cost(fya[k]), after: cost(fyb[k]), pay_before: fya[k]?.payments || 0, pay_after: fyb[k]?.payments || 0 }));
  const chart = res => res.balances.map(x => [x.period, x.liability]).filter((_, i) => i % 2 === 0);
  const [title, nature, para, new_rate] = EVENT_GUIDE[type];
  return { before: trace ? plain(trace.before) : null, after: trace ? plain(trace.after) : null, entries,
           warnings: b.warnings.filter(w => !a.warnings.includes(w)), years, guide: { title, nature, para, new_rate },
           chart: { before: chart(a), after: chart(b) } };
}

const eventGuide = () => Object.entries(EVENT_GUIDE).map(([type, [title, nature, para, new_rate]]) => ({ type, title, nature, para, new_rate }));

function newEvent(c, id, d) {
  const l = c.get("lease", id);
  const data = Object.fromEntries(Object.entries(d.data || {}).filter(([, v]) => v !== null && v !== ""));
  if (!d.simulate) c.need("make");
  const impact = simulate(c, l, d.type, d.date, data);
  if (d.simulate) return impact;
  if ((d.rationale || "").length < 10) bad("Record the reason and supporting facts for this event");
  const owner = c.db.byId("entity", l.entity_id);
  const day = pdate(d.date);
  if (owner.locked_to && per(day) <= owner.locked_to) bad(`${MONTHS[+day.slice(5, 7) - 1]} ${day.slice(0, 4)} is locked. Use an open period or have the period reopened`, 409);
  if (data.rate && EVENT_GUIDE[d.type][3] && !data.rate_basis) bad("Record the basis for the revised discount rate");
  if (filled(data.rent_lines)) data.rent_lines = data.rent_lines.map(x => ({ ...x, start: x.start || d.date }));
  const e = c.db.add("event", { company_id: c.cid, lease_id: l.id, type: d.type, date: day, status: "PENDING", data: structuredClone(data), rationale: d.rationale,
                                impact: { before: impact.before, after: impact.after, entries: impact.entries }, maker_id: c.user.id });
  submit(c, "EVENT", e.id, `${EVENT_GUIDE[d.type][0]}: lease ${l.ref}, effective ${dayMonth(e.date)}`, { lease_id: l.id, ...e.impact }, d.rationale);
  return { id: e.id, message: "Submitted for approval" };
}

function listEvents(c, query) {
  const users = c.users(), f = filters(query);
  return c.own("event").map(e => { const l = c.db.byId("lease", e.lease_id); return [e, l, c.db.byId("store", l.store_id)]; })
    .filter(([, l, s]) => matches(f, l, s))
    .sort(([a], [b]) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0) || b.id - a.id)
    .map(([e, l, s]) => ({ ...row(e, "data"), title: EVENT_GUIDE[e.type]?.[0] ?? e.type, lease: l.ref, store: s.code, store_name: s.name,
                           maker: nameOf(users, e.maker_id), checker: nameOf(users, e.checker_id) }));
}

// A decimal string rounded to `places` significant digits, ties to even.
function digits(text, places) {
  const [whole, fraction = ""] = text.replace("-", "").split(".");
  const all = whole + fraction, start = all.search(/[1-9]/);
  if (start < 0 || all.length - start <= places) return text;
  const cut = start + places, rest = all.slice(cut), half = "5".padEnd(rest.length, "0");
  let kept = BigInt(all.slice(0, cut));
  if (rest > half || (rest === half && kept % 2n === 1n)) kept += 1n;
  const scale = whole.length - cut;  // power of ten of the last kept digit
  let out = kept.toString();
  if (scale >= 0) out += "0".repeat(scale);
  else { out = out.padStart(1 - scale, "0"); out = `${out.slice(0, scale)}.${out.slice(scale)}`.replace(/\.?0+$/, ""); }
  return (text.startsWith("-") ? "-" : "") + out;
}

// ------------------------------------------------------------ scenarios (never touch the ledger)
function scenario(c, d) {
  let result;
  if (d.kind === "EVENT") {
    const l = c.get("lease", d.lease_id);
    result = simulate(c, l, d.type, d.date, Object.fromEntries(Object.entries(d.data || {}).filter(([, v]) => v !== null && v !== "")));
  } else {
    let one;
    try { one = compute({ ...d.terms, convention: policy(c.company).convention }); }
    catch (error) { bad(error.message.replace(/^Missing input: /, "") || "Complete the inputs"); }
    const n = Math.max(1, Math.min(Math.trunc(Number(d.stores || 1)), 500));
    result = previewOf(one);
    result.stores = n;
    for (const y of result.years) { y.pl = Object.fromEntries(Object.entries(y.pl).map(([k, v]) => [k, v * n])); y.payments *= n; }
    // Python multiplies these outside the engine's 34-digit context, at its default of 28
    result.liability = digits(D(result.liability).mul(n).toString(), 28);
    result.rou = digits(D(result.rou).mul(n).toString(), 28);
  }
  if (d.save) {
    c.need("make");
    const { save, ...input } = d;
    c.db.add("scenario", { company_id: c.cid, name: d.name || "Scenario", lease_id: d.lease_id ?? null, input, result: plain(result), by: c.user.id });
  }
  return result;
}

function listScenarios(c) {
  const users = c.users();
  return c.own("scenario").sort((a, b) => b.id - a.id).slice(0, 50)
    .map(s => ({ id: s.id, name: s.name, lease_id: s.lease_id, by: nameOf(users, s.by), created_at: s.created_at, result: s.result, input: s.input }));
}

// ------------------------------------------------------------ approvals
function listApprovals(c, query) {
  const users = c.users(), status = query.get("status") || "PENDING";
  return c.own("approval", a => status === "ALL" || a.status === status).sort((a, b) => b.id - a.id).slice(0, 300)
    .map(a => ({ ...row(a), maker: nameOf(users, a.maker_id), checker: nameOf(users, a.checker_id), own: a.maker_id === c.user.id }));
}

function applyApproval(c, a) {
  const db = c.db, payload = a.payload || {};
  if (a.kind === "LEASE" || a.kind === "EVENT") {
    let l, res;
    if (a.kind === "LEASE") {
      l = c.get("lease", a.ref_id);
      Object.assign(l, { status: "ACTIVE", checker_id: c.user.id, approved_at: now() });
      res = recalc(db, l, db.byId("entity", l.entity_id), "Initial recognition", c.user.id);
    } else {
      const e = c.get("event", a.ref_id);
      l = c.get("lease", e.lease_id);
      Object.assign(e, { status: "APPROVED", checker_id: c.user.id, approved_at: now() });
      res = recalc(db, l, db.byId("entity", l.entity_id), `${EVENT_GUIDE[e.type][0]} effective ${dayMonth(e.date)}`, c.user.id);
      e.version = l.version;
      if (e.type === "STORE_CLOSED" || e.type === "TERMINATION") {
        const s = db.byId("store", l.store_id);
        const others = db.all("lease", x => x.store_id === s.id && x.id !== l.id && x.status === "ACTIVE").length;
        if (e.type === "STORE_CLOSED" || !others) Object.assign(s, { status: "CLOSED", closed: s.closed || e.date });
      }
    }
    const liability = res.trace.length ? res.trace[res.trace.length - 1].after.liability : res.initial ? res.initial.liability : 0;
    return { version: l.version, liability: String(liability) };
  }
  if (a.kind === "IBR") {
    const rate = c.get("ibr", a.ref_id);
    Object.assign(rate, { status: "APPROVED", checker_id: c.user.id, approved_at: now() });
    for (const o of c.own("ibr", o => o.id !== rate.id && o.valid_from === rate.valid_from && o.tenure_from === rate.tenure_from && o.tenure_to === rate.tenure_to && o.status === "APPROVED"))
      o.status = "SUPERSEDED";
  } else if (a.kind === "STORE_CHANGE") {
    const s = c.get("store", a.ref_id);
    for (const [k, v] of Object.entries(payload.after)) s[k] = k === "opened" || k === "closed" ? pdate(v) : v;
  } else if (a.kind === "GL_MAP") {
    Object.assign(c.get("gl", a.ref_id), { code: payload.after.code, name: payload.after.name });
  } else if (a.kind === "POLICY") {
    c.company.policy = { ...(c.company.policy || {}), ...payload.after };
  } else if (a.kind === "MIGRATION") return approveMigration(c, a);
  else applyMonth(c, a);
  return {};
}

function decide(c, id, d) {
  const a = c.own("approval", a => a.id === Number(id))[0] || bad("Not found", 404);
  const action = d.action;
  if (a.status !== "PENDING") bad("This has already been decided", 409);
  if (action === "WITHDRAW") {
    if (a.maker_id !== c.user.id) bad("Only the person who submitted this can withdraw it", 403);
  } else {
    if (!(a.kind === "POLICY" && c.role === "ADMIN")) c.need("approve");
    if (a.maker_id === c.user.id) bad("You submitted this, so someone else must approve it", 403);
    if (action === "REJECT" && (d.comment || "").length < 5) bad("Give a reason for rejecting");
  }
  let impact = null;
  if (action === "APPROVE") {
    try { impact = applyApproval(c, a); }
    catch (error) { if (error instanceof Failure) throw error; bad(error.message, 409); }
    a.status = "APPROVED";
  } else if (action === "REJECT" || action === "WITHDRAW") {
    a.status = action === "REJECT" ? "REJECTED" : "WITHDRAWN";
    const table = { LEASE: "lease", EVENT: "event", IBR: "ibr", JOURNAL: "batch", PERIOD_LOCK: "period", MIGRATION: "migration" }[a.kind];
    if (table) c.get(table, a.ref_id).status = a.kind === "PERIOD_LOCK" ? "OPEN" : a.kind === "MIGRATION" ? "DRAFT" : a.kind === "LEASE" && action === "WITHDRAW" ? "DRAFT" : "REJECTED";
  } else bad("Choose approve or reject");
  Object.assign(a, { checker_id: c.user.id, comment: d.comment ?? null, decided_at: now() });
  c.log(a.status, a.kind, a.ref_id, a.title, { before: a.payload?.before, after: a.payload?.after, reason: d.comment || a.reason, impact });
  return { ok: true, message: a.status[0] + a.status.slice(1).toLowerCase(), impact };
}

// ------------------------------------------------------------ sign-in details and settings
function me(c) {
  return { user: { id: c.user.id, name: c.user.name, email: c.user.email, must_change: false }, csrf: "local",
           companies: [{ id: c.company.id, name: c.company.name, role: c.role, demo: c.company.is_demo }],
           company: { id: c.company.id, name: c.company.name, demo: c.company.is_demo }, role: c.role, role_name: USER_ROLES[c.role],
           can: Object.fromEntries(Object.entries(CAN).map(([k, v]) => [k, v.includes(c.role)])) };
}

function meta(c) {
  const stores = c.own("store");
  const unique = key => [...new Set(stores.map(s => s[key]).filter(Boolean))].sort();
  const entities = c.own("entity").sort((a, b) => a.id - b.id);
  const locked = Math.max(0, ...entities.map(e => e.locked_to || 0));
  const periods = c.own("movement").map(m => m.period);
  const current = per(today());
  return { entities: entities.map(e => row(e)), brands: unique("brand"), regions: unique("region"), states: unique("state"), formats: unique("format"),
           asset_classes: [...new Set([...c.own("lease").map(l => l.asset_class).filter(Boolean), "Buildings"])].sort(), policy: policy(c.company),
           first: periods.length ? periods.reduce((a, b) => Math.min(a, b)) : current, latest: locked ? Math.min(padd(locked, 1), current) : current, locked,
           roles: USER_ROLES, mtypes: MTYPES, account_roles: Object.fromEntries(Object.entries(ACCOUNTS).map(([k, v]) => [k, v[1]])),
           pending: c.own("approval", a => a.status === "PENDING").length };
}

function settings(c) {
  return { gl: c.own("gl").sort((a, b) => a.id - b.id).map(g => row(g)),
           ibr: c.own("ibr").sort((a, b) => (a.valid_from < b.valid_from ? 1 : a.valid_from > b.valid_from ? -1 : 0) || a.tenure_from - b.tenure_from || b.version - a.version).map(i => row(i)),
           users: c.own("membership").map(m => ({ u: c.db.byId("user", m.user_id), m })).sort(compare(x => x.u.name))
             .map(({ u, m }) => ({ id: u.id, name: u.name, email: u.email, role: m.role, active: true })),
           policy: policy(c.company), entities: c.own("entity").map(e => row(e)) };
}

function matchRates(c, query) {
  const a = pdate(query.get("commencement") || ""), b = pdate(query.get("end") || ""), owner = +query.get("entity_id") || 0;
  if (!a || !b) return [];
  const months = Math.round((toOrdinal(b) - toOrdinal(a)) / 30.4375);
  return c.own("ibr", i => i.status === "APPROVED" && i.valid_from <= a && (!i.valid_to || i.valid_to >= a) && i.tenure_from <= months && i.tenure_to >= months
    && (i.entity_id === null || i.entity_id === owner)).map(i => ({ ...row(i), months }));
}

function newRate(c, d) {
  c.need("make");
  const number = x => blank(x) ? NaN : Number(x);
  const rate = number(d.rate), a = number(d.tenure_from), b = number(d.tenure_to);
  if (!Number.isFinite(rate) || !Number.isInteger(a) || !Number.isInteger(b)) bad("Enter the rate and tenure band");
  if (!(rate > 0 && rate < 50) || a > b || a < 0) bad("Check the rate and tenure band");
  if ((d.methodology || "").length < 15) bad("Describe how the rate was determined");
  const from = pdate(d.valid_from);
  const version = Math.max(0, ...c.own("ibr", i => i.valid_from === from && i.tenure_from === a && i.tenure_to === b).map(i => i.version));
  if (!from) bad("Enter the date the rate applies from");
  const rec = c.db.add("ibr", { company_id: c.cid, entity_id: d.entity_id ? Number(d.entity_id) : null, valid_from: from, valid_to: pdate(d.valid_to), tenure_from: a, tenure_to: b,
                                rate, methodology: d.methodology, environment: d.environment ?? null, version: version + 1, maker_id: c.user.id });
  submit(c, "IBR", rec.id, `IBR ${pyFloat(rate)}% for ${a}-${b} months from ${dayMonth(rec.valid_from)}`, row(rec), d.methodology);
  return { message: "Sent for approval" };
}

function saveSetting(c, what, d) {
  if (what === "gl") {
    if (!["ADMIN", "REVIEWER", "CFO", "PREPARER"].includes(c.role)) bad("Not allowed", 403);
    const g = c.get("gl", d.id);
    if (!d.code || !d.name) bad("GL code and name are required");
    submit(c, "GL_MAP", g.id, `GL mapping for ${ACCOUNTS[g.role][1]}: ${g.code} to ${d.code}`, { before: { code: g.code, name: g.name }, after: { code: d.code, name: d.name } });
  } else if (what === "policy") {
    if (!["ADMIN", "CFO", "REVIEWER"].includes(c.role)) bad("Not allowed", 403);
    const [before, after] = diff(policy(c.company), d.policy || {});
    if (!filled(after)) bad("Nothing has changed");
    submit(c, "POLICY", c.cid, "Accounting policy settings: " + Object.keys(after).join(", "), { before, after }, d.reason);
  } else if (what === "entity") {
    c.need("admin");
    if (!d.code || !d.name) bad("Entity code and name are required");
    const code = d.code.toUpperCase();
    if (c.own("entity", e => e.code === code).length) bad("Entity code already exists", 409);
    const e = c.db.add("entity", { company_id: c.cid, code, name: d.name, cin: d.cin, go_live: pdate(d.go_live) });
    c.log("CREATED", "ENTITY", e.id, e.name);
  } else if (what === "user" || what === "user-remove") {
    bad("Extra users are not supported in this version");
  } else bad("Unknown setting", 404);
  return { message: what === "gl" || what === "policy" ? "Sent for approval" : "Saved" };
}

function search(c, query) {
  const q = (query.get("q") || "").trim().toLowerCase();
  if (q.length < 2) return [];
  const has = (...values) => values.some(v => String(v ?? "").toLowerCase().includes(q));
  const stores = c.own("store", s => has(s.code, s.name, s.city)).slice(0, 6)
    .map(s => ({ kind: "Store", id: s.id, title: `${s.code} ${s.name}`, sub: `${s.city || ""} ${s.state || ""}`, to: `/stores/${s.id}` }));
  const leases = c.own("lease").map(l => [l, c.db.byId("store", l.store_id)]).filter(([l, s]) => has(l.ref, l.landlord, s.code, s.name)).slice(0, 10)
    .map(([l, s]) => ({ kind: "Lease", id: l.id, title: l.ref, sub: `${s.code} ${s.name}, ${l.landlord}`, to: `/leases/${l.id}` }));
  return [...stores, ...leases];
}

function auditLog(c, query) {
  const before = +query.get("before") || 0, limit = Math.min(+query.get("limit") || 100, 500), q = (query.get("q") || "").toLowerCase();
  return c.own("audit", a => (!before || a.id < before) && (!q || [a.label, a.user_name, a.action, a.object].some(v => String(v ?? "").toLowerCase().includes(q))))
    .sort((a, b) => b.id - a.id).slice(0, limit).map(a => row(a));
}

// ------------------------------------------------------------ routing
const ROUTES = [
  ["GET", "auth/me", c => me(c)],
  // There is one company and one user, so these answer as the server does for a user who is not an administrator.
  ["POST", "auth/company", (c, _, q, d) => (+d.id === c.cid ? me(c) : bad("You do not have access to that company", 403))],
  ["POST", "companies", () => bad("Only an administrator can create a company", 403)],
  ["GET", "meta", c => meta(c)],
  ["GET", "settings", c => settings(c)],
  ["GET", "ibr/match", (c, _, q) => matchRates(c, q)],
  ["POST", "ibr", (c, _, q, d) => newRate(c, d)],
  ["POST", "settings/:what", (c, [what], q, d) => saveSetting(c, what, d)],
  ["GET", "stores", (c, _, q) => listStores(c, q)],
  ["GET", "stores/#", (c, [id]) => showStore(c, id)],
  ["POST", "stores", (c, _, q, d) => newStore(c, d)],
  ["PUT", "stores/#", (c, [id], q, d) => editStore(c, id, d)],
  ["GET", "leases", (c, _, q) => listLeases(c, q)],
  ["GET", "leases/#", (c, [id]) => showLease(c, id)],
  ["GET", "leases/#/schedule", (c, [id], q) => leaseSchedule(c, id, q)],
  ["GET", "leases/#/entries", (c, [id], q) => leaseEntries(c, id, q)],
  ["POST", "leases/preview", (c, _, q, d) => preview(c, d)],
  ["POST", "leases", (c, _, q, d) => saveLease(c, d)],
  ["DELETE", "leases/#", (c, [id]) => dropLease(c, id)],
  ["POST", "leases/#/note", (c, [id], q, d) => leaseNote(c, id, d)],
  ["GET", "event-guide", () => eventGuide()],
  ["POST", "leases/#/events", (c, [id], q, d) => newEvent(c, id, d)],
  ["GET", "events", (c, _, q) => listEvents(c, q)],
  ["GET", "approvals", (c, _, q) => listApprovals(c, q)],
  ["POST", "approvals/#", (c, [id], q, d) => decide(c, id, d)],
  ["GET", "search", (c, _, q) => search(c, q)],
  ["GET", "audit/log", (c, _, q) => auditLog(c, q)],
  ["GET", "audit/verify", c => verifyChain(c.db, c.cid)],
  ["POST", "scenarios", (c, _, q, d) => scenario(c, d)],
  ["GET", "scenarios", c => listScenarios(c)],
  ...monthRoutes,
  ...reportRoutes,
  ...uploadRoutes,
  ...migrationRoutes,
  ...exportRoutes,
].map(([method, path, run]) => ({ method, run, pattern: new RegExp(`^/api/${path.replace(/#/g, "(\\d+)").replace(":what", "([^/]+)")}$`) }));

// The first run creates the member, a second identity for self-approval, one company and one entity.
export function createWorkspace(email, db = new DB()) {
  if (db.tables.user.length) return db;
  const name = email.split("@")[0];
  const users = [db.add("user", { email, name }), db.add("user", { email: "self-approval@local", name: `${name} (self-approval)` })];
  const company = db.add("company", { name: "My Company", policy: structuredClone(DEFAULT_POLICY) });
  for (const [role, [code, account]] of Object.entries(ACCOUNTS)) db.add("gl", { company_id: company.id, role, code, name: account });
  db.add("entity", { company_id: company.id, code: "E01", name: "My Company" });
  for (const u of users) db.add("membership", { user_id: u.id, company_id: company.id, role: "CFO" });
  return db;
}

// Answers one request: { status, body }. A request that fails changes nothing.
export function handle(db, method, path, query = "", body = {}) {
  const route = ROUTES.find(r => r.method === method && r.pattern.test(path));
  if (!route) return { status: 501, body: { detail: "This part has not been converted yet" } };
  const work = () => {
    // Approving is recorded as the second identity: there is only one person in this version.
    const second = method === "POST" && (path.endsWith("/rollback") || (/^\/api\/approvals\/\d+$/.test(path) && body?.action !== "WITHDRAW"));
    const c = context(db, second ? 2 : 1);
    const args = route.pattern.exec(path).slice(1);
    return route.run(c, args, new URLSearchParams(query), body || {});
  };
  try {
    const writes = method !== "GET" && !path.endsWith("/preview");
    const result = writes ? db.atomic(work) : work();
    return result?.download ? { status: 200, file: result.download } : { status: 200, body: plain(result) };
  } catch (error) {
    if (error instanceof Failure) return { status: error.status, body: { detail: error.detail } };
    console.error(error);
    return { status: 500, body: { detail: "Something went wrong. Nothing was saved" } };
  }
}
