/* Note Zero deterministic lease accounting engine (lessee, INR).
 * Port of backend/app/engine/core.py, kept in the same order so the two can be read side by side.
 *
 * compute(terms, events) -> movements, month-end balances, payments, segments.
 * No database, clock, network or AI access. Same inputs -> same outputs.
 *
 *  - Rates are effective annual. Growth over an interval = (1+r)^(year fraction).
 *  - Year fraction: ACT365 (actual days/365, Excel XNPV) or MONTHS (whole months/12 + days/days-in-month).
 *  - Advance payments settle at start of day, last-day-of-period arrears at end of day.
 *  - State is held at 34 digit precision. Ledger lines are whole paise (integers): each posting is the change in the
 *    ROUNDED balance, so posted balances never drift from the exact balance by more than half a paisa. */
import { Dec, D, ZERO, ONE, sum } from "./decimal.js";
import { pos, effectiveRate, pv } from "./rates.js";
import { buildPayments, todate, monthEnd, addMonths, addDays, toOrdinal, fromOrdinal, minDate, need } from "./schedule.js";

export const ENGINE_VERSION = "1.0.0";

export class EngineError extends Error {}

const p = x => x.paise();
const rupees = paise => D(paise).div(100);
const inst = pay => toOrdinal(pay.date) + (pay.eod ? 1 : 0);
const has = x => x !== null && x !== undefined && x !== "";
const nonZero = x => !D(x).isZero();

class Deposit {
  constructor(id, face, paidN, refundN, rate, { coupon = ZERO, dc = "ACT365", ac = null } = {}) {
    Object.assign(this, { id, face, n0: paidN, refund: refundN, rate, coupon, dc });
    this.start = paidN;
    this.flows = this.buildFlows(paidN);
    this.ac = ac === null ? pv(this.flows, paidN, rate, dc) : ac;
    this.posted = 0;
    this.closed = false;
  }

  buildFlows(from) {
    const flows = [];
    if (!this.coupon.isZero()) {
      const d0 = fromOrdinal(this.start);
      let last = this.start;
      for (let k = 1; ; k++) {
        const n = toOrdinal(addMonths(d0, 12 * k, +d0.slice(8)));
        if (n >= this.refund) break;
        if (n > from) flows.push([n, this.face.mul(this.coupon)]);
        last = n;
      }
      const stub = pos(this.refund, this.dc).sub(pos(last, this.dc)).mul(this.coupon).mul(this.face);
      flows.push([this.refund, stub]);
    }
    flows.push([this.refund, this.face]);
    return flows;
  }

  // Accrete from instant a to b (stops at expected refund date).
  grow(a, b) {
    b = Math.min(b, this.refund);
    if (this.closed || b <= a) return;
    this.ac = this.ac.mul(ONE.add(this.rate).ln().mul(pos(b, this.dc).sub(pos(a, this.dc))).exp());
  }

  revise(refundN, n) {
    this.refund = refundN;
    this.flows = this.buildFlows(n);
    this.ac = pv(this.flows, n, this.rate, this.dc);
  }
}

class Engine {
  constructor(terms, events, charges) {
    this.t = terms;
    this.events = [...(events || [])].sort((a, b) => {
      const x = todate(a.date), y = todate(b.date);
      return x < y ? -1 : x > y ? 1 : (a.seq || 0) - (b.seq || 0);
    });
    this.charges = charges || [];
    const cv = terms.convention || {};
    this.dc = cv.daycount || "ACT365";
    this.rt = cv.rate_type || "EFFECTIVE";
    this.curMethod = cv.current_method || "PRINCIPAL";
    this.comm = todate(need(terms, "commencement"));
    this.end = todate(need(terms, "end"));
    if (!this.comm || !this.end || this.end < this.comm) throw new EngineError("Accounting lease term end must be on or after commencement");
    this.exempt = ["SHORT_TERM", "LOW_VALUE"].includes(terms.exemption) ? terms.exemption : null;
    this.open = terms.opening;
    this.lines = []; this.bal = []; this.payrows = []; this.segments = []; this.warn = []; this.trace = [];
    this.grp = 0;
    // exact state; nbv0 is the carrying amount had no impairment been recognised
    this.L = this.gross = this.ad = this.imp = this.nbv0 = ZERO;
    this.prov = this.eq = this.remExp = this.aui = this.ecl = this.prepaid = ZERO;
    this.posted = {};
    this.deps = [];
    this.r = ZERO;
    this.pays = [];
    this.active = false;
    this.terminated = null;
    this.provRate = this.provCost = ZERO;
    this.provN = null;
    this.initial = null;
  }

  // ---------- ledger ----------
  post(date, mtype, lines, ref = null) {
    lines = lines.filter(([, v]) => v);
    if (!lines.length) return;
    if (lines.reduce((a, [, v]) => a + v, 0)) throw new EngineError(`Unbalanced entry ${mtype} on ${date}: ${JSON.stringify(lines)}`);
    this.grp += 1;
    for (const [role, amount] of lines) {
      this.posted[role] = (this.posted[role] || 0) + amount;
      this.lines.push({ date, mtype, role, amount: amount + 0, grp: this.grp, ref: ref ?? null });
    }
  }

