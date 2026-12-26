/* Migration: column mapping, validation, reconciliation and go-live. Never plugs a difference.
 * Port of backend/app/services/migrate.py and the migration routes in api_core.py. */
import { D, ZERO, ONE } from "./decimal.js";
import { compute } from "./core.js";
import { buildPayments, toOrdinal } from "./schedule.js";
import { impliedRate, effectiveRate, pv } from "./rates.js";
import { recalc, per, pend, padd, policy, plain } from "./ledger.js";
import { now } from "./db.js";
import { sha256 } from "./sha256.js";
import { DateCell } from "./xlsx.js";
import { bad, row, total, filled, nameOf, submit, entity, pdate, dayMonth, pyRound } from "./common.js";
import { take, parseFile, conv, norm, file, toBase64, fromBase64, MEDIA } from "./uploads.js";
import { migrationReport, migrationTemplate } from "./exports.js";

// key, label, type, required, synonyms
export const FIELDS = [
  ["store_code", "Store code", "s", 1, "store,branch code,site code,outlet code"], ["store_name", "Store name", "s", 1, "outlet,branch name,site name"],
  ["brand", "Brand", "s", 0, "banner"], ["format", "Store format", "s", 0, "format"], ["region", "Region", "s", 0, "zone"], ["state", "State", "s", 0, ""], ["city", "City", "s", 0, "location,town"],
  ["cost_centre", "Cost centre", "s", 0, "cost center,cc"], ["profit_centre", "Profit centre", "s", 0, "profit center,pc"], ["area", "Chargeable area (sq ft)", "n", 0, "area,sq ft,sft,carpet area"],
  ["lease_ref", "Lease reference", "s", 1, "agreement no,agreement reference,lease id,lease no,contract no"], ["landlord", "Landlord", "s", 1, "lessor,owner name,licensor"],
  ["asset_class", "Asset class", "s", 0, "class of asset"], ["agreement_date", "Agreement date", "d", 0, "signing date"],
  ["commencement", "Accounting commencement date", "d", 1, "lease start,start date,commencement date,lease commencement"], ["rent_start", "Rent commencement date", "d", 0, "rent start"],
  ["lease_end", "Accounting lease term end", "d", 1, "end date,expiry date,lease expiry,lease end date,term end"], ["lock_in_end", "Lock-in end", "d", 0, "lock in expiry"],
  ["ibr", "Discount rate % p.a. (effective)", "n", 0, "ibr,discount rate,incremental borrowing rate"], ["rent", "Rent per period (method B: at cutover; A: initial)", "n", 1, "monthly rent,current rent,rental,rent amount"],
  ["freq", "Rent frequency (M/Q/H/A)", "s", 0, "frequency"], ["timing", "Rent timing (ADV/ARR)", "s", 0, "advance or arrears,payment timing"], ["due_day", "Rent due day", "n", 0, "due day"],
  ["next_rent_date", "Next rent period start (Q/H/A only)", "d", 0, "next due date"], ["esc_pct", "Escalation %", "n", 0, "escalation,escalation rate"], ["esc_every", "Escalation every (months)", "n", 0, "escalation frequency,escalation interval"],
  ["esc_next", "Next escalation date (A: first)", "d", 0, "next escalation"], ["gross_rou", "Gross ROU", "n", 0, "rou gross,gross block"], ["acc_dep", "Accumulated depreciation", "n", 0, "acc dep"],
  ["acc_imp", "Accumulated impairment", "n", 0, "impairment"], ["net_rou", "Net ROU carrying amount (control)", "n", 0, "rou net,rou wdv,net block"], ["liability", "Lease liability", "n", 0, "closing liability,lease liability balance"],
  ["liability_current", "Lease liability - current (control)", "n", 0, "current liability,current portion"], ["dep_end", "Depreciation end date", "d", 0, ""], ["deposit", "Security deposit (contractual)", "n", 0, "security deposit,deposit amount,sd"],
  ["deposit_ac", "Security deposit (amortised cost)", "n", 0, "deposit amortised cost,sd carrying value"], ["deposit_rate", "Deposit effective interest rate %", "n", 0, "deposit eir,eir"], ["deposit_paid", "Deposit paid on", "d", 0, ""],
  ["deposit_refund", "Deposit expected refund date", "d", 0, "deposit maturity"], ["deposit_ecl", "Deposit loss allowance", "n", 0, "ecl"], ["advance_rent", "Advance rent paid before due", "n", 0, "prepaid rent,advance rental"],
  ["restoration", "Restoration provision carrying amount", "n", 0, "restoration provision,aro"], ["restoration_cost", "Restoration expected cost", "n", 0, ""], ["restoration_rate", "Restoration rate %", "n", 0, ""],
  ["rent_eq", "Exempt lease prepaid/(accrued) rent", "n", 0, ""], ["exemption", "Exemption (SHORT_TERM/LOW_VALUE)", "s", 0, "recognition exemption"], ["notes", "Historical modifications / notes", "s", 0, "remarks"],
];
const FK = Object.fromEntries(FIELDS.map(f => [f[0], f]));
export const CONTROL = [["gross_rou", "ROU_GROSS", "Gross ROU asset", 1], ["acc_dep", "ROU_ACCDEP", "Accumulated depreciation", -1], ["acc_imp", "ROU_ACCIMP", "Accumulated impairment", -1], ["liability", "LEASE_LIAB", "Lease liability", -1],
  ["deposit_ac", "DEPOSIT", "Security deposits (amortised cost)", 1], ["deposit_ecl", "DEPOSIT_ECL", "Deposit loss allowance", -1], ["restoration", "RESTORATION_PROV", "Restoration provision", -1], ["advance_rent", "RENT_PAYABLE", "Advance rent", 1], ["rent_eq", "RENT_EQ", "Exempt-lease prepaid / (accrued) rent", 1]];

