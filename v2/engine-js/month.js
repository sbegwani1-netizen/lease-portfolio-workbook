/* Rent payments, turnover rent, month-end close and journals. Port of the matching parts of
 * api_lease.py, api_core.py and services/journals.py. File imports and ERP exports are not converted yet. */
import { D } from "./decimal.js";
import { ACCOUNTS, MTYPES } from "./rules.js";
import { per, pend, padd, plain } from "./ledger.js";
import { now } from "./db.js";
import { sha256 } from "./sha256.js";
import { bad, row, pdate, compare, total, filled, filters, matches, scoped, sums, balances, submit, entity, nameOf,
         rup, monYear, monthYear, pstart, dayMonth, hex, whole } from "./common.js";

// ------------------------------------------------------------ rent payments
export function dues(c, f, frm, to) {
  const leases = scoped(c, f);
  const paid = {};
  for (const s of c.own("settlement")) paid[`${s.lease_id} ${s.due_date}`] = (paid[`${s.lease_id} ${s.due_date}`] || 0) + s.amount;
  const rows = c.own("due", d => d.period >= frm && d.period <= to && leases.has(d.lease_id))
    .sort(compare(d => d.date, d => leases.get(d.lease_id).lease.ref));
  // turnover rent accrued from sales is payable too
  if (frm) rows.push(...c.own("charge", x => x.date >= pstart(frm) && x.date <= pend(to) && leases.has(x.lease_id)));
  const groups = new Map();
  for (const d of rows) {
    const { lease: l, store: s } = leases.get(d.lease_id);
    const rcm = l.terms?.taxes?.rcm, key = `${l.id} ${d.date}`;
    if (!groups.has(key))
      groups.set(key, { lease_id: l.id, lease: l.ref, store: s.code, store_name: s.name, landlord: l.landlord, entity_id: l.entity_id, date: d.date,
                        period: per(d.date), rent: 0, gst: 0, tds: 0, net: 0, paid: paid[key] || 0 });
    const x = groups.get(key);
    x.rent += d.amount; x.gst += d.gst; x.tds += d.tds; x.net += d.amount + (rcm ? 0 : d.gst) - d.tds;
  }
  for (const x of groups.values()) x.status = x.paid === x.net ? "PAID" : x.paid ? "PART PAID" : "UNPAID";
  return [...groups.values()];
}

function postSide(c, leaseId, date, mtype, lines, src, ref = null) {
  for (const [role, amount] of lines)
    if (amount) c.db.add("movement", { company_id: c.cid, lease_id: leaseId, date, period: per(date), mtype, role, amount, grp: 0, ref, src });
}

// items: [lease, due date, paid date, amount in paise, utr]. One batch, all or nothing.
export function settle(c, items, source) {
  const tag = hex(8);
  for (const [l, due, paid, amount, utr] of items) {
    if (per(paid) <= c.db.byId("entity", l.entity_id).locked_to) bad(`${l.ref}: payment date ${dayMonth(paid)} is in a locked period`, 409);
    c.db.add("settlement", { company_id: c.cid, lease_id: l.id, date: paid, due_date: due, period: per(paid), amount, utr, source, by: c.user.id, batch: tag });
    postSide(c, l.id, paid, "SETTLEMENT", [["RENT_PAYABLE", amount], ["BANK", -amount]], "CASH", utr);
  }
  return tag;
}

// Confirm that rents were paid as contracted. Skips anything already paid, so repeating it is safe.
function confirmPayments(c, d) {
  c.need("make");
  const only = new Set((d.items || []).map(x => `${whole(x.lease_id)} ${x.date}`));
  const f = d.entity_id ? { entity_id: whole(d.entity_id) } : {};
  const period = whole(d.period);
  const items = dues(c, f, period, period)
    .filter(x => x.net > x.paid && (!only.size || only.has(`${x.lease_id} ${x.date}`)))
    .map(x => [c.db.byId("lease", x.lease_id), x.date, pdate(d.paid_on) || x.date, x.net - x.paid, d.utr ?? null]);
  if (!items.length) bad("Nothing left to confirm for this month", 409);
  const tag = settle(c, items, "CONFIRMED");
  c.log("CONFIRMED PAYMENTS", "PAYMENT", tag, `${items.length} rents for ${monYear(pend(period))}`, { after: { count: items.length, amount: total(items, x => x[3]) } });
  return { count: items.length, message: `${items.length} rent payments confirmed` };
}

