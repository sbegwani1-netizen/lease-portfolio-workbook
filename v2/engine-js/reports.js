/* Dashboard, drill-down, insights, deposit tracker, statutory schedules and the audit registers.
 * Port of api_core.py and services/reports.py. Excel, Word and PDF files are not converted yet. */
import { ACCOUNTS, PL_ROLES, LEASE_COST, CHECKLIST, presentation } from "./rules.js";
import { per, pend, padd, fyLabel, policy, MONTHS } from "./ledger.js";
import { addMonths, toOrdinal, fromOrdinal } from "./schedule.js";
import { now } from "./db.js";
import { bad, compare, total, filled, filters, scoped, sums, balances, lastBalances, rup, fmt, pyRound, monYear, pstart, fyStart, dayMonth, whole } from "./common.js";
import { dues } from "./month.js";

const days = (from, to) => toOrdinal(to) - toOrdinal(from);

// ------------------------------------------------------------ alerts
function nextEscalation(l, on) {
  const out = [];
  for (const line of l.terms?.rent_lines || []) {
    const e = line.esc || {}, every = Math.trunc(Number(e.every_months || 0));
    if ((e.type || "NONE") === "NONE") continue;
    let d = e.first_date ? String(e.first_date).slice(0, 10) : every ? addMonths(String(line.start).slice(0, 10), every) : null;
    const first = d;
    for (let k = 1; d && d <= on && every; k++) d = addMonths(first, every * k, +first.slice(8));
    if (d && d > on && (!l.end || d <= l.end)) out.push([d, e]);
  }
  return out.sort(compare(x => x[0]))[0] || null;
}

function alerts(c, f, on) {
  const held = new Set(c.own("document", x => x.kind === "AGREEMENT").map(x => x.lease_id));
  const days_ = policy(c.company).alert_days;
  const out = [];
  for (const { lease: l, store: s } of scoped(c, f).values()) {
    if (l.status !== "ACTIVE" || !l.commencement || l.commencement > on) continue;
    const add = (kind, date, text, severity = "info") => out.push({ kind, date, days: date ? days(on, date) : null, text, lease_id: l.id, lease: l.ref,
                                                                    store: s.code, store_name: s.name, landlord: l.landlord, severity, renewal: l.renewal_status });
    if (l.end >= on && days(on, l.end) <= days_.expiry) add("EXPIRY", l.end, "Lease term ends", days(on, l.end) <= 60 ? "high" : "medium");
    if (l.notice_months && l.end >= on) {
      const nd = addMonths(l.end, -l.notice_months);
      if (days(on, nd) >= 0 && days(on, nd) <= days_.notice) add("NOTICE", nd, `Last date to give ${l.notice_months} months' notice`, "high");
    }
    if (l.lock_in_end && days(on, l.lock_in_end) >= 0 && days(on, l.lock_in_end) <= days_.lock_in) add("LOCK_IN", l.lock_in_end, "Lock-in ends", "medium");
    const next = nextEscalation(l, on);
    if (next && days(on, next[0]) <= days_.escalation) add("ESCALATION", next[0], `Rent rises ${next[1].value}${next[1].type === "PCT" ? "%" : " rupees"}`);
    if (l.end >= on && !held.has(l.id)) add("AGREEMENT", null, "Agreement not uploaded");
    if (s.closed && s.closed <= on && l.end >= on) add("CLOSED_ACTIVE", s.closed, "Store closed but lease still in force", "high");
  }
  return out.sort(compare(a => a.date || "9999", a => a.lease));
}

// ------------------------------------------------------------ cash actually paid, split using the matching contractual payment
function cash(c, f, frm, to) {
  const leases = scoped(c, f);
  const paid = c.own("settlement", s => s.period >= frm && s.period <= to && leases.has(s.lease_id));
  const o = { principal: 0, interest: 0, day1: 0, exempt: 0, variable: 0, cam: 0, gst: 0, tds: 0, paid: 0 };
  if (!paid.length) return o;
  const lo = paid.reduce((a, s) => s.due_date < a ? s.due_date : a, paid[0].due_date);
  const hi = paid.reduce((a, s) => s.due_date > a ? s.due_date : a, paid[0].due_date);
  const due = {};
  const note = d => (due[`${d.lease_id} ${d.date}`] ||= []).push(d);
  c.own("due", d => leases.has(d.lease_id) && d.date >= lo && d.date <= hi).forEach(note);
  // turnover rent: same shape as a contractual payment
  c.own("charge", d => d.date >= lo && d.date <= hi).forEach(d => note({ ...d, kind: "EXPENSE", category: "VARIABLE", interest: 0 }));
  const rcm = new Set(c.own("lease", l => l.terms?.taxes?.rcm).map(l => l.id));
  for (const s of paid) {
    o.paid += s.amount;
    const matched = due[`${s.lease_id} ${s.due_date}`];
    if (!matched) { o.variable += s.amount; continue; }
    const net = total(matched, d => d.amount + (rcm.has(s.lease_id) ? 0 : d.gst) - d.tds);
    for (const d of matched) {
      const share = v => s.amount === net ? v : net ? pyRound(v * s.amount / net) : 0;
      if (d.kind === "LIAB") {
        const i = share(d.interest);
        o.interest += i; o.principal += share(d.amount) - i;
      } else o[{ ROU: "day1", EXEMPT: "exempt" }[d.kind] || (d.category === "CAM" ? "cam" : "variable")] += share(d.amount);
      o.gst += rcm.has(s.lease_id) ? 0 : share(d.gst);
      o.tds += share(d.tds);
    }
  }
  return o;
}

