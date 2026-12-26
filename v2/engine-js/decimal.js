/* Decimal arithmetic matching the Python engine: 34 significant digits, ties to even.
 * A value is c * 10^e with c a BigInt, so no amount ever passes through a binary float. */
const PREC = 34;
const pow10 = [1n];
const ten = n => { for (let i = pow10.length; i <= n; i++) pow10.push(pow10[i - 1] * 10n); return pow10[n]; };
const abs = c => c < 0n ? -c : c;

// Divide by 10^n, rounding ties to even (or away from zero when halfUp).
function cut(c, n, halfUp) {
  const d = ten(n), a = abs(c);
  let q = a / d;
  const twice = (a % d) * 2n;
  if (twice > d || (twice === d && (halfUp || q % 2n === 1n))) q++;
  return c < 0n ? -q : q;
}

function round(c, e) {
  const extra = abs(c).toString().length - PREC;
  if (extra <= 0) return new Dec(c, e);
  let q = cut(c, extra);
  if (abs(q) === ten(PREC)) { q /= 10n; e++; }
  return new Dec(q, e + extra);
}

export class Dec {
  constructor(c, e = 0) { this.c = c; this.e = e; }

  static of(x) {
    if (x instanceof Dec) return x;
    if (x === null || x === undefined || x === "") return ZERO;
    const m = /^\s*([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?\s*$/.exec(String(x));
    if (!m || !(m[2] || m[3])) throw new Error(`Not a number: ${x}`);
    const c = BigInt((m[2] || "") + (m[3] || ""));
    return new Dec(m[1] === "-" ? -c : c, Number(m[4] || 0) - (m[3] || "").length);
  }

  add(y) {
    y = Dec.of(y);
    if (!this.c) return round(y.c, y.e);
    if (!y.c) return round(this.c, this.e);
    const e = Math.min(this.e, y.e);
    return round(this.c * ten(this.e - e) + y.c * ten(y.e - e), e);
  }
  sub(y) { return this.add(Dec.of(y).neg()); }
  mul(y) { y = Dec.of(y); return round(this.c * y.c, this.e + y.e); }
  div(y) {
    y = Dec.of(y);
    if (!y.c) throw new Error("Division by zero");
    if (!this.c) return ZERO;
    const shift = Math.max(0, PREC + abs(y.c).toString().length - abs(this.c).toString().length + 1);
    const n = this.c * ten(shift);
    let q = n / y.c;
    let e = this.e - y.e - shift;
    if (n % y.c !== 0n) { q = q * 10n + ((n < 0n) === (y.c < 0n) ? 1n : -1n); e--; }  // sticky digit
    else while (e < this.e - y.e && q % 10n === 0n) { q /= 10n; e++; }
    return round(q, e);
  }
  powInt(n) { return round(this.c ** BigInt(n), this.e * n); }
  neg() { return new Dec(-this.c, this.e); }
  abs() { return new Dec(abs(this.c), this.e); }
  isZero() { return this.c === 0n; }
  cmp(y) {
    y = Dec.of(y);
    const e = Math.min(this.e, y.e);
    const a = this.c * ten(this.e - e), b = y.c * ten(y.e - e);
    return a < b ? -1 : a > b ? 1 : 0;
  }
  lt(y) { return this.cmp(y) < 0; }
  lte(y) { return this.cmp(y) <= 0; }
  gt(y) { return this.cmp(y) > 0; }
  gte(y) { return this.cmp(y) >= 0; }
  min(y) { return Dec.of(y).lt(this) ? Dec.of(y) : this; }
  max(y) { return Dec.of(y).gt(this) ? Dec.of(y) : this; }

  // Rupees to whole paise, half up.
  paise() {
    const e = this.e + 2;
    return Number(e >= 0 ? this.c * ten(e) : cut(this.c, -e, true));
  }
  money() { return this.e >= -2 ? this : new Dec(cut(this.c, -this.e - 2, true), -2); }
  toNumber() { return Number(this.toString()); }
  // Shortest form, for comparing and saving.
  toString() {
    let { c, e } = this;
    if (!c) return "0";
    while (c % 10n === 0n) { c /= 10n; e++; }
    return new Dec(c, e).text();
  }
  // With its own decimal places kept, as Python prints it in messages.
  text() {
    const { c, e } = this;
    const sign = c < 0n ? "-" : "";
    let d = abs(c).toString();
    if (e >= 0) return sign + d + "0".repeat(e);
    d = d.padStart(1 - e, "0");
    return sign + d.slice(0, e) + "." + d.slice(e);
  }
  toJSON() { return this.toString(); }

  exp() {
    if (!this.c) return ONE;
    let x = abs(fixed(this)), halvings = 0;
    while (x > SCALE / 1000n) { x >>= 1n; halvings++; }
    let sum = SCALE, term = SCALE;
    for (let k = 1n; term !== 0n; k++) { term = term * x / (SCALE * k); sum += term; }
    for (; halvings; halvings--) sum = sum * sum / SCALE;
    if (this.c < 0n) sum = SCALE * SCALE / sum;
    return round(sum, -PLACES);
  }
  ln() {
    if (this.c <= 0n) throw new Error("Logarithm of a non-positive number");
    let x = fixed(this), twos = 0n;
    while (x > SCALE * 3n / 2n) { x /= 2n; twos++; }
    while (x < SCALE * 3n / 4n) { x *= 2n; twos--; }
    return round(lnSeries(x) + twos * LN2, -PLACES);
  }
}

// exp and ln work in fixed point with far more places than the result keeps.
const PLACES = 90;
const SCALE = 10n ** BigInt(PLACES);
const fixed = d => d.e + PLACES >= 0 ? d.c * ten(d.e + PLACES) : cut(d.c, -d.e - PLACES);
function lnSeries(x) {  // 2 atanh((x-1)/(x+1))
  const u = (x - SCALE) * SCALE / (x + SCALE), u2 = u * u / SCALE;
  let sum = 0n, term = u;
  for (let k = 1n; term !== 0n; k += 2n) { sum += term / k; term = term * u2 / SCALE; }
  return 2n * sum;
}
const LN2 = lnSeries(2n * SCALE);

export const ZERO = new Dec(0n);
export const ONE = new Dec(1n);
export const D = Dec.of;
export const sum = xs => xs.reduce((a, b) => a.add(b), ZERO);