// ------------------------------------------------------------ turnover rent
export function turnover(c, entityId, period) {
  const have = new Set(c.own("charge", x => x.role === "RENT_VAR" && x.date === pend(period)).map(x => x.lease_id));
  const sales = Object.fromEntries(c.own("sales", x => x.period === period).map(x => [x.store_id, x.amount]));
  const out = [];
  for (const l of c.own("lease", l => l.entity_id === entityId && ["ACTIVE", "TERMINATED"].includes(l.status) && l.commencement <= pend(period) && l.end >= pstart(period))) {
    const pct = l.judgement?.turnover_pct;
    if (!pct) continue;
    const minimum = total(c.own("due", d => d.lease_id === l.id && d.ps >= pstart(period) && d.ps <= pend(period) && d.category !== "CAM"), d => d.amount);
    const s = sales[l.store_id] ?? null;
    let variable = null;
    if (s !== null) {
      const share = D(s).mul(D(pct)).div(100).toString();
      variable = Math.max(0, Math.trunc(Number(share)) - minimum);
    }
    out.push({ lease_id: l.id, lease: l.ref, pct, sales: s, minimum, variable, posted: have.has(l.id) });
  }
  return out;
}

const halfEven = x => {  // a Dec to the nearest whole number
  const [int, fraction = ""] = x.abs().toString().split(".");
  const up = fraction > "5" || (fraction === "5" && Number(int) % 2 === 1);
  return (x.lt(0) ? -1 : 1) * (Number(int) + (up ? 1 : 0)) || 0;
};

function postTurnover(c, d) {
  c.need("make");
  const e = entity(c, d.entity_id), period = whole(d.period);
  if (period <= e.locked_to) bad("This period is locked", 409);
  let n = 0;
  for (const x of turnover(c, e.id, period)) {
    if (!x.variable || x.posted) continue;
    const l = c.db.byId("lease", x.lease_id), tx = l.terms?.taxes || {}, date = pend(period);
    const [g, w] = ["gst_rate", "tds_rate"].map(k => halfEven(D(x.variable).mul(D(tx[k] || 0)).div(100)));
    c.db.add("charge", { company_id: c.cid, lease_id: l.id, date, role: "RENT_VAR", amount: x.variable, gst: g, tds: w, note: `${x.pct}% of sales less minimum guarantee`, by: c.user.id });
    postSide(c, l.id, date, "VARIABLE_RENT", [["RENT_VAR", x.variable], ["RENT_PAYABLE", -x.variable]], "CHARGE");
    if (g) postSide(c, l.id, date, "GST", [[(tx.gst_recoverable ?? true) ? "GST_ITC" : "GST_EXP", g], [tx.rcm ? "GST_RCM_PAYABLE" : "RENT_PAYABLE", -g]], "CHARGE");
    if (w) postSide(c, l.id, date, "TDS", [["RENT_PAYABLE", w], ["TDS_PAYABLE", -w]], "CHARGE");
    n++;
  }
  c.log("POSTED TURNOVER RENT", "CHARGE", period, `${n} leases, ${monYear(pend(period))}`);
  return { count: n, message: `Turnover rent accrued for ${n} leases` };
}

// ------------------------------------------------------------ journals
const NOT_POSTED = ["OPENING"];