// ------------------------------------------------------------ deposits
export function deposits(c, query, f = filters(query), period = +query.get("period") || 0) {
  const leases = scoped(c, f), end = pend(period);
  const ecl = sums(c, f, { to: period, by: ["lease_id"], roles: ["DEPOSIT_ECL"] });
  const income = sums(c, f, { frm: fyStart(period), to: period, by: ["lease_id"], roles: ["INT_INC_DEP"] });
  return [...lastBalances(c, period)].filter(([id, b]) => b.dep_face > 0 && leases.has(id))
    .map(([id, b]) => [b, leases.get(id)]).sort(compare(x => x[1].lease.ref))
    .map(([b, { lease: l, store: s }]) => {
      const v = c.own("version", v => v.lease_id === l.id && v.version === l.version)[0];
      let held = v.initial?.deps || [];
      for (const t of v.trace || []) if (t.date <= end && filled(t.deps)) held = t.deps;
      const refund = held.length ? fromOrdinal(Math.max(...held.map(q => Math.trunc(q.refund) - 1))) : null;
      const late = !!(refund && refund < end);
      return { lease_id: l.id, lease: l.ref, store: s.code, store_name: s.name, landlord: l.landlord, store_status: s.status, lease_status: l.status,
               face: b.dep_face, amortised: b.dep_ac, ecl: -(ecl[l.id] || 0) || 0, income: -(income[l.id] || 0) || 0,
               rate: held.length ? Number(held[0].rate) * 100 : null, refund, overdue_days: late ? days(refund, end) : 0,
               flag: s.closed && s.closed <= end ? "Store closed, deposit not recovered" : late ? "Past expected refund date" : "" };
    });
}