  pb(role) { return this.posted[role] || 0; }
  yf(a, b) { return pos(b, this.dc).sub(pos(a, this.dc)); }
  get nbv() { return this.gross.sub(this.ad).sub(this.imp); }

  // ---------- schedule ----------
  // Install the remaining liability payments and cache suffix sums used for prospective balances.
  setSchedule(pays, n, label) {
    this.pays = [...pays].sort((a, b) => inst(a) - inst(b) || (!a.eod) - (!b.eod));
    this.lp = this.pays.filter(q => q.in_liability);
    this.keys = this.lp.map(q => [inst(q), q.eod ? 0 : 1]);
    this.org = pos(n, this.dc);
    const ln = this.ln = ONE.add(this.r).ln();
    const g = this.lp.map(q => q.amount.mul(pos(inst(q), this.dc).sub(this.org).neg().mul(ln).exp()));
    this.sfx = new Array(g.length + 1).fill(ZERO);
    this.usfx = new Array(g.length + 1).fill(ZERO);
    for (let i = g.length - 1; i >= 0; i--) {
      this.sfx[i] = this.sfx[i + 1].add(g[i]);
      this.usfx[i] = this.usfx[i + 1].add(this.lp[i].amount);
    }
    this.segments.push({ n, date: fromOrdinal(n), label, rate: this.r, pv: this.sfx[0],
                         payments: this.lp.map(q => ({ ...q })), end: this.end });
    return this.sfx[0];
  }