// Ledger for the month less everything already in a live batch: re-running can never double-post.
function pendingLines(c, e, period) {
  const mine = new Set(c.own("lease", l => l.entity_id === e.id).map(l => l.id));
  const want = new Map();
  const add = (x, sign) => {
    const key = JSON.stringify([x.lease_id, x.mtype, x.role]);
    want.set(key, (want.get(key) || 0) + sign * x.amount);
  };
  for (const m of c.own("movement", m => m.period === period && mine.has(m.lease_id) && !NOT_POSTED.includes(m.mtype) && (!e.go_live || m.date >= e.go_live))) add(m, 1);
  const live = new Set(c.own("batch", b => b.entity_id === e.id && b.period === period && b.status !== "REJECTED").map(b => b.id));
  for (const line of c.own("jline", x => live.has(x.batch_id))) add(line, -1);
  return [...want].filter(([, v]) => v).map(([k, v]) => [...JSON.parse(k), v]).sort(compare(x => x[0], x => x[1], x => x[2]));
}

function generate(c, e, period) {
  const want = pendingLines(c, e, period);
  if (!want.length) return null;
  if (total(want, x => x[3])) bad("Ledger for this period does not balance; journals were not generated", 409);
  const seq = Math.max(0, ...c.own("batch", b => b.entity_id === e.id && b.period === period).map(b => b.seq)) + 1;
  const debit = total(want.filter(x => x[3] > 0), x => x[3]);
  const batch = c.db.add("batch", { company_id: c.cid, entity_id: e.id, period, seq, number: `NZ-${e.code}-${period}-${String(seq).padStart(2, "0")}`,
    kind: seq === 1 ? "MONTHLY" : "SUPPLEMENTARY", posting_date: pend(period), debit, credit: debit, lines: want.length,
    hash: sha256(`[${want.map(([l, m, r, v]) => `((${l}, '${m}', '${r}'), ${v})`).join(", ")}]`), maker_id: c.user.id });
  for (const [leaseId, mtype, role, amount] of want)
    c.db.add("jline", { company_id: c.cid, batch_id: batch.id, lease_id: leaseId, mtype, role, amount, version: c.db.byId("lease", leaseId).version });
  return batch;
}

// Voucher lines at lease, store, cost centre, profit centre or entity level.
export function voucher(c, batch, level = "lease") {
  const gl = Object.fromEntries(c.own("gl").map(g => [g.role, g]));
  const lines = c.own("jline", x => x.batch_id === batch.id).map(jl => {
    const l = c.db.byId("lease", jl.lease_id);
    return [jl, l, c.db.byId("store", l.store_id)];
  }).sort(compare(x => x[1].ref, x => x[0].mtype, x => x[0].id));
  const groups = new Map();
  for (const [jl, l, s] of lines) {
    const key = { lease: [s.code, l.ref], store: [s.code, ""], cost_centre: ["", ""], profit_centre: ["", ""], entity: ["", ""] }[level];
    const cc = ["lease", "store", "cost_centre"].includes(level) ? s.cost_centre : "";
    const pc = level !== "entity" ? s.profit_centre : "";
    const sign = jl.amount > 0;
    const id = JSON.stringify([key, cc, pc, jl.mtype, jl.role, sign]);
    if (!groups.has(id)) groups.set(id, { key, cc, pc, mtype: jl.mtype, role: jl.role, sign, amount: 0, calc: new Set() });
    const g = groups.get(id);
    g.amount += jl.amount;
    g.calc.add(`${l.ref}/v${jl.version}`);
  }
  return [...groups.values()]
    .sort(compare(g => g.key[0], g => g.key[1], g => g.cc, g => g.pc, g => g.mtype, g => !g.sign, g => g.role))
    .map((g, i) => ({ line: i + 1, posting_date: batch.posting_date, gl_code: gl[g.role]?.code ?? "UNMAPPED", gl_name: gl[g.role]?.name ?? g.role,
      debit: Math.max(g.amount, 0), credit: Math.max(-g.amount, 0), store: g.key[0], cost_centre: g.cc, profit_centre: g.pc, lease: g.key[1],
      narration: `${MTYPES[g.mtype] || g.mtype} - ${monYear(batch.posting_date)}` + (g.key[1] ? ` - ${g.key[1]}` : ""),
      txn_ref: `${batch.number}/${String(i + 1).padStart(5, "0")}`, calc_ref: g.calc.size === 1 ? [...g.calc][0] : `${g.calc.size} leases`,
      status: batch.status, mtype: g.mtype, role: g.role }));
}