// ------------------------------------------------------------ dashboard
function dashboard(c, query) {
  const f = filters(query), period = whole(query.get("period"));
  const frm = +query.get("frm") || fyStart(period);
  const on = pend(period), prior = padd(period, -12);
  const A = sums(c, f, { to: period }), B0 = sums(c, f, { to: prior });
  const b = balances(c, f, period), bp = balances(c, f, prior);
  const pl = sums(c, f, { frm, to: period, roles: PL_ROLES }), pp = sums(c, f, { frm: padd(frm, -12), to: prior, roles: PL_ROLES });
  const now_ = cash(c, f, frm, period), then = cash(c, f, padd(frm, -12), prior);
  const bank = sums(c, f, { frm, to: period, by: ["mtype"], roles: ["BANK"] }), bankPrior = sums(c, f, { frm: padd(frm, -12), to: prior, by: ["mtype"], roles: ["BANK"] });
  const rent = z => z.principal + z.interest + z.day1 + z.exempt + z.variable;
  const g = (d, k) => d[k] || 0;
  const t = (key, label, value, prior = null, roles = null, kind = "B") => ({ key, label, value, prior, roles, kind });
  const advance = total(Object.values(sums(c, f, { to: period, by: ["lease_id"], roles: ["RENT_PAYABLE"] })).filter(v => v > 0), v => v) + g(A, "PREPAID");
  const neg = v => -v || 0;
  const bs = [t("gross", "Gross ROU assets", g(A, "ROU_GROSS"), g(B0, "ROU_GROSS"), "ROU_GROSS"),
    t("accdep", "Accumulated depreciation", neg(g(A, "ROU_ACCDEP")), neg(g(B0, "ROU_ACCDEP")), "ROU_ACCDEP"),
    t("accimp", "Accumulated impairment", neg(g(A, "ROU_ACCIMP")), neg(g(B0, "ROU_ACCIMP")), "ROU_ACCIMP"),
    t("rou", "Net ROU assets", b.rou, bp.rou, "ROU_GROSS,ROU_ACCDEP,ROU_ACCIMP"),
    t("liab", "Total lease liabilities", b.liability, bp.liability, "LEASE_LIAB"),
    t("cur", "Current lease liabilities", b.current, bp.current, null, "S:current"),
    t("noncur", "Non-current lease liabilities", b.liability - b.current, bp.liability - bp.current, null, "S:noncurrent"),
    t("depface", "Security deposits, contractual", b.dep_face, bp.dep_face, null, "S:dep_face"),
    t("depac", "Security deposits, amortised cost", g(A, "DEPOSIT"), g(B0, "DEPOSIT"), "DEPOSIT"),
    t("ecl", "Deposit loss allowance", neg(g(A, "DEPOSIT_ECL")), neg(g(B0, "DEPOSIT_ECL")), "DEPOSIT_ECL"),
    t("adv", "Advance rent and prepayments", advance, null, "RENT_PAYABLE,PREPAID"),
    t("prov", "Restoration provisions", neg(g(A, "RESTORATION_PROV")), neg(g(B0, "RESTORATION_PROV")), "RESTORATION_PROV")];
  const P = (key, label, roles, s = 1) => t(key, label, total(roles, x => g(pl, x)) * s || 0, total(roles, x => g(pp, x)) * s || 0, roles.join(","), "P");
  const pls = [P("dep", "ROU depreciation", ["DEP_EXP"]), P("int", "Interest on lease liabilities", ["INT_EXP"]), P("inc", "Interest income on deposits", ["INT_INC_DEP"], -1),
    P("st", "Short-term lease expense", ["RENT_ST"]), P("lv", "Low-value lease expense", ["RENT_LV"]), P("var", "Variable lease expense", ["RENT_VAR"]),
    P("gl", "(Gain) / loss on modification and termination", ["GAIN_LOSS"]), P("imp", "Impairment expense", ["IMPAIRMENT_LOSS"]), P("tot", "Total lease accounting cost", LEASE_COST)];
  const buckets = x => [1, 2, 3, 4, 5, 6].map(i => x[`b${i}`]);
  const C = (key, label, value, prior, kind = "C") => t(key, label, value, prior, null, kind);
  const cf = [C("paid", "Rent paid to landlords", rent(now_), rent(then)), C("prin", "Principal repaid", now_.principal, then.principal), C("intp", "Interest paid", now_.interest, then.interest),
    C("dpaid", "Security deposits paid", neg(g(bank, "DEPOSIT_PAID")), neg(g(bankPrior, "DEPOSIT_PAID"))), C("dref", "Security deposits refunded", g(bank, "DEPOSIT_REFUND"), g(bankPrior, "DEPOSIT_REFUND")),
    C("n12", "Lease payments due in next 12 months", b.b1, bp.b1, "S:b1"), C("und", "Undiscounted future lease payments", total(buckets(b), v => v), total(buckets(bp), v => v), "S:undiscounted"),
    C("d12", "Deposits recoverable in next 12 months", b.dep_current, null, "S:dep_current")];
  // operations
  const leases = scoped(c, f);
  const all = [...leases.values()];
  const active = all.filter(({ lease: l }) => ["ACTIVE", "TERMINATED", "EXPIRED"].includes(l.status) && l.commencement && l.commencement <= on && l.end >= on);
  const stores = [...new Map(all.map(x => [x.store.id, x.store])).values()];
  const from = pstart(frm), al = alerts(c, f, on);
  const count = kind => al.filter(a => a.kind === kind).length;
  const unpaid = dues(c, f, period, period).filter(x => x.status !== "PAID");
  const held = lastBalances(c, period);
  const ops = { stores: stores.filter(s => (!s.opened || s.opened <= on) && (!s.closed || s.closed > on)).length, leases: active.length,
    new_stores: stores.filter(s => s.opened && from <= s.opened && s.opened <= on).length, closed: stores.filter(s => s.closed && from <= s.closed && s.closed <= on).length,
    expiry: count("EXPIRY"), lock_in: count("LOCK_IN"), escalation: count("ESCALATION"), notice: count("NOTICE"),
    renewal: al.filter(a => a.kind === "EXPIRY" && ["NOT_DUE", "IN_DISCUSSION"].includes(a.renewal)).length,
    approvals: c.own("approval", a => a.status === "PENDING").length, agreements: count("AGREEMENT"), closed_active: count("CLOSED_ACTIVE"),
    unpaid: unpaid.length, unpaid_amount: total(unpaid, x => x.net - x.paid), deposits_overdue: b.dep_overdue,
    deposit_closed: all.filter(({ lease: l, store: s }) => s.closed && s.closed <= on && held.get(l.id)?.dep_face).length };
  ops.unreconciled = total(c.own("period", p => p.period === period), p => Object.values(p.gl || {}).filter(v => v.diff && !v.note).length);
  // trends
  const m0 = padd(period, -11);
  const trendSums = sums(c, f, { frm: m0, to: period, by: ["period", "role"], roles: [...LEASE_COST, "INT_INC_DEP"] });
  const pay = {};
  for (const d of c.own("due", d => d.period >= m0 && d.period <= padd(period, 12) && d.category !== "CAM" && leases.has(d.lease_id))) pay[d.period] = (pay[d.period] || 0) + d.amount;
  const monthly = c.own("balance", x => x.period >= m0 && x.period <= period && leases.has(x.lease_id));
  const trend = Array.from({ length: 12 }, (_, i) => {
    const k = padd(m0, i), rows = monthly.filter(x => x.period === k);
    return { period: k, depreciation: trendSums[`${k}|DEP_EXP`] || 0, interest: trendSums[`${k}|INT_EXP`] || 0,
             other: total(LEASE_COST.filter(x => x !== "DEP_EXP" && x !== "INT_EXP"), x => trendSums[`${k}|${x}`]), rent: pay[k] || 0,
             liability: total(rows, x => x.liability), rou: total(rows, x => x.rou) };
  });
  const upcoming = Array.from({ length: 12 }, (_, i) => ({ period: padd(period, i + 1), rent: pay[padd(period, i + 1)] || 0 }));
  const byState = {};
  for (const x of c.own("balance", x => x.period === period && x.rou > 0 && leases.has(x.lease_id))) {
    const state = leases.get(x.lease_id).store.state || "Not set";
    byState[state] ||= { state, liability: 0, leases: 0 };
    byState[state].liability += x.liability; byState[state].leases += 1;
  }
  return { period, frm, label: fyLabel(period), bs, pl: pls, cash: cf, ops, trend, upcoming,
           states: Object.values(byState).sort((a, b) => b.liability - a.liability), maturity: buckets(b), wavg_rate: b.wavg_rate, prior_period: prior,
           contract_rent: total(Array.from({ length: 24 }, (_, i) => padd(frm, i)).filter(k => k <= period), k => pay[k]) };
}

