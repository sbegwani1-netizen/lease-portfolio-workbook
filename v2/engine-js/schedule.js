/* Contractual rent schedule generation. Dates only - no discounting happens here.
 * Port of backend/app/engine/schedule.py. Dates are "YYYY-MM-DD" strings, which compare correctly as text.
 *
 * A payment is { date, amount (Dec), category, eod, ps, pe, in_liability }
 *   eod=false -> settled at START of day `date` (rent in advance / fixed due day)
 *   eod=true  -> settled at END of day `date`   (rent in arrears on the last day of the period)
 *   ps, pe    -> first/last day of the rental period the payment relates to. */
import { D, ZERO, ONE } from "./decimal.js";

export const FREQ = { M: 1, Q: 3, H: 6, A: 12 };
// Categories measured in the lease liability by default (Ind AS 116.27). Others are expensed when incurred.
export const LIABILITY_CATEGORIES = new Set(["FIXED", "MG", "INSUB", "INDEX", "PURCHASE", "RVG", "TERMPEN"]);

const DAY = 86400000, EPOCH = 719163;  // ordinal of 1970-01-01, counting 0001-01-01 as 1
const utc = (y, m, d) => { const t = new Date(Date.UTC(2000, m - 1, d)); t.setUTCFullYear(y, m - 1, d); return t; };

// A required input. The Python engine fails on a missing one, so this must too rather than treat it as zero.
export class MissingInput extends Error {
  constructor(key) { super(`Missing input: '${key}'`); }
}
export function need(object, key) {
  if (object[key] === undefined) throw new MissingInput(key);
  return object[key];
}

export const parts = iso => [+iso.slice(0, 4), +iso.slice(5, 7), +iso.slice(8, 10)];
export const toOrdinal = iso => Math.round(utc(...parts(iso)).getTime() / DAY) + EPOCH;
export const fromOrdinal = n => new Date((n - EPOCH) * DAY).toISOString().slice(0, 10);
export const daysInMonth = (y, m) => utc(y, m + 1, 0).getUTCDate();
export const dim = iso => daysInMonth(+iso.slice(0, 4), +iso.slice(5, 7));
const make = (y, m, d) => `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
export const replaceDay = (iso, day) => iso.slice(0, 8) + String(day).padStart(2, "0");
export const addDays = (iso, n) => fromOrdinal(toOrdinal(iso) + n);
export const minDate = (...ds) => ds.reduce((a, b) => b < a ? b : a);
export const maxDate = (...ds) => ds.reduce((a, b) => b > a ? b : a);

export function todate(x) {
  if (x === null || x === undefined || x === "") return null;
  const iso = String(x).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || fromOrdinal(toOrdinal(iso)) !== iso) throw new Error(`Invalid date: ${x}`);
  return iso;
}

export const monthEnd = iso => replaceDay(iso, dim(iso));

// Clamped month addition. `anchor` is the original day so 31-Jan +1 = 28-Feb, +2 = 31-Mar.
export function addMonths(iso, n, anchor) {
  const [y, m, d] = parts(iso);
  const total = y * 12 + m - 1 + n;
  const year = Math.floor(total / 12), month = total - year * 12 + 1;
  return make(year, month, Math.min(anchor || d, daysInMonth(year, month)));
}

const dayOf = iso => +iso.slice(8, 10);
const days = (from, to) => toOrdinal(to) - toOrdinal(from) + 1;

// Split a rent line at its escalation dates -> [[from, to, amount]]
function segments(line, start, end) {
  let amt = D(need(line, "amount"));
  const esc = line.esc || {};
  const etype = esc.type || "NONE", every = Math.trunc(Number(esc.every_months || 0));
  const val = D(esc.value);
  let first = todate(esc.first_date);
  if (etype === "NONE" || val.isZero() || !(first || every)) return [[start, end, amt]];
  if (first === null) first = addMonths(start, every);
  const out = [];
  let cur = start, k = 0, nxt = first;
  while (nxt <= end) {
    if (nxt > cur) {
      out.push([cur, addDays(nxt, -1), amt]);
      cur = nxt;
    }
    amt = etype === "PCT" ? amt.mul(ONE.add(val.div(100))) : amt.add(val);
    if (!every) break;
    k += 1;
    nxt = addMonths(first, every * k, dayOf(first));
  }
  out.push([cur, end, amt]);
  return out;
}

function linePayments(line, leaseEnd) {
  const start = todate(need(line, "start"));
  const end = minDate(todate(line.end) || leaseEnd, leaseEnd);
  if (start === null || start > end) return [];
  const cat = line.category === undefined ? "FIXED" : line.category;
  const inl = line.in_liability === null || line.in_liability === undefined ? LIABILITY_CATEGORIES.has(cat) : !!line.in_liability;
  const freq = line.freq === undefined ? "M" : line.freq;
  const adv = (line.timing === undefined ? "ADV" : line.timing) === "ADV";
  const due = Math.trunc(Number(line.due_day || 0));
  const segs = segments(line, start, end);
  const out = [];

  const emit = (ps, pe, raw) => {
    const amt = raw.money();
    if (amt.isZero()) return;
    let date, eod = false;
    if (adv) {
      date = due ? maxDate(ps, replaceDay(ps, Math.min(due, dim(ps)))) : ps;
    } else if (due) {
      const nm = addMonths(replaceDay(pe, 1), 1);
      date = replaceDay(nm, Math.min(due, dim(nm)));
    } else {
      date = pe;
      eod = true;
    }
    out.push({ date, amount: amt, category: cat, eod, ps, pe, in_liability: inl });
  };

  if (freq === "M") {
    // Calendar months; partial months are pro-rated on actual days in that month.
    let ps = start;
    while (ps <= end) {
      const pe = minDate(monthEnd(ps), end);
      let amt = ZERO;
      for (const [a, b, v] of segs) {
        const lo = maxDate(a, ps), hi = minDate(b, pe);
        if (lo <= hi) amt = amt.add(v.mul(days(lo, hi)).div(dim(ps)));
      }
      emit(ps, pe, amt);
      ps = addDays(pe, 1);
    }
  } else {
    const n = FREQ[freq];
    if (!n) throw new Error(`Unknown payment frequency: ${freq}`);
    for (let k = 0; ; k++) {
      const ps = addMonths(start, n * k, dayOf(start));
      if (ps > end) break;
      const full = addDays(addMonths(start, n * (k + 1), dayOf(start)), -1);
      const pe = minDate(full, end);
      const v = segs.find(s => s[0] <= ps && ps <= s[1])[2];
      emit(ps, pe, v.mul(days(ps, pe)).div(days(ps, full)));
    }
  }
  return out;
}

// All contractual payments from rent lines plus individually listed (irregular) payments.
export function buildPayments(terms, leaseEnd) {
  const end = todate(leaseEnd || terms.end);
  const pays = [];
  for (const line of terms.rent_lines || []) pays.push(...linePayments(line, end));
  for (const p of terms.payments || []) {
    const date = todate(need(p, "date"));
    const cat = p.category === undefined ? "FIXED" : p.category;
    const inl = p.in_liability;
    pays.push({ date, amount: D(need(p, "amount")).money(), category: cat, eod: !!p.eod,
                ps: todate(p.ps) || date, pe: todate(p.pe) || date,
                in_liability: inl === null || inl === undefined ? LIABILITY_CATEGORIES.has(cat) : !!inl });
  }
  pays.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.eod - b.eod);
  return pays;
}