function listJournals(c, query) {
  const entityId = +query.get("entity_id") || 0, period = +query.get("period") || 0;
  const users = c.users();
  return c.own("batch", b => (!entityId || b.entity_id === entityId) && (!period || b.period === period))
    .sort((a, b) => b.period - a.period || a.entity_id - b.entity_id || b.seq - a.seq)
    .map(b => ({ ...row(b), entity: c.db.byId("entity", b.entity_id).name, maker: nameOf(users, b.maker_id), checker: nameOf(users, b.checker_id) }));
}

function generateJournal(c, d) {
  c.need("make");
  const e = entity(c, d.entity_id), period = whole(d.period);
  if (e.locked_to && period <= e.locked_to) bad("This month is locked", 409);
  const b = generate(c, e, period) || bad("Everything for this month is already in a journal batch. Nothing was duplicated", 409);
  b.status = "PENDING";
  submit(c, "JOURNAL", b.id, `Journal batch ${b.number}: ${b.lines} lines`, { debit: b.debit, credit: b.credit, lines: b.lines });
  return { id: b.id, message: `Batch ${b.number} generated and sent for approval` };
}

function showJournal(c, id, query) {
  const b = c.get("batch", id), level = query.get("level") || "entity";
  if (!["lease", "store", "cost_centre", "profit_centre", "entity"].includes(level)) bad("Unknown level");
  const lines = voucher(c, b, level);
  return { ...row(b), lines_out: lines.slice(0, 3000), count: lines.length, debit_total: total(lines, x => x.debit), credit_total: total(lines, x => x.credit) };
}

function markPosted(c, id, d) {
  c.need("make");
  const b = c.get("batch", id);
  if (b.status !== "EXPORTED") bad("Only an exported batch can be marked as posted", 409);
  if (!d.erp_ref) bad("Enter the ERP document number");
  Object.assign(b, { status: "POSTED", erp_ref: String(d.erp_ref).slice(0, 80) });
  c.log("MARKED POSTED", "JOURNAL", b.id, b.number, { after: { erp_ref: b.erp_ref } });
  return { message: "Marked as posted" };
}

// ------------------------------------------------------------ close
const CONTROL = ["ROU_GROSS", "ROU_ACCDEP", "ROU_ACCIMP", "LEASE_LIAB", "DEPOSIT", "DEPOSIT_ECL", "RESTORATION_PROV", "PREPAID", "RENT_EQ"];