  // First schedule entry at or after (instant n, order o).
  bisect(n, o) {
    let lo = 0, hi = this.keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1, [kn, ko] = this.keys[mid];
      if (kn < n || (kn === n && ko < o)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  // PV at instant n of liability payments still to be settled (eod payments at n already settled).
  prospective(n, eodDone = true) {
    const k = this.bisect(n, eodDone ? 1 : 0);
    return this.sfx[k].mul(pos(n, this.dc).sub(this.org).mul(this.ln).exp());
  }

  undisc(a, b = null) {
    const i = this.bisect(a, 1);
    const j = b === null ? this.keys.length : this.bisect(b, 1);
    return this.usfx[i].sub(this.usfx[j]);
  }

  // ---------- accrual ----------
  accrue(a, b) {
    if (b <= a) return;
    for (const d of this.deps) d.grow(Math.max(a, d.n0), b);
    if (!this.prov.isZero() && this.provN && a < this.provN)
      this.prov = this.prov.mul(ONE.add(this.provRate).ln().mul(this.yf(a, Math.min(b, this.provN))).exp());
    if (!this.active) return;
    if (!this.L.isZero()) {
      const nl = this.L.mul(this.ln.mul(this.yf(a, b)).exp());
      this.aui = this.aui.add(nl.sub(this.L));
      this.L = nl;
    }
    const e = Math.min(b, this.depEnd);
    if (e > a) {
      const f = this.yf(a, e).div(this.yf(a, this.depEnd));
      if (this.exempt) {
        const x = this.remExp.mul(f);
        this.remExp = this.remExp.sub(x);
        this.eq = this.eq.sub(x);
      } else {
        this.ad = this.ad.add(this.nbv.mul(f));
        this.nbv0 = this.nbv0.sub(this.nbv0.mul(f));
      }
    }
  }

  // Post accruals since the last flush, dated `date`.
  flush(date) {
    const i = -p(this.L) - this.pb("LEASE_LIAB");
    if (i) this.post(date, "INTEREST", [["INT_EXP", -i], ["LEASE_LIAB", i]]);
    const x = -p(this.ad) - this.pb("ROU_ACCDEP");
    if (x) this.post(date, "DEPRECIATION", [["DEP_EXP", -x], ["ROU_ACCDEP", x]]);
    for (const q of this.deps) {
      if (!q.closed) {
        const v = p(q.ac) - q.posted;
        if (v) {
          q.posted += v;
          this.post(date, "DEPOSIT_INCOME", [["DEPOSIT", v], ["INT_INC_DEP", -v]], q.id);
        }
      }
    }
    const u = -p(this.prov) - this.pb("RESTORATION_PROV");
    if (u) this.post(date, "RESTORATION_UNWIND", [["UNWIND_EXP", -u], ["RESTORATION_PROV", u]]);
    if (this.exempt) {
      const v = p(this.eq) - this.pb("RENT_EQ");
      if (v) this.post(date, "EXEMPT_EXPENSE", [["RENT_EQ", v], [this.exempt === "SHORT_TERM" ? "RENT_ST" : "RENT_LV", -v]]);
    }
  }

  // Dr/Cr ROU against `contra` by amt paise; any reduction below nil goes to P&L (Ind AS 116.39).
  rouAdjust(date, mtype, contra, amt, ref = null) {
    const room = p(this.gross) - p(this.ad) - p(this.imp);
    const take = Math.max(amt, -room);
    this.gross = this.gross.add(rupees(take));
    this.nbv0 = this.nbv0.add(rupees(take));
    this.post(date, mtype, [["ROU_GROSS", take], ["GAIN_LOSS", amt - take], [contra, -amt]], ref);
    if (take !== amt)
      this.warn.push(`${date}: reduction in lease liability exceeds ROU carrying amount; excess of ` +
                     `${rupees(take - amt)} taken to profit or loss (Ind AS 116.39)`);
  }

  // ---------- deposits ----------
  addDeposit(x, n, i) {
    const amt = D(need(x, "amount"));
    const paid = todate(need(x, "paid")), refund = todate(x.refund) || this.end;
    const dep = new Deposit(x.id || `D${i}`, amt, n, toOrdinal(refund) + 1,
                            effectiveRate(has(x.rate) ? x.rate : 0, this.rt),
                            { coupon: D(x.coupon).div(100), dc: this.dc });
    this.deps.push(dep);
    const ac = p(dep.ac), face = p(amt);
    dep.posted = ac;
    const diff = face - ac;
    let to;
    if ((x.diff_to === undefined ? "ROU" : x.diff_to) === "PL") to = "DEPOSIT_GAIN";
    else if (this.active && !this.exempt) {
      to = "ROU_GROSS";
      this.gross = this.gross.add(rupees(diff));
      this.nbv0 = this.nbv0.add(rupees(diff));
    } else if (this.active) {
      to = "RENT_EQ";
      this.eq = this.eq.add(rupees(diff));
      this.remExp = this.remExp.add(rupees(diff));
    } else {
      to = "PREPAID";
      this.prepaid = this.prepaid.add(rupees(diff));
    }
    this.post(paid, "DEPOSIT_PAID", [["DEPOSIT", ac], [to, diff], ["BANK", -face]], dep.id);
  }

  // Derecognise `faceAmt` of contractual deposit against contra (BANK, RENT_PAYABLE or none=forfeit).
  depReduce(q, faceAmt, date, mtype, contra) {
    const f = faceAmt.gte(q.face) ? ONE : faceAmt.div(q.face);
    const whole = f.cmp(ONE) === 0;
    const x = whole ? q.posted : p(q.ac.mul(f));
    q.ac = q.ac.sub(q.ac.mul(f));
    q.face = q.face.sub(faceAmt.min(q.face));
    q.flows = q.flows.map(([n, a]) => [n, a.mul(ONE.sub(f))]);
    q.posted -= x;
    q.closed = whole;
    const got = contra ? p(faceAmt) : 0;
    this.post(date, mtype, [[contra || "BANK", got], ["DEPOSIT", -x], ["DEPOSIT_GAIN", x - got]], q.id);
  }

  depRevise(refund, date, n, to, only = null) {
    for (const q of this.deps) {
      if (q.closed || (only && q.id !== only)) continue;
      q.revise(Math.max(toOrdinal(refund) + 1, n), n);
      const v = p(q.ac) - q.posted;
      q.posted += v;
      if (to === "ROU" && this.active && !this.exempt && v) {
        this.gross = this.gross.sub(rupees(v));
        this.nbv0 = this.nbv0.sub(rupees(v));
        this.post(date, "DEPOSIT_REVISED", [["DEPOSIT", v], ["ROU_GROSS", -v]], q.id);
      } else {
        this.post(date, "DEPOSIT_REVISED", [["DEPOSIT", v], ["DEPOSIT_GAIN", -v]], q.id);
      }
    }
  }

  // ---------- life cycle ----------
  commence() {
    const date = this.comm, n = toOrdinal(date), t = this.t;
    this.active = true;
    const all = buildPayments(t);
    const ul = todate(t.useful_life_end);
    const depLast = t.ownership_transfer ? (ul || this.end) : minDate(ul || this.end, this.end);
    this.depEnd = toOrdinal(depLast) + 1;
    const day1 = all.filter(q => q.in_liability && inst(q) <= n);
    const rest = all.filter(q => !(q.in_liability && inst(q) <= n));
    this.r = this.exempt ? ZERO : effectiveRate(t.ibr || 0, this.rt);
    if (this.exempt) {
      this.depEnd = toOrdinal(this.end) + 1;
      this.setSchedule(all, n, "Exempt lease");
      this.eq = this.prepaid;
      this.remExp = sum(this.lp.map(q => q.amount)).add(this.prepaid);
      this.post(date, "PREPAID_TRANSFER", [["RENT_EQ", p(this.prepaid)], ["PREPAID", -p(this.prepaid)]]);
      this.prepaid = ZERO;
      return;
    }
    if (!t.ibr) throw new EngineError("No approved discount rate (Ind AS 116.26)");
    this.L = this.setSchedule(rest, n, "Initial recognition");
    const comp = [["INITIAL_LIABILITY", "LEASE_LIAB", p(this.L)], ["INITIAL_PREPAID", "PREPAID", p(this.prepaid)],
                  ["INITIAL_DIRECT_COST", "BANK", p(D(t.idc))],
                  ["INITIAL_INCENTIVE", "BANK", -p(D(t.incentives))]];
    this.prepaid = ZERO;
    const rs = t.restoration || {};
    if (nonZero(rs.amount)) {
      this.provCost = D(rs.amount);
      this.provRate = effectiveRate(rs.rate || 0, this.rt);
      this.provN = toOrdinal(todate(rs.date) || this.end) + 1;
      this.prov = this.provCost.mul(ONE.add(this.provRate).ln().neg().mul(this.yf(n, this.provN)).exp());
      comp.push(["INITIAL_RESTORATION", "RESTORATION_PROV", p(this.prov)]);
    }
    for (const [mtype, role, v] of comp) {
      this.gross = this.gross.add(rupees(v));
      this.post(date, mtype, [["ROU_GROSS", v], [role, -v]]);
    }
    for (const q of day1) {
      this.gross = this.gross.add(q.amount);
      this.post(date, "INITIAL_DAY1_PAYMENT", [["ROU_GROSS", p(q.amount)], ["RENT_PAYABLE", -p(q.amount)]]);
      this.tax(q, date);
      this.payrow(q, ZERO, "ROU");
    }
    this.nbv0 = this.gross;
    this.initial = { liability: this.L, rou: this.gross, dep_end: this.depEnd, deps: this.depMeta() };
  }

  loadOpening() {
    const o = this.open, t = this.t;
    const cut = todate(o.cutover);
    const n = toOrdinal(cut), date = addDays(cut, -1);
    this.active = true;
    this.gross = D(o.gross); this.ad = D(o.accdep); this.imp = D(o.accimp);
    this.nbv0 = this.nbv.add(this.imp);
    const depLast = todate(o.dep_end) || this.end;
    this.depEnd = toOrdinal(depLast) + 1;
    this.r = has(o.rate_used) ? D(o.rate_used) : effectiveRate(t.ibr || 0, this.rt);
    const rest = buildPayments(t).filter(q => inst(q) > n || (inst(q) === n && !q.eod));
    if (this.exempt) {
      this.setSchedule(rest, n, "Opening (exempt lease)");
      this.depEnd = toOrdinal(this.end) + 1;
      this.eq = D(o.rent_eq);
      this.remExp = this.eq.add(sum(this.lp.map(q => q.amount)));
    } else {
      this.L = D(o.liability);
      const v = this.setSchedule(rest, n, "Opening balance migration");
      if (v.sub(this.L).abs().gt("0.02"))
        throw new EngineError(`Opening liability ${this.L.text()} does not equal the present value ${v.money().text()} of remaining payments ` +
                              "at the rate supplied; resolve the difference before go-live");
    }
    const dl = [];
    (o.deposits || []).forEach((x, idx) => {
      const ref = Math.max(toOrdinal(todate(x.refund) || this.end) + 1, n);
      const ac = D(x.ac);
      const q = new Deposit(x.id || `D${idx + 1}`, D(x.amount), n, ref, D(x.rate_used || 0), { dc: this.dc, ac });
      q.posted = p(ac);
      this.deps.push(q);
      dl.push(["DEPOSIT", p(ac), q.id]);
    });
    this.ecl = D(o.ecl);
    const rs = o.restoration || {};
    if (nonZero(rs.carrying)) {
      this.prov = D(rs.carrying);
      this.provCost = D(rs.amount || rs.carrying);
      this.provRate = D(rs.rate_used || 0);
      this.provN = toOrdinal(todate(rs.date) || this.end) + 1;
    }
    const rows = [["ROU_GROSS", p(this.gross)], ["ROU_ACCDEP", -p(this.ad)], ["ROU_ACCIMP", -p(this.imp)],
                  ["LEASE_LIAB", -p(this.L)], ["DEPOSIT_ECL", -p(this.ecl)], ["RESTORATION_PROV", -p(this.prov)],
                  ["RENT_PAYABLE", p(D(o.advance_rent))], ["RENT_EQ", p(this.eq)]];
    for (const [role, v] of rows) this.post(date, "OPENING", [[role, v], ["MIGRATION_CLEARING", -v]]);
    for (const [role, v, ref] of dl) this.post(date, "OPENING", [[role, v], ["MIGRATION_CLEARING", -v]], ref);
    this.initial = { liability: this.L, rou: this.nbv, dep_end: this.depEnd, deps: this.depMeta() };
  }

  // ---------- payments ----------
  tax(q, date) {
    const tx = this.t.taxes || {};
    const g = p(q.amount.mul(D(tx.gst_rate)).div(100));
    const w = p(q.amount.mul(D(tx.tds_rate)).div(100));
    q.gst = g; q.tds = w;
    if (g) {
      const recoverable = tx.gst_recoverable === undefined ? true : tx.gst_recoverable;
      this.post(date, "GST", [[recoverable ? "GST_ITC" : "GST_EXP", g], [tx.rcm ? "GST_RCM_PAYABLE" : "RENT_PAYABLE", -g]]);
    }
    if (w) this.post(date, "TDS", [["RENT_PAYABLE", w], ["TDS_PAYABLE", -w]]);
  }

  payrow(q, interest, kind) {
    this.payrows.push({ date: q.date, ps: q.ps, pe: q.pe, amount: p(q.amount), category: q.category,
                        interest: p(interest), principal: kind === "LIAB" ? p(q.amount) - p(interest) : 0,
                        kind, gst: q.gst || 0, tds: q.tds || 0 });
  }

  pay(q) {
    const date = q.date, a = p(q.amount);
    if (!q.in_liability) {
      const role = q.category === "CAM" ? "CAM_EXP" : "RENT_VAR";
      this.post(date, q.category === "CAM" ? "CAM" : "VARIABLE_RENT", [[role, a], ["RENT_PAYABLE", -a]]);
      this.tax(q, date);
      return this.payrow(q, ZERO, "EXPENSE");
    }
    if (this.exempt) {
      this.eq = this.eq.add(q.amount);
      this.post(date, "EXEMPT_RENT_DUE", [["RENT_EQ", a], ["RENT_PAYABLE", -a]]);
      this.tax(q, date);
      return this.payrow(q, ZERO, "EXEMPT");
    }
    this.L = this.L.sub(q.amount);
    const i = q.amount.min(this.aui.max(ZERO));
    this.aui = this.aui.sub(i);
    this.post(date, "LEASE_PAYMENT", [["LEASE_LIAB", a], ["RENT_PAYABLE", -a]]);
    this.tax(q, date);
    this.payrow(q, i, "LIAB");
  }

  // ---------- events ----------
  // Remaining payments after an event: amounts for periods begun before it are kept.
  newPayments(e, n, eff) {
    const kept = this.pays.filter(q => q.ps < eff);
    let old = this.pays.filter(q => q.ps >= eff);
    if (e.rent_lines?.length || e.payments?.length) {
      const t = { rent_lines: e.rent_lines, payments: e.payments, end: this.end };
      let fresh = buildPayments(t, this.end).filter(q => q.ps >= eff);
      if (e.keep_existing) fresh = fresh.concat(old);
      return kept.concat(fresh);
    }
    old = old.filter(q => q.ps <= this.end);
    if (nonZero(e.rent_change_pct)) {
      const f = ONE.add(D(e.rent_change_pct).div(100));
      const cats = e.categories;
      old = old.map(q => q.in_liability && (!cats?.length || cats.includes(q.category)) ? { ...q, amount: q.amount.mul(f).money() } : q);
    }
    if (nonZero(e.rent_change_amount)) {
      const change = D(e.rent_change_amount);
      old = old.map(q => q.in_liability ? { ...q, amount: q.amount.add(change) } : q);
    }
    return kept.concat(old);
  }

  event(e) {
    const date = todate(e.date);
    const n = toOrdinal(date), k = e.type;
    const eff = date, ref = e.id ?? null;
    if (this.active && date > this.end && !(k.startsWith("DEPOSIT") || k.startsWith("RESTORATION") || k === "STORE_CLOSED"))
      throw new EngineError(`${k} on ${date} is after the lease ended on ${this.end}. Record a renewal as a new lease`);
    if (!this.active && !k.startsWith("DEPOSIT")) throw new EngineError(`${k} on ${date} is before lease commencement`);
    if (this.lines.length && date > this.first) this.flush(addDays(date, -1));
    const before = { liability: this.L, rou: this.nbv, rate: this.r, end: this.end };
    if (["MODIFICATION", "RENT_REVISION", "CONCESSION", "EXTENSION", "TERM_REASSESS", "INDEX_CHANGE"].includes(k)) {
      if (this.exempt) {
        this.end = todate(e.new_end) || this.end;
        this.depEnd = toOrdinal(this.end) + 1;
        this.setSchedule(this.newPayments(e, n, eff), n, k);
        this.remExp = this.eq.add(sum(this.lp.map(q => q.amount)));
        this.warn.push(`${date}: exempt lease changed - treat as a new lease and reassess the exemption (Ind AS 116.7)`);
      } else {
        if (k !== "INDEX_CHANGE") {
          if (!e.rate) throw new EngineError(`${k} requires an approved revised discount rate (Ind AS 116.40, 45)`);
          this.r = effectiveRate(e.rate, this.rt);
        } else if (e.floating_rate) {
          this.r = effectiveRate(e.rate, this.rt);
        }
        if (e.new_end) {
          const oldEnd = this.end;
          this.end = todate(e.new_end);
          if (this.depEnd === toOrdinal(oldEnd) + 1 || this.depEnd > toOrdinal(this.end) + 1) this.depEnd = toOrdinal(this.end) + 1;
        }
        this.L = this.setSchedule(this.newPayments(e, n, eff), n, k);
        this.aui = this.aui.min(this.L);
        const mtype = { TERM_REASSESS: "REMEASURE_TERM", INDEX_CHANGE: "REMEASURE_INDEX" }[k] || "REMEASURE_MOD";
        this.rouAdjust(date, mtype, "LEASE_LIAB", p(this.L) + this.pb("LEASE_LIAB"), ref);
        if (e.new_end) this.moveRestoration(date, n, ref);
      }
    } else if (k === "SCOPE_DECREASE") {
      this.scopeDecrease(e, date, n, eff, ref);
    } else if (k === "TERMINATION") {
      this.terminate(e, date, n, eff, ref);
    } else if (k === "IMPAIRMENT") {
      const a = Math.min(p(D(need(e, "amount"))), p(this.gross) - p(this.ad) - p(this.imp));
      this.imp = this.imp.add(rupees(a));
      this.post(date, "IMPAIRMENT", [["IMPAIRMENT_LOSS", a], ["ROU_ACCIMP", -a]], ref);
    } else if (k === "IMPAIRMENT_REVERSAL") {
      const cap = Math.max(0, p(this.nbv0) - p(this.nbv));
      const a = Math.min(p(D(e.amount)), cap);
      if (a < p(D(e.amount))) this.warn.push(`${date}: impairment reversal capped at ${rupees(cap)} (Ind AS 36.117)`);
      this.imp = this.imp.sub(rupees(a));
      this.post(date, "IMPAIRMENT_REVERSAL", [["ROU_ACCIMP", a], ["IMPAIRMENT_LOSS", -a]], ref);
    } else if (k === "ABANDONMENT") {
      const c = toOrdinal(todate(need(e, "cease_date")));
      if (c + 1 <= n) throw new EngineError("Cease-use date must be on or after the decision date");
      this.depEnd = Math.min(this.depEnd, c + 1);
    } else if (k === "STORE_CLOSED") {
      this.warn.push(`${date}: store closed; lease liability continues until the contract is terminated. ` +
                     "Assess impairment and useful life (Ind AS 36.12, Ind AS 116.32-33)");
    } else if (k === "RESTORATION_REVISE") {
      if (e.rate) this.provRate = effectiveRate(e.rate, this.rt);
      this.provCost = D(need(e, "amount"));
      this.provN = toOrdinal(todate(e.settle_date) || this.end) + 1;
      this.moveRestoration(date, n, ref, true);
    } else if (k === "RESTORATION_SETTLE") {
      const a = p(D(need(e, "amount"))), x = -this.pb("RESTORATION_PROV");
      this.prov = ZERO;
      this.post(date, "RESTORATION_SETTLED", [["RESTORATION_PROV", x], ["BANK", -a], ["GAIN_LOSS", a - x]], ref);
    } else if (k === "DEPOSIT_ADD") {
      this.addDeposit({ ...e, paid: e.date }, n, this.deps.length + 1);
    } else if (["DEPOSIT_REFUND", "DEPOSIT_ADJUST_RENT", "DEPOSIT_FORFEIT"].includes(k)) {
      let left = D(need(e, "amount"));
      const contra = { DEPOSIT_REFUND: "BANK", DEPOSIT_ADJUST_RENT: "RENT_PAYABLE", DEPOSIT_FORFEIT: null }[k];
      for (const q of this.deps) {
        if (left.gt(0) && !q.closed && (!e.deposit_id || e.deposit_id === q.id)) {
          const x = left.min(q.face);
          this.depReduce(q, x, date, k, contra);
          left = left.sub(x);
        }
      }
      if (left.gt(0)) throw new EngineError(`${k} exceeds the outstanding contractual deposit by ${left.text()}`);
      if (!this.deps.some(q => !q.closed) && !this.ecl.isZero()) {
        const x = p(this.ecl);
        this.ecl = ZERO;
        this.post(date, "ECL_MOVEMENT", [["DEPOSIT_ECL", x], ["ECL_EXP", -x]], ref);
      }
    } else if (k === "DEPOSIT_REVISE") {
      this.depRevise(todate(need(e, "refund")), date, n, e.deposit_diff_to === undefined ? "PL" : e.deposit_diff_to, e.deposit_id);
    } else if (k === "DEPOSIT_ECL") {
      const target = p(D(need(e, "amount")));
      const v = target - p(this.ecl);
      this.ecl = rupees(target);
      this.post(date, "ECL_MOVEMENT", [["ECL_EXP", v], ["DEPOSIT_ECL", -v]], ref);
    } else {
      throw new EngineError(`Unknown event type ${k}`);
    }
    if (e.deposit_refund && !k.startsWith("DEPOSIT"))
      this.depRevise(todate(e.deposit_refund), date, n, e.deposit_diff_to === undefined ? "PL" : e.deposit_diff_to);
    this.trace.push({ id: ref, date, type: k, before,
                      after: { liability: this.L, rou: this.nbv, rate: this.r, end: this.end },
                      dep_end: this.depEnd, deps: this.depMeta() });
  }

  moveRestoration(date, n, ref, keepDate = false) {
    if (this.provCost.isZero() || this.provN === null) return;
    if (!keepDate) this.provN = toOrdinal(this.end) + 1;
    this.prov = this.provCost.mul(ONE.add(this.provRate).ln().neg().mul(this.yf(n, Math.max(this.provN, n))).exp());
    const v = p(this.prov) + this.pb("RESTORATION_PROV");
    if (this.active) this.rouAdjust(date, "RESTORATION_REMEASURE", "RESTORATION_PROV", v, ref);
  }

  // Derecognise fraction f of the ROU components and lOut paise of liability; difference to P&L.
  derecognise(date, f, lOut, ref, mtype, loss = 0) {
    let g = p(this.gross.mul(f)), a = p(this.ad.mul(f)), i = p(this.imp.mul(f));
    if (f.cmp(ONE) === 0) { g = this.pb("ROU_GROSS"); a = -this.pb("ROU_ACCDEP"); i = -this.pb("ROU_ACCIMP"); }
    this.gross = this.gross.sub(rupees(g));  // keep the exact state on the posted (whole-paise) amounts
    this.ad = this.ad.sub(this.ad.mul(f));
    this.imp = this.imp.sub(rupees(i));
    this.nbv0 = this.nbv0.sub(this.nbv0.mul(f));
    const gl = (g - a - i) - lOut + loss;
    this.post(date, mtype, [["LEASE_LIAB", lOut], ["ROU_ACCDEP", a], ["ROU_ACCIMP", i], ["ROU_GROSS", -g],
                            ["BANK", -loss], ["GAIN_LOSS", gl]], ref);
  }

  scopeDecrease(e, date, n, eff, ref) {
    if (this.exempt) throw new EngineError("Scope decrease on an exempt lease: terminate and reassess as a new lease");
    if (!e.rate) throw new EngineError("Scope decrease requires a revised discount rate (Ind AS 116.45)");
    const basis = e.basis === undefined ? "AREA" : e.basis;
    let f, out;
    if (basis === "TERM") {
      const newEnd = todate(need(e, "new_end"));
      if (newEnd >= this.end) throw new EngineError("New end date must be earlier than the current lease term end");
      const nd = toOrdinal(newEnd) + 1;
      f = nd < this.depEnd ? ONE.sub(this.yf(n, nd).div(this.yf(n, this.depEnd))) : ZERO;
      const keep = pv(this.lp.filter(q => (inst(q) > n || (inst(q) === n && !q.eod)) && q.ps <= newEnd).map(q => [inst(q), q.amount]),
                      n, this.r, this.dc);
      out = p(this.L) - p(keep);
      this.end = newEnd;
      this.depEnd = Math.min(this.depEnd, nd);
    } else {
      f = D(need(e, "pct")).div(100);
      if (!(f.gt(0) && f.lt(1))) throw new EngineError("Area reduction must be between 0% and 100%");
      out = p(this.L.mul(f));
    }
    this.derecognise(date, f, out, ref, "PARTIAL_TERMINATION");
    if (basis === "AREA" && !(e.rent_lines?.length || e.payments?.length || nonZero(e.rent_change_pct)))
      e = { ...e, rent_change_pct: D(e.pct).neg() };
    this.r = effectiveRate(e.rate, this.rt);
    this.L = this.setSchedule(this.newPayments(e, n, eff), n, "SCOPE_DECREASE");
    this.aui = this.aui.min(this.L);
    this.rouAdjust(date, "REMEASURE_MOD", "LEASE_LIAB", p(this.L) + this.pb("LEASE_LIAB"), ref);
    this.moveRestoration(date, n, ref);
  }

  terminate(e, date, n, eff, ref) {
    const kept = this.pays.filter(q => q.ps < eff);
    const pen = p(D(e.penalty));
    if (this.exempt) {
      const x = this.pb("RENT_EQ");
      this.eq = this.remExp = ZERO;
      this.post(date, "TERMINATION", [["RENT_EQ", -x], ["BANK", -pen], ["GAIN_LOSS", x + pen]], ref);
      this.setSchedule([], n, "TERMINATION");
    } else {
      const owed = this.setSchedule(kept, n, "TERMINATION");
      this.derecognise(date, ONE, p(this.L) - p(owed), ref, "TERMINATION", pen);
      this.L = owed;
      this.aui = this.aui.min(owed);
    }
    this.end = addDays(date, -1);
    this.depEnd = n;
    this.terminated = date;
    const x = -this.pb("RESTORATION_PROV");
    if (x && !e.keep_restoration) {
      this.prov = this.provCost = ZERO;
      this.post(date, "RESTORATION_RELEASE", [["RESTORATION_PROV", x], ["GAIN_LOSS", -x]], ref);
    }
  }

  // ---------- snapshot ----------
  snapshot(me) {
    const n = toOrdinal(me) + 1;
    const first = fromOrdinal(n);
    const y = [1, 2, 3, 4, 5].map(i => toOrdinal(addMonths(first, 12 * i)));
    const L = p(this.L);
    let cur = 0, exp = 0, b = [0, 0, 0, 0, 0, 0];
    if (this.active && !this.exempt && this.segments.length) {
      const chk = this.prospective(n);
      if (chk.sub(this.L).abs().gt("0.000001"))
        throw new EngineError(`Internal control failure at ${me}: roll-forward ${this.L.text()} vs prospective ${chk.text()}`);
      const nc = this.curMethod === "PRINCIPAL" ? this.prospective(y[0])
        : this.prospective(y[0]).mul(pos(y[0], this.dc).sub(pos(n, this.dc)).neg().mul(this.ln).exp());
      cur = Math.min(Math.max(L - p(nc), 0), Math.max(L, 0));
      const ed = [n, ...y];
      b = ed.map((from, i) => p(this.undisc(from, i < 5 ? ed[i + 1] : null)));
    } else if (this.active && this.exempt) {
      exp = p(this.undisc(n));
    }
    const live = this.deps.filter(q => !q.closed);
    const total = (list, f) => list.reduce((a, q) => a + f(q), 0);
    this.bal.push({ period: +me.slice(0, 4) * 100 + +me.slice(5, 7), liability: L, current: cur, b, exempt_commit: exp,
                    rou: this.pb("ROU_GROSS") + this.pb("ROU_ACCDEP") + this.pb("ROU_ACCIMP"),
                    dep_face: total(live, q => p(q.face)), dep_ac: total(live, q => q.posted),
                    dep_current: total(live.filter(q => q.refund <= y[0]), q => q.posted),
                    dep_overdue: total(live.filter(q => q.refund < n), q => p(q.face)),
                    rate: this.r.mul(100).toNumber(), end: this.end });
  }

  depMeta() {
    return this.deps.filter(q => !q.closed).map(q => ({ id: q.id, face: q.face, rate: q.rate, refund: q.refund, start: q.start, coupon: q.coupon }));
  }

  // ---------- run ----------
  run() {
    const t = this.t;
    const acts = [];  // [instant, order, kind, arg]
    let start, deps = [], pre = [];
    if (this.open) {
      const cut = todate(this.open.cutover);
      this.first = addDays(cut, -1);
      start = cut;
    } else {
      deps = (t.deposits || []).map((x, i) => [todate(x.paid) || this.comm, i + 1, x]);
      pre = (t.prepaid || []).map(x => [todate(need(x, "date")), x]);
      start = minDate(this.comm, ...deps.map(d => d[0]), ...pre.map(d => d[0]));
      this.first = start;
    }
    this.depEnd = null;
    for (const e of this.events)
      if (todate(e.date) < start) throw new EngineError(`Event ${e.type} on ${e.date} is before the first accounting date ${start}`);
    let n = toOrdinal(start);
    if (this.open) {
      this.loadOpening();
      if (+start.slice(8) === 1) this.snapshot(this.first);  // position at the close of the day before cutover
    } else {
      for (const [d, i, x] of [...deps].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
        acts.push([toOrdinal(d), d <= this.comm ? 1 : 2, "dep", [x, i]]);
      for (const [d, x] of pre) acts.push([toOrdinal(d), 1, "pre", x]);
      acts.push([toOrdinal(this.comm), 1.5, "comm", null]);
    }
    this.events.forEach((e, i) => acts.push([toOrdinal(todate(e.date)), 3 + i / 10000, "event", e]));
    acts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (const c of this.charges) {
      const amt = p(D(c.amount));
      this.post(todate(c.date), c.mtype || "VARIABLE_RENT", [[c.role || "RENT_VAR", amt], ["RENT_PAYABLE", -amt]]);
    }
    let me = monthEnd(start), ai = 0;
    for (;;) {
      const cands = [toOrdinal(me) + 1];
      if (ai < acts.length) cands.push(acts[ai][0]);
      if (this.active && this.pays.length) cands.push(inst(this.pays[0]));
      for (const q of this.deps)
        if (!q.closed && !q.coupon.isZero() && q.flows.length > 1)  // the last flow is the face value, settled by a refund event
          cands.push(Math.max(q.flows[0][0], n));
      const m = Math.min(...cands);
      this.accrue(n, m);
      n = Math.max(n, m);
      // 1 end-of-day arrears payments, 2 month close, 3 events, 4 advance payments
      while (this.active && this.pays.length && inst(this.pays[0]) <= n && this.pays[0].eod) this.pay(this.pays.shift());
      if (n === toOrdinal(me) + 1) {
        this.flush(me);
        for (const q of this.deps) if (!q.coupon.isZero() && !q.closed) this.coupons(q, n, me);
        if (this.active && !this.exempt && n > toOrdinal(this.end) && this.pb("ROU_GROSS") && !t.ownership_transfer) {
          // Lease expired: remove the fully depreciated asset from the gross block
          this.derecognise(minDate(this.end, me), ONE, 0, null, "EXPIRY");
        }
        this.snapshot(me);
        const done = (!this.active || !this.pays.length) && ai >= acts.length && this.active && n >= (this.depEnd || 0)
          && this.deps.every(q => q.closed || q.refund <= n) && n > toOrdinal(this.end);
        if (done) break;
        if (+me.slice(0, 4) > +start.slice(0, 4) + 120) throw new EngineError("Schedule exceeds 120 years");
        me = monthEnd(addDays(me, 1));
      }
      for (const q of this.deps) if (!q.coupon.isZero() && !q.closed) this.coupons(q, n, fromOrdinal(n));
      while (ai < acts.length && acts[ai][0] <= n) {
        const [, , kind, a] = acts[ai++];
        if (kind === "dep") this.addDeposit(a[0].paid ? a[0] : { ...a[0], paid: this.comm }, n, a[1]);
        else if (kind === "pre") {
          this.prepaid = this.prepaid.add(D(need(a, "amount")));
          const amt = p(D(a.amount));
          this.post(todate(a.date), "ADVANCE_PAID", [["PREPAID", amt], ["BANK", -amt]]);
        } else if (kind === "comm") this.commence();
        else this.event(a);
      }
      while (this.active && this.pays.length && inst(this.pays[0]) <= n) this.pay(this.pays.shift());
    }
    return { engine: ENGINE_VERSION, movements: this.lines, balances: this.bal, payments: this.payrows,
             segments: this.segments, warnings: this.warn, trace: this.trace, initial: this.initial,
             end: this.end, terminated: this.terminated };
  }

  coupons(q, n, date) {
    while (q.flows.length && q.flows[0][0] <= n && q.flows.length > 1) {
      const [, a] = q.flows.shift();
      q.ac = q.ac.sub(a);
      const x = p(q.ac);
      // accretion to date is flushed with the coupon so the receipt equals the contractual coupon
      const v = x + p(a) - q.posted;
      q.posted = x;
      this.post(date, "DEPOSIT_INCOME", [["DEPOSIT", v], ["INT_INC_DEP", -v]], q.id);
      this.post(date, "DEPOSIT_COUPON", [["BANK", p(a)], ["DEPOSIT", -p(a)]], q.id);
    }
  }
}

export function compute(terms, events, charges) {
  return new Engine(terms, events, charges).run();
}

export { Dec };
