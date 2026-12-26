/* Discounting. Port of backend/app/engine/rates.py. */
import { D, ZERO, ONE } from "./decimal.js";
import { fromOrdinal, parts, daysInMonth } from "./schedule.js";

const cache = new Map();

// Position in years of the START of day `n` (ordinal). Differences of positions are year fractions.
export function pos(n, daycount) {
  const key = daycount + n;
  let v = cache.get(key);
  if (v) return v;
  if (daycount === "ACT365") v = D(n).div(365);
  else {
    const [y, m, d] = parts(fromOrdinal(n));
    v = D(y * 12 + m - 1).add(D(d - 1).div(daysInMonth(y, m))).div(12);
  }
  cache.set(key, v);
  return v;
}

export function effectiveRate(pct, rateType = "EFFECTIVE") {
  const r = D(pct).div(100);
  return rateType === "NOMINAL_MONTHLY" ? ONE.add(r.div(12)).powInt(12).sub(ONE) : r;
}

// flows: [[instant ordinal, amount]] discounted to instant n0 at effective annual rate r.
export function pv(flows, n0, r, daycount) {
  const ln = ONE.add(r).ln(), p0 = pos(n0, daycount);
  return flows.reduce((acc, [n, a]) => acc.add(a.mul(pos(n, daycount).sub(p0).neg().mul(ln).exp())), ZERO);
}

// Effective annual rate at which PV(flows) = target. null if no rate in (-90%, 400%) works.
export function impliedRate(flows, n0, target, daycount) {
  target = D(target);
  let lo = D("-0.9"), hi = D(4);
  if (!flows.length || target.lte(0) || pv(flows, n0, lo, daycount).lt(target) || pv(flows, n0, hi, daycount).gt(target)) return null;
  for (let i = 0; i < 12; i++) {
    const mid = lo.add(hi).div(2);
    if (pv(flows, n0, mid, daycount).gt(target)) lo = mid;
    else hi = mid;
  }
  let r = lo.add(hi).div(2);
  for (let i = 0; i < 30; i++) {  // Newton
    const ln = ONE.add(r).ln(), p0 = pos(n0, daycount);
    let f = ZERO, df = ZERO;
    for (const [n, a] of flows) {
      const t = pos(n, daycount).sub(p0);
      const v = a.mul(t.neg().mul(ln).exp());
      f = f.add(v);
      df = df.sub(t.mul(v).div(ONE.add(r)));
    }
    if (df.isZero()) break;
    const step = f.sub(target).div(df);
    r = r.sub(step);
    if (step.abs().lt("1e-24")) break;
  }
  return r;
}