// 1234567.5 -> "1,234,567.50"
export const commas = x => Number(x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function suggest(headings) {
  const m = {}, used = new Set();
  for (const exact of [true, false]) {
    for (const [k, label, , , synonyms] of FIELDS) {
      if (k in m) continue;
      const names = [norm(k), norm(label), ...synonyms.split(",").filter(Boolean).map(norm)];
      const i = headings.findIndex((h, i) => !used.has(i) && (exact ? names.includes(norm(h)) : names.some(x => x.length > 5 && norm(h).includes(x))));
      if (i >= 0) { m[k] = i; used.add(i); }
    }
  }
  return m;
}

const whole = x => Math.trunc(Number(x || 0));

// Engine terms from a mapped row. Method B terms carry an `opening` block without the solved rates.
function termsFor(d, mig, pol, schedule) {
  const B = mig.method === "B";
  const g = k => d[k] ?? null;
  const end = g("lease_end");
  const exemption = (g("exemption") || "").toUpperCase().replace(/ /g, "_").replace(/-/g, "_") || null;
  let start = g("rent_start") || g("commencement");
  if (B) {
    start = start > mig.cutover ? start : mig.cutover;
    if ((g("freq") || "M").slice(0, 1).toUpperCase() !== "M") start = g("next_rent_date") || start;
  }
  let esc = { type: "NONE" };
  if (g("esc_pct") && (g("esc_every") || g("esc_next"))) esc = { type: "PCT", value: g("esc_pct"), every_months: whole(g("esc_every")), first_date: g("esc_next") };
  const line = { start, amount: g("rent"), freq: (g("freq") || "M").slice(0, 1).toUpperCase(), timing: (g("timing") || "ADV").toUpperCase().startsWith("ARR") ? "ARR" : "ADV",
                 due_day: whole(g("due_day")) || null, esc, category: "FIXED" };
  const t = { commencement: g("commencement"), end, ibr: g("ibr"), exemption, convention: pol.convention, rent_lines: schedule ? [] : [line], payments: schedule || [],
              taxes: { gst_rate: pol.gst.rate, gst_recoverable: pol.gst.recoverable, tds_rate: D(g("rent") || 0).gt(pol.tds.monthly_threshold) ? pol.tds.rate : 0 } };
  if (B) {
    const o = { cutover: mig.cutover, gross: g("gross_rou") || 0, accdep: g("acc_dep") || 0, accimp: g("acc_imp") || 0, liability: g("liability") || 0, dep_end: g("dep_end") || end,
                ecl: g("deposit_ecl") || 0, advance_rent: g("advance_rent") || 0, rent_eq: g("rent_eq") || 0 };
    if (g("deposit")) o.deposits = [{ id: "D1", amount: g("deposit"), ac: g("deposit_ac") || g("deposit"), refund: g("deposit_refund") || end }];
    if (g("restoration")) o.restoration = { carrying: g("restoration"), amount: g("restoration_cost") || g("restoration"), date: end };
    t.opening = o;
  } else {
    if (g("deposit")) t.deposits = [{ id: "D1", amount: g("deposit"), paid: g("deposit_paid") || g("commencement"), refund: g("deposit_refund") || end, rate: g("deposit_rate") || 0, diff_to: pol.deposit_diff_to }];
    if (g("restoration_cost")) t.restoration = { amount: g("restoration_cost"), rate: g("restoration_rate") || 0 };
  }
  return t;
}

const percent = r => Number(r.mul(100).toString());

// Solve the rates that make existing carrying amounts run off exactly. Returns a comparison for the reviewer.
function solveOpening(t, d) {
  const o = t.opening, dc = t.convention.daycount, rt = t.convention.rate_type || "EFFECTIVE";
  const n = toOrdinal(o.cutover);
  const out = {};
  if (!t.exemption) {
    const flows = buildPayments(t).map(q => [toOrdinal(q.date) + (q.eod ? 1 : 0), q.amount, q])
      .filter(([m, , q]) => q.in_liability && (m > n || (m === n && !q.eod))).map(([m, amount]) => [m, amount]);
    const L0 = D(o.liability);
    const r = impliedRate(flows, n, L0, dc);
    if (d.ibr) {
      const calc = pv(flows, n, effectiveRate(d.ibr, rt), dc);
      out.pv_at_ibr = calc.money().text();
      out.gap_pct = L0.isZero() ? null : Number(calc.sub(L0).div(L0).mul(100).toString());
    }
    out.implied_rate = r === null ? null : percent(r);
    if (r !== null) o.rate_used = r.toString();
  }
  for (const q of o.deposits || []) {
    const face = D(q.amount), ac = D(q.ac), m = toOrdinal(q.refund) + 1;
    const r = m > n ? impliedRate([[m, face]], n, ac, dc) : null;
    q.rate_used = r !== null && ac.cmp(face) !== 0 ? r.toString() : "0";
    out.deposit_implied = r === null ? null : percent(r);
  }
  const rs = o.restoration;
  if (rs) {
    const r = impliedRate([[toOrdinal(rs.date) + 1, D(rs.amount)]], n, D(rs.carrying), dc);
    rs.rate_used = r === null || r.isZero() ? "0" : r.toString();
    out.restoration_implied = r === null ? 0 : percent(r);
  }
  return out;
}

// Both are pure functions of their inputs, so repeat validations of unchanged rows are free.
const cache = new Map();
function remembered(key, work) {
  if (!cache.has(key)) {
    if (cache.size > 6000) cache.clear();
    cache.set(key, work());
  }
  return structuredClone(cache.get(key));
}

const solved = (t, ibr) => remembered("B" + JSON.stringify([t, ibr]), () => solveOpening(structuredClone(t), { ibr }));
const rebuilt = (t, upTo) => remembered("A" + JSON.stringify([t, upTo]), () => {
  const totals = {};
  for (const m of compute(t).movements) if (per(m.date) <= upTo) totals[m.role] = (totals[m.role] || 0) + m.amount;
  return totals;
});

function validate(c, mig, rows, schedules) {
  const pol = policy(c.company);
  const seen = {}, existing = new Set(c.own("lease", l => l.status !== "REJECTED").map(l => l.ref));
  const tolerance = mig.tolerance || 0;
  for (const r of rows) {
    const d = r.data || {}, errors = [], warnings = [];
    let calc = {};
    for (const [k, m] of Object.entries(r.raw?._conv || {})) errors.push(`${FK[k][1]}: ${m}`);
    for (const [k, label, , required] of FIELDS)
      if (required && !d[k] && !errors.some(e => e.startsWith(label)) && !(k === "rent" && schedules[d.lease_ref])) errors.push(`${label} is missing`);
    const ref = d.lease_ref;
    if (ref && Object.hasOwn(seen, ref)) errors.push(`Duplicate lease reference: also on row ${seen[ref]}`);
    else if (ref) seen[ref] = r.row_no;
    if (existing.has(ref)) errors.push("Lease reference already exists in Note Zero");
    if (d.commencement && d.lease_end) {
      if (d.lease_end <= d.commencement) errors.push("Lease term end is not after commencement");
      if (d.lease_end < mig.cutover) errors.push("Lease ended before the migration date");
      if (mig.method === "B" && d.commencement > mig.cutover) errors.push("Commencement is after the migration date: create it as a new lease");
    }
    if (d.lock_in_end && d.lock_in_end === d.lease_end) warnings.push("Lease term equals the lock-in period. Confirm that this is the assessed term, not a default");
    const ex = (d.exemption || "").toUpperCase().replace(/ /g, "_").replace(/-/g, "_");
    if (ex && ex !== "SHORT_TERM" && ex !== "LOW_VALUE") errors.push("Exemption must be SHORT_TERM or LOW_VALUE");
    const num = k => D(d[k] || 0);
    for (const k of ["rent", "gross_rou", "acc_dep", "acc_imp", "liability", "deposit", "deposit_ac", "deposit_ecl", "ibr"])
      if (num(k).lt(0)) errors.push(`${FK[k][1]} cannot be negative`);
    if (!ex && !d.ibr) (mig.method === "A" ? errors : warnings).push("Discount rate is missing" + (mig.method === "A" ? "" : ": the rate implied by the opening liability will be used and must be reviewed"));
    if (mig.method === "B" && !ex) {
      if (num("liability").isZero()) errors.push("Opening lease liability is missing");
      if (num("gross_rou").isZero()) errors.push("Opening gross ROU is missing");
      if (d.net_rou && num("gross_rou").sub(num("acc_dep")).sub(num("acc_imp")).sub(num("net_rou")).abs().gt(1)) errors.push("Gross ROU less accumulated depreciation and impairment does not equal the net ROU given");
    }
    if (num("deposit_ac").gt(num("deposit")) && num("deposit").gt(0)) errors.push("Deposit amortised cost exceeds its contractual value");
    if (!num("deposit").isZero() && num("deposit_ac").isZero()) warnings.push("Deposit amortised cost not given: contractual value would be used, so no interest income will arise");
    if (d.notes) warnings.push("Historical modification noted: earlier periods cannot be re-reported in detail from opening balances");
    let mismatch = false;
    if (!errors.length) {
      try {
        const t = termsFor(d, mig, pol, schedules[ref]);
        if (mig.method === "B") {
          calc = solved(t, d.ibr ?? null);
          if (!ex) {
            const ir = calc.implied_rate, gap = calc.gap_pct;
            if (ir === null || ir === undefined || !(ir >= 0.5 && ir <= 40))
              errors.push("Opening liability cannot be reconciled to the remaining rent at any reasonable rate. Check the rent, end date and liability");
            else if (gap !== null && gap !== undefined && Math.abs(gap) > tolerance) {
              mismatch = true;
              calc.message = `Remaining rent discounted at ${pyRound(Number(d.ibr), 2).toFixed(2)}% gives a liability ${pyRound(Math.abs(gap), 2).toFixed(2)}% ${gap > 0 ? "higher" : "lower"} than the books. The books imply ${pyRound(ir, 2).toFixed(2)}%`;
            } else if (gap && Math.abs(gap) > 0.005) warnings.push(`Convention difference of ${pyRound(gap, 2).toFixed(2)}%: the carrying amount is kept and run off at ${pyRound(ir, 3).toFixed(3)}%`);
          }
        } else {
          const totals = rebuilt(t, per(previousDay(mig.cutover)));
          const compared = [];
          for (const [k, role, label, sign] of CONTROL) {
            if (d[k] === null || d[k] === undefined) continue;
            const calculated = D((totals[role] || 0) * sign || 0).div(100);
            compared.push({ item: label, book: num(k).text(), calculated: calculated.toString(), diff: calculated.sub(num(k)).toString() });
          }
          calc.compare = compared;
          const base = num("liability").gt(ONE) ? num("liability") : ONE;
          if (!compared.length) warnings.push("No book balances given: the reconstruction cannot be compared with the audited books");
          const biggest = (...xs) => xs.reduce((a, b) => b.gt(a) ? b : a);
          const big = compared.filter(x => D(x.diff).abs().div(biggest(D(x.book), base.div(10), ONE)).mul(100).gt(D(tolerance)));
          const small = compared.filter(x => !D(x.diff).isZero() && !big.includes(x));
          if (small.length) warnings.push("Within tolerance, not adjusted: " + small.map(x => `${x.item} ${commas(x.diff)}`).join("; "));
          if (big.length) {
            mismatch = true;
            calc.message = big.map(x => `${x.item} differs by ${commas(x.diff)}`).join("; ");
          }
        }
      } catch (error) {
        errors.push(error.message || "Row could not be calculated");
      }
    }
    Object.assign(r, { errors, warnings, calc });
    r.status = r.resolution === "EXCLUDE" ? "EXCLUDED" : errors.length ? "ERROR" : mismatch && r.resolution !== "ACCEPT" ? "MISMATCH" : mismatch ? "RESOLVED" : warnings.length ? "WARNING" : "OK";
  }
}

const previousDay = iso => new Date(Date.parse(iso + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);

function loadRows(c, mig, headings, data) {
  c.db.remove("mrow", r => r.migration_id === mig.id);
  for (const [no, r] of data) {
    const d = {}, errors = {};
    for (const [k, i] of Object.entries(mig.mapping || {})) {
      if (i === null || !FK[k] || +i >= r.length) continue;
      try {
        const v = conv(r[+i], FK[k][2]);
        if (v !== null) d[k] = v;
      } catch (error) { errors[k] = error.message; }
    }
    const raw = Object.fromEntries(headings.slice(0, r.length).map((h, i) => [h, r[i] instanceof DateCell ? r[i].iso : r[i]]));
    raw._conv = errors;
    c.db.add("mrow", { company_id: c.cid, migration_id: mig.id, row_no: no, raw, data: d, status: "NEW" });
  }
}

function schedules(rows) {
  const out = {};
  for (const r of rows || [])
    if (r.length >= 3 && r[0] && r[1] && r[2] !== null)
      (out[String(r[0]).trim()] ||= []).push({ date: conv(r[1], "d"), amount: conv(r[2], "n"), category: "FIXED", eod: !!(r.length > 3 && String(r[3] || "").toUpperCase().startsWith("ARR")) });
  return out;
}

// File totals against trial balance control totals, in rupees. Differences are reported, never adjusted.
function reconcile(rows, tb) {
  const live = rows.filter(r => r.status !== "EXCLUDED");
  return CONTROL.map(([k, , label]) => {
    const sum = live.reduce((n, r) => n.add(D(r.data[k] || 0)), ZERO);
    const given = tb?.[k] ?? null;
    return { key: k, item: label, file: sum.text(), tb: given, diff: given === null || given === "" ? null : sum.sub(D(String(given))).text() };
  });
}

// Creates stores and leases and posts opening balances. The caller's transaction rolls everything back on failure.
function apply(c, mig, e, rows, scheds) {
  const pol = policy(c.company);
  const stores = new Map(c.own("store").map(s => [s.code, s]));
  let n = 0;
  for (const r of rows) {
    if (r.status === "EXCLUDED") continue;
    const d = r.data;
    let s = stores.get(d.store_code);
    if (!s) {
      s = c.db.add("store", { company_id: c.cid, entity_id: mig.entity_id, code: d.store_code, name: d.store_name, brand: d.brand, format: d.format, region: d.region, state: d.state,
                              city: d.city, cost_centre: d.cost_centre || "CC" + d.store_code, profit_centre: d.profit_centre, opened: d.rent_start || d.commencement,
                              chargeable_area: d.area ? whole(d.area) : null });
      stores.set(s.code, s);
    }
    const t = termsFor(d, mig, pol, scheds[d.lease_ref]);
    if (mig.method === "B") solveOpening(t, d);
    const l = c.db.add("lease", { company_id: c.cid, entity_id: mig.entity_id, store_id: s.id, ref: d.lease_ref, landlord: d.landlord, asset_class: d.asset_class || "Buildings", status: "ACTIVE",
      agreement_date: d.agreement_date, rent_start: d.rent_start || d.commencement, commencement: d.commencement, end: d.lease_end, lock_in_end: d.lock_in_end, exemption: t.exemption,
      area: s.chargeable_area, source: "MIG_LOADING", terms: plain(t), migration_id: mig.id, maker_id: mig.maker_id, checker_id: c.user.id, approved_at: now(),
      judgement: { term_rationale: "Lease term as previously assessed and audited; carried forward on migration", migrated: true } });
    recalc(c.db, l, e, `Migration (method ${mig.method})`, c.user.id, []);
    l.source = "MIG_" + mig.method;
    r.lease_id = l.id;
    n++;
  }
  return n;
}

// ------------------------------------------------------------ routes
const rowsOf = (c, m) => c.own("mrow", r => r.migration_id === m.id).sort((a, b) => a.row_no - b.row_no);

export function migrationOut(c, m, rows = rowsOf(c, m)) {
  const counts = {};
  for (const x of rows) counts[x.status] = (counts[x.status] || 0) + 1;
  const users = c.users();
  const mapping = Object.fromEntries(Object.entries(m.mapping || {}).filter(([k]) => !k.startsWith("_")));
  return { ...row(m, "source", "mapping"), mapping, counts, total: rows.length, recon: reconcile(rows, m.tb), maker: nameOf(users, m.maker_id),
           checker: nameOf(users, m.checker_id), fields: FIELDS.map(([key, label, type, required]) => ({ key, label, required: !!required, type })) };
}

function revalidate(c, m) {
  const rows = rowsOf(c, m);
  validate(c, m, rows, m.mapping?._sched || {});
  return rows;
}

const stamp = () => now().slice(0, 16).replace("T", " ");

function create(c, body) {
  c.need("make");
  const method = body.method || "B", tolerance = Number(body.tolerance ?? 0.5);
  const e = entity(c, body.entity_id), cut = pdate(body.cutover, "Migration date") || bad("Enter the migration date");
  if (+cut.slice(8) !== 1) bad("The migration date must be the first day of a month: balances are taken at the close of the day before");
  if (!["A", "B"].includes(method) || !(tolerance >= 0 && tolerance <= 5)) bad("Check the method and tolerance");
  if (e.locked_to && per(cut) <= e.locked_to) bad(`This entity is already locked to ${dayMonth(pend(e.locked_to)).slice(3)}. Migrate into an open period`, 409);
  const [, raw, filename] = take(body, [".xlsx", ".csv"]);
  let headings, data, sched;
  try {
    let extra;
    [headings, data, extra] = parseFile(filename, raw);
    sched = schedules(extra);
  } catch (error) { bad("The file could not be read. Save it as .xlsx or .csv and try again"); }
  if (!data.length) bad("No data rows were found");
  const hash = sha256(raw);
  const m = c.db.add("migration", { company_id: c.cid, entity_id: e.id, method, cutover: cut, filename, sha256: hash, source: toBase64(raw), headers: headings,
    mapping: { ...suggest(headings), _sched: sched }, tolerance, maker_id: c.user.id, log: [`${stamp()} ${data.length} rows read from ${filename}`] });
  loadRows(c, m, headings, data);
  revalidate(c, m);
  c.log("UPLOADED", "MIGRATION", m.id, `${filename}: ${data.length} rows, method ${method}`, { after: { sha256: hash } });
  return migrationOut(c, m);
}

function draft(c, id) {
  const m = c.get("migration", id);
  if (m.status !== "DRAFT") bad("This migration is no longer a draft", 409);
  return m;
}

function listRows(c, id, query) {
  c.get("migration", id);
  const status = query.get("status");
  return rowsOf(c, { id }).filter(r => !status || status.split(",").includes(r.status)).map(r => row(r, "raw"));
}

function update(c, id, d) {
  c.need("make");
  const m = draft(c, id);
  if ("mapping" in d) {
    const picked = Object.fromEntries(Object.entries(d.mapping).filter(([k, v]) => FK[k] && v !== null && v !== "").map(([k, v]) => [k, Math.trunc(Number(v))]));
    m.mapping = { ...picked, _sched: m.mapping?._sched || {} };
    const [headings, data] = parseFile(m.filename, fromBase64(m.source));
    loadRows(c, m, headings, data);
    revalidate(c, m);
  }
  if ("tb" in d) m.tb = Object.fromEntries(Object.entries(d.tb).filter(([, v]) => v !== null && v !== ""));
  if ("tolerance" in d) {
    m.tolerance = Math.max(0, Math.min(Number(d.tolerance), 5));
    revalidate(c, m);
  }
  c.log("CHANGED", "MIGRATION", m.id, Object.keys(d).join(", "), { after: d });
  return migrationOut(c, m);
}

function correctRow(c, id, rowId, d) {
  c.need("make");
  const m = draft(c, id), x = c.get("mrow", rowId);
  if (x.migration_id !== m.id) bad("Not found", 404);
  if (d.resolution === "ACCEPT" || d.resolution === "EXCLUDE") {
    if ((d.note || "").length < 10) bad("Record why this difference is accepted or the row excluded");
    if (d.resolution === "ACCEPT" && !["MISMATCH", "RESOLVED"].includes(x.status)) bad("Errors must be corrected; they cannot be accepted");
  } else if (d.resolution) bad("Unknown resolution");
  const before = plain({ data: x.data, resolution: x.resolution });
  if ("data" in d) {
    const next = { ...x.data };
    for (let [k, v] of Object.entries(d.data)) {
      if (!FK[k]) bad("Unknown field");
      try { v = conv(v, FK[k][2]); }
      catch (error) { bad(error.message); }
      if (v === null) delete next[k];
      else next[k] = v;
    }
    x.data = next;
    x.raw = { ...x.raw, _conv: Object.fromEntries(Object.entries(x.raw._conv || {}).filter(([k]) => !(k in d.data))) };
  }
  x.resolution = ("resolution" in d ? d.resolution : x.resolution) || null;
  x.note = "note" in d ? d.note : x.note;
  revalidate(c, m);
  c.log("data" in d ? "CORRECTED ROW" : "RESOLVED ROW", "MIGRATION", m.id, `Row ${x.row_no} ${x.data.lease_ref || ""}`,
        { before, after: { data: d.data ?? null, resolution: x.resolution }, reason: x.note });
  return row(x, "raw");
}

function send(c, id, d) {
  c.need("make");
  const m = draft(c, id);
  const o = migrationOut(c, m, revalidate(c, m));
  if (o.counts.ERROR || o.counts.MISMATCH) bad(`Resolve ${o.counts.ERROR || 0} errors and ${o.counts.MISMATCH || 0} differences first`, 409);
  const missing = o.recon.filter(x => (x.tb === null || x.tb === "") && !D(x.file).isZero());
  if (missing.length) bad("Enter trial balance totals for: " + missing.map(x => x.item).join(", "), 409);
  const differ = o.recon.filter(x => x.diff && D(x.diff).abs().gte(D("0.01")));
  if (differ.length && (d.note || "").length < 15)
    bad("The file does not agree with the trial balance for: " + differ.map(x => `${x.item} (${commas(x.diff)})`).join(", ") + ". Correct it, or explain how the difference will be treated. It will not be adjusted", 409);
  m.status = "PENDING";
  if (d.note) m.log = [...(m.log || []), `${stamp()} Reconciliation note: ${d.note}`];
  submit(c, "MIGRATION", m.id, `Migrate ${o.total - (o.counts.EXCLUDED || 0)} leases at ${dayMonth(m.cutover)} (method ${m.method})`, { recon: o.recon, counts: o.counts }, d.note);
  return { message: "Sent to the reviewer" };
}

export function approveMigration(c, a) {
  const m = c.get("migration", a.ref_id), e = c.db.byId("entity", m.entity_id);
  const rows = rowsOf(c, m);
  if (rows.some(x => x.status === "ERROR" || x.status === "MISMATCH")) bad("Unresolved exceptions remain", 409);
  const n = apply(c, m, e, rows, m.mapping?._sched || {});
  Object.assign(m, { status: "APPROVED", checker_id: c.user.id, approved_at: now() });
  e.go_live = e.go_live || m.cutover;
  e.locked_to = Math.max(e.locked_to || 0, padd(per(m.cutover), -1));
  m.log = [...(m.log || []), `${stamp()} ${n} leases posted, opening balances locked to ${dayMonth(pend(e.locked_to))}`];
  return { leases: n };
}

// Removes everything a migration created, if no later accounting depends on it.
function rollback(c, id, d) {
  c.need("approve");
  const m = c.get("migration", id);
  if (m.status !== "APPROVED") bad("Only an approved migration can be rolled back", 409);
  if ((d.reason || "").length < 15) bad("Explain why the migration must be rolled back");
  if (m.maker_id === c.user.id) bad("Someone other than the preparer must roll back a migration", 403);
  const e = c.db.byId("entity", m.entity_id);
  const leases = c.own("lease", l => l.migration_id === m.id), ids = new Set(leases.map(l => l.id));
  const used = table => c.db.tables[table].some(x => ids.has(x.lease_id));
  if (e.locked_to > padd(per(m.cutover), -1) || used("jline") || used("event") || used("settlement"))
    bad("Later closes, journals, events or payments depend on this migration. It can no longer be rolled back", 409);
  for (const x of rowsOf(c, m)) x.lease_id = null;
  for (const table of ["movement", "balance", "due", "version", "document", "charge"]) c.db.remove(table, x => ids.has(x.lease_id));
  const stores = new Set(leases.map(l => l.store_id));
  c.db.remove("lease", l => l.migration_id === m.id);
  const left = new Set(c.own("lease").map(l => l.store_id));
  const gone = id => stores.has(id) && !left.has(id);
  c.db.remove("sales", x => gone(x.store_id));
  c.db.remove("store", s => gone(s.id));
  m.status = "ROLLED_BACK";
  if (!c.own("migration", x => x.entity_id === e.id && x.status === "APPROVED" && x.id !== m.id).length) Object.assign(e, { locked_to: 0, go_live: null });
  c.log("ROLLED BACK", "MIGRATION", m.id, `${ids.size} leases removed`, { reason: d.reason });
  return { message: `${ids.size} leases removed. The source file and log are kept` };
}

function source(c, id) {
  const m = c.get("migration", id);
  const name = m.filename.replace(/[^\p{L}\p{N}_ .()-]/gu, "_");
  return file(fromBase64(m.source), name, MEDIA[name.slice(name.lastIndexOf(".")).toLowerCase()]);
}

function report(c, id) {
  const m = c.get("migration", id), rows = rowsOf(c, m);
  c.log("EXPORTED", "MIGRATION", id, "Reconciliation report");
  return file(migrationReport(c.company, m, rows, migrationOut(c, m, rows)), `Migration-reconciliation_${id}.xlsx`);
}

function template(c, query) {
  const sample = !!+query.get("sample");
  return file(migrationTemplate(sample), sample ? "Note-Zero-migration-sample.xlsx" : "Note-Zero-migration-template.xlsx");
}

export const migrationRoutes = [
  ["GET", "migrations", c => c.own("migration").sort((a, b) => b.id - a.id).map(m => migrationOut(c, m))],
  ["GET", "migrations/template", (c, _, q) => template(c, q)],
  ["POST", "migrations", (c, _, q, d) => create(c, d)],
  ["GET", "migrations/#", (c, [id]) => migrationOut(c, c.get("migration", id))],
  ["GET", "migrations/#/rows", (c, [id], q) => listRows(c, +id, q)],
  ["PUT", "migrations/#", (c, [id], q, d) => update(c, id, d)],
  ["POST", "migrations/#/rows/#", (c, [id, rowId], q, d) => correctRow(c, id, rowId, d)],
  ["POST", "migrations/#/submit", (c, [id], q, d) => send(c, id, d)],
  ["POST", "migrations/#/rollback", (c, [id], q, d) => rollback(c, id, d)],
  ["GET", "migrations/#/report", (c, [id]) => report(c, id)],
  ["GET", "migrations/#/source", (c, [id]) => source(c, id)],
];
