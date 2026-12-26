/* Excel, Word and PDF outputs. Excel workpapers carry live formulas; nothing that can be recomputed is hard-punched.
 * Port of backend/app/services/export.py, template.py, the documents in disclosure.py and their routes. */
import { D } from "./decimal.js";
import { MTYPES, EVENT_GUIDE, CHECKLIST } from "./rules.js";
import { per, pend, padd, policy, MONTHS } from "./ledger.js";
import { toOrdinal, fromOrdinal } from "./schedule.js";
import { pos } from "./rates.js";
import { Workbook, serial, colName } from "./xlsx.js";
import * as docx from "./docx.js";
import { wrap, width, clean, Page, assemble } from "./pdf.js";
import { zip } from "./zip.js";
import { bad, row, total, compare, filters, scoped, sums, fmt, SCALES, nameOf, entity, dayMonth, monYear, pstart, pyRound, pyFloat, whole } from "./common.js";
import { build, checklist, judgements, exceptions, range, deposits, ADD } from "./reports.js";
import { voucher } from "./month.js";
import { FIELDS, commas } from "./migration.js";
import { SAMPLE_FIELDS, SAMPLE_ROWS } from "./sample.js";
import { file, XLSX, DOCX } from "./uploads.js";
import { listLeases } from "./api.js";

const NAVY = "#0D1540", BLUE = "#2653F1";
// Indian digit grouping. Excel allows two conditions per format, so it is chosen by the sign and size of the value.
const INR_P = "[>=10000000]##\\,##\\,##\\,##0.00;[>=100000]##\\,##\\,##0.00;#,##0.00";
const INR_C = "#,##0.00;(##\\,##\\,##\\,##0.00);-";  // negative, one crore or more
const INR_L = "#,##0.00;(##\\,##\\,##0.00);-";  // negative, one lakh or more
const NUM = "#,##0.00;(#,##0.00);-";

const stampOf = x => String(x ?? "").slice(0, 16).replace("T", " ");

class Book {
  constructor(company, title, sub) {
    this.wb = new Workbook();
    Object.assign(this, { company, title, sub });
    const a = k => this.wb.addFormat({ font_name: "Arial", font_size: 9, valign: "vcenter", ...k });
    const line = { border: 1, border_color: "#E1E5F2" }, blue = { font_color: "#0000FF" }, sum = { bold: 1, ...line, bg_color: "#E9EEFE" };
    const F = this.F = {
      t: a({ bold: 1, font_size: 14, font_color: NAVY }), s: a({ font_color: "#5A6385" }),
      h: a({ bold: 1, font_color: "white", bg_color: NAVY, border: 1, border_color: "#C9D0E6", text_wrap: 1, valign: "top" }),
      x: a(line), w: a({ ...line, text_wrap: 1, valign: "top" }), n: a({ num_format: NUM, ...line }), i: a({ num_format: NUM, ...line, ...blue }),
      d: a({ num_format: "dd-mmm-yyyy", ...line, align: "left" }), di: a({ num_format: "dd-mmm-yyyy", ...line, ...blue, align: "left" }),
      p: a({ num_format: "0.0000%", ...line }), pi: a({ num_format: "0.0000%", ...line, ...blue }), f: a({ num_format: "0.00000000", ...line }),
      b: a(sum), bn: a({ ...sum, num_format: NUM, top: 1 }), q: a({ num_format: "0", ...line }), sec: a({ bold: 1, font_size: 11, font_color: BLUE }),
      ok: a({ bold: 1, ...line, font_color: "#1E7A48" }) };
    for (const [k, code] of [["p", INR_P], ["c", INR_C], ["l", INR_L]]) {
      F["n_" + k] = a({ num_format: code, ...line });
      F["i_" + k] = a({ num_format: code, ...line, ...blue });
      F["bn_" + k] = a({ ...sum, num_format: code, top: 1 });
    }
  }

  sheet(name, widths, heading, freeze) {
    const w = this.wb.addWorksheet(name.slice(0, 31));
    w.hideGrid = true;
    this.indian(w);
    w.fit = true;
    w.writeString(0, 0, this.company, this.F.t);
    w.writeString(1, 0, heading || name, this.F.sec);
    w.writeString(2, 0, this.sub, this.F.s);
    widths.forEach((x, i) => w.setColumn(i, i, x));
    if (freeze) { w.freeze(...freeze); w.repeatRow(freeze[0] - 1); }
    return w;
  }

  // Money cells on this sheet use Indian grouping, by the sign of the (stored) value.
  indian(w) {
    const F = this.F, money = new Map(["n", "i", "bn"].map(k => [F[k], [F[k], F[k + "_p"], F[k + "_l"], F[k + "_c"]]]));
    const pick = (f, v) => !money.has(f) || typeof v !== "number" || !v ? f : money.get(f)[v > 0 ? 1 : v <= -1e7 ? 3 : v <= -1e5 ? 2 : 0];
    const num = w.writeNumber.bind(w), formula = w.writeFormula.bind(w);
    w.writeNumber = (r, c, v, f) => num(r, c, v, pick(f, v));
    w.writeFormula = (r, c, x, f, value = 0) => formula(r, c, x, pick(f, value), value);
  }

  head(w, r, cols, c0 = 0) { cols.forEach((c, i) => w.writeString(r, c0 + i, c, this.F.h)); }
  done() { return this.wb.build(); }
}

const rs = v => (v || 0) / 100;

// cols: [label, key, kind, width]; kind: x text, n money in paise, d date, q integer, r plain number
function table(company, title, sub, cols, rows) {
  const b = new Book(company, title, sub);
  const w = b.sheet("Data", cols.map(c => c[3]), title, [5, 0]);
  b.head(w, 4, cols.map(c => c[0]));
  rows.forEach((r, i) => cols.forEach(([, k, kind], j) => {
    const v = r[k];
    if (v === null || v === undefined) w.writeBlank(5 + i, j, null, b.F.x);
    else if (kind === "n") w.writeNumber(5 + i, j, rs(v), b.F.n);
    else if (kind === "d") w.writeDate(5 + i, j, String(v), b.F.d);
    else if (kind === "q" || kind === "r") w.writeNumber(5 + i, j, v, b.F[kind === "q" ? "q" : "n"]);
    else w.writeString(5 + i, j, String(v), b.F.x);
  }));
  w.autofilter(4, 0, 4 + Math.max(rows.length, 1), cols.length - 1);
  return b.done();
}