// Lease-level make-up of any reported number.
function drill(c, query) {
  const f = filters(query), kind = query.get("kind") || "B", to = +query.get("to") || 0, frm = +query.get("frm") || 0;
  const roles = (query.get("roles") || "").split(",").filter(r => r in ACCOUNTS), mtypes = query.get("mtypes") || "";
  let v = {};
  if (kind.startsWith("S:")) {
    const k = kind.slice(2);
    const column = { current: b => b.current, noncurrent: b => b.liability - b.current, b1: b => b.b1, dep_current: b => b.dep_current, dep_face: b => b.dep_face,
                     undiscounted: b => b.b1 + b.b2 + b.b3 + b.b4 + b.b5 + b.b6 }[k] || bad("Unknown figure");
    for (const b of c.own("balance", b => b.period === to)) if (column(b)) v[b.lease_id] = column(b);
    if (k === "dep_face" || k === "dep_current")
      for (const [id, b] of lastBalances(c)) if (b.period < to && b.dep_face > 0) v[id] = k === "dep_face" ? b.dep_face : b.dep_ac;
  } else {
    for (const [key, a] of Object.entries(sums(c, f, { frm: frm || null, to, by: ["lease_id", "mtype"], roles }))) {
      const [id, m] = key.split("|");
      if (!mtypes || mtypes.split(",").includes(m)) v[id] = (v[id] || 0) + a;
    }
  }
  return [...scoped(c, f).values()].filter(({ lease: l }) => v[l.id])
    .map(({ lease: l, store: s }) => ({ lease_id: l.id, lease: l.ref, store: s.code, store_name: s.name, state: s.state, status: l.status, amount: v[l.id] }))
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
}

function insights(c, query) {
  const f = filters(query), period = whole(query.get("period")), a = fyStart(period);
  const n = (Math.floor(period / 100) - Math.floor(a / 100)) * 12 + period % 100 - a % 100 + 1;
  const cost = sums(c, f, { frm: a, to: period, by: ["lease_id", "role"], roles: [...LEASE_COST, "CAM_EXP"] });
  const rent = {}, sales = {};
  for (const d of c.own("due", d => d.ps >= pstart(a) && d.ps <= pend(period))) rent[d.lease_id] = (rent[d.lease_id] || 0) + d.amount;
  for (const x of c.own("sales", x => x.period >= a && x.period <= period)) sales[x.store_id] = (sales[x.store_id] || 0) + x.amount;
  const byStore = new Map();
  for (const { lease: l, store: s } of scoped(c, f).values()) {
    if (!(l.version > 0)) continue;
    if (!byStore.has(s.id)) byStore.set(s.id, { store_id: s.id, store: s.code, name: s.name, brand: s.brand, state: s.state, city: s.city, format: s.format,
                                                 area: s.chargeable_area, accounting: 0, rent: 0, sales: sales[s.id] ?? null, status: s.status });
    byStore.get(s.id).rent += rent[l.id] || 0;
  }
  for (const [key, v] of Object.entries(cost)) {
    const storeId = c.db.byId("lease", key.split("|")[0]).store_id;
    if (byStore.has(storeId)) byStore.get(storeId).accounting += v;
  }
  const rows = [...byStore.values()].map(x => ({ ...x, rent_psf: x.area ? x.rent / 100 / n / x.area : null, rent_to_sales: x.sales ? x.rent / x.sales * 100 : null }));
  return { months: n, rows: rows.sort((x, y) => y.rent - x.rent) };
}