function steps(c, e, period) {
  const pe = c.own("period", p => p.entity_id === e.id && p.period === period)[0] || { steps: {}, gl: {}, history: [], status: null };
  const ack = pe.steps || {};
  const f = { entity_id: e.id }, end = pend(period), start = pstart(period);
  const out = [];
  const add = (key, title, status, detail, link = null, manual = false, extra = {}) => {
    if (manual && status === "REVIEW" && key in ack) status = "DONE";
    out.push({ key, title, status, detail, link, manual, ack: ack[key] ?? null, ...extra });
  };
  const leases = c.own("lease", l => l.entity_id === e.id), ids = new Set(leases.map(l => l.id));

  const fresh = leases.filter(l => l.version > 0 && l.commencement >= start && l.commencement <= end).length;
  const events = c.own("event", x => ids.has(x.lease_id) && x.date >= start && x.date <= end);
  const waiting = leases.filter(l => l.status === "PENDING" && l.commencement <= end).length + events.filter(x => x.status === "PENDING").length;
  const approved = events.filter(x => x.status === "APPROVED").length;
  add("changes", "New and modified leases", waiting ? "BLOCKED" : "REVIEW", waiting ? `${fresh} new leases, ${approved} approved events. ${waiting} waiting for approval`
    : `${fresh} new leases and ${approved} approved events in the month`, "events", true);

  const rents = dues(c, f, period, period), unpaid = rents.filter(x => x.status !== "PAID");
  add("payments", "Rent payments", unpaid.length ? "REVIEW" : "DONE", `${rents.length - unpaid.length} of ${rents.length} rents recorded as paid` +
    (unpaid.length ? `. ${unpaid.length} unpaid, ${rup(total(unpaid, x => x.net - x.paid))} stays in landlord payables` : ""), "payments", unpaid.length > 0);

  const tv = turnover(c, e.id, period);
  const missing = tv.filter(x => x.sales === null).length, todo = tv.filter(x => x.variable && !x.posted).length;
  if (tv.length) add("turnover", "Turnover rent", missing || todo ? "REVIEW" : "DONE",
    missing || todo ? `${missing} leases have no sales imported; ${todo} leases have turnover rent to accrue` : `Checked for ${tv.length} leases`, "payments", true);

  const closed = leases.filter(l => l.status === "ACTIVE" && l.end >= end && l.commencement <= end)
    .map(l => [c.db.byId("store", l.store_id), l]).filter(([s]) => s.closed && s.closed <= end);
  const unassessed = closed.filter(([, l]) => !c.own("event", x => x.lease_id === l.id && ["STORE_CLOSED", "ABANDONMENT", "IMPAIRMENT"].includes(x.type) && x.status === "APPROVED").length).map(([s]) => s.code);
  add("closures", "Store closures", closed.length ? "REVIEW" : "DONE", closed.length ? `${closed.length} closed stores still have a lease in force` +
    (unassessed.length ? `; ${unassessed.length} have no assessment recorded (${unassessed.slice(0, 4).join(", ")})` : "") : "No closed store has a lease in force", "alerts", closed.length > 0);

  const b = balances(c, f, period);
  add("deposits", "Security deposits", b.dep_overdue ? "REVIEW" : "DONE", b.dep_overdue ? `${rup(b.dep_overdue)} is past its expected refund date` : "No deposit is past its expected refund date", "deposits", !!b.dep_overdue);

  const eventIds = new Set(c.own("event", x => ids.has(x.lease_id) && x.date <= end).map(x => x.id));
  const pendingApprovals = c.own("approval", a => a.status === "PENDING" && ((a.kind === "LEASE" && ids.has(a.ref_id)) || (a.kind === "EVENT" && eventIds.has(a.ref_id)))).length;

  const s = sums(c, f, { to: period });
  const agree = [[-(s.LEASE_LIAB || 0), b.liability], [(s.ROU_GROSS || 0) + (s.ROU_ACCDEP || 0) + (s.ROU_ACCIMP || 0), b.rou], [s.DEPOSIT || 0, b.dep_ac]];
  const month = sums(c, f, { frm: period, to: period });
  const ok = agree.every(([x, y]) => x === y) && !total(Object.values(month), v => v);
  add("calc", "Depreciation, interest and deposit income", ok ? "DONE" : "BLOCKED", `Depreciation ${rup(month.DEP_EXP || 0)}, interest ${rup(month.INT_EXP || 0)}, deposit income ${rup(-(month.INT_INC_DEP || 0))}. ` +
    (ok ? "Ledger agrees with every lease schedule" : "Ledger does not agree with schedules"), "reports");

  add("impair", "Impairment and deposit loss review", "REVIEW", "Confirm whether any store shows an impairment indicator and whether deposit loss allowances are still adequate", null, true);

  const gl = pe.gl || {};
  const recon = CONTROL.filter(k => s[k] || k in gl).map(k => ({ role: k, name: ACCOUNTS[k][1], ledger: s[k] || 0, gl: gl[k]?.gl ?? null,
    diff: k in gl && gl[k].gl !== null && gl[k].gl !== undefined ? (s[k] || 0) - gl[k].gl : null, note: gl[k]?.note ?? null }));
  const open = recon.filter(x => x.gl === null || (x.diff && !x.note));
  add("gl", "Reconcile with the general ledger", open.length ? "BLOCKED" : "DONE", open.length ? `${open.length} accounts not entered or not explained` : "All control accounts agree or are explained", null, false, { recon });

  const unposted = pendingLines(c, e, period).length;
  const batches = c.own("batch", x => x.entity_id === e.id && x.period === period);
  const notApproved = batches.filter(x => ["DRAFT", "PENDING"].includes(x.status)).length;
  add("journals", "Journal entries", unposted || notApproved ? "BLOCKED" : "DONE", unposted ? "Entries for the month have not all been generated"
    : notApproved ? `${notApproved} batches waiting for approval` : `${batches.filter(x => x.status !== "REJECTED").length} batches approved; nothing left to post`, "journals");

  const done = out.every(x => x.status === "DONE");
  add("lock", "Review and lock the month", pe.status === "LOCKED" ? "DONE" : pe.status === "IN_REVIEW" ? "WAITING" : done ? "READY" : "BLOCKED",
    { LOCKED: "Locked", IN_REVIEW: "With the reviewer" }[pe.status] || (done ? "Ready to submit" : "Complete the steps above first"));

  let changed = null;
  if (pe.status === "LOCKED" && filled(pe.snapshot)) {
    const keys = [...new Set([...Object.keys(pe.snapshot), ...Object.keys(s)])].filter(k => (pe.snapshot[k] || 0) !== (s[k] || 0));
    if (keys.length) changed = Object.fromEntries(keys.map(k => [k, [pe.snapshot[k] || 0, s[k] || 0]]));
  }
  return { period, entity: row(e), status: pe.status || "OPEN", steps: out, history: pe.history || [], ready: done, locked_at: pe.locked_at ?? null,
           changed_since_lock: changed, pending_approvals: pendingApprovals };
}