function toCsv(head, rows, decimals) {
  const cell = (x, i) => {
    if (x === null || x === undefined) return "";
    if (typeof x === "number") return decimals.includes(i) ? pyFloat(x) : String(x);
    const s = /^[=+@]/.test(x) ? "'" + x : String(x);  // neutralise spreadsheet formula injection
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return new TextEncoder().encode("\uFEFF" + [head, ...rows].map((r, n) => r.map(n ? cell : x => cell(x, -1)).join(",") + "\r\n").join(""));
}

// ------------------------------------------------------------------ lease workpaper
// Excel year-fraction between two start-of-day cells or expressions.
function yf(a, b, dc) {
  if (dc === "ACT365") return `(((${b})-(${a}))/365)`;
  const g = x => `(YEAR(${x})*12+MONTH(${x})-1+(DAY(${x})-1)/DAY(EOMONTH(${x},0)))/12`;
  return `(${g(b)}-${g(a)})`;
}
const day = x => typeof x === "number" ? fromOrdinal(x) : x.slice(0, 10);
const X = x => serial(day(x));
const cap = s => s.replace(/_/g, " ").toLowerCase().replace(/^./, ch => ch.toUpperCase());

function leaseWorkpaper(c, lease, store, asAt, users) {
  const mine = table => c.own(table, r => r.lease_id === lease.id);
  const v = mine("version").find(x => x.version === lease.version);
  const mv = mine("movement").sort(compare(m => m.date, m => m.grp, m => m.id));
  const bal = new Map(mine("balance").map(b => [b.period, b]));
  const gl = Object.fromEntries(c.own("gl").map(g => [g.role, g]));
  const dc = lease.terms.convention?.daycount || "ACT365";
  const b = new Book(c.company.name, "Lease workpaper", `Lease ${lease.ref} | Store ${store.code} ${store.name} | As at ${dayMonth(asAt)} | Schedule version ${lease.version} | Engine ${v ? v.engine : ""}`);
  const F = b.F;
  const segs = v.segments || [];
  // Values are stored beside every formula so Protected View and file previews show numbers before Excel recalculates.
  const V = (a, z) => Number(pos(z, dc).sub(pos(a, dc)).toString());
  const SER = n => n - 693594;  // date ordinal to Excel serial
  const LS = (role, { upto = null, frm = null, skip = [], ref = null, only = null } = {}) => total(mv.filter(m => m.role === role
    && (upto === null || toOrdinal(m.date) < upto) && (frm === null || toOrdinal(m.date) >= frm) && !skip.includes(m.mtype)
    && (only === null || only.includes(m.mtype)) && (ref === null || m.ref === ref)), m => m.amount) / 100;
  const ROU3 = ["ROU_GROSS", "ROU_ACCDEP", "ROU_ACCIMP"];
  const S = b.sheet("Summary", [38, 26, 26, 60], "Lease summary and conclusion");
  const J = b.sheet("Judgements", [36, 90], "Accounting judgements and approvals");
  const P = b.sheet("Discounted cash flows", [6, 13, 13, 13, 10, 16, 13, 12, 14, 16], "Discounted cash flow workings by measurement date");
  const A = b.sheet("Liability schedule", [13, 34, 16, 11, 11, 15, 15, 16, 16, 16, 11], "Lease liability amortisation", [5, 2]);
  const R = b.sheet("ROU schedule", [13, 13, 17, 16, 17, 13, 16, 17, 17, 11], "Right-of-use asset and depreciation", [9, 2]);
  const Dp = b.sheet("Deposit schedule", [10, 13, 13, 16, 16, 10, 15, 16, 16, 11], "Security deposit at amortised cost (Ind AS 109)");
  const C = b.sheet("Current and maturity", [52, 18, 18, 50], "Current / non-current split and maturity analysis");
  const G = b.sheet("Ledger and journals", [12, 9, 20, 20, 34, 12, 16, 16, 16, 10], "Accounting entries for this lease", [5, 0]);
  const H = b.sheet("Versions and trail", [10, 20, 40, 14, 70], "Schedule versions, events and audit trail");
  // ---- ledger
  b.head(G, 4, ["Date", "Period", "Entry", "Account role", "GL account", "GL code", "Debit", "Credit", "Net", "Ref"]);
  mv.forEach((m, i) => {
    const r = 5 + i, g = gl[m.role];
    G.writeDate(r, 0, X(m.date), F.d); G.writeNumber(r, 1, m.period, F.q); G.write(r, 2, m.mtype, F.x); G.write(r, 3, m.role, F.x);
    G.write(r, 4, g ? g.name : "", F.x); G.write(r, 5, g ? g.code : "", F.x);
    G.writeNumber(r, 6, rs(Math.max(m.amount, 0)), F.n); G.writeNumber(r, 7, rs(Math.max(-m.amount, 0)), F.n);
    G.writeFormula(r, 8, `=G${r + 1}-H${r + 1}`, F.n, rs(m.amount)); G.write(r, 9, m.ref || "", F.x);
  });
  const n = 5 + mv.length;
  const LG = col => `'Ledger and journals'!$${col}$6:$${col}$${n}`;
  // ---- discounted cash flows
  let at = 4;
  const segCells = [];
  segs.forEach((sg, k) => {
    P.write(at, 0, `Measurement ${k + 1}: ${cap(sg.label)}`, F.sec);
    P.write(at + 1, 0, "Date", F.b); P.writeDate(at + 1, 1, X(sg.date), F.di); P.write(at + 1, 2, "Discount rate", F.b); P.writeNumber(at + 1, 3, Number(sg.rate), F.pi);
    P.write(at + 1, 4, "PV", F.b);
    const dcell = `$B$${at + 2}`, rcell = `$D$${at + 2}`;
    b.head(P, at + 2, ["#", "Payment date", "Period from", "Period to", "Timing", "Amount", "Settles", "Years", "Factor", "Present value"]);
    const a0 = at + 3;
    sg.payments.forEach((q, i) => {
      const r = a0 + i;
      P.writeNumber(r, 0, i + 1, F.q); P.writeDate(r, 1, X(q.date), F.di); P.writeDate(r, 2, X(q.ps), F.d); P.writeDate(r, 3, X(q.pe), F.d); P.write(r, 4, q.eod ? "Arrears" : "Advance", F.x);
      P.writeNumber(r, 5, Number(q.amount), F.i);
      const m = toOrdinal(q.date) + (q.eod ? 1 : 0);
      const t = V(sg.n, m), df = (1 + Number(sg.rate)) ** -t;
      P.writeFormula(r, 6, `=B${r + 1}+IF(E${r + 1}="Arrears",1,0)`, F.d, SER(m));
      P.writeFormula(r, 7, "=" + yf(dcell, `G${r + 1}`, dc), F.f, t); P.writeFormula(r, 8, `=(1+${rcell})^(-H${r + 1})`, F.f, df);
      P.writeFormula(r, 9, `=F${r + 1}*I${r + 1}`, F.n, Number(q.amount) * df);
    });
    const e = a0 + Math.max(sg.payments.length, 1);
    P.write(e, 0, "Total", F.b);
    for (const col of [1, 2, 3, 4, 6, 7, 8]) P.writeBlank(e, col, null, F.b);
    P.writeFormula(e, 5, `=SUM(F${a0 + 1}:F${e})`, F.bn, total(sg.payments, q => Number(q.amount)));
    P.writeFormula(e, 9, `=SUM(J${a0 + 1}:J${e})`, F.bn, Number(sg.pv));
    P.writeFormula(at + 1, 5, `=J${e + 1}`, F.bn, Number(sg.pv));
    segCells.push({ n: sg.n, date: dcell, rate: `'Discounted cash flows'!${rcell}`, pv: `'Discounted cash flows'!$J$${e + 1}`, a: a0 + 1, z: Math.max(e, a0 + 1), end: sg.end });
    at = e + 3;
  });
  // ---- liability schedule
  const lines = [];  // [instant, phase, description, payment, segment index or null, ledger period]
  let mxA = 0, mxR = 0, az = 6;
  if (!lease.exemption && segs.length) {
    const i0 = segs[0].n, tail = segs[segs.length - 1];
    const last = [...tail.payments.map(q => q.date), String(tail.end), fromOrdinal(tail.n)].reduce((a, x) => x > a ? x : a);
    for (const pr of [...bal.keys()].sort((a, b) => a - b)) {
      const me = toOrdinal(pend(pr)) + 1;
      if (me > i0 && pr <= per(last.slice(0, 10))) lines.push([me, 2, "Month-end", 0, null, pr]);
    }
    segs.forEach((sg, k) => {
      const next = k + 1 < segs.length ? segs[k + 1].n : 1e9;
      for (const q of sg.payments) {
        const m = toOrdinal(q.date) + (q.eod ? 1 : 0);
        if (m < next || (m === next && q.eod)) lines.push([m, q.eod ? 1 : 4, `Lease payment (${q.category.toLowerCase()})`, Number(q.amount), null, null]);
      }
      if (k) lines.push([sg.n, 3, cap(sg.label), 0, k, null]);
    });
    lines.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    b.head(A, 4, ["Settles / closes", "Description", "Opening", "Years", "Rate", "Interest", "Payment", "Remeasurement", "Closing", "Ledger balance", "Difference"]);
    A.writeDate(5, 0, X(segs[0].date), F.d); A.write(5, 1, segs[0].label, F.b);
    for (let col = 2; col < 7; col++) A.writeBlank(5, col, null, F.b);
    A.writeFormula(5, 7, "=" + segCells[0].pv, F.bn, Number(segs[0].pv)); A.writeFormula(5, 8, "=H6", F.bn, Number(segs[0].pv));
    A.writeBlank(5, 9, null, F.b); A.writeBlank(5, 10, null, F.b);
    let cur = 0, run = Number(segs[0].pv), prev = segs[0].n;
    lines.forEach(([m, , desc, amount, sk, pr], i) => {
      const r = 6 + i;
      A.writeDate(r, 0, X(m), F.d); A.write(r, 1, desc + (pr ? ` ${monYear(pend(pr))}` : ""), F.x); A.writeFormula(r, 2, `=I${r}`, F.n, run);
      const t = V(prev, m), interest = run * ((1 + Number(segs[cur].rate)) ** t - 1);
      prev = m;
      A.writeFormula(r, 3, "=" + yf(`A${r}`, `A${r + 1}`, dc), F.f, t); A.writeFormula(r, 4, "=" + segCells[cur].rate, F.p, Number(segs[cur].rate));
      A.writeFormula(r, 5, `=C${r + 1}*((1+E${r + 1})^D${r + 1}-1)`, F.n, interest);
      run += interest - amount;
      A.writeNumber(r, 6, -amount || 0, amount ? F.i : F.n);
      if (sk !== null) {
        cur = sk;
        A.writeFormula(r, 7, `=${segCells[sk].pv}-C${r + 1}-F${r + 1}`, F.n, Number(segs[sk].pv) - run);
        run = Number(segs[sk].pv);
      } else A.writeBlank(r, 7, null, F.n);
      A.writeFormula(r, 8, `=C${r + 1}+F${r + 1}+G${r + 1}+H${r + 1}`, F.n, run);
      if (pr) {
        const gap = pyRound(run - rs(bal.get(pr).liability), 2);
        A.writeFormula(r, 9, `=-SUMIFS(${LG("I")},${LG("D")},"LEASE_LIAB",${LG("B")},"<=${pr}")`, F.n, rs(bal.get(pr).liability));
        A.writeFormula(r, 10, `=ROUND(I${r + 1}-J${r + 1},2)`, F.n, gap);
        mxA = Math.max(mxA, Math.abs(gap));
      } else { A.writeBlank(r, 9, null, F.x); A.writeBlank(r, 10, null, F.x); }
    });
    az = 6 + lines.length;
    A.write(2, 5, "Largest difference to ledger", F.s); A.writeFormula(2, 8, `=MAX(MAX(K7:K${az}),-MIN(K7:K${az}))`, F.bn, mxA);
  } else A.write(4, 0, "Recognition exemption applied: no lease liability is measured (Ind AS 116.5-6). See the ledger for the straight-line expense.", F.s);
  // ---- ROU
  const ini = v.initial || {};
  if (!lease.exemption && Object.keys(ini).length) {
    const w0 = segs[0].date, w0n = toOrdinal(w0);
    const opening = lease.source === "MIG_B";
    R.write(4, 0, "Depreciation is straight-line over remaining life: opening after adjustments x years in interval / years to depreciation end (Ind AS 116.31-32).", F.s);
    R.write(5, 0, "Adjustments are read from the ledger tab; depreciation is recomputed here and compared with the ledger.", F.s);
    b.head(R, 8, ["From", "To (start of)", "Opening NBV", "Adjustments", "Depreciable base", "Dep. end (start of)", "Depreciation", "Closing NBV", "Ledger NBV", "Difference"]);
    const set = new Set([w0n, ...[...bal.keys()].filter(p => pend(p) >= w0).map(p => toOrdinal(pend(p)) + 1)]);
    const ends = [[w0n, ini.dep_end]];
    for (const t of v.trace || []) { set.add(toOrdinal(t.date)); ends.push([toOrdinal(t.date), t.dep_end]); }
    const stop = Math.max(ends[ends.length - 1][1], ends[ends.length - 1][0]);
    const cuts = [...set].sort((a, b) => a - b).filter(x => x <= stop + 31);
    let nbv = 0;
    for (let i = 0; i < cuts.length - 1; i++) {
      const r = 9 + i, a = cuts[i], z = cuts[i + 1];
      const de = ends.filter(([from]) => from <= a).pop()[1];
      R.writeDate(r, 0, X(a), F.d); R.writeDate(r, 1, X(z), F.d);
      if (i) R.writeFormula(r, 2, `=H${r}`, F.n, nbv);
      else R.writeNumber(r, 2, 0, F.n);
      // opening rows for migrated leases are dated the day before cutover
      const early = opening && !i;
      const cond = "SUM(" + ROU3.map(ro => `SUMIFS(${LG("I")},${LG("D")},"${ro}",${LG("A")},">="&A${r + 1}${early ? "-1" : ""},${LG("A")},"<"&B${r + 1},${LG("C")},"<>DEPRECIATION",${LG("C")},"<>EXPIRY")`).join(",") + ")";
      const adjust = total(ROU3, ro => LS(ro, { upto: z, frm: a - (early ? 1 : 0), skip: ["DEPRECIATION", "EXPIRY"] })), base = nbv + adjust;
      const dep = de <= a ? 0 : -base * V(a, Math.min(z, de)) / V(a, de);
      nbv = base + dep;
      R.writeFormula(r, 3, "=" + cond, F.n, adjust); R.writeFormula(r, 4, `=C${r + 1}+D${r + 1}`, F.n, base); R.writeDate(r, 5, X(de), F.di);
      R.writeFormula(r, 6, `=IF(F${r + 1}<=A${r + 1},0,-E${r + 1}*${yf(`A${r + 1}`, `MIN(B${r + 1},F${r + 1})`, dc)}/${yf(`A${r + 1}`, `F${r + 1}`, dc)})`, F.n, dep);
      R.writeFormula(r, 7, `=E${r + 1}+G${r + 1}`, F.n, nbv);
      if (fromOrdinal(z).endsWith("-01")) {
        const ledger = total(ROU3, ro => LS(ro, { upto: z })), gap = pyRound(nbv - ledger, 2);
        R.writeFormula(r, 8, "=SUM(" + ROU3.map(ro => `SUMIFS(${LG("I")},${LG("D")},"${ro}",${LG("A")},"<"&B${r + 1})`).join(",") + ")", F.n, ledger);
        mxR = Math.max(mxR, Math.abs(gap));
        R.writeFormula(r, 9, `=ROUND(H${r + 1}-I${r + 1},2)`, F.n, gap);
      }
    }
    const rz = 9 + cuts.length - 1;
    R.write(2, 5, "Largest difference to ledger", F.s); R.writeFormula(2, 7, `=MAX(MAX(J10:J${rz}),-MIN(J10:J${rz}))`, F.bn, mxR);
    R.write(6, 0, "Initial cost", F.b);
    const initial = opening ? ["OPENING"] : Object.keys(MTYPES).filter(x => x.startsWith("INITIAL"));
    R.writeFormula(6, 2, "=SUM(" + initial.map(k => `SUMIFS(${LG("I")},${LG("D")},"ROU_GROSS",${LG("C")},"${k}")`).join(",") + ")", F.bn, LS("ROU_GROSS", { only: initial }));
    R.write(6, 3, "Lease liability component", F.b); R.writeFormula(6, 4, "='Liability schedule'!H6", F.bn, Number(segs[0].pv));
  }
  // ---- deposits
  let top = 4;
  const metas = new Map();
  for (const [held, from] of [[ini.deps || [], null], ...(v.trace || []).map(t => [t.deps || [], toOrdinal(t.date)])])
    for (const q of held) {
      if (!metas.has(q.id)) metas.set(q.id, []);
      metas.get(q.id).push([from || q.start, q]);
    }
  for (const [did, hist] of metas) {
    const q0 = hist[0][1], rate = Number(q0.rate);
    Dp.write(top, 0, `Deposit ${did}`, F.sec); Dp.write(top + 1, 0, "Face", F.b); Dp.writeNumber(top + 1, 1, Number(q0.face), F.i);
    Dp.write(top + 1, 2, "Effective rate", F.b); Dp.writeNumber(top + 1, 3, rate, F.pi);
    Dp.write(top + 1, 4, "Expected refund (end of)", F.b); Dp.writeDate(top + 1, 5, X(q0.refund - 1), F.di);
    Dp.write(top + 2, 0, "Initial present value check", F.s);
    if (!Number(q0.coupon)) {
      const [y, m, d] = fromOrdinal(q0.start).split("-");
      Dp.writeFormula(top + 2, 3, `=B${top + 2}*(1+D${top + 2})^(-${yf(`DATE(${y},${m},${d})`, `(F${top + 2}+1)`, dc)})`, F.n, Number(q0.face) * (1 + rate) ** -V(q0.start, q0.refund));
    }
    const rc = `$D$${top + 2}`;
    b.head(Dp, top + 3, ["Ref", "From", "To (start of)", "Opening", "Receipts / payments / revisions", "Grows to", "Interest income", "Closing", "Ledger balance", "Difference"]);
    const st = q0.start;
    const cuts = [...new Set([st, ...[...bal.keys()].map(p => toOrdinal(pend(p)) + 1).filter(x => x > st),
      ...mv.filter(m => m.ref === did && m.mtype !== "DEPOSIT_INCOME" && m.mtype !== "OPENING" && toOrdinal(m.date) > st).map(m => toOrdinal(m.date))])].sort((a, b) => a - b);
    let run = 0;
    for (let i = 0; i < cuts.length - 1; i++) {
      const r = top + 4 + i, a = cuts[i], z = cuts[i + 1];
      const past = hist.filter(([from]) => from <= a);
      const refund = past.length ? past[past.length - 1][1].refund : q0.refund;
      Dp.write(r, 0, did, F.x); Dp.writeDate(r, 1, X(a), F.d); Dp.writeDate(r, 2, X(z), F.d);
      if (i) Dp.writeFormula(r, 3, `=H${r}`, F.n, run);
      else Dp.writeNumber(r, 3, 0, F.n);
      const early = lease.source === "MIG_B" && !i;
      const moved = LS("DEPOSIT", { upto: z, frm: a - (early ? 1 : 0), skip: ["DEPOSIT_INCOME"], ref: did });
      const interest = (run + moved) * ((1 + rate) ** Math.max(0, V(a, Math.min(z, refund))) - 1);
      run += moved + interest;
      Dp.writeFormula(r, 4, `=SUMIFS(${LG("I")},${LG("D")},"DEPOSIT",${LG("J")},A${r + 1},${LG("A")},">="&B${r + 1}${early ? "-1" : ""},${LG("A")},"<"&C${r + 1},${LG("C")},"<>DEPOSIT_INCOME")`, F.n, moved);
      Dp.writeDate(r, 5, X(refund), F.d);
      Dp.writeFormula(r, 6, `=(D${r + 1}+E${r + 1})*((1+${rc})^MAX(0,${yf(`B${r + 1}`, `MIN(C${r + 1},F${r + 1})`, dc)})-1)`, F.n, interest);
      Dp.writeFormula(r, 7, `=D${r + 1}+E${r + 1}+G${r + 1}`, F.n, run);
      if (fromOrdinal(z).endsWith("-01")) {
        const ledger = LS("DEPOSIT", { upto: z, ref: did });
        Dp.writeFormula(r, 8, `=SUMIFS(${LG("I")},${LG("D")},"DEPOSIT",${LG("J")},A${r + 1},${LG("A")},"<"&C${r + 1})`, F.n, ledger);
        Dp.writeFormula(r, 9, `=ROUND(H${r + 1}-I${r + 1},2)`, F.n, pyRound(run - ledger, 2));
      }
    }
    top += 6 + cuts.length;
  }
  if (!metas.size) Dp.write(4, 0, "No security deposit is held for this lease.", F.s);
  // ---- current and maturity
  const pr = per(asAt), BUCKETS = [1, 2, 3, 4, 5, 6];
  const LABELS = ["Less than 1 year", "1 to 2 years", "2 to 3 years", "3 to 4 years", "4 to 5 years", "More than 5 years"];
  if (!lease.exemption && segs.length && bal.has(pr)) {
    const asAtN = toOrdinal(asAt);
    const k = segs.reduce((found, s, i) => s.n <= asAtN ? i : found, 0);
    const sc = segCells[k];
    const rng = col => `'Discounted cash flows'!$${col}$${sc.a}:$${col}$${sc.z}`;
    C.write(4, 0, "Reporting date", F.x); C.writeDate(4, 1, X(asAt), F.di); C.write(5, 0, "Discount rate in force", F.x); C.writeFormula(5, 1, "=" + sc.rate, F.p, Number(segs[k].rate));
    b.head(C, 7, ["Undiscounted contractual payments", "Amount", "Ledger schedule", "Basis"]);
    const bb = bal.get(pr);
    const ev = i => `EDATE($B$5+1,${12 * i})`;
    for (let i = 0; i < 6; i++) {
      const lo = i === 0 ? "$B$5+1" : ev(i);
      // a payment settling exactly on a boundary belongs to the later bucket unless it is an arrears payment
      const mLo = `((${rng("G")}>${lo})+(${rng("G")}=${lo})*(${rng("E")}="Advance"))`;
      const mHi = i < 5 ? `((${rng("G")}<${ev(i + 1)})+(${rng("G")}=${ev(i + 1)})*(${rng("E")}="Arrears"))` : "1";
      C.write(8 + i, 0, LABELS[i], F.x); C.writeFormula(8 + i, 1, `=SUMPRODUCT(${rng("F")}*${mLo}*${mHi})`, F.n, rs(bb[`b${i + 1}`])); C.writeNumber(8 + i, 2, rs(bb[`b${i + 1}`]), F.n);
      C.write(8 + i, 3, "Ind AS 107.39(a), B11; Ind AS 116.58", F.x);
    }
    const all = total(BUCKETS, i => bb[`b${i}`]);
    C.write(14, 0, "Total undiscounted", F.b); C.writeFormula(14, 1, "=SUM(B9:B14)", F.bn, rs(all)); C.writeFormula(14, 2, "=SUM(C9:C14)", F.bn, rs(all)); C.write(14, 3, "", F.b);
    C.write(16, 0, "Lease liability at reporting date (PV of remaining payments)", F.x);
    const pvat = dt => `SUMPRODUCT(${rng("F")}*((${rng("G")}>${dt})+(${rng("G")}=${dt})*(${rng("E")}="Advance"))*(1+$B$6)^(-(${rng("H")}-${yf("'Discounted cash flows'!" + sc.date, dt, dc)})))`;
    C.writeFormula(16, 1, "=" + pvat("($B$5+1)"), F.n, rs(bb.liability)); C.writeNumber(16, 2, rs(bb.liability), F.n); C.write(16, 3, "Independent of the roll-forward: discounts future payments directly", F.w);
    C.write(17, 0, "Liability remaining 12 months later", F.x); C.writeFormula(17, 1, "=" + pvat(ev(1)), F.n, rs(bb.liability - bb.current)); C.write(17, 3, "Balance after the next 12 months of payments and interest", F.w);
    const principal = (lease.terms.convention?.current_method || "PRINCIPAL") === "PRINCIPAL";
    C.write(18, 0, "Current portion", F.b);
    C.writeFormula(18, 1, "=MIN(B17,MAX(0,B17-B18" + (principal ? "" : `*(1+$B$6)^(-${yf("($B$5+1)", ev(1), dc)})`) + "))", F.bn, rs(bb.current)); C.writeNumber(18, 2, rs(bb.current), F.bn);
    C.write(18, 3, principal ? "Principal falling due within 12 months" : "Present value of payments due within 12 months", F.w);
    C.write(19, 0, "Non-current portion", F.b); C.writeFormula(19, 1, "=B17-B19", F.bn, rs(bb.liability - bb.current)); C.writeNumber(19, 2, rs(bb.liability - bb.current), F.bn);
  }
  // ---- judgements
  const jd = lease.judgement || {};
  const names = { contains_lease: "Does the contract contain a lease?", identified_asset: "Identified asset", control: "Right to control use", commencement_basis: "Commencement date basis", term_rationale: "Lease term conclusion", renewal_months: "Renewal option (months)",
    renewal_certain: "Renewal reasonably certain?", termination_option: "Termination option", termination_certain: "Not exercising termination is reasonably certain?", penalties: "Economic incentives and penalties", ibr_basis: "Discount rate basis",
    deposit_basis: "Security deposit difference", cam_basis: "CAM / non-lease components", exemption_basis: "Recognition exemption", ibr_id: "IBR master reference", lock_in_note: "Lock-in period", turnover_pct: "Turnover rent %" };
  const shown = x => x === true ? "True" : x === false ? "False" : String(x);
  b.head(J, 4, ["Judgement", "Conclusion and rationale"]);
  let r = 5;
  for (const [k, label] of Object.entries(names))
    if (jd[k] !== null && jd[k] !== undefined && jd[k] !== "") { J.write(r, 0, label, F.w); J.writeString(r, 1, shown(jd[k]), F.w); r++; }
  for (const [label, x] of [["Prepared by", users[lease.maker_id] || ""], ["Approved by", users[lease.checker_id] || ""], ["Approved at", stampOf(lease.approved_at)]]) {
    J.write(r, 0, label, F.b); J.write(r, 1, x, F.w); r++;
  }
  r++;
  J.write(r, 0, "Standards applied", F.sec); r++;
  for (const [label, x] of [["Identifying a lease", "Ind AS 116.9-11, B9-B33"], ["Lease term", "Ind AS 116.18-21, B34-B41"], ["Initial measurement", "Ind AS 116.22-28"], ["Subsequent measurement", "Ind AS 116.29-46 (paragraph 34 is omitted in Ind AS)"], ["Security deposit", "Ind AS 109.5.1.1, B5.1.1, 5.4.1; Ind AS 113"],
    ["GST", "Not a lease payment: ICAI EAC opinion finalised 28 April 2025; Ind AS 37 Appendix C"], ["Presentation and disclosure", "Ind AS 116.47-60; Ind AS 107.39, B11; Ind AS 7.17(e), 44A"]]) {
    J.write(r, 0, label, F.w); J.write(r, 1, x, F.w); r++;
  }
  r++;
  J.write(r, 0, "Source documents", F.sec); r++;
  const docs = mine("document");
  for (const x of docs) { J.write(r, 0, x.kind, F.w); J.write(r, 1, `${x.name} | SHA-256 ${x.sha256}`, F.w); r++; }
  if (!docs.length) J.write(r, 0, "None on file. The agreement has not been uploaded.", F.s);
  // ---- versions
  b.head(H, 4, ["Version", "Created", "Reason", "Engine", "Input fingerprint (SHA-256)"]);
  r = 5;
  for (const q of mine("version").sort((a, b) => a.version - b.version)) {
    [q.version, stampOf(q.created_at), q.reason, q.engine, q.input_hash].forEach((x, i) => H.write(r, i, x, F.w));
    r++;
  }
  r++;
  b.head(H, r, ["Event", "Effective", "Type", "Status", "Rationale"]); r++;
  for (const q of mine("event").sort(compare(e => e.date, e => e.id))) {
    [`EV${q.id}`, dayMonth(q.date), (EVENT_GUIDE[q.type] || [q.type])[0], q.status, q.rationale].forEach((x, i) => H.write(r, i, x, F.w));
    r++;
  }
  // ---- summary
  b.head(S, 4, ["Item", "Value", "", "Note"]);
  const facts = [["Store", `${store.code} ${store.name}`], ["Landlord", lease.landlord], ["Asset class", lease.asset_class], ["Status", lease.status], ["Agreement date", lease.agreement_date, "date"], ["Accounting commencement", lease.commencement, "date"], ["Rent commencement", lease.rent_start, "date"],
    ["Accounting lease term end", lease.end, "date"], ["Lock-in end (information only)", lease.lock_in_end, "date"], ["Recognition exemption", lease.exemption || "None"], ["Origin", { NEW: "Created in Note Zero", MIG_A: "Migrated, history reconstructed", MIG_B: "Migrated, opening balances" }[lease.source] || lease.source],
    ["Year fraction", dc === "ACT365" ? "Actual days / 365 (Excel XNPV basis)" : "Whole months / 12 plus days / days in month"]];
  r = 5;
  for (const [label, x, kind] of facts) {
    S.write(r, 0, label, F.x);
    if (kind === "date" && x) S.writeDate(r, 1, X(x), F.d);
    else S.write(r, 1, x || "", F.x);
    S.write(r, 2, "", F.x); S.write(r, 3, "", F.x); r++;
  }
  r++;
  b.head(S, r, [`Balances at ${dayMonth(asAt)}`, "Amount", "", "Traced to"]); r++;
  const lg = (ro, sign) => `=${sign < 0 ? "-" : ""}SUMIFS(${LG("I")},${LG("D")},"${ro}",${LG("B")},"<=${pr}")`;
  for (const [label, ro, sign] of [["Gross ROU asset", "ROU_GROSS", 1], ["Accumulated depreciation", "ROU_ACCDEP", -1], ["Accumulated impairment", "ROU_ACCIMP", -1], ["Lease liability", "LEASE_LIAB", -1], ["Security deposit at amortised cost", "DEPOSIT", 1], ["Restoration provision", "RESTORATION_PROV", -1]]) {
    S.write(r, 0, label, F.x); S.writeFormula(r, 1, lg(ro, sign), F.n, sign * total(mv.filter(m => m.role === ro && m.period <= pr), m => m.amount) / 100 || 0);
    S.write(r, 2, "", F.x); S.write(r, 3, "Ledger and journals tab, all entries to this date", F.x); r++;
  }
  r++;
  b.head(S, r, ["Recalculation checks", "Difference", "Result", "What is compared"]); r++;
  const checks = [];
  if (!lease.exemption && segs.length) {
    checks.push(["Liability schedule", "='Liability schedule'!I3", "Formula roll-forward against the ledger, every month-end", mxA],
                ["ROU schedule", "='ROU schedule'!H3", "Formula depreciation against the ledger, every month-end", mxR]);
    if (bal.has(pr)) checks.push(["Liability by direct discounting", "=ABS(ROUND('Current and maturity'!B17-'Current and maturity'!C17,2))", "PV of remaining payments against the ledger at the reporting date", 0]);
  }
  checks.push(["Entries balance", `=ABS(ROUND(SUM(${LG("G")})-SUM(${LG("H")}),2))`, "Total debits less total credits", 0]);
  for (const [label, formula, what, value] of checks) {
    S.write(r, 0, label, F.x); S.writeFormula(r, 1, formula, F.n, value); S.writeFormula(r, 2, `=IF(B${r + 1}<=0.05,"Agrees","Investigate")`, F.ok, "Agrees"); S.write(r, 3, what, F.w); r++;
  }
  S.write(r + 1, 0, "Blue = input. Black = formula. Differences up to 5 paise arise from rounding each ledger entry to whole paise.", F.s);
  for (const warning of v.warnings || []) { r++; S.write(r + 1, 0, "Note: " + warning, F.s); }
  return b.done();
}

// ------------------------------------------------------------------ portfolio pack
function portfolioPack(c, f, frm, to, { scope, registers }) {
  const rep = build(c, f, frm, to);
  const b = new Book(c.company.name, "Portfolio pack", `${scope} | ${rep.label} | Amounts in INR`);
  const F = b.F;
  const IX = b.sheet("Index and checks", [52, 20, 20, 14, 50], "Ind AS 116 reporting workpaper");
  const names = [["ROU", "Right-of-use assets"], ["Liability", "Lease liabilities"], ["Deposits", "Security deposits"], ["Other balances", "Provisions and advance rent"], ["Profit and loss", "Profit and loss schedule"], ["Cash flows", "Cash flow schedule"], ["Maturity", "Maturity analysis and current split"], ["Para 53", "Quantitative disclosures, Ind AS 116.53"]];
  const W = Object.fromEntries(names.map(([k, h]) => [k, b.sheet(k, [58, 20, 20, 20, 20, 20], h)]));
  const DT = b.sheet("Data", [14, 20, 24, 20, 18, 18], "Ledger summed by lease, role and entry type (source for every formula)", [5, 0]);
  b.head(DT, 4, ["Lease", "Role", "Entry", "Asset class", "Opening", "Period"]);
  const refs = Object.fromEntries(c.own("lease").map(l => [l.id, [l.ref, l.asset_class]]));
  const opening = sums(c, f, { to: padd(frm, -1), by: ["lease_id", "role"] });
  const moved = sums(c, f, { frm, to, by: ["lease_id", "role", "mtype"] });
  const rows = [];
  for (const [k, v] of Object.entries(opening)) if (v) { const [l, role] = k.split("|"); rows.push([refs[l][0], role, "", refs[l][1], v, 0]); }
  for (const [k, v] of Object.entries(moved)) if (v) { const [l, role, m] = k.split("|"); rows.push([refs[l][0], role, m, refs[l][1], 0, v]); }
  rows.sort(compare(q => q[0], q => q[1], q => q[2]));
  rows.forEach((q, i) => {
    for (let j = 0; j < 4; j++) DT.writeString(5 + i, j, q[j] || "", F.x);
    DT.writeNumber(5 + i, 4, rs(q[4]), F.n); DT.writeNumber(5 + i, 5, rs(q[5]), F.n);
  });
  const n = 5 + Math.max(rows.length, 1);
  const q = col => `Data!$${col}$6:$${col}$${n}`;
  const arr = xs => "{" + xs.map(x => `"${x}"`).join(",") + "}";
  // SUMIFS over Data. Two array dimensions are handled by one term per role.
  const fx = (roles, mtypes, cls, sign) => {
    const only = cls ? `,${q("D")},"${cls}"` : "";
    const parts = roles.map(r => `SUM(SUMIFS(${q(mtypes === null ? "E" : "F")},${q("B")},"${r}"${only}${mtypes === null ? "" : "," + q("C") + "," + arr(mtypes)}))`);
    return (sign < 0 ? "-" : "") + "(" + parts.join("+") + ")";
  };
  const block = (w, r, title, items, cols, classes) => {
    w.write(r, 0, title, F.sec); b.head(w, r + 1, ["Particulars", ...cols]);
    const r0 = r + 2;
    items.forEach((x, i) => {
      const rr = r0 + i, close = x.kind === "close", strong = close || x.kind === "open";
      w.write(rr, 0, x.label, strong ? F.b : F.x);
      x.values.forEach((value, j) => {
        const L = colName(1 + j);
        const formula = close ? `=SUM(${L}${r0 + 1}:${L}${rr})` : "=" + fx(x.roles, x.mtypes, classes[j], x.sign);
        w.writeFormula(rr, 1 + j, formula, strong ? F.bn : F.n, rs(value));
      });
    });
    return r0 + items.length;
  };
  const cl = rep.rou.columns, cls = [...cl.slice(0, -1), null];
  const r1 = block(W.ROU, 4, "Gross block", rep.rou.gross, cl, cls);
  const r2 = block(W.ROU, r1 + 1, "Accumulated depreciation", rep.rou.accdep, cl, cls);
  const r3 = block(W.ROU, r2 + 1, "Accumulated impairment", rep.rou.accimp, cl, cls);
  W.ROU.write(r3 + 1, 0, "Net carrying amount", F.b);
  cl.forEach((_, j) => W.ROU.writeFormula(r3 + 1, 1 + j, `=${colName(1 + j)}${r1}-${colName(1 + j)}${r2}-${colName(1 + j)}${r3}`, F.bn, rs(rep.rou.net[j])));
  const netc = `ROU!${colName(cl.length)}${r3 + 2}`;
  const l1 = block(W.Liability, 4, "Lease liability movement", rep.liability, ["Total"], [null]);
  const BD = b.sheet("Lease balances", [22, 12, 30, 22, 16, 11, 17, 17, 17, 17, 17, 15, 15, 15, 15, 15, 15], "Balances by lease at the reporting date", [5, 1]);
  b.head(BD, 4, ["Lease", "Store", "Store name", "Asset class", "Term end", "Rate %", "ROU net", "Liability", "Current", "Deposit (contract)", "Deposit (amortised)", "< 1 yr", "1-2 yrs", "2-3 yrs", "3-4 yrs", "4-5 yrs", "> 5 yrs"]);
  const leases = scoped(c, f);
  const atDate = c.own("balance", x => x.period === to && leases.has(x.lease_id)).map(x => [x, leases.get(x.lease_id)]).sort(compare(y => y[1].lease.ref));
  atDate.forEach(([x, { lease: l, store: s }], i) => {
    const rr = 5 + i;
    BD.write(rr, 0, l.ref, F.x); BD.write(rr, 1, s.code, F.x); BD.write(rr, 2, s.name, F.x); BD.write(rr, 3, l.asset_class, F.x); BD.writeDate(rr, 4, x.end, F.d); BD.writeNumber(rr, 5, x.rate || 0, F.n);
    [x.rou, x.liability, x.current, x.dep_face, x.dep_ac, x.b1, x.b2, x.b3, x.b4, x.b5, x.b6].forEach((value, j) => BD.writeNumber(rr, 6 + j, rs(value), F.n));
  });
  const bz = 5 + Math.max(atDate.length, 1);
  const bd = col => `SUM('Lease balances'!${col}6:${col}${bz})`;
  const M = W.Maturity, mt = rep.maturity;
  b.head(M, 4, ["Undiscounted lease payments", "Amount"]);
  ["Less than 1 year", "1 to 2 years", "2 to 3 years", "3 to 4 years", "4 to 5 years", "More than 5 years"].forEach((label, j) => {
    M.write(5 + j, 0, label, F.x); M.writeFormula(5 + j, 1, "=" + bd("LMNOPQ"[j]), F.n, rs(mt.detail[j]));
  });
  M.write(11, 0, "Total undiscounted payments", F.b); M.writeFormula(11, 1, "=SUM(B6:B11)", F.bn, rs(mt.total)); M.write(12, 0, "Less: future interest", F.x); M.writeFormula(12, 1, "=B14-B12", F.n, -rs(mt.discount) || 0);
  M.write(13, 0, "Lease liability in the balance sheet", F.b); M.writeFormula(13, 1, `=Liability!B${l1}`, F.bn, rs(mt.carrying));
  M.write(15, 0, "Current lease liability", F.x); M.writeFormula(15, 1, "=" + bd("I"), F.n, rs(rep.split.current)); M.write(16, 0, "Non-current lease liability", F.x); M.writeFormula(16, 1, "=B14-B16", F.n, rs(rep.split.non_current));
  const d1 = block(W.Deposits, 4, "Amortised cost", rep.deposits, ["Total"], [null]);
  block(W.Deposits, d1 + 1, "Loss allowance", rep.ecl, ["Total"], [null]);
  const p1 = block(W["Other balances"], 4, "Restoration provision", rep.provision, ["Total"], [null]);
  block(W["Other balances"], p1 + 1, "Advance rent and exempt-lease rent balances", rep.advances, ["Total"], [null]);
  let w = W["Profit and loss"];
  b.head(w, 4, ["Item (expense positive, income negative)", "Amount", "Statement line: " + rep.presentation.standard]);
  rep.pl.forEach((x, j) => {
    w.write(5 + j, 0, x.label, F.x); w.writeFormula(5 + j, 1, `=SUMIFS(${q("F")},${q("B")},"${x.role}")`, F.n, rs(x.amount)); w.write(5 + j, 2, x.line, F.w);
  });
  w.write(5 + rep.pl.length, 0, "Net charge", F.b); w.writeFormula(5 + rep.pl.length, 1, `=SUM(B6:B${5 + rep.pl.length})`, F.bn, rs(total(rep.pl, x => x.amount)));
  w = W["Cash flows"];
  const cs = rep.cash;
  b.head(w, 4, ["Item", "Amount", "Classification (Ind AS 7 / Ind AS 116.50)"]);
  [["Principal portion of lease payments", cs.principal, "Financing"], ["Interest portion of lease payments", cs.interest, "Financing (Ind AS 7.33: Ind AS gives no operating option)"], ["Lease payments at commencement date", cs.day1, "Investing / as per policy for ROU acquisition"],
    ["Advance rent before commencement", cs.advance, "Investing / as per policy for ROU acquisition"], ["Short-term and low-value lease payments", cs.exempt, "Operating"], ["Variable lease payments", cs.variable, "Operating"]].forEach(([label, value, kind], j) => {
    w.write(5 + j, 0, label, F.x); w.writeNumber(5 + j, 1, rs(value), F.n); w.write(5 + j, 2, kind, F.w);
  });
  w.write(11, 0, "Total cash outflow for leases (Ind AS 116.53(g))", F.b); w.writeFormula(11, 1, "=SUM(B6:B11)", F.bn, rs(cs.total));
  [["CAM paid (not a lease payment)", cs.cam], ["GST paid to landlords", cs.gst], ["TDS withheld", cs.tds], ["Security deposits paid", cs.deposits_paid], ["Security deposits refunded", cs.deposits_refunded]].forEach(([label, value], j) => {
    w.write(13 + j, 0, label, F.x); w.writeNumber(13 + j, 1, rs(value), F.n);
  });
  w.write(20, 0, "Changes in liabilities from financing activities (Ind AS 7.44A)", F.sec); b.head(w, 21, ["Particulars", "Amount"]);
  rep.financing.forEach((x, j) => {
    w.write(22 + j, 0, x.label, F.x);
    if (j === rep.financing.length - 1) w.writeFormula(22 + j, 1, `=SUM(B23:B${22 + j})`, F.bn, rs(x.amount));
    else w.writeNumber(22 + j, 1, rs(x.amount), F.n);
  });
  w = W["Para 53"];
  b.head(w, 4, ["Disclosure", "Amount", "Reference"]);
  const of = role => `=SUMIFS(${q("F")},${q("B")},"${role}")`;
  const link = { "53(a)": of("DEP_EXP"), "53(b)": of("INT_EXP"), "53(c)": of("RENT_ST"), "53(d)": of("RENT_LV"), "53(e)": of("RENT_VAR"), "53(g)": "='Cash flows'!B12",
                 "53(h)": "=" + fx(["ROU_GROSS"], ADD, null, 1), "53(j)": "=" + netc };
  rep.para53.forEach(([k, label, value], j) => {
    w.write(5 + j, 0, label, F.x);
    if (k in link) w.writeFormula(5 + j, 1, link[k], F.n, rs(value));
    else w.writeNumber(5 + j, 1, rs(value), F.n);
    w.write(5 + j, 2, "Ind AS 116." + k, F.x);
  });
  // registers
  for (const [name, title, cols, items] of registers) {
    const sheet = b.sheet(name, cols.map(x => x[2]), title, [5, 0]);
    b.head(sheet, 4, cols.map(x => x[0]));
    items.forEach((x, i) => cols.forEach(([, k], j) => {
      const value = x[k];
      // the rate is a decimal number in the database, so it is written as one
      sheet.write(5 + i, j, value === null || value === undefined ? "" : typeof value === "number" ? pyFloat(value) : String(value), F.w);
    }));
  }
  b.head(IX, 4, ["Check", "Notes in this file", "Lease schedules", "Difference", "Meaning"]);
  const checks = [["Net ROU asset", "=" + netc, "=" + bd("G"), rep.rou.net[rep.rou.net.length - 1], "ROU note equals the sum of lease schedules"],
    ["Lease liability", `=Liability!B${l1}`, "=" + bd("H"), rep.split.total, "Liability note equals the sum of lease schedules"],
    ["Period entries balance", `=SUM(${q("F")})`, "=0", 0, "Debits equal credits across all entries"],
    ["Financing reconciliation", `='Cash flows'!B${22 + rep.financing.length}`, `=Liability!B${l1}`, rep.split.total, "Ind AS 7.44A table closes to the balance sheet"]];
  checks.forEach(([label, x, y, value, meaning], j) => {
    IX.write(5 + j, 0, label, F.x); IX.writeFormula(5 + j, 1, x, F.n, rs(value)); IX.writeFormula(5 + j, 2, y, F.n, rs(value));
    IX.writeFormula(5 + j, 3, `=ROUND(B${6 + j}-C${6 + j},2)`, F.bn, 0); IX.write(5 + j, 4, meaning, F.w);
  });
  IX.write(11, 0, "Contents", F.sec);
  [...names, ["Data", "Ledger summary feeding every formula"], ["Lease balances", "Balances by lease"], ...registers.map(x => [x[0], x[1]])]
    .forEach(([k, h], j) => IX.writeLink(12 + j, 0, `'${k.slice(0, 31)}'!A1`, F.x, h));
  return b.done();
}

// ------------------------------------------------------------------ migration template and report
const GUIDE = [["Method A: historical reconstruction", "Give original terms from commencement. Rent is the FIRST rent; 'Next escalation date' is the first escalation. Book balances are optional and are compared with the calculation."],
  ["Method B: opening balances", "Give audited carrying amounts at the close of the day before the migration date. Rent is the rent in force on the migration date; 'Next escalation date' is the next one after it."],
  ["Differences", "If the lease liability does not equal remaining rent discounted at the rate given, the row is flagged. Nothing is adjusted. You correct it, accept the implied rate with a reason, or exclude the row."],
  ["Irregular rent", "Use the 'Rent schedule' tab: one row per payment. It replaces the rent columns for that lease."], ["Dates", "Real Excel dates, or text as DD-MM-YYYY."], ["Amounts", "Rupees, positive numbers. Brackets are read as negative and rejected for balances."],
  ["Exempt leases", "Enter SHORT_TERM or LOW_VALUE in 'Exemption' and leave ROU and liability blank."], ["Arrears rent", "Rent for months before the migration date that is still unpaid belongs in trade payables, not in the lease liability."]];

export function migrationTemplate(sample) {
  const b = new Book("Note Zero", "Migration template", "One row per lease. Red headings are required. Do not rename the Leases tab.");
  const w = b.wb.addWorksheet("Leases");
  const red = b.wb.addFormat({ font_name: "Arial", font_size: 9, bold: 1, font_color: "white", bg_color: "#B3372F", border: 1, text_wrap: 1, valign: "top" });
  FIELDS.forEach(([, label, type, required], i) => { w.writeString(0, i, label, required ? red : b.F.h); w.setColumn(i, i, 16, type === "d" ? b.F.d : null); });
  w.setRow(0, 44); w.freeze(1, 2);
  const ix = Object.fromEntries(FIELDS.map((f, i) => [f[0], i])), type = Object.fromEntries(FIELDS.map(f => [f[0], f[2]]));
  for (const [k, values] of [["exemption", ["SHORT_TERM", "LOW_VALUE"]], ["freq", ["M", "Q", "H", "A"]], ["timing", ["ADV", "ARR"]]]) w.validateList(1, ix[k], 3000, ix[k], values);
  if (sample) SAMPLE_ROWS.forEach((values, i) => SAMPLE_FIELDS.forEach((k, j) => {
    const v = values[j];
    if (v === null || v === "") return;
    if (type[k] === "d") w.writeDate(i + 1, ix[k], v, b.F.d);
    else if (type[k] === "n") w.writeNumber(i + 1, ix[k], v);
    else w.write(i + 1, ix[k], v);
  }));
  const s = b.wb.addWorksheet("Rent schedule");
  b.head(s, 0, ["Lease reference", "Payment date", "Amount", "Timing (ADV/ARR)"]);
  s.setColumn(0, 3, 20);
  const g = b.sheet("Guidance", [36, 110], "How to fill this template");
  b.head(g, 4, ["Topic", "Rule"]);
  GUIDE.forEach(([topic, rule], i) => { g.write(5 + i, 0, topic, b.F.w); g.write(5 + i, 1, rule, b.F.w); });
  const n = 5 + GUIDE.length + 1;
  b.head(g, n, ["Field", "Type and requirement"]);
  FIELDS.forEach(([, label, kind, required], i) => { g.write(n + 1 + i, 0, label, b.F.w); g.write(n + 1 + i, 1, { s: "Text", d: "Date", n: "Number" }[kind] + (required ? ", required" : ", optional"), b.F.w); });
  return b.done();
}

export function migrationReport(company, m, rows, o) {
  const b = new Book(company.name, "Migration", `Migration ${m.id} | Method ${m.method} | ${dayMonth(m.cutover)} | Source ${m.filename} | SHA-256 ${m.sha256}`);
  const F = b.F;
  const s = b.sheet("Reconciliation", [44, 20, 20, 20, 14], "Opening balances against the trial balance");
  b.head(s, 4, ["Item", "Migrated leases", "Trial balance", "Difference", "Result"]);
  const col = { gross_rou: "D", acc_dep: "E", acc_imp: "F", liability: "G", deposit_ac: "H", deposit_ecl: "I", restoration: "J", advance_rent: "K", rent_eq: "L" };
  const live = rows.filter(r => r.status !== "EXCLUDED");
  const z = 5 + Math.max(live.length, 1);
  o.recon.forEach((x, i) => {
    const r = 5 + i, gap = Number(x.diff || x.file);
    s.write(r, 0, x.item, F.x); s.writeFormula(r, 1, `=SUM('Lease detail'!${col[x.key]}6:${col[x.key]}${z})`, F.n, Number(x.file));
    if (x.tb !== null && x.tb !== "") s.writeNumber(r, 2, Number(x.tb), F.i);
    else s.write(r, 2, "Not given", F.x);
    s.writeFormula(r, 3, `=IF(ISNUMBER(C${r + 1}),ROUND(B${r + 1}-C${r + 1},2),B${r + 1})`, F.n, gap); s.writeFormula(r, 4, `=IF(D${r + 1}=0,"Agrees","Difference")`, F.ok, gap ? "Difference" : "Agrees");
  });
  let r = 16;
  for (const [label, v] of [["Rows read", o.total], ...Object.entries(o.counts).map(([k, v]) => [k[0] + k.slice(1).toLowerCase(), v]), ["Prepared by", o.maker], ["Approved by", o.checker], ["Approved at", stampOf(m.approved_at)], ["Tolerance on liability", `${pyFloat(m.tolerance)}%`]]) {
    s.write(r, 0, label, F.x); s.write(r, 1, v ?? "", F.x); r++;
  }
  for (const entry of m.log || []) { r++; s.write(r, 0, entry, F.s); }
  const d = b.sheet("Lease detail", [8, 20, 11, ...Array(9).fill(16), 11, 14, 16, 12, 60, 50], "Lease by lease", [5, 2]);
  b.head(d, 4, ["Row", "Lease", "Status", "Gross ROU", "Acc. depreciation", "Acc. impairment", "Lease liability", "Deposit (amortised)", "Deposit allowance", "Restoration", "Advance rent", "Exempt rent", "Rate given %", "Rate implied %", "PV at given rate", "Gap %", "Message / warnings", "Reviewer note"]);
  live.forEach((x, i) => {
    const at = 5 + i;
    d.write(at, 0, x.row_no, F.q); d.write(at, 1, x.data.lease_ref || "", F.x); d.write(at, 2, x.status, F.x);
    ["gross_rou", "acc_dep", "acc_imp", "liability", "deposit_ac", "deposit_ecl", "restoration", "advance_rent", "rent_eq"].forEach((k, j) => d.writeNumber(at, 3 + j, Number(x.data[k] || 0), F.i));
    const c = x.calc || {};
    [x.data.ibr, c.implied_rate, c.pv_at_ibr, c.gap_pct].forEach((v, j) => d.write(at, 12 + j, v !== null && v !== undefined && v !== "" ? Number(v) : "", F.n));
    const compared = (c.compare || []).map(q => `${q.item}: book ${commas(q.book)}, calculated ${commas(q.calculated)}, difference ${commas(q.diff)}`).join("; ");
    d.write(at, 16, [c.message, ...(x.warnings || []), ...(x.errors || []), compared].filter(Boolean).join("; "), F.w); d.write(at, 17, x.note || "", F.w);
  });
  const ex = b.sheet("Excluded rows", [8, 24, 80], "Rows left out of the migration");
  b.head(ex, 4, ["Row", "Lease", "Reason"]);
  rows.filter(x => x.status === "EXCLUDED").forEach((x, i) => { ex.write(5 + i, 0, x.row_no, F.q); ex.write(5 + i, 1, x.data.lease_ref || "", F.x); ex.write(5 + i, 2, x.note || "", F.w); });
  return b.done();
}

// ------------------------------------------------------------------ draft disclosures, Word and PDF
export function sections(rep, prev, scale) {
  const F = v => fmt(v, scale);
  const out = [];
  const cy = `Period to ${dayMonth(rep.as_at)}`, py = prev ? `Period to ${dayMonth(prev.as_at)}` : "";
  const two = rows => rows.map(([a, b, c]) => [a, F(b), ...(prev ? [F(c)] : [])]);
  const hd = ["Particulars", cy, ...(prev ? [py] : [])];
  const cl = rep.rou.columns;
  for (const [name, k] of [["Gross carrying amount", "gross"], ["Accumulated depreciation", "accdep"], ["Accumulated impairment", "accimp"]])
    out.push([`Right-of-use assets: ${name.toLowerCase()}`, [name, ...cl], rep.rou[k].map(r => [r.label, ...r.values.map(F)])]);
  out.push(["Right-of-use assets: net carrying amount", ["Net carrying amount", ...cl], [["At end of period", ...rep.rou.net.map(F)], ["At beginning of period", ...rep.rou.net_open.map(F)]]]);
  const lab = rows => Object.fromEntries(rows.map(r => [r.label, r.values[0]]));
  const movement = (title, key) => {
    const a = lab(rep[key]), b = prev ? lab(prev[key]) : {};
    const names = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => k !== "Closing balance");
    out.push([title, hd, two([...names.map(k => [k, a[k] || 0, b[k] || 0]), ["Closing balance", a["Closing balance"], b["Closing balance"] || 0]])]);
  };
  movement("Lease liabilities: movement", "liability");
  const s = rep.split, p = prev ? prev.split : {};
  out.push(["Lease liabilities: current and non-current", hd, two([["Current", s.current, p.current], ["Non-current", s.non_current, p.non_current], ["Total", s.total, p.total]])]);
  const m = rep.maturity, q = prev ? prev.maturity : null;
  out.push(["Maturity analysis of lease liabilities (undiscounted, Ind AS 107.39)", hd, two([["Less than one year", m.buckets[0], q?.buckets[0]], ["One to five years", m.buckets[1], q?.buckets[1]], ["More than five years", m.buckets[2], q?.buckets[2]],
    ["Total undiscounted lease payments", m.total, q?.total], ["Less: future interest", -m.discount, q ? -q.discount : null], ["Lease liabilities in the balance sheet", m.carrying, q?.carrying]])]);
  const pp = prev ? Object.fromEntries(prev.pl.map(x => [x.role, x.amount])) : {};
  out.push([`Amounts recognised in profit or loss (presented under ${rep.presentation.standard})`, ["Particulars (expense / (income))", "Statement line", cy, ...(prev ? [py] : [])],
    rep.pl.map(x => [x.label, x.line, F(x.amount), ...(prev ? [F(pp[x.role] || 0)] : [])])]);
  const c = rep.cash, d = prev ? prev.cash : {};
  out.push(["Amounts recognised in the statement of cash flows", hd, two([["Principal portion (financing)", c.principal, d.principal], ["Interest portion (financing)", c.interest, d.interest], ["Payments at or before commencement", c.day1 + c.advance, prev ? d.day1 + d.advance : null],
    ["Short-term and low-value leases (operating)", c.exempt, d.exempt], ["Variable lease payments (operating)", c.variable, d.variable], ["Total cash outflow for leases", c.total, d.total]])]);
  out.push(["Changes in liabilities arising from financing activities (Ind AS 7.44A)", ["Particulars", cy], rep.financing.map(x => [x.label, F(x.amount)])]);
  movement("Security deposits at amortised cost", "deposits");
  return out;
}