// ------------------------------------------------------------ statutory schedules
export const ADD = ["INITIAL_LIABILITY", "INITIAL_PREPAID", "INITIAL_DIRECT_COST", "INITIAL_INCENTIVE", "INITIAL_RESTORATION", "INITIAL_DAY1_PAYMENT", "DEPOSIT_PAID"];
const REM = ["REMEASURE_MOD", "REMEASURE_TERM", "REMEASURE_INDEX", "RESTORATION_REMEASURE", "DEPOSIT_REVISED"];
const DEL = ["PARTIAL_TERMINATION", "TERMINATION", "EXPIRY"];

const line = (label, roles, mtypes, values, sign = 1, kind = "move") => ({ label, roles, mtypes, values: values.map(v => v * sign || 0), kind, sign });

// cols: column keys. op["role|col"], mv["role|mtype|col"]. spec: [[label, mtypes]]. Unlisted mtypes surface as 'Other'.
function movementTable(cols, op, mv, spec, roles, sign = 1) {
  const rows = [line("Opening balance", roles, null, cols.map(c => total(roles, r => op[`${r}|${c}`])), sign, "open")];
  const used = new Set();
  const moved = mtypes => cols.map(c => total(roles, r => total(mtypes, m => mv[`${r}|${m}|${c}`])));
  for (const [label, mtypes] of spec) {
    mtypes.forEach(m => used.add(m));
    rows.push(line(label, roles, mtypes, moved(mtypes), sign));
  }
  const rest = [...new Set(Object.entries(mv).filter(([k, v]) => { const [r, m] = k.split("|"); return roles.includes(r) && !used.has(m) && v; }).map(([k]) => k.split("|")[1]))].sort();
  if (rest.length) rows.push(line("Other movements", roles, rest, moved(rest), sign));
  const kept = rows.filter(r => r.kind === "open" || r.values.some(v => v));
  kept.push(line("Closing balance", roles, null, cols.map((_, i) => total(kept, x => x.values[i]) * sign), sign, "close"));
  return kept;
}