const periodRow = (c, e, period) => c.own("period", p => p.entity_id === e.id && p.period === period)[0]
  || c.db.add("period", { company_id: c.cid, entity_id: e.id, period });

function showClose(c, query) {
  const e = entity(c, +query.get("entity_id")), period = +query.get("period");
  const out = steps(c, e, period);
  const from = Math.max(e.locked_to ? padd(e.locked_to, -11) : period, e.go_live ? per(e.go_live) : 0) || period;
  const status = Object.fromEntries(c.own("period", p => p.entity_id === e.id).map(p => [p.period, p.status]));
  out.calendar = [];
  for (let k = from; k <= Math.max(padd(e.locked_to || period, 3), period); k = padd(k, 1))
    out.calendar.push({ period: k, status: status[k] || (k <= (e.locked_to || 0) ? "LOCKED" : "OPEN") });
  return out;
}

function doClose(c, d) {
  c.need("make");
  const e = entity(c, d.entity_id), period = whole(d.period), action = d.action;
  const pe = periodRow(c, e, period);
  if (pe.status === "LOCKED" && action !== "REOPEN") bad("This month is locked", 409);
  if (action === "ACK") {
    if ((d.note || "").length < 5) bad("Add a short note of what was reviewed");
    pe.steps = { ...(pe.steps || {}), [d.key]: { by: c.user.name, at: now(), note: d.note } };
    c.log("CONFIRMED STEP", "PERIOD", pe.id, `${monYear(pend(period))}: ${d.key}`, { reason: d.note });
  } else if (action === "GL") {
    const s = sums(c, { entity_id: e.id }, { to: period });
    const gl = { ...(pe.gl || {}) };
    for (const x of d.rows) {
      if (!CONTROL.includes(x.role)) bad("Unknown account");
      const v = x.gl === null || x.gl === undefined || x.gl === "" ? null : Math.trunc(Number(x.gl));
      if (Number.isNaN(v)) throw new Error("GL balance is not a number");
      gl[x.role] = { gl: v, diff: v === null ? null : (s[x.role] || 0) - v, note: x.note || null, by: c.user.name };
    }
    c.log("RECONCILED GL", "PERIOD", pe.id, monYear(pend(period)), { before: pe.gl, after: gl });
    pe.gl = gl;
  } else if (action === "SUBMIT") {
    if (e.locked_to && period !== padd(e.locked_to, 1)) bad(`Close ${monthYear(padd(e.locked_to, 1))} first`, 409);
    if (!steps(c, e, period).ready) bad("Complete every step before submitting", 409);
    pe.status = "IN_REVIEW";
    submit(c, "PERIOD_LOCK", pe.id, `Lock ${monthYear(period)} for ${e.name}`, { period });
  } else if (action === "REOPEN") {
    if ((d.note || "").length < 15) bad("Explain why the month must be reopened");
    if (e.locked_to !== period) bad("Only the latest locked month can be reopened", 409);
    if (pe.status !== "LOCKED") bad("Migrated opening balances cannot be reopened here. Roll back the migration instead", 409);
    submit(c, "PERIOD_REOPEN", pe.id, `Reopen ${monthYear(period)} for ${e.name}`, { period }, d.note);
  } else bad("Unknown action");
  return { ok: true, message: { ACK: "Step confirmed", GL: "Reconciliation saved", SUBMIT: "Submitted to the reviewer", REOPEN: "Reopening request sent for approval" }[action] };
}