const PARTIAL = "Comparative movements are incomplete: leases migrated from opening balances have no movement detail before the migration date. Complete the comparative profit and loss and cash flow amounts from the audited prior-year financial statements.";
const isPartial = prev => !!prev && prev.liability.some(r => r.mtypes?.length === 1 && r.mtypes[0] === "OPENING");
const POLICY = "The Company assesses at inception whether a contract contains a lease. It recognises a right-of-use asset and a lease liability at commencement, except for short-term and low-value leases, whose payments are expensed on a straight-line basis. " +
  "Lease liabilities are measured at the present value of unpaid lease payments, discounted at the incremental borrowing rate where the implicit rate cannot be readily determined. Right-of-use assets are carried at cost less accumulated depreciation and impairment and " +
  "depreciated on a straight-line basis over the shorter of useful life and lease term. Refundable security deposits are recognised at fair value and carried at amortised cost; the initial difference is added to the related right-of-use asset. GST is not treated as a lease payment.";

function disclosureDocx(company, scope, rep, prev, chk, scale) {
  const P = docx.paragraph, H = (text, n) => P(text, { style: "Heading" + n });
  const out = [H("Draft note: Leases", 1), P(`${company} | ${scope} | ${rep.label} | Amounts in ${SCALES[scale][1]}`),
    P({ text: "DRAFT for management completion. Numbers come from the approved lease ledger. Text marked [Draft] needs management's review.", italic: true })];
  if (isPartial(prev)) out.push(P({ text: PARTIAL, bold: true }));
  out.push(H("Accounting policy", 2), P("[Draft] " + POLICY));
  for (const [title, head, rows] of sections(rep, prev, scale))
    out.push(H(title, 2), docx.table(head, rows.map(q => ({ cells: q.map(String), bold: ["Total", "Closing", "Lease liabilities in"].some(k => q[0].startsWith(k)),
                                                          right: q.map((v, i) => i > 0 && /^[(\-0-9]/.test(v)) }))));
  out.push(H("Qualitative disclosures", 2));
  for (const c of chk) out.push(P([{ text: `${c.title} (${c.para}). `, bold: true }, { text: (c.done ? "" : "[Draft] ") + (c.text || c.draft) }]));
  out.push(P(rep.wavg_rate ? `Weighted average incremental borrowing rate applied to lease liabilities: ${pyRound(rep.wavg_rate, 2).toFixed(2)}% a year.` : ""));
  out.push(P(rep.presentation.note));
  return docx.document(out);
}

function disclosurePdf(company, scope, rep, prev, chk, scale) {
  const LEFT = 45, TOP = 841.89 - 50, BOTTOM = 45, FULL = 505, NAVY_ = "0D1540";
  const pages = [];
  let page, y;
  const newPage = () => { page = new Page(); pages.push(page); y = TOP; };
  newPage();
  const para = (spans, { size = 9, leading = 12.5, color = "000000", before = 0, after = 0, keep = 0 } = {}) => {
    const lines = wrap(spans, size, FULL);
    if (y - before - leading - keep < BOTTOM) newPage();
    else y -= before;
    for (const line of lines) {
      if (y - leading < BOTTOM) newPage();
      y -= leading;
      page.text(LEFT, y + (leading - size) * 0.8, line, size, color);
    }
    y -= after;
  };
  const text = (t, font) => [{ text: t, font }];
  const heading = (t, keep = 0) => para(text(t, "bold"), { size: 11, leading: 14, color: NAVY_, before: 10, after: 5, keep });
  para(text("Draft note: Leases", "bold"), { size: 17, leading: 22, color: NAVY_ });
  para(text(`${company} | ${scope} | ${rep.label} | Amounts in ${SCALES[scale][1]}`), { after: 6 });
  para(text("DRAFT for management completion. Numbers come from the approved lease ledger.", "italic"));
  if (isPartial(prev)) para(text(PARTIAL, "bold"));
  heading("Accounting policy", 13);
  para(text(POLICY));
  for (const [title, head, rows] of sections(rep, prev, scale)) {
    const w = FULL / (head.length + 1.2), widths = [w * 2.2, ...Array(head.length - 1).fill(w)];
    const layout = (cells, font) => cells.map((v, i) => wrap(text(String(v), font), 8, widths[i] - 12));
    const height = cells => Math.max(...cells.map(x => x.length)) * 10 + 6;
    const headCells = layout(head, "bold"), body = rows.map(r => layout(r));
    const draw = (cells, raw, header) => {
      const h = height(cells);
      if (header) page.fill(LEFT, y - h, total(widths, x => x), h, NAVY_);
      let x = LEFT;
      cells.forEach((lines, i) => {
        const right = !header && i > 0 && !/^[A-Za-z]/.test(String(raw[i]));
        let line = y - 3 - 8 - (h - 6 - lines.length * 10) / 2;
        for (const spans of lines) {
          const used = total(spans, s => width(clean(s.text), s.font, 8));
          page.text(right ? x + widths[i] - 6 - used : x + 6, line, spans, 8, header ? "FFFFFF" : "000000");
          line -= 10;
        }
        x += widths[i];
      });
      y -= h;
      page.line(LEFT, y, x, y, "C9D0E6", 0.4);
    };
    // a heading and its table stay on one page when they fit on one
    const whole = 29 + height(headCells) + total(body, height);
    if (y - whole < BOTTOM && whole <= TOP - BOTTOM) newPage();
    heading(title, height(headCells) + (body.length ? height(body[0]) : 0));
    draw(headCells, head, true);
    body.forEach((cells, i) => {
      if (y - height(cells) < BOTTOM) { newPage(); draw(headCells, head, true); }
      draw(cells, rows[i], false);
    });
  }
  heading("Qualitative disclosures", 13);
  for (const c of chk) para([{ text: `${c.title} (${c.para}). `, font: "bold" }, { text: `${c.done ? "" : "[Draft] "}${c.text || c.draft}` }], { after: 4 });
  pages.forEach((p, i) => {
    p.text(LEFT, 28, text("Note Zero | Lease Accounting Engine | Draft"), 7);
    const number = `Page ${i + 1}`;
    p.text(550 - width(number, "regular", 7), 28, text(number), 7);
  });
  return assemble(pages, "Draft note: Leases");
}

// ------------------------------------------------------------------ routes
const PDF = "application/pdf";

function scopeName(c, f) {
  const first = f.entity_id ? c.get("entity", f.entity_id).name : "All entities";
  return [first, ...["brand", "region", "state", "asset_class"].filter(k => f[k]).map(k => String(f[k]))].join(", ");
}

const pyJson = v => v === null || v === undefined ? "null" : typeof v === "string" ? JSON.stringify(v).replace(/[\u007f-\uffff]/g, ch => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"))
  : Array.isArray(v) ? `[${v.map(pyJson).join(", ")}]` : typeof v === "object" ? `{${Object.entries(v).map(([k, x]) => `${pyJson(k)}: ${pyJson(x)}`).join(", ")}}` : String(v);

function exportReports(c, query) {
  const f = filters(query);
  const [a, b] = range(+query.get("frm") || 0, +query.get("to") || 0);
  const scope = scopeName(c, f), kind = query.get("kind") || "xlsx", scale = query.get("scale") || "L";
  if (!SCALES[scale]) bad("Unknown display unit");
  let data, name, type;
  if (kind === "xlsx") {
    const users = c.users();
    const approvals = c.own("approval").sort((x, y) => x.id - y.id).map(x => ({ when: stampOf(x.decided_at), kind: x.kind, title: x.title, maker: nameOf(users, x.maker_id), checker: nameOf(users, x.checker_id), status: x.status, comment: x.comment }));
    const registers = [
      ["Judgements", "Significant judgement register", [["Lease", "lease", 20], ["Store", "store", 10], ["Commencement", "commencement", 13], ["Term end", "end", 13], ["Rate %", "rate", 9], ["Commencement basis", "basis", 40], ["Lease term rationale", "term", 60], ["Rate basis", "ibr", 40], ["Exemption", "exemption", 14]], judgements(c, f)],
      ["Exceptions", "Exception register", [["Type", "type", 30], ["Severity", "severity", 10], ["Object", "object", 22], ["Detail", "detail", 90]], exceptions(c, f, b)],
      ["Approvals", "Approval trail", [["Decided", "when", 16], ["Type", "kind", 14], ["Subject", "title", 60], ["Maker", "maker", 18], ["Checker", "checker", 18], ["Outcome", "status", 12], ["Comment", "comment", 40]], approvals],
      ["Policies", "Accounting policy settings", [["Setting", "k", 30], ["Value", "v", 90]], Object.entries(policy(c.company)).map(([k, v]) => ({ k, v: pyJson(v) }))]];
    data = portfolioPack(c, f, a, b, { scope, registers });
    name = `Portfolio-pack_${a}-${b}.xlsx`; type = XLSX;
  } else {
    const current = build(c, f, a, b);
    let prior = build(c, f, padd(a, -12), padd(b, -12));
    if (!prior.liability[prior.liability.length - 1].values[0]) prior = null;
    const chk = checklist(c, f, current, b, v => "₹" + fmt(v, scale).replace("-", "nil") + SCALES[scale][1].slice(1));
    if (kind === "docx") { data = disclosureDocx(c.company.name, scope, current, prior, chk, scale); name = `Lease-disclosures_${a}-${b}.docx`; type = DOCX; }
    else if (kind === "pdf") { data = disclosurePdf(c.company.name, scope, current, prior, chk, scale); name = `Lease-disclosures_${a}-${b}.pdf`; type = PDF; }
    else bad("Unknown format");
  }
  c.log("EXPORTED", "REPORT", `${a}-${b}`, name);
  return file(data, name, type);
}

const REG = {
  leases: [["Lease", "ref", "x", 20], ["Store", "store", "x", 10], ["Store name", "store_name", "x", 28], ["State", "state", "x", 16], ["Landlord", "landlord", "x", 28], ["Asset class", "asset_class", "x", 14], ["Status", "status", "x", 12], ["Exemption", "exemption", "x", 13], ["Commencement", "commencement", "d", 13], ["Term end", "end", "d", 13], ["Lock-in end", "lock_in_end", "d", 13], ["Rate %", "ibr", "r", 9], ["Rent for month", "rent", "n", 15], ["ROU net", "rou", "n", 17], ["Liability", "liability", "n", 17], ["Current", "current", "n", 17], ["Deposit", "deposit", "n", 15]],
  deposits: [["Lease", "lease", "x", 20], ["Store", "store", "x", 10], ["Store name", "store_name", "x", 28], ["Landlord", "landlord", "x", 28], ["Contractual", "face", "n", 16], ["Amortised cost", "amortised", "n", 16], ["Loss allowance", "ecl", "n", 14], ["Income for year", "income", "n", 14], ["Rate %", "rate", "r", 9], ["Expected refund", "refund", "d", 14], ["Days late", "overdue_days", "q", 10], ["Flag", "flag", "x", 34]],
};

function register(c, what, query) {
  if (!REG[what]) bad("Unknown register", 404);
  const f = filters(query), period = whole(query.get("period"));
  const rows = what === "leases" ? listLeases(c, query) : deposits(c, query, f, period);
  c.log("EXPORTED", "REGISTER", what, `${rows.length} rows`);
  const title = { leases: "Lease register", deposits: "Security deposit tracker" }[what];
  return file(table(c.company.name, title, `As at ${dayMonth(pend(period))} | ${scopeName(c, f)}`, REG[what], rows), `${what}_${period}.xlsx`);
}

const safe = ref => ref.replace(/[^A-Za-z0-9-]/g, "-");

function workpaper(c, id, query) {
  const l = c.get("lease", id), period = whole(query.get("period"));
  if (!l.version) bad("The lease has no approved schedule yet");
  const bytes = leaseWorkpaper(c, l, c.db.byId("store", l.store_id), pend(period), c.users());
  c.log("EXPORTED", "WORKPAPER", id, l.ref);
  return file(bytes, `Workpaper_${safe(l.ref)}_${period}.xlsx`);
}

// Zip of lease workpapers for an audit sample (up to 60).
function bundle(c, query) {
  const period = whole(query.get("period"));
  const ids = (query.get("ids") || "").split(",").filter(x => /^\d+$/.test(x)).map(Number).slice(0, 60);
  const users = c.users(), files = [];
  for (const id of ids) {
    const l = c.get("lease", id);
    if (l.version) files.push([`Workpaper_${safe(l.ref)}_${period}.xlsx`, leaseWorkpaper(c, l, c.db.byId("store", l.store_id), pend(period), users)]);
  }
  c.log("EXPORTED", "AUDIT SAMPLE", "-", `${ids.length} lease workpapers`);
  return file(zip(files), `Audit-sample_${period}.zip`, "application/zip");
}

export const ERP = {
  SAP: ["BLDAT", "BUDAT", "BLART", "BUKRS", "WAERS", "XBLNR", "BKTXT", "BSCHL", "HKONT", "WRBTR", "KOSTL", "PRCTR", "ZUONR", "SGTXT"],
  ORACLE: ["STATUS", "LEDGER_NAME", "ACCOUNTING_DATE", "CURRENCY_CODE", "USER_JE_CATEGORY_NAME", "USER_JE_SOURCE_NAME", "SEGMENT1", "SEGMENT2", "SEGMENT3", "ENTERED_DR", "ENTERED_CR", "REFERENCE1", "REFERENCE10"],
  TALLY: ["Voucher Date", "Voucher Type", "Voucher Number", "Ledger Name", "Dr/Cr", "Amount", "Cost Centre", "Narration"],
  DYNAMICS: ["JOURNALBATCHNUMBER", "LINENUMBER", "TRANSDATE", "ACCOUNTTYPE", "ACCOUNTDISPLAYVALUE", "TEXT", "DEBITAMOUNT", "CREDITAMOUNT", "CURRENCYCODE", "DOCUMENT"],
  GENERIC: ["Posting date", "GL code", "GL description", "Debit", "Credit", "Store code", "Cost centre", "Profit centre", "Lease reference", "Narration", "Transaction reference", "Calculation reference", "Approval status"],
};
const MONEY_COLUMNS = { SAP: [9], ORACLE: [9, 10], TALLY: [5], DYNAMICS: [6, 7], GENERIC: [3, 4] };

function erpRows(fmtName, lines, batch, e) {
  return lines.map(r => {
    const d = batch.posting_date, dr = r.debit / 100, cr = r.credit / 100;
    const [y, m, dd] = d.split("-");
    return {
      SAP: () => [`${dd}.${m}.${y}`, `${dd}.${m}.${y}`, "SA", e.code, "INR", batch.number, "Note Zero leases", dr ? "40" : "50", r.gl_code, dr || cr, r.cost_centre, r.profit_centre, r.lease || r.store, r.narration.slice(0, 50)],
      ORACLE: () => ["NEW", e.name, `${y}/${m}/${dd}`, "INR", "Lease accounting", "Note Zero", e.code, r.cost_centre, r.gl_code, dr || null, cr || null, batch.number, r.narration],
      TALLY: () => [`${dd}-${m}-${y}`, "Journal", batch.number, r.gl_name, dr ? "Dr" : "Cr", dr || cr, r.cost_centre, r.narration],
      DYNAMICS: () => [batch.number, r.line, d, "Ledger", [r.gl_code, r.cost_centre].filter(Boolean).join("-"), r.narration, dr, cr, "INR", r.txn_ref],
      GENERIC: () => [d, r.gl_code, r.gl_name, dr, cr, r.store, r.cost_centre, r.profit_centre, r.lease, r.narration, r.txn_ref, r.calc_ref, r.status],
    }[fmtName]();
  });
}

function exportJournal(c, id, query) {
  const b = c.get("batch", id);
  const format = query.get("fmt") || "GENERIC", level = query.get("level") || "lease", kind = query.get("kind") || "xlsx";
  if (!ERP[format]) bad("Unknown format");
  if (!["APPROVED", "EXPORTED", "POSTED"].includes(b.status)) bad("Approve the batch before exporting it", 409);
  const e = c.db.byId("entity", b.entity_id);
  const rows = erpRows(format, voucher(c, b, level), b, e);
  if (rows.some(q => q.some(x => String(x).includes("UNMAPPED")))) bad("Some accounts have no GL code. Complete the GL mapping", 409);
  if (c.role !== "AUDITOR") {
    b.exports = (b.exports || 0) + 1;
    if (b.status === "APPROVED") b.status = "EXPORTED";
  }
  c.log("EXPORTED", "JOURNAL", b.id, `${b.number} as ${format} (export ${b.exports || 0})`);
  const name = `${b.number}_${format}_${level}`;
  if (kind === "csv") return file(toCsv(ERP[format], rows, MONEY_COLUMNS[format]), name + ".csv", "text/csv");
  const book = new Book(c.company.name, "Journal", `${b.number} | ${e.name} | Batch fingerprint ${b.hash.slice(0, 16)}`);
  const w = book.wb.addWorksheet("Upload");  // plain numbers: this file is read by an ERP
  book.head(w, 0, ERP[format]);
  rows.forEach((q, i) => q.forEach((v, j) => w.write(i + 1, j, v ?? "", book.F[typeof v === "number" && MONEY_COLUMNS[format].includes(j) ? "n" : "x"])));
  w.setColumn(0, ERP[format].length, 18); w.freeze(1, 0);
  return file(book.done(), name + ".xlsx");
}

export const exportRoutes = [
  ["GET", "reports/export", (c, _, q) => exportReports(c, q)],
  ["GET", "register/:what", (c, [what], q) => register(c, what, q)],
  ["GET", "leases/#/workpaper", (c, [id], q) => workpaper(c, id, q)],
  ["GET", "audit/bundle", (c, _, q) => bundle(c, q)],
  ["GET", "journals/#/export", (c, [id], q) => exportJournal(c, id, q)],
];