export function build(c, f, frm, to) {
  const pol = policy(c.company);
  const op1 = sums(c, f, { to: padd(frm, -1), by: ["role", "asset_class"] });
  const mv1 = sums(c, f, { frm, to, by: ["role", "mtype", "asset_class"] });
  const found = [...new Set([...Object.entries(op1), ...Object.entries(mv1)].filter(([k, v]) => v && k.startsWith("ROU")).map(([k]) => k.split("|").pop()))].sort();
  const classes = found.length ? found : ["Buildings"];
  const op = {}, mv = {};
  for (const [k, v] of Object.entries(op1)) {
    const [r] = k.split("|");
    op[k] = v; op[`${r}|T`] = (op[`${r}|T`] || 0) + v;
  }
  for (const [k, v] of Object.entries(mv1)) {
    const [r, m] = k.split("|");
    mv[k] = v; mv[`${r}|${m}|T`] = (mv[`${r}|${m}|T`] || 0) + v;
  }
  const cols = [...classes, "T"];
  const b0 = balances(c, f, padd(frm, -1)), b1 = balances(c, f, to);
  const totals = Object.entries(mv).filter(([k]) => k.endsWith("|T"));
  const moved = role => total(totals.filter(([k]) => k.startsWith(role + "|")), ([, v]) => v);
  const pl = Object.fromEntries(PL_ROLES.map(r => [r, moved(r)]));
  const close = r => (op[`${r}|T`] || 0) + moved(r);
  const m = (role, mtype) => mv[`${role}|${mtype}|T`] || 0;
  const csh = cash(c, f, frm, to);
  const other = Object.fromEntries(["ADVANCE_PAID", "INITIAL_DIRECT_COST", "INITIAL_INCENTIVE", "DEPOSIT_PAID", "DEPOSIT_REFUND", "DEPOSIT_COUPON", "TERMINATION", "RESTORATION_SETTLED"].map(k => [k, -m("BANK", k) || 0]));
  const mg = ["Balances migrated", ["OPENING"]], disposals = ["Disposals, terminations and expiries", DEL];
  const rou = { columns: [...classes, "Total"],
    gross: movementTable(cols, op, mv, [mg, ["Additions", ADD], ["Modifications and remeasurements", REM], disposals], ["ROU_GROSS"]),
    accdep: movementTable(cols, op, mv, [mg, ["Depreciation for the period", ["DEPRECIATION"]], disposals], ["ROU_ACCDEP"], -1),
    accimp: movementTable(cols, op, mv, [mg, ["Impairment recognised", ["IMPAIRMENT"]], ["Impairment reversed", ["IMPAIRMENT_REVERSAL"]], disposals], ["ROU_ACCIMP"], -1) };
  const net = at => cols.map((_, i) => at(rou.gross).values[i] - at(rou.accdep).values[i] - at(rou.accimp).values[i]);
  rou.net = net(t => t[t.length - 1]);
  rou.net_open = net(t => t[0]);
  const T = ["T"];
  const liab = movementTable(T, op, mv, [mg, ["New leases", ["INITIAL_LIABILITY"]], ["Interest accrued", ["INTEREST"]], ["Lease payments due", ["LEASE_PAYMENT"]], ["Modifications and remeasurements", REM], ["Terminations", DEL]], ["LEASE_LIAB"], -1);
  const dep = movementTable(T, op, mv, [mg, ["Deposits paid (fair value)", ["DEPOSIT_PAID"]], ["Interest income", ["DEPOSIT_INCOME"]], ["Contractual interest received", ["DEPOSIT_COUPON"]], ["Refunds", ["DEPOSIT_REFUND"]],
    ["Adjusted against rent", ["DEPOSIT_ADJUST_RENT"]], ["Forfeited", ["DEPOSIT_FORFEIT"]], ["Recovery date revised", ["DEPOSIT_REVISED"]]], ["DEPOSIT"]);
  const ecl = movementTable(T, op, mv, [mg, ["Charge / (release)", ["ECL_MOVEMENT"]]], ["DEPOSIT_ECL"], -1);
  const prov = movementTable(T, op, mv, [mg, ["Recognised on new leases", ["INITIAL_RESTORATION"]], ["Unwinding of discount", ["RESTORATION_UNWIND"]], ["Change in estimate", ["RESTORATION_REMEASURE"]], ["Settled", ["RESTORATION_SETTLED"]], ["Released", ["RESTORATION_RELEASE"]]], ["RESTORATION_PROV"], -1);
  const adv = movementTable(T, op, mv, [mg, ["Advance rent paid", ["ADVANCE_PAID"]], ["Transferred to ROU", ["INITIAL_PREPAID"]], ["Deposit difference before commencement", ["DEPOSIT_PAID"]], ["Exempt leases: rent due", ["EXEMPT_RENT_DUE"]], ["Exempt leases: rent expensed", ["EXEMPT_EXPENSE"]]], ["PREPAID", "RENT_EQ"]);
  const payableBy = Object.values(sums(c, f, { to, by: ["lease_id"], roles: ["RENT_PAYABLE"] }));
  const advanceDue = total(payableBy.filter(v => v > 0), v => v), payable = -total(payableBy.filter(v => v < 0), v => v) || 0;
  const pr = presentation(pstart(fyStart(to)), pol);
  const out_ = csh.principal + csh.interest + csh.day1 + csh.exempt + csh.variable + other.ADVANCE_PAID;
  const buckets = x => [1, 2, 3, 4, 5, 6].map(i => x[`b${i}`]);
  const undiscounted = total(buckets(b1), v => v);
  const day = iso => dayMonth(iso);
  const lastOf = table => table[table.length - 1].values[0];
  const neg = v => -v || 0;
  const out = {
    from_: frm, to, label: `${day(pstart(frm))} to ${day(pend(to))}`, as_at: pend(to), presentation: pr,
    rou, liability: liab, deposits: dep, ecl, provision: prov, advances: adv, advance_rent_paid: advanceDue, landlord_payable: payable,
    split: { current: b1.current, non_current: b1.liability - b1.current, total: b1.liability, prior_current: b0.current, prior_non_current: b0.liability - b0.current, prior_total: b0.liability },
    deposit_split: { current: b1.dep_current, non_current: b1.dep_ac - b1.dep_current, face: b1.dep_face, overdue: b1.dep_overdue },
    maturity: { buckets: [b1.b1, b1.b2 + b1.b3 + b1.b4 + b1.b5, b1.b6], detail: buckets(b1), total: undiscounted, discount: undiscounted - b1.liability, carrying: b1.liability, prior: buckets(b0) },
    pl: PL_ROLES.filter(r => pl[r]).map(r => ({ role: r, label: ACCOUNTS[r][1], amount: pl[r], line: pr.map[r] || "" })),
    pl_total: total(LEASE_COST, r => pl[r]), exempt_commit: b1.exempt_commit, wavg_rate: b1.wavg_rate,
    cash: { principal: csh.principal, interest: csh.interest, financing: csh.principal + csh.interest, day1: csh.day1, exempt: csh.exempt, variable: csh.variable, advance: other.ADVANCE_PAID,
            total: out_, cam: csh.cam, gst: csh.gst, tds: csh.tds, deposits_paid: other.DEPOSIT_PAID, deposits_refunded: neg(other.DEPOSIT_REFUND), paid: csh.paid },
    financing: [["Opening lease liabilities", b0.liability], ["Cash flows: principal", neg(csh.principal)], ["Cash flows: interest", neg(csh.interest)], ["Interest accrued (non-cash)", pl.INT_EXP],
      ["New leases (non-cash)", -m("LEASE_LIAB", "INITIAL_LIABILITY") - m("LEASE_LIAB", "OPENING") || 0],
      ["Modifications, remeasurements and terminations (non-cash)", neg(total([...REM, ...DEL], x => m("LEASE_LIAB", x)))],
      ["Lease payments due but not paid, net of earlier dues paid", neg(m("LEASE_LIAB", "LEASE_PAYMENT") - csh.principal - csh.interest)],
      ["Closing lease liabilities", b1.liability]].map(([label, amount]) => ({ label, amount })),
    para53: [["53(a)", "Depreciation of right-of-use assets", pl.DEP_EXP], ["53(b)", "Interest expense on lease liabilities", pl.INT_EXP], ["53(c)", "Expense for short-term leases", pl.RENT_ST],
      ["53(d)", "Expense for leases of low-value assets", pl.RENT_LV], ["53(e)", "Variable lease payments not in lease liabilities", pl.RENT_VAR], ["53(f)", "Income from subleasing", 0],
      ["53(g)", "Total cash outflow for leases", out_], ["53(h)", "Additions to right-of-use assets", total(ADD, x => m("ROU_GROSS", x))], ["53(i)", "Gains or losses from sale and leaseback", 0],
      ["53(j)", "Closing carrying amount of right-of-use assets", rou.net[rou.net.length - 1]]],
    checks: [["ROU asset per ledger equals lease schedules", rou.net[rou.net.length - 1], b1.rou], ["Lease liability per ledger equals lease schedules", neg(close("LEASE_LIAB")), b1.liability],
      ["Security deposits per ledger equal deposit schedules", close("DEPOSIT"), b1.dep_ac], ["All movements balance (debits equal credits)", total(totals, ([, v]) => v), 0]].map(([name, a, b]) => ({ name, a, b })),
  };
  out.checks.push({ name: "Financing liabilities reconciliation (Ind AS 7.44A) closes to the balance sheet", a: total(out.financing.slice(0, -1), x => x.amount), b: out.financing[out.financing.length - 1].amount });
  return out;
}