// What approving a journal batch, a month lock or a reopening does.
export function applyMonth(c, a) {
  if (a.kind === "JOURNAL") Object.assign(c.get("batch", a.ref_id), { status: "APPROVED", checker_id: c.user.id, approved_at: now() });
  else if (a.kind === "PERIOD_LOCK") {
    const pe = c.get("period", a.ref_id), e = c.db.byId("entity", pe.entity_id);
    if (e.locked_to && pe.period !== padd(e.locked_to, 1)) bad(`Close ${monthYear(padd(e.locked_to, 1))} first`, 409);
    const blocked = steps(c, e, pe.period).steps.filter(s => s.status === "BLOCKED" && s.key !== "lock").map(s => s.title);
    if (blocked.length) bad("These steps changed since submission: " + blocked.join(", "), 409);
    Object.assign(pe, { status: "LOCKED", locked_at: now(), locked_by: c.user.id, snapshot: sums(c, { entity_id: e.id }, { to: pe.period }) });
    e.locked_to = pe.period;
  } else if (a.kind === "PERIOD_REOPEN") {
    const pe = c.get("period", a.ref_id), e = c.db.byId("entity", pe.entity_id);
    if (e.locked_to !== pe.period) bad("Only the latest locked period can be reopened", 409);
    pe.status = "OPEN";
    e.locked_to = padd(pe.period, -1);
    pe.history = [...(pe.history || []), plain({ reopened_at: now(), by: c.user.name, requested_by: a.maker_id, reason: a.reason, snapshot: pe.snapshot })];
  }
}

export const monthRoutes = [
  ["GET", "payments", (c, _, q) => dues(c, filters(q), +q.get("frm") || 0, +q.get("to") || +q.get("frm") || 0)],
  ["POST", "payments/confirm", (c, _, q, d) => confirmPayments(c, d)],
  ["GET", "turnover", (c, _, q) => turnover(c, entity(c, +q.get("entity_id")).id, +q.get("period"))],
  ["POST", "turnover", (c, _, q, d) => postTurnover(c, d)],
  ["GET", "close", (c, _, q) => showClose(c, q)],
  ["POST", "close", (c, _, q, d) => doClose(c, d)],
  ["GET", "journals", (c, _, q) => listJournals(c, q)],
  ["POST", "journals", (c, _, q, d) => generateJournal(c, d)],
  ["GET", "journals/#", (c, [id], q) => showJournal(c, id, q)],
  ["POST", "journals/#/posted", (c, [id], q, d) => markPosted(c, id, d)],
];