export function checklist(c, f, report, period, money) {
  const mine = scoped(c, f.entity_id ? { entity_id: f.entity_id } : {});
  const end = pend(period);
  const active = [...mine.values()].map(x => x.lease).filter(l => ["ACTIVE", "TERMINATED", "EXPIRED"].includes(l.status) && l.commencement <= end && l.end >= end && !l.exemption);
  const states = new Set(active.map(l => c.db.byId("store", l.store_id).state));
  const pl = Object.fromEntries(report.pl.map(p => [p.role, p.amount]));
  const v = {
    avg_term: pyRound(total(active, l => days(l.commencement, l.end) / 365) / Math.max(active.length, 1)), n_leases: active.length, n_states: states.size,
    n_var: active.filter(l => l.judgement?.turnover_pct).length, var: money(pl.RENT_VAR || 0),
    n_opt: active.filter(l => l.judgement?.renewal_months || l.judgement?.termination_option).length,
    n_notyet: c.own("lease", l => l.commencement > end && ["ACTIVE", "PENDING", "DRAFT"].includes(l.status)).length,
    exempt: money((pl.RENT_ST || 0) + (pl.RENT_LV || 0)), st_commit: money(report.exempt_commit), imp: money(pl.IMPAIRMENT_LOSS || 0),
    tempdiff: money(report.liability[report.liability.length - 1].values[0] - report.rou.net[report.rou.net.length - 1]),
  };
  const saved = Object.fromEntries(c.own("narrative", n => n.fy === fyStart(period) && n.entity_id === (f.entity_id || 0)).map(n => [n.key, n]));
  return CHECKLIST.map(([key, para, title, draft]) => ({ key, para, title, draft: draft.replace(/\{(\w+)(?::[^}]*)?\}/g, (_, name) => v[name]),
                                                          text: saved[key] ? saved[key].text : null, done: !!saved[key]?.done }));
}

export function range(frm, to) {
  const month = p => p % 100 >= 1 && p % 100 <= 12;
  if (!to || !month(to) || !month(frm || fyStart(to))) bad("Choose a reporting period");
  const a = frm || fyStart(to);
  if (a > to) bad("Start month is after the end month");
  return [a, to];
}

function report(c, query) {
  const f = filters(query);
  const [a, b] = range(+query.get("frm") || 0, +query.get("to") || 0);
  const current = build(c, f, a, b), prior = build(c, f, padd(a, -12), padd(b, -12));
  const list = checklist(c, f, current, b, v => "₹" + fmt(v, "L") + " lakh");
  const has = !!(prior.liability[prior.liability.length - 1].values[0] || prior.rou.net[prior.rou.net.length - 1]);
  return { current, prior: has ? prior : null, checklist: list,
           partial_prior: has && prior.liability.some(r => r.mtypes?.length === 1 && r.mtypes[0] === "OPENING") };
}

function narrative(c, d) {
  c.need("make");
  if (!CHECKLIST.some(k => k[0] === d.key)) bad("Unknown disclosure");
  const fy = fyStart(whole(d.to)), entityId = Math.trunc(Number(d.entity_id || 0));
  const old = c.own("narrative", n => n.fy === fy && n.key === d.key && n.entity_id === entityId)[0];
  c.log("EDITED DISCLOSURE", "NARRATIVE", d.key, "", { before: { text: old?.text ?? null, done: old?.done ?? null }, after: { text: d.text ?? null, done: !!d.done } });
  const n = old || c.db.add("narrative", { company_id: c.cid, fy, key: d.key, entity_id: entityId });
  Object.assign(n, { text: d.text ?? null, done: !!d.done, by: c.user.id, at: now() });
  return { message: "Saved" };
}

// ------------------------------------------------------------ audit registers
export function judgements(c, f) {
  return [...scoped(c, f).values()].filter(x => x.lease.version > 0).sort(compare(x => x.lease.ref))
    .map(({ lease: l, store: s }) => ({ lease: l.ref, store: s.code, commencement: l.commencement, end: l.end, rate: l.ibr, basis: l.judgement?.commencement_basis ?? null,
                                        term: l.judgement?.term_rationale ?? null, ibr: l.judgement?.ibr_basis ?? null, exemption: l.exemption || "" }));
}

export function exceptions(c, f, period) {
  const on = pend(period), out = [];
  const add = (type, severity, object, detail, lease_id = null) => out.push({ type, severity, object, detail, lease_id });
  const dmy = iso => dayMonth(iso);
  for (const a of alerts(c, f, on)) {
    if (a.kind === "AGREEMENT") add("Missing agreement", "Medium", a.lease, `${a.store_name}: signed agreement is not on file`, a.lease_id);
    if (a.kind === "CLOSED_ACTIVE") add("Closed store, lease in force", "High", a.lease, `${a.store_name} closed on ${dmy(a.date)}; liability continues`, a.lease_id);
    if (a.kind === "EXPIRY" && a.renewal === "NOT_DUE") add("Expiry without renewal decision", "Medium", a.lease, `Ends ${dmy(a.date)}; no renewal decision recorded`, a.lease_id);
  }
  for (const d of deposits(c, null, f, period))
    if (d.flag && d.overdue_days) add("Deposit past refund date", "High", d.lease, `${d.store_name}: ${rup(d.face)}, ${d.overdue_days} days late`, d.lease_id);
  for (const x of dues(c, f, fyStart(period), period))
    if (x.status !== "PAID") add("Rent unpaid", "Medium", x.lease, `Due ${dmy(x.date)}: ${rup(x.net - x.paid)} outstanding`, x.lease_id);
  const mine = scoped(c, f);
  for (const m of c.own("mrow", m => m.status === "RESOLVED" && mine.has(m.lease_id))) {
    const l = mine.get(m.lease_id).lease;
    add("Migration difference accepted", "High", l.ref, `${m.calc?.message || ""}. Reviewer note: ${m.note || "none"}`, l.id);
  }
  const leases = [...mine.values()].map(x => x.lease);
  for (const l of leases) if (l.lock_in_end && l.lock_in_end === l.end && l.version > 0) add("Term equals lock-in", "Medium", l.ref, "Confirm that the lease term is an assessed conclusion", l.id);
  for (const l of leases) {
    const v = c.own("version", v => v.lease_id === l.id && v.version === l.version)[0];
    for (const w of v?.warnings || []) add("Engine note", "Low", l.ref, w, l.id);
  }
  for (const p of c.own("period")) {
    for (const [k, v] of Object.entries(p.gl || {})) {
      if (!v.diff) continue;
      const amount = (v.diff / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      add(v.note ? "GL difference explained" : "GL difference unexplained", v.note ? "Medium" : "High", ACCOUNTS[k][1], `${monYear(pend(p.period))}: ${amount}. ${v.note || ""}`);
    }
  }
  return out;
}

export const reportRoutes = [
  ["GET", "dashboard", (c, _, q) => dashboard(c, q)],
  ["GET", "drill", (c, _, q) => drill(c, q)],
  ["GET", "insights", (c, _, q) => insights(c, q)],
  ["GET", "alerts", (c, _, q) => alerts(c, filters(q), pend(whole(q.get("period"))))],
  ["GET", "deposits", (c, _, q) => deposits(c, q)],
  ["GET", "reports", (c, _, q) => report(c, q)],
  ["POST", "reports/narrative", (c, _, q, d) => narrative(c, d)],
  ["GET", "audit/judgements", (c, _, q) => judgements(c, filters(q))],
  ["GET", "audit/exceptions", (c, _, q) => exceptions(c, filters(q), whole(q.get("period")))],
];
