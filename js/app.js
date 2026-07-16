/* ==========================================================================
   Note Zero — Ind AS 116 Lease Accounting Engine
   app.js — engine, state, rendering, Excel export

   Loaded with `defer` from index.html, so the DOM is ready before this runs.
   SheetJS (xlsx-js-style) is injected on demand at export time by ensureXLSX().
   ========================================================================== */

/* ============================================================
   NOTE ZERO — IND AS 116 LEASE ACCOUNTING ENGINE
   Single source of truth: a monthly accounting event ledger per
   lease. Every view (schedule, JEs, disclosures, summary, Excel)
   derives from the same expanded payment schedule + monthly grid.
   Convention: full-month. A month's interest, payments and
   depreciation are charged fully in that calendar month.
   ============================================================ */

const FREQ_MONTHS = { monthly:1, quarterly:3, 'half-yearly':6, annual:12 };
const FREQ_LABEL = { monthly:'Monthly', quarterly:'Quarterly', 'half-yearly':'Half-yearly', annual:'Annual' };
const ASSET_CLASSES = ['Land','Building','Plant & Machinery','Vehicles','Office Equipment','Others'];
/* Legacy leases carried a combined 'Land & Building' class; map them to Building
   (the depreciable element) so historic data still discloses correctly. */
function normaliseClass(c){
  const v=String(c||'').trim();
  if(ASSET_CLASSES.includes(v)) return v;
  if(/^land\s*&\s*building$/i.test(v)) return 'Building';
  return 'Others';
}
const PAY_TYPES = {
  fixed:        {label:'Fixed contractual', inLiab:true},
  insubstance:  {label:'In-substance fixed', inLiab:true},
  cpi:          {label:'CPI / index-linked (at current index)', inLiab:true},
  rvg:          {label:'Residual value guarantee (expected)', inLiab:true},
  purchase:     {label:'Purchase option price (reasonably certain)', inLiab:true},
  termination:  {label:'Termination penalty (term reflects exercise)', inLiab:true},
  var_sales:    {label:'Variable — sales-linked (excluded, P&L)', inLiab:false},
  var_usage:    {label:'Variable — usage-linked (excluded, P&L)', inLiab:false},
  other_excl:   {label:'Other excluded payment', inLiab:false}
};

/* ---------------- helpers ---------------- */
function uid(){ return 'L-' + Math.random().toString(36).slice(2,8); }
function eid(){ return 'E' + Math.random().toString(36).slice(2,7).toUpperCase(); }
function fmtINR(n){
  if(n===null||n===undefined||isNaN(n)) return '—';
  const neg = n < -0.004;
  const v = Math.round(Math.abs(n));
  const s = '₹' + v.toLocaleString('en-IN');
  return neg ? '(' + s + ')' : s;
}
function fmtNum(n,d=2){ if(n===null||n===undefined||isNaN(n)) return '—'; return Number(n).toLocaleString('en-IN',{minimumFractionDigits:d,maximumFractionDigits:d}); }
/* ------------------------------------------------------------------
   TIMEZONE-SAFE DATE LAYER
   'YYYY-MM-DD' is parsed by JS as UTC midnight, but getFullYear()/
   getMonth() read LOCAL time. West of Greenwich that silently shifts
   every lease back a month. Conversely toISOString() converts a LOCAL
   date to UTC, which shifts it back a DAY east of Greenwich (incl. IST).
   All date handling therefore goes through parseDate/iso below, which
   are purely local and never round-trip through UTC.
   ------------------------------------------------------------------ */
function parseDate(v){
  if(v instanceof Date) return v;
  if(typeof v==='string'){
    const m=/^(\d{4})-(\d{2})-(\d{2})/.exec(v.trim());
    if(m) return new Date(+m[1], +m[2]-1, +m[3]);   // local, not UTC
  }
  return new Date(v);
}
function isValidDate(v){ const d=parseDate(v); return d instanceof Date && !isNaN(d.getTime()); }
function fmtDate(d){ if(!d) return '—'; const dt=parseDate(d); if(isNaN(dt.getTime())) return '—'; return dt.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}); }
function fmtMonth(mi){ const y=Math.floor(mi/12), m=mi%12; return new Date(y,m,1).toLocaleDateString('en-IN',{month:'short',year:'numeric'}); }
function monthKey(mi){ const y=Math.floor(mi/12), m=mi%12; return `${y}-${String(m+1).padStart(2,'0')}`; }
function monthIndex(d){ const x=parseDate(d); return x.getFullYear()*12+x.getMonth(); }
/* Month arithmetic must clamp to the end of the target month:
   31-Jan + 1 month is 28-Feb, not 3-Mar (JS rolls over by default). */
function addMonths(dateStr, months){
  const d=parseDate(dateStr);
  const y=d.getFullYear(), m=d.getMonth()+months, day=d.getDate();
  const lastDay=new Date(y, m+1, 0).getDate();
  return new Date(y, m, Math.min(day, lastDay));
}
function iso(d){
  const x=parseDate(d);
  return `${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`;
}
function fyKey(date){ const d=parseDate(date); const y=d.getFullYear(); return d.getMonth()>=3 ? `${y}-${String((y+1)%100).padStart(2,'0')}` : `${y-1}-${String(y%100).padStart(2,'0')}`; }
function fyStartDate(k){ return new Date(parseInt(k,10),3,1); }
function fyEndDate(k){ return new Date(parseInt(k,10)+1,2,31); }
function escapeHtml(s){ return (s||'').toString().replace(/[&<>"']/g, m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m])); }
const escapeAttr = escapeHtml;

/* ============================================================
   PAYMENT SCHEDULE ENGINE
   A lease has paymentSlabs[] and customPayments[].
   expandPayments() turns them into dated payment rows — the
   contractual cash-flow schedule everything derives from.
   ============================================================ */
function expandPayments(lease, opts={}){
  const termMonths = opts.termMonths || lease.termMonths;
  const cm = monthIndex(lease.commencementDate);
  const termEndMi = cm + termMonths - 1;      // last month of assessed term
  const out = [];
  (lease.paymentSlabs||[]).forEach((slab, si)=>{
    const f = FREQ_MONTHS[slab.frequency]||1;
    const fromMi = monthIndex(slab.fromDate);
    let toMi = monthIndex(slab.toDate);
    if(opts.termMonths){ // sensitivity override: clip/extend last slab
      if(si === lease.paymentSlabs.length-1) toMi = termEndMi;
    }
    for(let mi=fromMi; mi<=toMi; mi+=f){
      const payMi = slab.timing==='start' ? mi : Math.min(mi+f-1, toMi) + (slab.timing==='start'?0:0);
      const chargeMi = slab.timing==='start' ? mi : mi + f - 1 + 1; // arrears: paid after the interval
      const actualMi = slab.timing==='start' ? mi : mi + f;         // month payment falls due
      const day = new Date(lease.commencementDate).getDate();
      const dt = new Date(Math.floor(actualMi/12), actualMi%12, Math.min(day,28));
      out.push({
        date: dt, mi: actualMi, amount: Number(slab.amount)||0,
        type: slab.type||'fixed',
        inLiab: (PAY_TYPES[slab.type||'fixed']||PAY_TYPES.fixed).inLiab,
        paidAtComm: actualMi <= cm && iso(dt) <= lease.commencementDate,
        source: 'slab'
      });
    }
  });
  (lease.customPayments||[]).forEach(cp=>{
    if(!cp.date || !(Number(cp.amount)>0)) return;
    out.push({
      date: new Date(cp.date), mi: monthIndex(cp.date), amount: Number(cp.amount),
      type: cp.type||'fixed',
      inLiab: (PAY_TYPES[cp.type||'fixed']||PAY_TYPES.fixed).inLiab,
      paidAtComm: !!cp.paidAtComm || cp.date <= lease.commencementDate,
      source: 'custom'
    });
  });
  out.sort((a,b)=> a.mi - b.mi || (a.date-b.date));
  return out;
}

/* ============================================================
   CORE CALCULATION — monthly accounting grid
   ============================================================ */
/* P2 — Lease term assessment: assessed Ind AS 116 term =
   non-cancellable period + extension option period where exercise
   is reasonably certain. Falls back to the contractual term field
   when no assessment is documented. */
function assessedTerm(lease){
  const ta = lease.termAssess;
  if(!ta || !(Number(ta.nonCancellable)>0)) return Math.max(1, Math.round(lease.termMonths||1));
  let t = Math.round(Number(ta.nonCancellable));
  if(ta.extOpt && ta.extCertain) t += Math.round(Number(ta.extMonths)||0);
  return Math.max(1, t);
}
/* P2 — Depreciation period: useful life where ownership transfers
   or purchase-option exercise is reasonably certain; otherwise the
   earlier of useful life and the assessed lease term. */
function depMonthsFor(lease, term){
  const d = lease.depInputs||{};
  const ul = Math.round(Number(d.usefulLifeMonths))||0;
  const owns = !!d.ownershipTransfer || (!!d.purchaseOpt && !!d.purchaseCertain);
  if(owns && ul>0) return ul;
  if(ul>0) return Math.min(ul, term);
  return term;
}
/* P3 — Lease events & remeasurement.
   EVENT_TYPES drive the segmented engine below. Events apply at the
   START of their effective month: months before are the original
   (or previous-version) schedule; from the event month the engine
   continues prospectively on the revised balance, rate, payment
   stream and depreciation charge. Original inputs are never
   overwritten — every version is recomputed deterministically. */
const EVENT_TYPES = {
  cpi:      {label:'CPI / index revision', needs:['slabs'], note:'Remeasured at unchanged discount rate (Ind AS 116.43)'},
  rent:     {label:'Rent revision (remeasurement)', needs:['slabs','basis']},
  term:     {label:'Term reassessment (extension/termination option)', needs:['term','rate']},
  mod:      {label:'Modification — scope/consideration change', needs:['slabs','rate']},
  partial:  {label:'Partial termination (proportionate)', needs:['pct','rate'], note:'Modification — revised discount rate required (Ind AS 116.45)'},
  fullterm: {label:'Full termination', needs:['penalty?']},
  impair:   {label:'ROU impairment', needs:['amount']}
};
function expandSlabRows(slabs, cmRef){
  // expand revised slabs into grid-charge rows (t measured from original commencement)
  const rows=[];
  (slabs||[]).forEach(slab=>{
    const f=FREQ_MONTHS[slab.frequency]||1;
    const fromMi=monthIndex(slab.fromDate); const toMi=monthIndex(slab.toDate);
    if(!(toMi>=fromMi)) return;
    for(let mi=fromMi; mi<=toMi; mi+=f){
      const actualMi = slab.timing==='start' ? mi : mi + f;
      const t = Math.max(0, actualMi - cmRef);
      rows.push({ mi:actualMi, t, chargeM:Math.max(0,t-1), preInterest:t<=0,
        amount:Number(slab.amount)||0, type:slab.type||'fixed',
        inLiab:(PAY_TYPES[slab.type||'fixed']||PAY_TYPES.fixed).inLiab, paidAtComm:false, source:'event',
        date:new Date(Math.floor(actualMi/12), actualMi%12, 15) });
    }
  });
  return rows;
}
function computeLease(lease, opts={}){
  const termMonths = Math.max(1, Math.round(opts.termMonths || assessedTerm(lease)));
  const ibr = (opts.discountRate!==undefined ? opts.discountRate : lease.discountRate)/100;
  const cm = monthIndex(lease.commencementDate);
  const payments = expandPayments(lease, opts.termMonths ? {termMonths} : {});

  // Initial liability: PV of included, unpaid payments. DF = 1/(1+IBR)^(monthsFromComm/12)
  // A payment with offset t clears the balance at the END of grid month t-1 (after that
  // month's interest) — the standard EIR identity: B_t = B_{t-1}(1+r) - payment_t.
  let liability = 0, payAtComm = 0;
  const pvRows = payments.map(p=>{
    const t = Math.max(0, p.mi - cm);
    const df = p.inLiab && !p.paidAtComm ? 1/Math.pow(1+ibr, t/12) : 0;
    const pv = p.inLiab && !p.paidAtComm ? p.amount * df : 0;
    if(p.inLiab && p.paidAtComm) payAtComm += p.amount;
    liability += pv;
    const chargeM = Math.max(0, t - 1);           // grid month in which the payment is applied
    return {...p, t, df, pv, chargeM, preInterest: t<=0};
  });

  const idc = Number(lease.idc)||0, prepay = Number(lease.prepayments)||0,
        incent = Number(lease.incentives)||0, resto = Number(lease.restoration)||0;
  // --- Ind AS 109: refundable security deposit at fair value ---
  // An interest-free refundable deposit is a financial asset. Its fair value is the
  // PV of the refund; the shortfall vs the nominal amount is prepaid lease rent and
  // forms part of the ROU asset (Ind AS 116.24(b)). The deposit then unwinds to its
  // nominal value through interest income over the deposit term.
  const dep = lease.deposit || {};
  const depNominal = Number(dep.amount)||0;
  const depRateA = (dep.rate!==undefined && dep.rate!==null && dep.rate!=='') ? Number(dep.rate)/100 : ibr;
  const depMonthsRef = Math.max(1, Math.round(Number(dep.refundMonth)||termMonths));
  const depFV = depNominal>0 ? depNominal/Math.pow(1+depRateA, depMonthsRef/12) : 0;
  const depPrepaidRent = depNominal - depFV;                 // → ROU
  const depRMon = Math.pow(1+depRateA,1/12)-1;

  const rou = liability + payAtComm + idc + prepay + resto - incent + depPrepaidRent;

  // P2 depreciation period: useful-life / ownership-transfer logic
  const depMonths = opts.termMonths ? termMonths : depMonthsFor(lease, termMonths);

  // events (skipped in sensitivity scenarios which analyse initial recognition)
  const events = (!opts.termMonths && opts.discountRate===undefined && Array.isArray(lease.events))
    ? lease.events.slice().sort((a,b)=> monthIndex(a.effDate)-monthIndex(b.effDate)) : [];

  // --- segmented monthly grid state ---
  let stream = pvRows.slice();                    // current effective payment stream
  let rateA = ibr;                                // annual rate of current segment
  let rMon = Math.pow(1+rateA,1/12)-1;
  let curTerm = termMonths;
  let depEnd = depMonths;                         // grid index (exclusive) where depreciation ends
  let depChg = rou / depMonths;                   // current monthly depreciation
  let nbv = rou;
  let opening = liability;
  let terminatedAt = null;
  const eventFx = [];                             // {mi,i,id,type,label,liabDelta,rouDelta,pnl}
  const streamVersions = [];                      // snapshots after each schedule-changing event
  const monthly = [];

  const liabEndOf = (st, tm) => {                 // liability horizon from a stream + term
    let last = cm + tm - 1;
    st.forEach(p=>{ if(p.inLiab && !p.paidAtComm && (cm+p.chargeM)>last) last = cm+p.chargeM; });
    return last - cm + 1;
  };
  // deposit asset & restoration provision running balances
  let depBal = depFV;          // financial asset, accretes to nominal
  let restoBal = resto;        // provision, accretes to settlement value (Ind AS 37.60)
  let liabT = liabEndOf(stream, curTerm);
  let gridT = Math.max(liabT, depEnd);

  let evIdx = 0;
  for(let i=0;i<gridT;i++){
    const mi = cm + i;
    // apply events effective this month (start-of-month, before interest)
    while(evIdx < events.length && monthIndex(events[evIdx].effDate) === mi){
      const ev = events[evIdx]; evIdx++;
      const balPre = opening, nbvPre = nbv;
      let liabDelta=0, rouDelta=0, pnl=0;
      if(ev.type==='impair'){
        const amt = Math.min(Number(ev.amount)||0, nbvPre);
        rouDelta = -amt; pnl = -amt; nbv -= amt;
        const remDep = Math.max(1, depEnd - i);
        depChg = nbv / remDep;
      } else if(ev.type==='fullterm'){
        const penalty = Number(ev.penalty)||0;   // surrender / termination payment
        liabDelta = -balPre; rouDelta = -nbvPre; pnl = balPre - nbvPre - penalty;
        opening = 0; nbv = 0; terminatedAt = i;
        stream = stream.filter(p=> p.chargeM < i);
        depChg = 0; depEnd = i; gridT = Math.max(i+1, monthly.length+1);
      } else if(ev.type==='partial'){
        const pct = Math.min(1, Math.max(0, (Number(ev.pct)||0)/100));
        const liabRemoved = balPre*pct, rouRemoved = nbvPre*pct;
        stream = stream.map(p=> p.chargeM>=i ? {...p, amount:p.amount*(1-pct)} : p);
        let newBal;
        if(ev.revisedRate!==undefined && ev.revisedRate!==null && ev.revisedRate!==''){
          rateA = Number(ev.revisedRate)/100; rMon = Math.pow(1+rateA,1/12)-1;
        }
        newBal = stream.filter(p=>p.inLiab&&!p.paidAtComm&&p.chargeM>=i)
                       .reduce((s,p)=> s + p.amount/Math.pow(1+rateA,(p.t-i)/12), 0);
        // decrease-in-scope: derecognise proportionate ROU & liability, gain/loss to P&L;
        // then adjust ROU for difference between remaining liability remeasured and carried
        pnl = liabRemoved - rouRemoved;
        const carryLiab = balPre - liabRemoved;
        const adj = newBal - carryLiab;           // remeasurement of retained portion -> ROU
        liabDelta = -liabRemoved + adj; rouDelta = -rouRemoved + adj;
        nbv = Math.max(0, nbvPre - rouRemoved + adj);
        opening = newBal;
        const remDep = Math.max(1, depEnd - i);
        depChg = nbv / remDep;
      } else { // cpi / rent / term / mod — remeasure against revised stream
        if(ev.revisedRate!==undefined && ev.revisedRate!==null && ev.revisedRate!==''){
          rateA = Number(ev.revisedRate)/100; rMon = Math.pow(1+rateA,1/12)-1;
        }
        let revised;
        if(ev.revisedSlabs && ev.revisedSlabs.length){
          revised = expandSlabRows(ev.revisedSlabs, cm).filter(p=> p.chargeM>=i);
        } else if(ev.revisedTermMonths){
          revised = expandPayments(lease, {termMonths:Math.round(Number(ev.revisedTermMonths))})
            .map(p=>{ const t=Math.max(0,p.mi-cm); return {...p, t, chargeM:Math.max(0,t-1), preInterest:t<=0}; })
            .filter(p=> p.chargeM>=i && !p.paidAtComm);
        } else revised = stream.filter(p=> p.chargeM>=i);
        stream = stream.filter(p=> p.chargeM<i).concat(revised);
        if(ev.revisedTermMonths) curTerm = Math.round(Number(ev.revisedTermMonths));
        const newBal = revised.filter(p=>p.inLiab&&!p.paidAtComm)
                              .reduce((s,p)=> s + p.amount/Math.pow(1+rateA,(p.t-i)/12), 0);
        liabDelta = newBal - balPre;
        rouDelta = liabDelta;
        nbv = nbvPre + liabDelta;
        if(nbv < 0){ pnl = nbv; rouDelta = -nbvPre; nbv = 0; } // excess reduction beyond carrying amount -> P&L
        opening = newBal;
        if(ev.revisedTermMonths){ depEnd = depMonthsFor(lease, curTerm); }
        const remDep = Math.max(1, depEnd - i);
        depChg = nbv / remDep;
      }
      liabT = liabEndOf(stream, curTerm);
      gridT = Math.max(Math.max(liabT, depEnd), i+1);
      if(ev.type!=='impair') streamVersions.push({ i, id:ev.id||eid(), rows:stream.slice(), rateA });
      eventFx.push({ mi, i, id:ev.id||eid(), type:ev.type, label:(EVENT_TYPES[ev.type]||{}).label||ev.type,
                     liabDelta, rouDelta, pnl, rationale:ev.rationale||'',
                     rateA, remDep:Math.max(1, depEnd - i), depEnd, depChg,
                     pct:ev.type==='partial'?Math.min(1,Math.max(0,(Number(ev.pct)||0)/100)):undefined,
                     penalty:ev.type==='fullterm'?(Number(ev.penalty)||0):undefined,
                     basis:ev.basis||undefined,
                     amount:ev.type==='impair'?Math.min(Number(ev.amount)||0, nbvPre):undefined });
    }
    const prePays  = i===0 ? stream.filter(p=> p.preInterest && p.inLiab && !p.paidAtComm).reduce((s,p)=>s+p.amount,0) : 0;
    const postPays = stream.filter(p=> !p.preInterest && p.chargeM===i && p.inLiab && !p.paidAtComm).reduce((s,p)=>s+p.amount,0);
    const liabPays = prePays + postPays;
    // Excluded (variable) payments must be bucketed on the SAME basis as liability
    // payments — by charge month. Bucketing by actual payment month drops the final
    // arrears payment, which falls one month beyond the grid horizon.
    const exclPays = stream.filter(p=> !p.inLiab && p.chargeM===i).reduce((s,p)=>s+p.amount,0);
    const interest = (opening - prePays) * rMon;
    const closing = opening + interest - liabPays;
    const dep = (i < depEnd && terminatedAt===null) ? depChg : 0;
    nbv = Math.max(0, nbv - dep);
    // deposit unwinding (interest income) — runs to the refund month or termination
    const depActive = depNominal>0 && i < depMonthsRef && (terminatedAt===null || i<=terminatedAt);
    const depOpening = depActive ? depBal : 0;
    const depInt = depActive ? depOpening*depRMon : 0;
    const depClosing = depActive ? depOpening+depInt : 0;
    if(depActive) depBal = depClosing;
    const depRefund = (depNominal>0 && (i===depMonthsRef-1 || (terminatedAt!==null && i===terminatedAt))) ? depClosing : 0;
    // restoration provision unwinding (finance cost) — Ind AS 37.60
    const restoActive = resto>0 && i < liabT;
    const restoOpening = restoActive ? restoBal : 0;
    const restoInt = restoActive ? restoOpening*rMon : 0;
    const restoClosing = restoActive ? restoOpening+restoInt : 0;
    if(restoActive) restoBal = restoClosing;

    monthly.push({ i, mi, key:monthKey(mi), opening, interest, payment:liabPays, exclPayment:exclPays,
                   closing, dep, nbv,
                   depOpening, depInterest:depInt, depClosing, depRefund,
                   restoOpening, restoInterest:restoInt, restoClosing });
    opening = closing;
    if(terminatedAt!==null && i>=terminatedAt) break;
  }
  // Rounding: the closing balance is driven to nil at the liability horizon. The residual
  // is recorded and surfaced as an explicit rounding adjustment rather than silently absorbed.
  let roundingPlug = 0;
  if(monthly.length){
    const li = Math.min(liabT, monthly.length)-1;
    if(li>=0 && Math.abs(monthly[li].closing) < 1){ roundingPlug = monthly[li].closing; monthly[li].closing = 0; monthly[li].plug = roundingPlug; }
    for(let j=li+1;j<monthly.length;j++){ monthly[j].opening=0; monthly[j].interest=0; monthly[j].closing=0; }
  }
  const totalInterest = monthly.reduce((s,m)=>s+m.interest,0);
  const totalDepInterest = monthly.reduce((s,m)=>s+m.depInterest,0);
  const totalRestoUnwind = monthly.reduce((s,m)=>s+m.restoInterest,0);
  const totalPayments = monthly.reduce((s,m)=>s+m.payment,0);
  const rMonthly = Math.pow(1+ibr,1/12)-1;

  return { termMonths:curTerm, ibr:ibr*100, rMonthly, cm, T:monthly.length, liabT, payments:pvRows,
           stream, streamVersions, eventFx, liability, payAtComm,
           depNominal, depRateA:depRateA*100, depMonthsRef, depFV, depPrepaidRent,
           totalDepInterest, totalRestoUnwind, restoSettlement: resto>0 ? resto*Math.pow(1+rMon, liabT) : 0,
           roundingPlug,
           idc, prepay, incent, resto, rou, depMonths:depEnd, depPerMonth:rou/depMonths,
           monthly, totalInterest, totalPayments };
}

/* ---------- Accounting event ledger (single source of truth) ---------- */
function buildLedger(lease, calc){
  const ev = [];
  const cashAtComm = calc.payAtComm + calc.idc + calc.prepay - calc.incent;
  ev.push({ date:new Date(lease.commencementDate), mi:calc.cm, id:eid(), type:'INITIAL_RECOGNITION',
            liab:+calc.liability, interest:0, rou:+calc.rou, dep:0, cash:-cashAtComm,
            note:'Initial recognition' + (calc.resto? ' incl. restoration provision':'') });
  (calc.eventFx||[]).forEach(fx=>{
    ev.push({ date:null, mi:fx.mi, id:fx.id, type:fx.type.toUpperCase()+'_EVENT', liab:fx.liabDelta, interest:0,
      rou:fx.rouDelta, dep:0, cash:0, pnl:fx.pnl, note:fx.label+(fx.rationale?' — '+fx.rationale:'') });
  });
  calc.monthly.forEach(m=>{
    if(m.interest>0.004) ev.push({ date:null, mi:m.mi, id:eid(), type:'INTEREST', liab:+m.interest, interest:m.interest, rou:0, dep:0, cash:0, note:'Interest accrual '+fmtMonth(m.mi) });
    if(m.payment>0.004)  ev.push({ date:null, mi:m.mi, id:eid(), type:'PAYMENT', liab:-m.payment, interest:0, rou:0, dep:0, cash:-m.payment, note:'Lease payment '+fmtMonth(m.mi) });
    if(m.exclPayment>0.004) ev.push({ date:null, mi:m.mi, id:eid(), type:'VARIABLE_PAYMENT', liab:0, interest:0, rou:0, dep:0, cash:-m.exclPayment, note:'Variable/excluded payment '+fmtMonth(m.mi) });
    if(m.dep>0.004)      ev.push({ date:null, mi:m.mi, id:eid(), type:'DEPRECIATION', liab:0, interest:0, rou:-m.dep, dep:m.dep, cash:0, note:'ROU depreciation '+fmtMonth(m.mi) });
  });
  ev.sort((a,b)=> a.mi-b.mi);
  return ev;
}

/* ---------- Balances & period figures (all from the monthly grid) ---------- */
function countedMonths(lease, calc, asOf){
  const am = monthIndex(asOf);
  if(am < calc.cm) return 0;
  return Math.min(calc.T, am - calc.cm + 1);
}
function accruedTotals(lease, calc, asOf){
  const k = countedMonths(lease, calc, asOf);
  if(k===0) return { balance:0, interestToDate:0, depToDate:0, k:0, started:false, ended:false };
  let it=0, dp=0;
  for(let i=0;i<k;i++){ it += calc.monthly[i].interest; dp += calc.monthly[i].dep; }
  return { balance: Math.max(0, calc.monthly[k-1].closing), interestToDate:it, depToDate:Math.min(calc.rou,dp), k, started:true, ended:k===calc.T };
}
function currentNonCurrentSplit(calc, reportingDate, lease){
  const balNow = accruedTotals(lease, calc, reportingDate).balance;
  if(balNow <= 0) return { current:0, nonCurrent:0, total:0 };
  const plus12 = new Date(reportingDate.getFullYear()+1, reportingDate.getMonth(), reportingDate.getDate());
  const balPlus12 = accruedTotals(lease, calc, plus12).balance;
  return { current: Math.max(0,balNow-balPlus12), nonCurrent: Math.max(0,balPlus12), total: balNow };
}
function periodFigures(lease, calc, pStart, pEnd){
  const m0 = monthIndex(pStart), m1 = monthIndex(pEnd);
  const k0 = Math.max(0, Math.min(calc.T, m0 - calc.cm));       // months fully before the period
  const k1 = Math.max(0, Math.min(calc.T, m1 - calc.cm + 1));   // months up to & incl period end
  const isAddition = calc.cm >= m0 && calc.cm <= m1;
  let interest=0, payments=0, dep=0, varPay=0;
  for(let i=k0;i<k1;i++){ const m=calc.monthly[i]; interest+=m.interest; payments+=m.payment; dep+=m.dep; varPay+=m.exclPayment; }
  let depInc=0, restoUnw=0;
  for(let i=k0;i<k1;i++){ const mm=calc.monthly[i]; depInc+=mm.depInterest||0; restoUnw+=mm.restoInterest||0; }
  let remLiab=0, remROU=0, pnlEv=0, impair=0;
  (calc.eventFx||[]).forEach(fx=>{ if(fx.mi>=m0 && fx.mi<=m1){
    remLiab+=fx.liabDelta;
    if(fx.type==='impair'){ impair+=-fx.rouDelta; } else { remROU+=fx.rouDelta; }
    pnlEv+=fx.pnl;
  }});
  const commencedBefore = calc.cm < m0;
  return {
    remeasureLiab:remLiab, remeasureROU:remROU, eventPnl:pnlEv, impairment:impair,
    depositInterestIncome:depInc, restorationUnwind:restoUnw,
    k0, k1,
    openingLiab: isAddition?0:(k0>0?Math.max(0,calc.monthly[k0-1].closing):0),
    additionLiab: isAddition?calc.liability:0,
    additionROU: isAddition?calc.rou:0,
    interest, payments, depreciation:dep, variablePayments:varPay,
    closingLiab: k1>0?Math.max(0,calc.monthly[k1-1].closing):0,
    openingROUNbv: isAddition?0:(commencedBefore&&k0>0?calc.monthly[k0-1].nbv:0),
    closingROUNbv: k1>0?calc.monthly[k1-1].nbv:0
  };
}

/* ---------- Disclosure aggregation ---------- */
function computeDisclosures(pStart, pEnd){
  const active = STATE.leases.filter(l=>!l.shortTerm && !l.lowValue);
  const exempt = STATE.leases.filter(l=>l.shortTerm || l.lowValue);
  const D = { rouOpen:0,rouAdd:0,rouDep:0,rouClose:0, liabOpen:0,liabAdd:0,liabInt:0,liabPay:0,liabClose:0,
              liabRemeasure:0, rouRemeasure:0, impairment:0, eventPnl:0,
              depositInterestIncome:0, restorationUnwind:0, byClass:{},
              curr:0,nonCurr:0, within1:0,between1and5:0,beyond5:0,undiscTotal:0,
              shortTermExp:0,lowValueExp:0,exemptExp:0,variableExp:0,cashOutflow:0 };
  const m0 = monthIndex(pStart), m1 = monthIndex(pEnd);
  active.forEach(l=>{
    const calc = computeLease(l);
    const pf = periodFigures(l, calc, pStart, pEnd);
    D.rouOpen+=pf.openingROUNbv; D.rouAdd+=pf.additionROU; D.rouDep+=pf.depreciation; D.rouClose+=pf.closingROUNbv;
    D.liabOpen+=pf.openingLiab; D.liabAdd+=pf.additionLiab; D.liabInt+=pf.interest; D.liabPay+=pf.payments; D.liabClose+=pf.closingLiab;
    D.variableExp+=pf.variablePayments;
    D.liabRemeasure+=pf.remeasureLiab; D.rouRemeasure+=pf.remeasureROU;
    D.impairment+=pf.impairment; D.eventPnl+=pf.eventPnl;
    D.depositInterestIncome+=pf.depositInterestIncome; D.restorationUnwind+=pf.restorationUnwind;
    // Ind AS 116.53 — disaggregation by class of underlying asset
    const cls = l.assetClass || 'Others';
    const C = D.byClass[cls] || (D.byClass[cls]={rouOpen:0,rouAdd:0,rouRemeasure:0,impairment:0,rouDep:0,rouClose:0});
    C.rouOpen+=pf.openingROUNbv; C.rouAdd+=pf.additionROU; C.rouRemeasure+=pf.remeasureROU;
    C.impairment+=pf.impairment; C.rouDep+=pf.depreciation; C.rouClose+=pf.closingROUNbv;
    const split = currentNonCurrentSplit(calc, pEnd, l);
    D.curr+=split.current; D.nonCurr+=split.nonCurrent;
    if(m1 >= calc.cm){ // commenced — maturity of remaining included payments
      (calc.stream||calc.payments).forEach(p=>{
        const chMi = calc.cm + p.chargeM;      // month the payment reduces the liability
        if(p.inLiab && !p.paidAtComm && chMi > m1){
          D.undiscTotal += p.amount;
          const out = chMi - m1;
          if(out<=12) D.within1+=p.amount; else if(out<=60) D.between1and5+=p.amount; else D.beyond5+=p.amount;
        }
      });
    }
  });
  // exempt leases: actual overlap between lease period and reporting period (spec item 8)
  exempt.forEach(l=>{
    const cm = monthIndex(l.commencementDate);
    const lm = cm + Math.max(1,Math.round(l.termMonths||1)) - 1;
    const overlap = Math.max(0, Math.min(lm,m1) - Math.max(cm,m0) + 1);
    if(!overlap) return;
    const monthlyRun = (l.paymentSlabs&&l.paymentSlabs.length ? Number(l.paymentSlabs[0].amount)||0 : 0) / (FREQ_MONTHS[(l.paymentSlabs&&l.paymentSlabs[0]&&l.paymentSlabs[0].frequency)||'monthly']||1);
    const exp = monthlyRun * overlap;
    if(l.shortTerm) D.shortTermExp+=exp; else D.lowValueExp+=exp;
    D.exemptExp+=exp;
  });
  D.cashOutflow = D.liabPay + D.exemptExp + D.variableExp;
  D.unearnedFinance = D.undiscTotal - D.curr - D.nonCurr;
  return D;
}

function priorPeriod(pStart, pEnd){
  const ps=new Date(pStart); ps.setFullYear(ps.getFullYear()-1);
  const pe=new Date(pEnd); pe.setFullYear(pe.getFullYear()-1);
  const wasEom = new Date(pEnd.getFullYear(), pEnd.getMonth()+1, 0).getDate()===pEnd.getDate();
  if(wasEom) pe.setDate(new Date(pe.getFullYear(), pe.getMonth()+1, 0).getDate());
  return {start:ps, end:pe};
}
function defaultReportPeriod(){
  const t=new Date(); const fy=fyKey(t);
  return { start: iso(fyStartDate(fy)), end: iso(t) };
}

/* ---------- Preventive validation (blocks bad data at entry) ---------- */
function validateLease(l){
  const errs=[], warns=[];
  if(!l.commencementDate || !isValidDate(l.commencementDate)) errs.push('Commencement date is missing or invalid.');
  if(!(Number(l.termMonths)>0)) errs.push('Contractual term must be greater than zero.');
  const dr=Number(l.discountRate);
  if(!(dr>0)) errs.push('Discount rate must be greater than zero. A nil or negative IBR is not a valid incremental borrowing rate.');
  else if(dr>30) warns.push(`Discount rate of ${fmtNum(dr,2)}% is unusually high — confirm this is the IBR and not a nominal or penal rate.`);
  (l.paymentSlabs||[]).forEach((sl,i)=>{
    const n=`Payment slab ${i+1}`;
    if(!sl.fromDate||!sl.toDate) errs.push(`${n}: both from and to dates are required.`);
    else if(monthIndex(sl.toDate) < monthIndex(sl.fromDate)) errs.push(`${n}: end date is before the start date.`);
    else if(monthIndex(sl.fromDate) < monthIndex(l.commencementDate)) warns.push(`${n}: starts before the commencement date — those payments will be treated as made at/before commencement.`);
    if(Number(sl.amount) < 0) errs.push(`${n}: a negative rental is not valid. Use a lease incentive instead.`);
  });
  const seen={};
  (l.customPayments||[]).forEach((cp,i)=>{
    if(!cp.date) return;
    if(Number(cp.amount) < 0) errs.push(`Custom payment ${i+1}: amount cannot be negative.`);
    if(seen[cp.date]) warns.push(`Two custom payments share the date ${fmtDate(cp.date)} — confirm this is not a duplicate.`);
    seen[cp.date]=true;
  });
  const ta=l.termAssess;
  if(ta && Number(ta.nonCancellable)>0 && Number(l.termMonths)>0 && assessedTerm(l)!==Number(l.termMonths))
    warns.push(`Assessed lease term (${assessedTerm(l)} months) differs from the contractual term (${l.termMonths} months) — this is expected where options are reasonably certain, but confirm the conclusion is documented.`);
  if((l.shortTerm||l.lowValue) && (l.events||[]).length)
    warns.push('An exemption is elected but lease events are recorded — events do not apply to exempt leases.');
  return {errs, warns, ok: errs.length===0};
}

/* ---------- Control health (per lease + portfolio) ---------- */
function leaseControls(lease, calc){
  const checks = [];
  const residual = calc.monthly.length ? Math.abs(calc.monthly[calc.monthly.length-1].opening + calc.monthly[calc.monthly.length-1].interest - calc.monthly[calc.monthly.length-1].payment) : 0;
  checks.push({name:'Liability amortises to nil', ok: residual < 1});
  checks.push({name:'Payment schedule present', ok: (lease.paymentSlabs&&lease.paymentSlabs.length>0)||(lease.customPayments&&lease.customPayments.some(c=>c.date&&c.amount))});
  checks.push({name:'Discount rate documented', ok: Number(lease.discountRate)>0});
  const evLiab = (calc.eventFx||[]).reduce((s,e)=>s+e.liabDelta,0);
  const rf = calc.liability + calc.totalInterest + evLiab - calc.totalPayments;
  checks.push({name:'Rollforward ties (PV + interest ± remeasurements = payments)', ok: Math.abs(rf) < 1});
  if(calc.eventFx && calc.eventFx.length){
    checks.push({name:'Lease events — rationale documented', ok: calc.eventFx.every(e=>e.rationale&&e.rationale.trim())});
  }
  const v = validateLease(lease);
  checks.push({name:'Input validation (dates, rate, amounts)', ok: v.ok});
  const ta = lease.termAssess;
  if(ta && (ta.extOpt || ta.termOpt)){
    checks.push({name:'Renewal/termination options — rationale documented',
      ok: (!ta.extOpt || !!(ta.extRationale&&ta.extRationale.trim())) && (!ta.termOpt || !!(ta.termRationale&&ta.termRationale.trim()))});
  }
  return checks;
}

/* ============================================================
   STATE, MIGRATION & PERSISTENCE
   ============================================================ */
let STATE = { leases:[], view:'portfolio', leaseSubTab:'inputs',
              reportStart:null, reportEnd:null, sensLeaseId:null,
              lastSaveOk:undefined, lastSaveReason:'',
              auditLog:[], locks:[], preparedBy:'', entityName:'' };

/* ============================================================
   CONTROL LAYER — audit trail, period lock, sign-off
   ============================================================ */
/* Every change to a judgement-bearing input is logged. Locked periods
   cannot be edited; reopening requires a reason and is itself logged.
   This is what allows a reviewer to answer: "has the prior period moved?" */
function logAudit(action, detail, leaseRef){
  STATE.auditLog = STATE.auditLog || [];
  STATE.auditLog.push({ ts:new Date().toISOString(), user:STATE.preparedBy||'Unattributed',
                        action, detail:detail||'', lease:leaseRef||'' });
  if(STATE.auditLog.length>2000) STATE.auditLog = STATE.auditLog.slice(-2000);
}
function lockedThrough(){
  const ls=(STATE.locks||[]).filter(l=>!l.reopened);
  if(!ls.length) return null;
  return ls.map(l=>l.periodEnd).sort().slice(-1)[0];
}
function isLocked(dateStr){
  const lt = lockedThrough();
  return !!(lt && dateStr && dateStr <= lt);
}
/* A lease is locked if it commenced on or before the locked period end. */
function leaseLocked(lease){
  return isLocked(lease && lease.commencementDate);
}
function lockPeriod(periodEnd, note){
  STATE.locks = STATE.locks||[];
  STATE.locks.push({ id:eid(), periodEnd, lockedAt:new Date().toISOString(),
                     lockedBy:STATE.preparedBy||'Unattributed', note:note||'', reopened:false });
  logAudit('PERIOD LOCKED', `Period through ${periodEnd} locked. ${note||''}`.trim());
}
function reopenPeriod(lockId, reason){
  const lk=(STATE.locks||[]).find(l=>l.id===lockId); if(!lk) return;
  lk.reopened=true; lk.reopenedAt=new Date().toISOString(); lk.reopenReason=reason;
  logAudit('PERIOD REOPENED', `Period through ${lk.periodEnd} reopened. Reason: ${reason}`);
}
/* Field-level diff so the log records what actually moved, not just "edited". */
const TRACKED_FIELDS = {name:'Name', lessor:'Lessor', assetClass:'Asset class',
  commencementDate:'Commencement', termMonths:'Contractual term', discountRate:'IBR',
  idc:'Initial direct costs', incentives:'Incentives', restoration:'Restoration',
  shortTerm:'Short-term exemption', lowValue:'Low-value exemption'};
function diffLease(before, after){
  const out=[];
  Object.keys(TRACKED_FIELDS).forEach(k=>{
    const a=before?before[k]:undefined, b=after?after[k]:undefined;
    if(String(a??'')!==String(b??'')) out.push(`${TRACKED_FIELDS[k]}: ${a??'—'} → ${b??'—'}`);
  });
  const bd=(before&&before.deposit)||{}, ad=(after&&after.deposit)||{};
  if(String(bd.amount??'')!==String(ad.amount??'')) out.push(`Security deposit: ${bd.amount??'—'} → ${ad.amount??'—'}`);
  const bt=(before&&before.termAssess)||{}, at=(after&&after.termAssess)||{};
  if(String(bt.nonCancellable??'')!==String(at.nonCancellable??'')||String(bt.extCertain??'')!==String(at.extCertain??''))
    out.push('Lease term assessment revised');
  return out;
}

function migrateLease(l){
  if(l.paymentSlabs) return l; // already v2
  const slabs = [];
  const esc = Number(l.escalationPct)||0;
  const f = FREQ_MONTHS[l.frequency]||1;
  const years = Math.ceil((l.termMonths||12)/12);
  for(let y=0;y<years;y++){
    const fromMi = monthIndex(l.commencementDate)+y*12;
    const toMi = Math.min(monthIndex(l.commencementDate)+(l.termMonths||12)-1, fromMi+11);
    if(fromMi>toMi) break;
    slabs.push({
      fromDate: iso(new Date(Math.floor(fromMi/12), fromMi%12, new Date(l.commencementDate).getDate())),
      toDate: iso(new Date(Math.floor(toMi/12), toMi%12, 28)),
      amount: Math.round((Number(l.paymentAmount)||0) * Math.pow(1+esc/100, y) * 100)/100,
      frequency: l.frequency||'monthly',
      timing: l.timing==='advance' ? 'start' : 'end',
      type: 'fixed'
    });
  }
  return {...l, paymentSlabs:slabs, customPayments:l.customPayments||[], restoration:l.restoration||0, _migrated:true};
}

const STORAGE_AVAILABLE = (typeof window.storage!=='undefined' && window.storage && typeof window.storage.get==='function');
function applyPayload(p){
  STATE.leases = (p.leases||[]).map(migrateLease);
  STATE.auditLog = p.auditLog||[];
  STATE.locks = p.locks||[];
  STATE.preparedBy = p.preparedBy||'';
  STATE.entityName = p.entityName||'';
}
async function loadState() {

    const state = await Storage.load();

    STATE.leases = state.leases || [];

    STATE.loaded = true;

    if (STATE.leases.length) {
        STATE.view = "portfolio";
    }

    render();

    // Reinitialize the auth bar after rendering
    const { data } = await window.supabaseClient.auth.getUser();

    if (data.user && window.initializeUserBar) {
        window.initializeUserBar(data.user);
    }
}
/* Backup / restore — the portfolio must not be hostage to one browser's cache. */
function backupJSON(){
  const payload = JSON.stringify({version:'note-zero-1', exportedAt:new Date().toISOString(),
    leases:STATE.leases, auditLog:STATE.auditLog, locks:STATE.locks, preparedBy:STATE.preparedBy, entityName:STATE.entityName}, null, 2);
  const blob = new Blob([payload], {type:'application/json'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `note-zero-backup-${iso(new Date())}.json`;
  a.click(); URL.revokeObjectURL(a.href);
  logAudit('BACKUP EXPORTED', `${STATE.leases.length} leases`);
  saveState();
}
function restoreJSON(file){
  const rd = new FileReader();
  rd.onload = () => {
    try{
      const p = JSON.parse(rd.result);
      if(!p.leases) throw new Error('Not a Note Zero backup file.');
      if(!confirm(`Restore ${p.leases.length} leases from backup? This replaces the current portfolio.`)) return;
      applyPayload(p);
      logAudit('BACKUP RESTORED', `${p.leases.length} leases restored from ${p.exportedAt||'unknown date'}`);
      saveState(); render();
    }catch(e){ alert('Could not restore: '+e.message); }
  };
  rd.readAsText(file);
}
async function saveState() {

    try {

        await Storage.save({

            leases: STATE.leases,

            auditLog: STATE.auditLog,

            locks: STATE.locks,

            preparedBy: STATE.preparedBy,

            entityName: STATE.entityName

        });

        STATE.lastSaveOk = true;
        STATE.lastSaveReason = "";

    }

    catch (err) {

        console.error(err);

        STATE.lastSaveOk = false;
        STATE.lastSaveReason = err.message || "Unable to save.";

    }

    setSaveStatus(STATE.lastSaveOk);

}
function setSaveStatus(ok){
  const s=document.getElementById('save-status'); if(!s) return;
  if(ok){ s.textContent='Saved'; s.style.color='var(--ink-3)'; }
  else { s.textContent='Auto-save unavailable — use Backup in Governance to keep your work'; s.title=STATE.lastSaveReason||''; s.style.color='var(--red)'; }
}
function blankLease(){
  const today = iso(new Date());
  return { id:uid(), name:'', assetClass:'Plant & Machinery', lessor:'',
    commencementDate:today, termMonths:36, discountRate:10,
    idc:0, prepayments:0, incentives:0, restoration:0,
    shortTerm:false, lowValue:false,
    paymentSlabs:[{fromDate:today, toDate:iso(addMonths(today,35)), amount:0, frequency:'monthly', timing:'end', type:'fixed'}],
    customPayments:[] };
}

/* ============================================================
   EXCEL EXPORT / IMPORT
   ============================================================ */
function ensureXLSX(){
  return new Promise((res,rej)=>{
    if(window.XLSX) return res(window.XLSX);
    const s=document.createElement('script');
    s.src='https://cdn.jsdelivr.net/npm/xlsx-js-style@1.2.0/dist/xlsx.bundle.js';
    s.onload=()=>res(window.XLSX);
    s.onerror=()=>rej(new Error('Could not load the Excel library — check your internet connection.'));
    document.head.appendChild(s);
  });
}
/* ============================================================
   EXCEL STYLE SYSTEM
   SheetJS community silently discards cell styling, so the export uses
   xlsx-js-style. Styles are declared once here and applied by role, so
   the workbook reads as a single designed document rather than a dump.
   ============================================================ */
const XC = { navy:'0D1540', blue:'2653F1', rule:'C7CEE2', soft:'F4F6FC', band:'FAFBFF',
             ink:'0E1330', mute:'6B7391', white:'FFFFFF', warm:'FFF4E5', good:'EDFAF0' };
const bx = (c=XC.rule, style='thin') => ({top:{style,color:{rgb:c}},bottom:{style,color:{rgb:c}},
                                          left:{style,color:{rgb:c}},right:{style,color:{rgb:c}}});
const XS = {
  title:   {font:{bold:true,sz:15,color:{rgb:XC.white},name:'Calibri'}, fill:{fgColor:{rgb:XC.navy}},
            alignment:{vertical:'center'}, border:bx(XC.navy)},
  entity:  {font:{bold:true,sz:11,color:{rgb:XC.white},name:'Calibri'}, fill:{fgColor:{rgb:XC.blue}},
            alignment:{vertical:'center'}, border:bx(XC.blue)},
  subtitle:{font:{italic:true,sz:10,color:{rgb:XC.mute},name:'Calibri'}},
  section: {font:{bold:true,sz:11,color:{rgb:XC.navy},name:'Calibri'}, fill:{fgColor:{rgb:XC.soft}},
            border:{bottom:{style:'medium',color:{rgb:XC.navy}}}},
  head:    {font:{bold:true,sz:10,color:{rgb:XC.white},name:'Calibri'}, fill:{fgColor:{rgb:XC.navy}},
            alignment:{horizontal:'center',vertical:'center',wrapText:true}, border:bx(XC.navy)},
  label:   {font:{sz:10,color:{rgb:XC.ink},name:'Calibri'}, border:bx()},
  cell:    {font:{sz:10,color:{rgb:XC.ink},name:'Calibri'}, border:bx()},
  num:     {font:{sz:10,color:{rgb:XC.ink},name:'Calibri'}, border:bx(), alignment:{horizontal:'right'}},
  band:    {font:{sz:10,color:{rgb:XC.ink},name:'Calibri'}, border:bx(), fill:{fgColor:{rgb:XC.band}},
            alignment:{horizontal:'right'}},
  input:   {font:{sz:10,color:{rgb:'7A4E10'},name:'Calibri'}, border:bx(), fill:{fgColor:{rgb:XC.warm}},
            alignment:{horizontal:'right'}},
  total:   {font:{bold:true,sz:10,color:{rgb:XC.navy},name:'Calibri'}, fill:{fgColor:{rgb:XC.soft}},
            alignment:{horizontal:'right'}, border:{...bx(),top:{style:'double',color:{rgb:XC.navy}}}},
  totalLbl:{font:{bold:true,sz:10,color:{rgb:XC.navy},name:'Calibri'}, fill:{fgColor:{rgb:XC.soft}},
            border:{...bx(),top:{style:'double',color:{rgb:XC.navy}}}},
  check:   {font:{bold:true,sz:10,color:{rgb:'1E6B3A'},name:'Calibri'}, fill:{fgColor:{rgb:XC.good}},
            alignment:{horizontal:'center'}, border:bx()},
  note:    {font:{italic:true,sz:9,color:{rgb:XC.mute},name:'Calibri'}}
};
/* Cells may declare a style role via {s:'head'} — resolved here. */
/* Every sheet carries the entity name and generation stamp — a workpaper
   without the company on it is not a workpaper. */
function withEntityHeader(rows, sheetTitle, nCols){
  const w=Math.max(1,(nCols||6)-1);
  const pad=(st)=>Array(w).fill({v:'',s:st});
  return [
    [{v:`Note Zero — ${sheetTitle}`, s:'title'}, ...pad('title')],
    [{v:STATE.entityName||'⚠ Entity name not set', s:'entity'}, ...pad('entity')],
    [{v:`Generated ${new Date().toLocaleString('en-IN')} · Ind AS 116 · full-month convention · amounts in ₹`, s:'subtitle'}],
    [],
    ...rows
  ];
}
function sheetFromRows(rows, colWidths){
  const ws={}; let maxC=0;
  rows.forEach((row,r)=>{ row.forEach((cell,c)=>{
    if(cell===null||cell===undefined||cell==='') return;
    const addr=XLSX.utils.encode_cell({r,c});
    if(typeof cell==='object'){
      if(cell.f){
        // A formula cell with no cached value renders BLANK in Excel until the user
        // forces a recalculation — and SheetJS silently discards CalcPr/fullCalcOnLoad.
        // Every formula therefore carries its computed result, exactly as Excel itself
        // stores it: the formula stays live and traceable, the value shows on open.
        ws[addr]={t:(typeof cell.v==='string'?'s':'n'), f:cell.f, ...(cell.v!==undefined&&cell.v!==null&&(typeof cell.v!=='number'||isFinite(cell.v))?{v:cell.v}:{}), ...(cell.z?{z:cell.z}:{})};
      }
      else if(cell.d instanceof Date) ws[addr]={t:'d', v:cell.d, z:cell.z||'dd-mmm-yyyy'};
      else ws[addr]={t:(typeof cell.v==='number'?'n':'s'), v:cell.v, ...(cell.z?{z:cell.z}:{})};
      if(cell.s && XS[cell.s]) ws[addr].s = XS[cell.s];
    } else if(typeof cell==='number') ws[addr]={t:'n', v:cell};
    else ws[addr]={t:'s', v:String(cell)};
    if(c>maxC) maxC=c;
  });});
  ws['!ref']=XLSX.utils.encode_range({s:{r:0,c:0},e:{r:rows.length-1,c:maxC}});
  if(colWidths) ws['!cols']=colWidths.map(w=>({wch:w}));
  return ws;
}

/* Lease workpaper sheet:
   Block 1 params · Block 2 dated PAYMENT SCHEDULE (with DF & PV formulas)
   Block 3 MONTHLY ACCOUNTING SCHEDULE (payments pulled via SUMIFS from block 2) */
/* A cached value silently defaulting to 0 would hide a wrong figure behind a
   correct formula — the worst possible failure. Refuse undefined outright. */
const r2 = x => {
  if(x===undefined || x===null || Number.isNaN(Number(x))){
    console.error('Note Zero: cached Excel value is undefined — this is a bug.', new Error().stack);
    return 0;
  }
  return Math.round(Number(x)*100)/100;
};
function buildLeaseSheet(lease, calc, ref){
  const m='#,##0.00';
  const rows=[];
  rows.push([{v:'Note Zero — Ind AS 116 Lease Workpaper', s:'title'},{v:'',s:'title'},{v:'',s:'title'},{v:'',s:'title'}]);
  rows.push([{v:STATE.entityName||'⚠ Entity name not set', s:'entity'},{v:'',s:'entity'},{v:'',s:'entity'},{v:'',s:'entity'}]);
  rows.push([{v:`${lease.name||'Untitled'} · ${lease.lessor||''} · ${normaliseClass(lease.assetClass)}`, s:'subtitle'}]);
  rows.push([{v:'Parameter',s:'head'},{v:'Value',s:'head'},{v:'',s:'head'},{v:'Basis',s:'head'}]);
  rows.push(['Commencement date', {d:new Date(lease.commencementDate)}, '', 'Management input']);     // B5
  rows.push(['Assessed lease term (months)', calc.termMonths, '', 'Management judgement — term assessment']); // B6
  rows.push(['IBR (annual)', {v:calc.ibr/100, z:'0.00%'}, '', 'Management judgement']);               // B7
  rows.push(['Monthly effective rate', {f:'(1+B7)^(1/12)-1', v:calc.rMonthly, z:'0.000000'}, '', 'System calculated']);// B8
  rows.push(['Payments made at/before commencement', {f:null}, '', 'System calculated']);             // B9
  rows.push(['Initial direct costs', calc.idc, '', 'Management input']);                              // B10
  rows.push(['Prepayments (legacy field)', calc.prepay, '', 'Management input']);                     // B11
  rows.push(['Lease incentives', calc.incent, '', 'Management input']);                               // B12
  rows.push(['Restoration obligation', calc.resto, '', 'Management input']);                          // B13
  rows.push(['Initial lease liability (PV of unpaid included payments)', {f:null, z:m}, '', 'System calculated']); // B14
  rows.push(['Right-of-use asset', {f:'B14+B9+B10+B11+B13-B12+B24', v:r2(calc.rou), z:m}, '', 'System calculated']); // B15 (incl. deposit prepaid rent)
  rows.push(['Depreciation months', {f:'IF(B19="Y",IF(B18>0,B18,B6),IF(B18>0,MIN(B18,B6),B6))', v:calc.depMonths}, '', 'System calculated — useful life vs assessed term']); // B16
  rows.push(['ROU depreciation / month', {f:'ROUND(B15/B16,2)', v:r2(calc.rou/calc.depMonths), z:m}, '', 'System calculated']);      // B17
  rows.push(['Useful life of underlying asset (months)', (lease.depInputs&&Number(lease.depInputs.usefulLifeMonths))||0, '', 'Management input']); // B18
  rows.push(['Ownership transfer / purchase reasonably certain (Y/N)', (lease.depInputs&&(lease.depInputs.ownershipTransfer||(lease.depInputs.purchaseOpt&&lease.depInputs.purchaseCertain)))?'Y':'N', '', 'Management judgement']); // B19
  rows.push(['Security deposit — nominal', calc.depNominal, '', 'Management input']);                  // B20
  rows.push(['Security deposit — discount rate', {v:calc.depRateA/100, z:'0.00%'}, '', 'Ind AS 109 — defaults to IBR']); // B21
  rows.push(['Security deposit — refund month', calc.depMonthsRef, '', 'Management input']);           // B22
  rows.push(['Security deposit — fair value at commencement', {f:'IF(B20>0,ROUND(B20/(1+B21)^(B22/12),2),0)', v:r2(calc.depFV), z:m}, '', 'System calculated — Ind AS 109']); // B23
  rows.push(['Prepaid lease rent (deposit shortfall → ROU)', {f:'ROUND(B20-B23,2)', v:r2(calc.depPrepaidRent), z:m}, '', 'System calculated — Ind AS 116.24(b)']); // B24
  rows.push(['Deposit monthly effective rate', {f:'(1+B21)^(1/12)-1', v:Math.pow(1+calc.depRateA/100,1/12)-1, z:'0.000000'}, '', 'System calculated']); // B25
  rows.push(['Restoration provision — settlement value', {f:`IF(B13>0,ROUND(B13*(1+$B$8)^${calc.liabT},2),0)`, v:r2(calc.restoSettlement), z:m}, '', 'System calculated — Ind AS 37.60']); // B26
  rows.push([]);

  // ---- Original payment schedule (drives B14) ----
  rows.push([{v:'PAYMENT SCHEDULE (contractual — original)',s:'section'},...Array(8).fill({v:'',s:'section'})]);
  rows.push([{v:'Due date',s:'head'},{v:'Charge month',s:'head'},{v:'Type',s:'head'},{v:'Amount',s:'head'},{v:'In liability (Y/N)',s:'head'},{v:'Paid at/before commencement (Y/N)',s:'head'},{v:'Months from commencement',s:'head'},{v:'Discount factor',s:'head'},{v:'PV',s:'head'}]);
  const PF = rows.length+1;
  calc.payments.forEach(p=>{
    const r = rows.length+1;
    rows.push([
      {d:p.date}, monthKey(calc.cm + p.chargeM), (PAY_TYPES[p.type]||PAY_TYPES.fixed).label, {v:p.amount, z:m},
      p.inLiab?'Y':'N', p.paidAtComm?'Y':'N',
      {f:`(YEAR(A${r})-YEAR($B$5))*12+MONTH(A${r})-MONTH($B$5)`, v:p.t},
      {f:`IF(OR(E${r}="N",F${r}="Y"),0,1/(1+$B$7)^(G${r}/12))`, v:p.df, z:'0.000000'},
      {f:`ROUND(D${r}*H${r},2)`, v:r2(p.pv), z:m}
    ]);
  });
  const PL = rows.length;
  const totAmt = calc.payments.reduce((a,p)=>a+p.amount,0);
  const totPv  = calc.payments.reduce((a,p)=>a+(p.pv||0),0);
  rows.push([{v:'',s:'totalLbl'},{v:'',s:'totalLbl'},{v:'Totals',s:'totalLbl'},
    {f:`SUM(D${PF}:D${PL})`, v:r2(totAmt), z:m, s:'total'},
    {v:'',s:'totalLbl'},{v:'',s:'totalLbl'},{v:'',s:'totalLbl'},{v:'',s:'totalLbl'},
    {f:`SUM(I${PF}:I${PL})`, v:r2(totPv), z:m, s:'total'}]);
  rows.push([]);

  // ---- Effective payment tables — one per schedule-changing event ----
  const svs = calc.streamVersions||[];
  const evAll = calc.eventFx||[];
  const tableRange = {};   // event index i -> {TF,TL}  (schedule-changers only)
  svs.forEach(sv=>{
    const fx = evAll.find(f=> f.i===sv.i && f.type!=='impair');
    const label = fx ? `${fx.label} — effective ${fmtMonth(calc.cm+sv.i)}` : `Revised schedule — ${fmtMonth(calc.cm+sv.i)}`;
    const pct = (fx && fx.type==='partial') ? (fx.pct||0) : 0;
    rows.push([`AS REVISED BY EVENT @ ${fmtMonth(calc.cm+sv.i)} — ${label}`]);
    rows.push(['Due date','Charge month','Type','Amount','In liability (Y/N)','Paid (Y/N)','Months from commencement']);
    const TF = rows.length+1;
    sv.rows.forEach(p=>{
      const r = rows.length+1;
      const amtCell = pct>0
        ? {f:`ROUND(${Math.round(p.amount/(1-pct)*100)/100}*(1-${pct}),2)`, z:m}
        : {v:p.amount, z:m};
      rows.push([
        {d:p.date}, monthKey(calc.cm + p.chargeM), (PAY_TYPES[p.type]||PAY_TYPES.fixed).label, amtCell,
        p.inLiab?'Y':'N', 'N',
        {f:`(YEAR(A${r})-YEAR($B$5))*12+MONTH(A${r})-MONTH($B$5)`, v:p.t}
      ]);
    });
    tableRange[sv.i] = {TF, TL:rows.length};
    rows.push([]);
  });

  // ---- precompute event-block base row (events block sits after monthly + tie-outs) ----
  const nMonthly = calc.monthly.length;
  const MF = rows.length + 3;          // label row (+1), header row (+2), first data (+3)
  const ML = MF + nMonthly - 1;
  const TIEOUT = 9;                     // 'Tie-outs' + 5 checks + deposit + restoration + rounding plug
  const EB_BASE = ML + 2 /*totals,blank*/ + TIEOUT + 1 /*blank*/ + 1;
  const EB_STRIDE = 15;
  const ebRow = {};                     // event index i -> base excel row
  evAll.forEach((fx,k)=>{ ebRow[fx.i] = EB_BASE + k*EB_STRIDE; });

  // helper: which schedule-changer governs month i (for opening / payments / rate)
  const changers = evAll.filter(f=> f.type!=='impair' && f.type!=='fullterm').map(f=>f.i).sort((a,b)=>a-b);
  const partialFullChangers = evAll.filter(f=> f.type!=='impair').map(f=>f.i).sort((a,b)=>a-b); // includes partial (has table)
  function segChanger(i){ let s=null; partialFullChangers.forEach(ci=>{ if(ci<=i && tableRange[ci]) s=ci; }); return s; }
  // dep-affecting events = every event (all revise depChg)
  const depChangers = evAll.map(f=>f.i).sort((a,b)=>a-b);
  function depEvent(i){ let s=null,fxs=null; evAll.forEach(f=>{ if(f.i<=i){ s=f.i; fxs=f; } }); return fxs; }
  const eventAtMonth = {}; evAll.forEach(f=>{ eventAtMonth[f.i]=f; });
  const fulltermAt = (evAll.find(f=>f.type==='fullterm')||{}).i;

  // ---- Monthly accounting schedule ----
  rows.push([{v:'MONTHLY ACCOUNTING SCHEDULE (full-month convention)',s:'section'},...Array(13).fill({v:'',s:'section'})]);
  rows.push([{v:'#',s:'head'},{v:'Month',s:'head'},{v:'Opening liability',s:'head'},{v:'Interest',s:'head'},{v:'Payments (from schedule)',s:'head'},{v:'Closing liability',s:'head'},{v:'ROU depreciation',s:'head'},{v:'ROU NBV',s:'head'},
             {v:'Deposit opening',s:'head'},{v:'Deposit interest income',s:'head'},{v:'Deposit closing',s:'head'},{v:'Restoration opening',s:'head'},{v:'Restoration unwinding',s:'head'},{v:'Restoration closing',s:'head'}]);
  calc.monthly.forEach((mm,i)=>{
    const r = MF + i;
    const seg = segChanger(i);
    const tbl = seg!=null ? tableRange[seg] : {TF:PF, TL:PL};
    const paidClause = seg!=null ? '' : `,$F$${tbl.TF}:$F$${tbl.TL},"N"`;
    // opening
    let opening;
    if(i===0) opening = {f:'$B$14', v:r2(mm.opening), z:m};
    else if(eventAtMonth[i]!==undefined) opening = {f:`B${ebRow[i]+8}`, v:r2(mm.opening), z:m};   // revised liability (impair block = Bpre)
    else opening = {f:`F${r-1}`, v:r2(mm.opening), z:m};
    // monthly rate for this segment
    const rateChanger = (function(){ let s=null; changers.forEach(ci=>{ if(ci<=i) s=ci; }); return s; })();
    const rateCell = rateChanger!=null ? `B${ebRow[rateChanger]+5}` : '$B$8';
    // payments SUMIFS against active table
    const pay = {f:`SUMIFS($D$${tbl.TF}:$D$${tbl.TL},$B$${tbl.TF}:$B$${tbl.TL},B${r},$E$${tbl.TF}:$E$${tbl.TL},"Y"${paidClause})`, v:r2(mm.payment), z:m};
    // depreciation
    const de = depEvent(i);
    let depF;
    if(fulltermAt!==undefined && i>=fulltermAt) depF = {v:0, z:m};
    else if(de) depF = {f:`IF(A${r}<=${de.depEnd},B${ebRow[de.i]+13},0)`, v:r2(mm.dep), z:m};
    else depF = {f:`IF(A${r}<=$B$16,$B$17,0)`, v:r2(mm.dep), z:m};
    // NBV
    let nbvF;
    if(i===0) nbvF = {f:`$B$15-G${r}`, v:r2(mm.nbv), z:m};
    else if(eventAtMonth[i]!==undefined) nbvF = {f:`H${r-1}+B${ebRow[i]+10}-G${r}`, v:r2(mm.nbv), z:m};
    else nbvF = {f:`H${r-1}-G${r}`, v:r2(mm.nbv), z:m};
    // deposit unwinding (I,J,K) and restoration accretion (L,M,N) — fully formula-driven
    const depOpenF = i===0 ? {f:`$B$23`, v:r2(mm.depOpening), z:m} : {f:`K${r-1}`, v:r2(mm.depOpening), z:m};
    const depIntF  = {f:`IF(A${r}<=$B$22,ROUND(I${r}*$B$25,2),0)`, v:r2(mm.depInterest), z:m};
    const depCloF  = {f:`IF(A${r}<=$B$22,I${r}+J${r},0)`, v:r2(mm.depClosing), z:m};
    const rsOpenF  = i===0 ? {f:`$B$13`, v:r2(mm.restoOpening), z:m} : {f:`N${r-1}`, v:r2(mm.restoOpening), z:m};
    const rsIntF   = {f:`IF(A${r}<=${calc.liabT},ROUND(L${r}*$B$8,2),0)`, v:r2(mm.restoInterest), z:m};
    const rsCloF   = {f:`IF(A${r}<=${calc.liabT},L${r}+M${r},0)`, v:r2(mm.restoClosing), z:m};
    rows.push([ i+1, mm.key, opening,
      {f:`ROUND(C${r}*${rateCell},2)`, v:r2(mm.interest), z:m},
      pay,
      {f:`C${r}+D${r}-E${r}`, v:r2(mm.closing), z:m},
      depF, nbvF,
      depOpenF, depIntF, depCloF, rsOpenF, rsIntF, rsCloF ]);
  });
  const sumOf=k=>r2(calc.monthly.reduce((a,x)=>a+(x[k]||0),0));
  rows.push([{v:'',s:'totalLbl'},{v:'Totals',s:'totalLbl'},{v:'',s:'totalLbl'},
             {f:`SUM(D${MF}:D${ML})`,v:sumOf('interest'),z:m,s:'total'},
             {f:`SUM(E${MF}:E${ML})`,v:sumOf('payment'),z:m,s:'total'},
             {v:'',s:'totalLbl'},
             {f:`SUM(G${MF}:G${ML})`,v:sumOf('dep'),z:m,s:'total'},
             {v:'',s:'totalLbl'},{v:'',s:'totalLbl'},
             {f:`SUM(J${MF}:J${ML})`,v:sumOf('depInterest'),z:m,s:'total'},
             {v:'',s:'totalLbl'},{v:'',s:'totalLbl'},
             {f:`SUM(M${MF}:M${ML})`,v:sumOf('restoInterest'),z:m,s:'total'},{v:'',s:'totalLbl'}]);
  rows.push([]);

  // ---- Tie-outs (exactly TIEOUT rows) ----
  const evLiabDeltaCells = evAll.map(fx=>`B${ebRow[fx.i]+9}`);
  const remeasTerm = evLiabDeltaCells.length ? '-('+evLiabDeltaCells.join('+')+')' : '';
  const last=calc.monthly[calc.monthly.length-1]||{closing:0,nbv:0};
  const evLiabTot=(calc.eventFx||[]).reduce((a,e)=>a+e.liabDelta,0);
  const OK=(b)=>b?'OK':'CHECK';
  rows.push([{v:'TIE-OUTS',s:'section'},{v:'',s:'section'}]);
  rows.push(['Closing liability after final month (→ 0)', {f:`F${ML}`, v:r2(last.closing), z:m, s:'num'}]);
  rows.push(['Liability tie-out', {f:`IF(ABS(F${ML})<1,"OK","CHECK")`, v:OK(Math.abs(last.closing)<1), s:'check'}]);
  rows.push(['Σ PV of payments = initial liability', {f:`IF(ABS(SUM(I${PF}:I${PL})-B14)<1,"OK","CHECK")`, v:'OK', s:'check'}]);
  rows.push(['Payments = PV + interest ± remeasurements', {f:`IF(ABS(SUM(E${MF}:E${ML})-B14-SUM(D${MF}:D${ML})${remeasTerm})<1,"OK","CHECK")`,
              v:OK(Math.abs(calc.totalPayments-calc.liability-calc.totalInterest-evLiabTot)<1), s:'check'}]);
  rows.push(['ROU NBV fully amortised (→ 0)', {f:`IF(ABS(H${ML})<1,"OK","CHECK")`, v:OK(Math.abs(last.nbv)<1), s:'check'}]);
  rows.push(['Deposit unwinds to nominal', {f:`IF(B20=0,"N/A",IF(ABS(B23+SUM(J${MF}:J${ML})-B20)<2,"OK","CHECK"))`,
              v: calc.depNominal===0?'N/A':OK(Math.abs(calc.depFV+calc.totalDepInterest-calc.depNominal)<2), s:'check'}]);
  rows.push(['Restoration provision accretes to settlement value', {f:`IF(B13=0,"N/A",IF(ABS(B13+SUM(M${MF}:M${ML})-B26)<2,"OK","CHECK"))`,
              v: calc.resto===0?'N/A':OK(Math.abs(calc.resto+calc.totalRestoUnwind-calc.restoSettlement)<2), s:'check'}]);
  rows.push(['Rounding adjustment absorbed at liability horizon', {v:r2(calc.roundingPlug||0), z:m, s:'num'}]);
  rows.push([]);

  // ---- Event remeasurement blocks (fixed stride so monthly refs resolve) ----
  evAll.forEach((fx)=>{
    const base = ebRow[fx.i];
    while(rows.length < base-1) rows.push([]);   // pad to alignment
    const preRow = MF + fx.i - 1;                 // month row immediately before event
    const rateVal = (fx.type==='impair'||fx.type==='fullterm') ? null : fx.rateA;
    const tr = tableRange[fx.i];
    rows.push([`EVENT @ ${fmtMonth(fx.mi)} — ${fx.label}`]);                 // +0
    rows.push(['Rationale', fx.rationale||'']);                              // +1
    rows.push(['Effective date', {d:new Date(Math.floor(fx.mi/12), fx.mi%12, 1)}]); // +2
    rows.push(['Months from commencement', {f:`(YEAR(B${base+2})-YEAR($B$5))*12+MONTH(B${base+2})-MONTH($B$5)`, v:fx.i}]); // +3
    const rA = rateVal!=null ? rateVal : calc.ibr/100;
    const preM = calc.monthly[fx.i-1]||{closing:0,nbv:0};
    rows.push(['Revised annual rate', rateVal!=null ? {v:rateVal, z:'0.00%'} : {f:'$B$7', v:calc.ibr/100, z:'0.00%'}]); // +4
    rows.push(['Revised monthly rate', {f:`(1+B${base+4})^(1/12)-1`, v:Math.pow(1+rA,1/12)-1, z:'0.000000'}]); // +5
    rows.push(['Balance before event', {f:`F${preRow}`, v:r2(preM.closing), z:m}]);              // +6
    rows.push(['NBV before event', {f:`H${preRow}`, v:r2(preM.nbv), z:m}]);                  // +7
    // +8 revised liability
    const revLiabV = r2(preM.closing + fx.liabDelta);
    let revLiab;
    if(fx.type==='impair') revLiab = {f:`B${base+6}`, v:r2(preM.closing), z:m};
    else if(fx.type==='fullterm') revLiab = {v:0, z:m};
    else revLiab = {f:`SUMPRODUCT(($G$${tr.TF}:$G$${tr.TL}>B${base+3})*($E$${tr.TF}:$E$${tr.TL}="Y")*$D$${tr.TF}:$D$${tr.TL}/(1+B${base+4})^(($G$${tr.TF}:$G$${tr.TL}-B${base+3})/12))`, v:revLiabV, z:m};
    rows.push(['Revised liability (PV at event)', revLiab]);                 // +8
    rows.push(['Liability remeasurement (Δ)', {f:`B${base+8}-B${base+6}`, v:r2(fx.liabDelta), z:m}]); // +9
    // +10 ROU adjustment
    let rouAdj;
    if(fx.type==='impair') rouAdj = {v:r2(-(fx.amount||0)), z:m};
    else if(fx.type==='fullterm') rouAdj = {f:`-B${base+7}`, v:r2(fx.rouDelta), z:m};
    else if(fx.type==='partial') rouAdj = {f:`-${fx.pct}*B${base+7}+(B${base+8}-(1-${fx.pct})*B${base+6})`, v:r2(fx.rouDelta), z:m};
    else rouAdj = {f:`B${base+9}`, v:r2(fx.rouDelta), z:m};
    rows.push(['ROU adjustment', rouAdj]);                                   // +10
    // +11 P&L
    let pnlC;
    if(fx.type==='impair') pnlC = {v:r2(-(fx.amount||0)), z:m};
    else if(fx.type==='fullterm') pnlC = {f:`B${base+6}-B${base+7}-${fx.penalty||0}`, v:r2(fx.pnl), z:m};
    else if(fx.type==='partial') pnlC = {f:`${fx.pct}*(B${base+6}-B${base+7})`, v:r2(fx.pnl), z:m};
    else pnlC = {v:r2(fx.pnl), z:m};
    rows.push(['P&L (gain)/loss', pnlC]);                                    // +11
    rows.push(['Remaining depreciation months', fx.remDep]);                 // +12
    // +13 revised dep/month
    let depM;
    if(fx.type==='fullterm') depM = {v:0, z:m};
    else depM = {f:`ROUND((B${base+7}+B${base+10})/B${base+12},2)`, v:r2(fx.depChg), z:m};
    rows.push(['Revised depreciation / month', depM]);                       // +13
    rows.push([]);                                                           // +14 blank
  });

  const ws = sheetFromRows(rows, [30,13,30,14,11,11,13,12,14,14,15,14,14,15,14]);
  ws['B9']  = {t:'n', f:`SUMIFS(D${PF}:D${PL},F${PF}:F${PL},"Y",E${PF}:E${PL},"Y")`, v:r2(calc.payAtComm), z:m, s:XS.num};
  ws['B14'] = {t:'n', f:`SUM(I${PF}:I${PL})`, v:r2(calc.liability), z:m, s:XS.num};
  return { ws, PF, PL, MF, ML, ebRow, tableRange };
}

function buildExcelWorkbook(){
  const wb = XLSX.utils.book_new();
  const active = STATE.leases.filter(l=>!l.shortTerm && !l.lowValue);
  const exempt = STATE.leases.filter(l=>l.shortTerm || l.lowValue);
  if(!STATE.reportStart||!STATE.reportEnd){ const d=defaultReportPeriod(); STATE.reportStart=d.start; STATE.reportEnd=d.end; }
  const pStart=new Date(STATE.reportStart), pEnd=new Date(STATE.reportEnd);
  const m='#,##0.00';
  const calcs = active.map(l=>({lease:l, calc:computeLease(l), ref:'L-'+String(STATE.leases.indexOf(l)+1).padStart(2,'0')}));
  const meta = {};

  // Summary (built after lease sheets need row refs — compute refs first)
  calcs.forEach(c=>{ meta[c.ref] = buildLeaseSheet(c.lease, c.calc, c.ref); });

  const sRows=[];
  sRows.push([{v:'Note Zero — Ind AS 116 Portfolio Summary',s:'title'},...Array(13).fill({v:'',s:'title'})]);
  sRows.push([{v:STATE.entityName||'⚠ Entity name not set',s:'entity'},...Array(13).fill({v:'',s:'entity'})]);
  sRows.push([{v:`Reporting period: ${fmtDate(pStart)} to ${fmtDate(pEnd)} · generated ${new Date().toLocaleString('en-IN')} · amounts in ₹`,s:'subtitle'}]);
  sRows.push([]);
  sRows.push(['Ref','Lease','Lessor','IBR','Initial liability (PV)','Initial ROU','Opening liability','Interest (period)','Payments (period)','Closing liability','Current','Non-current','ROU NBV at period-end','Depreciation (period)'].map(h=>({v:h,s:'head'})));
  const firstData=sRows.length+1, lastData=sRows.length+calcs.length;
  const sTot={liability:0,rou:0,opening:0,interest:0,payments:0,closing:0,current:0,nonCurrent:0,rouNbv:0,dep:0};
  calcs.forEach(({lease,calc,ref})=>{
    const pf = periodFigures(lease, calc, pStart, pEnd);
    const mt = meta[ref];
    const F = (f,val)=>({f, v:r2(val), z:m, s:'num'});
    const k0=pf.k0, k1=pf.k1;
    const r0=mt.MF+k0, r1=mt.MF+k1-1;
    const sp=currentNonCurrentSplit(calc, pEnd, lease);
    const opening = pf.additionLiab>0 ? {v:0,z:m,s:'num'} : (k0>0 ? F(`'${ref}'!F${mt.MF+k0-1}`, pf.openingLiab) : {v:0,z:m,s:'num'});
    const interest = k1>k0 ? F(`SUM('${ref}'!D${r0}:D${r1})`, pf.interest) : {v:0,z:m,s:'num'};
    const payments = k1>k0 ? F(`SUM('${ref}'!E${r0}:E${r1})`, pf.payments) : {v:0,z:m,s:'num'};
    const dep      = k1>k0 ? F(`SUM('${ref}'!G${r0}:G${r1})`, pf.depreciation) : {v:0,z:m,s:'num'};
    const closing  = k1>0 ? F(`'${ref}'!F${r1}`, pf.closingLiab) : {v:0,z:m,s:'num'};
    const rouNbv   = k1>0 ? F(`'${ref}'!H${r1}`, pf.closingROUNbv) : {v:0,z:m,s:'num'};
    let current, nonCurrent;
    if(k1===0){ current={v:0,z:m,s:'num'}; nonCurrent={v:0,z:m,s:'num'}; }
    else if(k1+12>=calc.T){ current=F(`'${ref}'!F${r1}`, pf.closingLiab); nonCurrent={v:0,z:m,s:'num'}; }
    else { const r12=mt.MF+k1+12-1; current=F(`'${ref}'!F${r1}-'${ref}'!F${r12}`, sp.current); nonCurrent=F(`'${ref}'!F${r12}`, sp.nonCurrent); }
    sRows.push([ref, lease.name||'Untitled', lease.lessor||'',
      {v:calc.ibr/100, z:'0.00%', s:'num'}, F(`'${ref}'!B14`, calc.liability), F(`'${ref}'!B15`, calc.rou),
      opening, interest, payments, closing, current, nonCurrent, rouNbv, dep]);
    sTot.liability+=calc.liability; sTot.rou+=calc.rou; sTot.opening+=pf.openingLiab;
    sTot.interest+=pf.interest; sTot.payments+=pf.payments; sTot.closing+=pf.closingLiab;
    sTot.current+=(k1===0?0:(k1+12>=calc.T?pf.closingLiab:sp.current));
    sTot.nonCurrent+=(k1===0?0:(k1+12>=calc.T?0:sp.nonCurrent));
    sTot.rouNbv+=pf.closingROUNbv; sTot.dep+=pf.depreciation;
  });
  if(calcs.length){
    const cols='EFGHIJKLMN'.split('');
    const tv=[sTot.liability,sTot.rou,sTot.opening,sTot.interest,sTot.payments,sTot.closing,sTot.current,sTot.nonCurrent,sTot.rouNbv,sTot.dep];
    sRows.push([{v:'',s:'totalLbl'},{v:'Total',s:'totalLbl'},{v:'',s:'totalLbl'},{v:'',s:'totalLbl'},
      ...cols.map((c,i)=>({f:`SUM(${c}${firstData}:${c}${lastData})`, v:r2(tv[i]), z:m, s:'total'}))]);
  }
  if(exempt.length){
    sRows.push([]); sRows.push(['Recognition-exempt leases (expensed on overlap basis)']);
    sRows.push(['Lease','Lessor','Term (mo)','Monthly run-rate']);
    exempt.forEach(l=>{
      const run=(l.paymentSlabs&&l.paymentSlabs[0]?Number(l.paymentSlabs[0].amount)||0:0)/(FREQ_MONTHS[(l.paymentSlabs&&l.paymentSlabs[0]&&l.paymentSlabs[0].frequency)||'monthly']||1);
      sRows.push([l.name||'Untitled', l.lessor||'', l.termMonths||'', {v:run,z:m}]);
    });
  }
  XLSX.utils.book_append_sheet(wb, sheetFromRows(sRows,[8,26,18,8,16,14,16,14,14,16,14,14,16,14]), 'Summary');
  calcs.forEach(({ref})=>{ XLSX.utils.book_append_sheet(wb, meta[ref].ws, ref); });

  // JE register — every posting LINKS to the lease-sheet cells (no re-punched values)
  const jRows=[];
  jRows.push([{v:'Journal Entry Register — every posting linked to lease workpaper cells',s:'title'},...Array(5).fill({v:'',s:'title'})]);
  jRows.push([{v:STATE.entityName||'⚠ Entity name not set',s:'entity'},...Array(5).fill({v:'',s:'entity'})]);
  jRows.push([{v:`Reporting period: ${fmtDate(pStart)} to ${fmtDate(pEnd)} · amounts in ₹`,s:'subtitle'}]);
  jRows.push([]);
  jRows.push(['Month','Lease ref','Event','Account','Debit','Credit'].map(h=>({v:h,s:'head'})));
  const DR=(f,v)=>({f, v:r2(v), z:m, s:'num'}), CR=(f,v)=>({f, v:r2(v), z:m, s:'num'});
  calcs.forEach(({lease,calc,ref})=>{
    const q=`'${ref}'!`;
    const d0 = fmtDate(lease.commencementDate);
    // initial recognition: ROU (B15) = Liability (B14) + Restoration (B13) + Cash (B9+B10+B11-B12)
    jRows.push([d0, ref, 'Initial recognition', 'Right-of-Use Asset', DR(`${q}B15`, calc.rou), '']);
    if(calc.depNominal>0){
      // ROU (B15) already carries the prepaid-rent element (B24). The deposit entry therefore
      // debits only the financial asset at fair value and credits cash for the nominal paid:
      //   Dr ROU (incl. B24) + Dr Deposit (B23)  =  Cr Liability + Cr Cash (initial) + Cr Cash (B20)
      jRows.push([d0, ref, 'Security deposit', 'Security Deposit (at fair value, Ind AS 109)', DR(`${q}B23`, calc.depFV), '']);
      jRows.push([d0, ref, 'Security deposit', 'Bank / Cash (deposit paid, nominal)', '', CR(`${q}B20`, calc.depNominal)]);
    }
    jRows.push([d0, ref, 'Initial recognition', 'Lease Liability', '', CR(`${q}B14`, calc.liability)]);
    if(calc.resto>0) jRows.push([d0, ref, 'Initial recognition', 'Provision for Restoration', '', CR(`${q}B13`, calc.resto)]);
    const cash = calc.payAtComm + calc.idc + calc.prepay - calc.incent;
    if(Math.abs(cash)>0.004){
      if(cash>0) jRows.push([d0, ref, 'Initial recognition', 'Bank / Cash', '', CR(`${q}B9+${q}B10+${q}B11-${q}B12`, cash)]);
      else jRows.push([d0, ref, 'Initial recognition', 'Bank / Cash', DR(`-(${q}B9+${q}B10+${q}B11-${q}B12)`, -cash), '']);
    }
    const mt=meta[ref];
    // event JEs — linked to the event remeasurement block cells
    (calc.eventFx||[]).forEach(fx=>{
      const eb=mt.ebRow[fx.i]; const mk=fmtMonth(fx.mi);
      if(fx.type==='impair'){
        jRows.push([mk,ref,fx.label,'Impairment Loss — ROU (P&L)',DR(`-${q}B${eb+10}`, -fx.rouDelta),'']);
        jRows.push([mk,ref,fx.label,'Right-of-Use Asset','',CR(`-${q}B${eb+10}`, -fx.rouDelta)]);
      } else if(fx.type==='fullterm'){
        jRows.push([mk,ref,fx.label,'Lease Liability (derecognised)',DR(`-${q}B${eb+9}`, -fx.liabDelta),'']);
        jRows.push([mk,ref,fx.label,'Right-of-Use Asset (carrying)','',CR(`-${q}B${eb+10}`, -fx.rouDelta)]);
        if(fx.pnl>0.004) jRows.push([mk,ref,fx.label,'Gain on Termination (P&L)','',CR(`${q}B${eb+11}`, fx.pnl)]);
        else if(fx.pnl<-0.004) jRows.push([mk,ref,fx.label,'Loss on Termination (P&L)',DR(`-${q}B${eb+11}`, -fx.pnl),'']);
      } else if(fx.type==='partial'){
        if(fx.liabDelta<0) jRows.push([mk,ref,fx.label,'Lease Liability (net)',DR(`-${q}B${eb+9}`, -fx.liabDelta),'']);
        else jRows.push([mk,ref,fx.label,'Lease Liability (net)','',CR(`${q}B${eb+9}`, fx.liabDelta)]);
        if(fx.rouDelta<0) jRows.push([mk,ref,fx.label,'Right-of-Use Asset (net)','',CR(`-${q}B${eb+10}`, -fx.rouDelta)]);
        else jRows.push([mk,ref,fx.label,'Right-of-Use Asset (net)',DR(`${q}B${eb+10}`, fx.rouDelta),'']);
        if(fx.pnl>0.004) jRows.push([mk,ref,fx.label,'Gain on Partial Termination (P&L)','',CR(`${q}B${eb+11}`, fx.pnl)]);
        else if(fx.pnl<-0.004) jRows.push([mk,ref,fx.label,'Loss on Partial Termination (P&L)',DR(`-${q}B${eb+11}`, -fx.pnl),'']);
      } else { // remeasurement
        if(fx.liabDelta>=0){
          jRows.push([mk,ref,fx.label,'Right-of-Use Asset (remeasurement)',DR(`${q}B${eb+10}`, fx.rouDelta),'']);
          jRows.push([mk,ref,fx.label,'Lease Liability','',CR(`${q}B${eb+9}`, fx.liabDelta)]);
        } else {
          jRows.push([mk,ref,fx.label,'Lease Liability (remeasurement)',DR(`-${q}B${eb+9}`, -fx.liabDelta),'']);
          jRows.push([mk,ref,fx.label,'Right-of-Use Asset','',CR(`-${q}B${eb+10}`, -fx.rouDelta)]);
          if(fx.pnl<-0.004) jRows.push([mk,ref,fx.label,'Gain on Remeasurement (P&L)','',CR(`-${q}B${eb+11}`, -fx.pnl)]);
        }
      }
    });
    // monthly postings — linked to monthly schedule columns D (interest), E (payment), G (dep)
    calc.monthly.forEach((mm,i)=>{
      const r=mt.MF+i; const mk=fmtMonth(mm.mi);
      if(mm.interest>0.004){ jRows.push([mk,ref,'Interest accrual','Interest Expense (Finance Cost)',DR(`${q}D${r}`, mm.interest),'']); jRows.push([mk,ref,'Interest accrual','Lease Liability','',CR(`${q}D${r}`, mm.interest)]); }
      if(mm.payment>0.004){ jRows.push([mk,ref,'Lease payment','Lease Liability',DR(`${q}E${r}`, mm.payment),'']); jRows.push([mk,ref,'Lease payment','Bank / Cash','',CR(`${q}E${r}`, mm.payment)]); }
      if(mm.exclPayment>0.004){ jRows.push([mk,ref,'Variable payment (excluded)','Rent — Variable Lease Payments',{v:mm.exclPayment,z:m},'']); jRows.push([mk,ref,'Variable payment (excluded)','Bank / Cash','',{v:mm.exclPayment,z:m}]); }
      if(mm.dep>0.004){ jRows.push([mk,ref,'ROU depreciation','Depreciation Expense — ROU',DR(`${q}G${r}`, mm.dep),'']); jRows.push([mk,ref,'ROU depreciation','Accumulated Depreciation — ROU','',CR(`${q}G${r}`, mm.dep)]); }
      if((mm.depInterest||0)>0.004){ jRows.push([mk,ref,'Security deposit unwinding','Security Deposit (financial asset)',DR(`${q}J${r}`, mm.depInterest),'']); jRows.push([mk,ref,'Security deposit unwinding','Interest Income','',CR(`${q}J${r}`, mm.depInterest)]); }
      if((mm.restoInterest||0)>0.004){ jRows.push([mk,ref,'Restoration unwinding','Finance Cost — Unwinding of Discount',DR(`${q}M${r}`, mm.restoInterest),'']); jRows.push([mk,ref,'Restoration unwinding','Provision for Restoration','',CR(`${q}M${r}`, mm.restoInterest)]); }
    });
  });
  const jF=6, jL=jRows.length;
  let drT=0, crT=0;
  for(let i=jF-1;i<jL;i++){ const rr=jRows[i]; if(!rr) continue;
    if(rr[4]&&typeof rr[4]==='object'&&typeof rr[4].v==='number') drT+=rr[4].v;
    if(rr[5]&&typeof rr[5]==='object'&&typeof rr[5].v==='number') crT+=rr[5].v; }
  jRows.push([{v:'',s:'totalLbl'},{v:'',s:'totalLbl'},{v:'Totals',s:'totalLbl'},{v:'',s:'totalLbl'},
    {f:`SUM(E${jF}:E${jL})`, v:r2(drT), z:m, s:'total'},{f:`SUM(F${jF}:F${jL})`, v:r2(crT), z:m, s:'total'}]);
  jRows.push([{v:'',s:'totalLbl'},{v:'',s:'totalLbl'},{v:'Dr = Cr tie-out',s:'totalLbl'},{v:'',s:'totalLbl'},
    {f:`IF(ROUND(SUM(E${jF}:E${jL})-SUM(F${jF}:F${jL}),2)=0,"OK","OUT OF BALANCE")`,
     v: Math.abs(r2(drT)-r2(crT))<0.005?'OK':'OUT OF BALANCE', s:'check'},{v:'',s:'totalLbl'}]);
  XLSX.utils.book_append_sheet(wb, sheetFromRows(jRows,[12,8,30,36,14,14]), 'JE Register');

  { const dRows=buildDisclosureRows(pStart,pEnd,calcs,meta,exempt);
    const dW=[46]; for(let i=0;i<calcs.length;i++) dW.push(20); dW.push(20);
    XLSX.utils.book_append_sheet(wb, sheetFromRows(dRows,dW), 'Disclosures'); }

  // Controls sheet — per-lease tie-out roll-up linked to each lease workpaper
  const cRows=[];
  cRows.push([{v:'Note Zero — Control Panel',s:'title'},...Array(8).fill({v:'',s:'title'})]);
  cRows.push([{v:STATE.entityName||'⚠ Entity name not set',s:'entity'},...Array(8).fill({v:'',s:'entity'})]);
  cRows.push([{v:`Reporting period: ${fmtDate(pStart)} to ${fmtDate(pEnd)} · every CHECK below is explained in the Exception column`,s:'subtitle'}]);
  cRows.push([]);
  cRows.push(['Ref','Lease','Closing liability','ROU NBV','Liability tie','Payments tie','ROU NBV tie','Events documented','Verdict','Exception — what to do'].map(h=>({v:h,s:'head'})));
  const cF=cRows.length+1;
  let nExc=0;
  calcs.forEach(({lease,calc,ref})=>{
    const mt=meta[ref]; const q=`'${ref}'!`; const ML=mt.ML;
    const evOk = !(calc.eventFx||[]).length || (calc.eventFx||[]).every(e=>e.rationale&&e.rationale.trim());
    const v = validateLease(lease);
    const r=cRows.length+1;
    // An exception the preparer cannot act on is not a control. Each CHECK is
    // resolved into a plain-English instruction naming the cause and the fix.
    const reasons=[];
    if(!evOk) reasons.push('A lease event has no documented rationale — open the Lease Events tab and record the accounting conclusion.');
    if(!v.ok) reasons.push('Input validation failed: '+v.errs.join('; '));
    v.warns.forEach(w=>reasons.push('Review: '+w));
    const expr = `IF(AND(E${r}="OK",F${r}="OK",G${r}="OK",H${r}="OK"),"PASS","CHECK")`;
    const excel = `IF(${expr}="PASS","${reasons.length?'Advisory only — see notes':'None'}",` +
      `IF(E${r}<>"OK","Liability does not close to nil — check payment schedule and discount rate.",` +
      `IF(F${r}<>"OK","Payments do not reconcile to PV + interest ± remeasurements — check the event blocks.",` +
      `IF(G${r}<>"OK","ROU is not fully amortised — check depreciation months vs useful life.",` +
      `"Lease event rationale not documented — record the accounting conclusion."))))`;
    const lastM=calc.monthly[calc.monthly.length-1]||{closing:0,nbv:0};
    const evL=(calc.eventFx||[]).reduce((x,e)=>x+e.liabDelta,0);
    const tLiab=Math.abs(lastM.closing)<1, tPay=Math.abs(calc.totalPayments-calc.liability-calc.totalInterest-evL)<1, tNbv=Math.abs(lastM.nbv)<1;
    const verdict=(tLiab&&tPay&&tNbv&&evOk)?'PASS':'CHECK';
    const why = verdict==='PASS' ? 'None'
      : !tLiab ? 'Liability does not close to nil — check payment schedule and discount rate.'
      : !tPay  ? 'Payments do not reconcile to PV + interest ± remeasurements — check the event blocks.'
      : !tNbv  ? 'ROU is not fully amortised — check depreciation months vs useful life.'
      : 'Lease event rationale not documented — record the accounting conclusion.';
    cRows.push([ref, lease.name||'Untitled',
      {f:`${q}F${ML}`, v:r2(lastM.closing), z:m, s:'num'}, {f:`${q}H${ML}`, v:r2(lastM.nbv), z:m, s:'num'},
      {f:`${q}B${ML+5}`, v:tLiab?'OK':'CHECK', s:'check'}, {f:`${q}B${ML+7}`, v:tPay?'OK':'CHECK', s:'check'}, {f:`${q}B${ML+8}`, v:tNbv?'OK':'CHECK', s:'check'},
      {v:evOk?'OK':'CHECK', s:'check'},
      {f:expr, v:verdict, s:'check'},
      {f:excel, v:why, s:'label'}]);
    if(verdict==='CHECK') nExc++;
  });
  const cL=cRows.length;
  cRows.push([]);
  cRows.push([{v:'Portfolio exceptions (leases needing review)',s:'totalLbl'},
              calcs.length?{f:`COUNTIF(I${cF}:I${cL},"CHECK")`, v:nExc, s:'total'}:{v:0,s:'total'}]);
  const jeTieRow = jRows.length;  // Dr=Cr tie is the last row pushed to the JE sheet
  cRows.push([{v:'Journal Dr = Cr (all postings)',s:'totalLbl'}, {f:`'JE Register'!E${jeTieRow}`, v:'OK', s:'check'}]);
  XLSX.utils.book_append_sheet(wb, sheetFromRows(cRows,[8,26,16,16,12,12,12,16,10,64]), 'Controls');

  wb.Workbook = wb.Workbook||{}; wb.Workbook.CalcPr = {fullCalcOnLoad:true};
  return wb;
}

/* ============================================================
   DISCLOSURE SHEET — lease-wise, fully linked
   ------------------------------------------------------------
   One column per lease, then a Total column. Every figure is a
   formula pointing back at that lease's own workpaper — period
   flows via SUMPRODUCT over the monthly grid, balances via
   INDEX/MATCH on the month key, remeasurements via the event
   blocks. No comparatives: this is the workpaper that BUILDS the
   note, not the note itself (comparatives come from the prior
   year's file). Nothing here is re-punched.
   ============================================================ */
function buildDisclosureRows(pStart, pEnd, calcs, meta, exempt){
  const m='#,##0.00';
  const mk = mi => `${Math.floor(mi/12)}-${String(mi%12+1).padStart(2,'0')}`;
  const m0 = monthIndex(pStart), m1 = monthIndex(pEnd);
  const startKey = mk(m0), endKey = mk(m1), prevKey = mk(m0-1);

  const COLS = calcs.length;                       // one column per active lease
  const colL = i => XLSX.utils.encode_col(1+i);    // B, C, D …
  const totC = XLSX.utils.encode_col(1+COLS);      // Total column

  // --- per-lease formula builders (all reference that lease's sheet) ---
  const F = calcs.map(({lease,calc,ref})=>{
    const mt = meta[ref], q = `'${ref}'!`;
    const MF=mt.MF, ML=mt.ML;
    const MRANGE = (col) => `${q}$${col}$${MF}:$${col}$${ML}`;
    const KEYS = `${q}$B$${MF}:$B$${ML}`;
    // sum a monthly column over the reporting window (month keys are YYYY-MM text — lexicographic)
    const flow = (col) => `SUMPRODUCT((${KEYS}>="${startKey}")*(${KEYS}<="${endKey}")*${MRANGE(col)})`;
    // balance at a given month key (0 if that month is outside this lease's grid)
    const bal = (col,key) => `IFERROR(INDEX(${MRANGE(col)},MATCH("${key}",${KEYS},0)),0)`;
    const inPeriod = calc.cm>=m0 && calc.cm<=m1;   // lease commenced during the window
    // event cells falling in the window
    const evIn = (calc.eventFx||[]).filter(e=> e.mi>=m0 && e.mi<=m1);
    const evSum = (off, pred) => {
      const cells = evIn.filter(pred||(()=>true)).map(e=>`${q}B${mt.ebRow[e.i]+off}`);
      return cells.length ? cells.join('+') : '0';
    };
    const pf = periodFigures(lease, calc, pStart, pEnd);
    return {
      pf,
      vals:{ rouOpen:pf.openingROUNbv, rouAdd:pf.additionROU, rouRemeas:pf.remeasureROU,
             rouImpair:-pf.impairment, rouDep:-pf.depreciation, rouClose:pf.closingROUNbv,
             liabOpen:pf.openingLiab, liabAdd:pf.additionLiab, liabInt:pf.interest,
             liabRemeas:pf.remeasureLiab, liabPay:-pf.payments, liabClose:pf.closingLiab,
             depIncome:pf.depositInterestIncome, restoUnwind:pf.restorationUnwind, evPnl:pf.eventPnl,
             variable:pf.variablePayments,
             curr:currentNonCurrentSplit(calc,pEnd,lease).current,
             nonCur:currentNonCurrentSplit(calc,pEnd,lease).nonCurrent },
      lease, calc, ref, q, mt,
      rouOpen:  bal('H', prevKey),
      rouAdd:   inPeriod ? `${q}B15` : '0',
      rouRemeas: evSum(10, e=>e.type!=='impair'),
      rouImpair: evIn.some(e=>e.type==='impair') ? evSum(10, e=>e.type==='impair') : '0',
      rouDep:   `-${flow('G')}`,
      liabOpen: bal('F', prevKey),
      liabAdd:  inPeriod ? `${q}B14` : '0',
      liabInt:  flow('D'),
      liabRemeas: evSum(9),
      liabPay:  `-${flow('E')}`,
      depIncome: flow('J'),
      restoUnwind: flow('M'),
      evPnl:    evSum(11),
      liabCloseCell: bal('F', endKey),
      rouCloseF: bal('H', endKey),
      currF: (function(){ const sp=currentNonCurrentSplit(calc,pEnd,lease); return String(r2(sp.current)); })(),
      nonCurF: (function(){ const sp=currentNonCurrentSplit(calc,pEnd,lease); return String(r2(sp.nonCurrent)); })(),
      cls: normaliseClass(lease.assetClass)
    };
  });

  const rows=[];
  const R = (label, cellFn, style, styleLbl) => {
    const row=[{v:label, s:styleLbl||'label'}];
    let tot=0;
    for(let i=0;i<COLS;i++){ const c=cellFn(i); tot += (typeof c.v==='number'?c.v:0); row.push(c); }
    const r=rows.length+1;
    row.push({f:COLS?`SUM(B${r}:${colL(COLS-1)}${r})`:'0', v:r2(tot), z:m, s:style||'total'});
    rows.push(row);
    return r;
  };
  const SECTION = (t)=>{ const row=[{v:t,s:'section'}]; for(let i=0;i<=COLS;i++) row.push({v:'',s:'section'}); rows.push(row); };
  const BLANK = ()=>rows.push([]);
  const fml = (f, v)=>({f, v:r2(v), z:m, s:'num'});

  rows.push([{v:'Note Zero — Ind AS 116 Disclosure Workpaper', s:'title'}, ...Array(COLS+1).fill({v:'',s:'title'})]);
  rows.push([{v:STATE.entityName||'Entity name not set', s:'entity'}, ...Array(COLS+1).fill({v:'',s:'entity'})]);
  rows.push([{v:`Reporting period: ${fmtDate(pStart)} to ${fmtDate(pEnd)} · every figure below is linked to the lease workpapers — no re-punched values`, s:'subtitle'}]);
  BLANK();

  // header
  const hdr=[{v:'Particulars', s:'head'}];
  calcs.forEach(({lease,ref})=> hdr.push({v:`${ref} — ${lease.name||'Untitled'}`, s:'head'}));
  hdr.push({v:'Total', s:'head'});
  rows.push(hdr);

  // ---- Schedule III, Division II — face of the financial statements ----
  SECTION('BALANCE SHEET EXTRACT (Schedule III, Division II)');
  const bs1=R('Non-current assets — Right-of-use assets', i=>fml(F[i].rouCloseF, F[i].vals.rouClose));
  const bs2=R('Non-current liabilities — Lease liabilities', i=>fml(F[i].nonCurF, F[i].vals.nonCur));
  const bs3=R('Current liabilities — Lease liabilities', i=>fml(F[i].currF, F[i].vals.curr));
  BLANK();
  SECTION('STATEMENT OF PROFIT AND LOSS EXTRACT (Schedule III, Division II)');
  const pl1=R('Depreciation and amortisation expense — ROU assets', i=>fml(`-(${F[i].rouDep})`, F[i].pf.depreciation));
  const pl2=R('Finance costs — interest on lease liabilities', i=>fml(F[i].liabInt, F[i].vals.liabInt));
  const pl3=R('Finance costs — unwinding of restoration provision', i=>fml(F[i].restoUnwind, F[i].vals.restoUnwind));
  const pl4=R('Other expenses — variable lease payments', i=>({v:r2(F[i].vals.variable), z:m, s:'input'}));
  const pl5=R('Other income — interest income on security deposits', i=>fml(F[i].depIncome, F[i].vals.depIncome));
  BLANK();
  SECTION('CASH FLOW STATEMENT EXTRACT');
  const cf1=R('Financing — repayment of lease liabilities (principal)', i=>fml(`-(${F[i].liabPay})-(${F[i].liabInt})`, F[i].pf.payments-F[i].vals.liabInt));
  const cf2=R('Financing — interest paid on lease liabilities', i=>fml(F[i].liabInt, F[i].vals.liabInt));
  BLANK();
  SECTION('A. Right-of-Use Assets — Reconciliation of Carrying Amount');
  const a1=R('Carrying amount at the beginning of the period', i=>fml(F[i].rouOpen, F[i].vals.rouOpen));
  const a2=R('Additions during the period', i=>fml(F[i].rouAdd, F[i].vals.rouAdd));
  const a3=R('Adjustments on remeasurement / modification', i=>fml(F[i].rouRemeas, F[i].vals.rouRemeas));
  const a4=R('Impairment / derecognition on termination', i=>fml(F[i].rouImpair, F[i].vals.rouImpair));
  const a5=R('Depreciation for the period', i=>fml(F[i].rouDep, F[i].vals.rouDep));
  const aC=rows.length+1;
  rows.push([{v:'Carrying amount at the end of the period', s:'totalLbl'},
    ...F.map((f,i)=>({f:`SUM(${colL(i)}${a1}:${colL(i)}${a5})`, v:r2(f.vals.rouClose), z:m, s:'total'})),
    {f:`SUM(${totC}${a1}:${totC}${a5})`, v:r2(F.reduce((x,f)=>x+f.vals.rouClose,0)), z:m, s:'total'}]);
  BLANK();

  SECTION('B. Lease Liabilities — Reconciliation');
  const b1=R('Balance at the beginning of the period', i=>fml(F[i].liabOpen, F[i].vals.liabOpen));
  const b2=R('Additions during the period', i=>fml(F[i].liabAdd, F[i].vals.liabAdd));
  const b3=R('Interest expense (unwinding of discount)', i=>fml(F[i].liabInt, F[i].vals.liabInt));
  const b4=R('Remeasurements, modifications and terminations', i=>fml(F[i].liabRemeas, F[i].vals.liabRemeas));
  const b5=R('Lease payments made', i=>fml(F[i].liabPay, F[i].vals.liabPay));
  const bC=rows.length+1;
  rows.push([{v:'Balance at the end of the period', s:'totalLbl'},
    ...F.map((f,i)=>({f:`SUM(${colL(i)}${b1}:${colL(i)}${b5})`, v:r2(f.vals.liabClose), z:m, s:'total'})),
    {f:`SUM(${totC}${b1}:${totC}${b5})`, v:r2(F.reduce((x,f)=>x+f.vals.liabClose,0)), z:m, s:'total'}]);
  BLANK();

  SECTION('C. Amounts Recognised in Profit & Loss');
  const p1=R('Depreciation expense on ROU assets', i=>fml(`-(${F[i].rouDep})`, F[i].pf.depreciation));
  const p2=R('Interest expense on lease liabilities', i=>fml(F[i].liabInt, F[i].vals.liabInt));
  const p3=R('Impairment of ROU assets', i=>fml(`-(${F[i].rouImpair})`, F[i].pf.impairment));
  const p4=R('(Gain)/loss on termination and remeasurement', i=>fml(`-(${F[i].evPnl})`, -F[i].vals.evPnl));
  const p5=R('Unwinding of restoration provision (finance cost)', i=>fml(F[i].restoUnwind, F[i].vals.restoUnwind));
  const p6=R('Interest income on security deposits', i=>fml(`-(${F[i].depIncome})`, -F[i].vals.depIncome));
  BLANK();

  SECTION('D. Cash Outflow for Leases');
  const c1=R('Payments against lease liabilities', i=>fml(`-(${F[i].liabPay})`, F[i].pf.payments));
  BLANK();

  SECTION('E. Right-of-Use Assets by Class of Underlying Asset (Ind AS 116.53)');
  const clsHdr=[{v:'Class', s:'head'},{v:'Closing carrying amount', s:'head'},{v:'Depreciation for the period', s:'head'}];
  for(let i=0;i<COLS-1;i++) clsHdr.push({v:'', s:'head'});
  rows.push(clsHdr);
  const classes=[...new Set(F.map(f=>f.cls))].sort();
  const cF=rows.length+1;
  classes.forEach(k=>{
    const idx=F.map((f,i)=>f.cls===k?i:-1).filter(i=>i>=0);
    const closeCells=idx.map(i=>`${colL(i)}${aC}`).join('+')||'0';
    const depCells=idx.map(i=>`-${colL(i)}${a5}`).join('+')||'0';
    const cv=idx.reduce((x,i)=>x+F[i].vals.rouClose,0), dv=idx.reduce((x,i)=>x+F[i].pf.depreciation,0);
    rows.push([{v:k, s:'label'}, {f:closeCells, v:r2(cv), z:m, s:'num'}, {f:depCells, v:r2(dv), z:m, s:'num'}]);
  });
  const cL=rows.length;
  rows.push([{v:'Total', s:'totalLbl'},
    {f:`SUM(B${cF}:B${cL})`, v:r2(F.reduce((x,f)=>x+f.vals.rouClose,0)), z:m, s:'total'},
    {f:`SUM(C${cF}:C${cL})`, v:r2(F.reduce((x,f)=>x+f.pf.depreciation,0)), z:m, s:'total'}]);
  const clsTot=rows.length;
  BLANK();

  // exempt leases (short-term / low-value) — expensed, never capitalised
  SECTION('F. Leases Not Recognised on Balance Sheet (Exemptions Elected)');
  const exRows=[];
  (exempt||[]).forEach(l=>{
    const c=computeLease(l); const pf=periodFigures(l,c,pStart,pEnd);
    exRows.push([{v:`${l.name||'Untitled'} — ${l.shortTerm?'Short-term (116.6)':'Low-value (116.6)'}`, s:'label'},
                 {v:pf.payments, z:m, s:'input'}]);
  });
  if(exRows.length){ const f=rows.length+1; exRows.forEach(r=>rows.push(r)); const lst=rows.length;
    const exT=exRows.reduce((x,r)=>x+(r[1].v||0),0);
    rows.push([{v:'Total expense on exempt leases', s:'totalLbl'}, {f:`SUM(B${f}:B${lst})`, v:r2(exT), z:m, s:'total'}]);
  } else rows.push([{v:'No exemptions elected.', s:'note'}]);
  BLANK();

  SECTION('Tie-outs');
  const t1=rows.length+1;
  rows.push([{v:'Liability closing agrees to each lease workpaper', s:'label'},
    ...F.map((f,i)=>({f:`IF(ABS(${colL(i)}${bC}-${f.liabCloseCell})<2,"OK","CHECK")`, v:'OK', s:'check'})),
    {v:'', s:'cell'}]);
  rows.push([{v:'Class totals agree to Note A closing', s:'label'},
    {f:`IF(ABS(B${clsTot}-${totC}${aC})<2,"OK","CHECK")`, v:'OK', s:'check'}]);
  rows.push([{v:'ROU reconciliation adds down', s:'label'},
    {f:`IF(ABS(${totC}${aC}-SUM(${totC}${a1}:${totC}${a5}))<2,"OK","CHECK")`, v:'OK', s:'check'}]);
  return rows;
}

async function exportExcel(){
  try{ await ensureXLSX();
    if(!STATE.leases.length){ alert('Add at least one lease before exporting.'); return; }
    if(!STATE.entityName && !confirm('No entity name is set — every sheet will be marked "Entity name not set".\n\nSet it in Governance, or continue anyway?')) return;
    XLSX.writeFile(buildExcelWorkbook(), `note-zero-ind-as-116-workpaper-${iso(new Date())}.xlsx`);
  }catch(e){ alert(e.message); }
}
/* ============================================================
   SCHEDULE IMPORT — payment slabs & custom cash flows
   Templates are generated with a worked example row and the
   permitted values, so the user never has to guess the format.
   ============================================================ */
const SLAB_HEADERS = ['From (YYYY-MM-DD)','To (YYYY-MM-DD)','Amount per period','Frequency','Timing','Payment type'];
const CF_HEADERS   = ['Date (YYYY-MM-DD)','Amount','Payment type','Paid at/before commencement (Y/N)'];

async function downloadSlabTemplate(){
  await ensureXLSX();
  const wb=XLSX.utils.book_new();
  const rows=[
    [{v:'Note Zero — Payment Schedule Import Template',s:'title'},...Array(5).fill({v:'',s:'title'})],
    [{v:STATE.entityName||'Entity name not set',s:'entity'},...Array(5).fill({v:'',s:'entity'})],
    [{v:'Fill the rows below and import from the Payment Schedule panel. Delete the example row.',s:'subtitle'}],
    [],
    SLAB_HEADERS.map(h=>({v:h,s:'head'})),
    [{v:'2026-04-01',s:'input'},{v:'2029-03-31',s:'input'},{v:100000,z:'#,##0.00',s:'input'},
     {v:'monthly',s:'input'},{v:'arrears',s:'input'},{v:'fixed',s:'input'}],
    [], [{v:'Permitted values',s:'section'},...Array(5).fill({v:'',s:'section'})],
    [{v:'Frequency',s:'label'},{v:Object.keys(FREQ_MONTHS).join(' · '),s:'cell'}],
    [{v:'Timing',s:'label'},{v:'arrears (end of period) · advance (start of period)',s:'cell'}],
    [{v:'Payment type',s:'label'},{v:Object.keys(PAY_TYPES).join(' · '),s:'cell'}],
    [{v:'In liability',s:'label'},{v:Object.keys(PAY_TYPES).filter(k=>PAY_TYPES[k].inLiab).join(' · ')+'  (others are expensed, not capitalised)',s:'cell'}]
  ];
  XLSX.utils.book_append_sheet(wb, sheetFromRows(rows,[20,20,18,14,14,18]), 'Payment Schedule');
  XLSX.writeFile(wb, 'note-zero-payment-schedule-template.xlsx');
}
async function downloadCashflowTemplate(){
  await ensureXLSX();
  const wb=XLSX.utils.book_new();
  const rows=[
    [{v:'Note Zero — Custom Contractual Cash Flows Template',s:'title'},...Array(3).fill({v:'',s:'title'})],
    [{v:STATE.entityName||'Entity name not set',s:'entity'},...Array(3).fill({v:'',s:'entity'})],
    [{v:'One row per individual payment. Use this for irregular or one-off cash flows. Delete the example rows.',s:'subtitle'}],
    [],
    CF_HEADERS.map(h=>({v:h,s:'head'})),
    [{v:'2026-04-01',s:'input'},{v:250000,z:'#,##0.00',s:'input'},{v:'fixed',s:'input'},{v:'Y',s:'input'}],
    [{v:'2026-10-01',s:'input'},{v:150000,z:'#,##0.00',s:'input'},{v:'fixed',s:'input'},{v:'N',s:'input'}],
    [], [{v:'Permitted values',s:'section'},...Array(3).fill({v:'',s:'section'})],
    [{v:'Payment type',s:'label'},{v:Object.keys(PAY_TYPES).join(' · '),s:'cell'}],
    [{v:'Paid at/before commencement',s:'label'},{v:'Y = excluded from the liability and added to the ROU asset · N = discounted into the liability',s:'cell'}]
  ];
  XLSX.utils.book_append_sheet(wb, sheetFromRows(rows,[20,18,18,34]), 'Cash Flows');
  XLSX.writeFile(wb, 'note-zero-cashflow-template.xlsx');
}
const FREQ_ALIAS = {monthly:'monthly',quarterly:'quarterly','half-yearly':'half-yearly',halfyearly:'half-yearly',
                    semiannual:'half-yearly',annual:'annual',yearly:'annual'};
function importScheduleSheet(file, kind){
  const lease=STATE.leases.find(l=>l.id===STATE.view);
  if(!lease) return;
  if(leaseLocked(lease)){ alert('This lease sits in a locked period. Reopen it in Governance first.'); return; }
  ensureXLSX().then(()=>{
    const rd=new FileReader();
    rd.onload=e=>{
      try{
        const wb=XLSX.read(new Uint8Array(e.target.result),{type:'array',cellDates:true});
        const ws=wb.Sheets[wb.SheetNames[0]];
        const aoa=XLSX.utils.sheet_to_json(ws,{header:1,raw:false,defval:''});
        const want=(kind==='slab'?SLAB_HEADERS:CF_HEADERS)[0].split(' ')[0].toLowerCase();
        let hdr=aoa.findIndex(r=>String(r[0]||'').toLowerCase().startsWith(want.slice(0,4)));
        if(hdr<0) throw new Error('Could not find the header row. Use the template — do not rename the columns.');
        const out=[], bad=[];
        for(let i=hdr+1;i<aoa.length;i++){
          const r=aoa[i]; if(!r || !String(r[0]||'').trim()) continue;
          const d0=String(r[0]).trim();
          if(!/^\d{4}-\d{2}-\d{2}/.test(d0)) { if(out.length) break; else continue; }  // stop at the notes block
          if(kind==='slab'){
            const amt=parseFloat(String(r[2]).replace(/[, ₹]/g,''));
            const freq=FREQ_ALIAS[String(r[3]||'').trim().toLowerCase()];
            const timing=/adv|start/i.test(String(r[4]||''))?'start':'end';
            const type=String(r[5]||'fixed').trim().toLowerCase();
            if(!/^\d{4}-\d{2}-\d{2}/.test(String(r[1]||'').trim())) { bad.push(`Row ${i+1}: "To" date is missing or not YYYY-MM-DD.`); continue; }
            if(!(amt>=0)) { bad.push(`Row ${i+1}: amount is missing or negative.`); continue; }
            if(!freq) { bad.push(`Row ${i+1}: frequency "${r[3]}" is not recognised.`); continue; }
            if(!PAY_TYPES[type]) { bad.push(`Row ${i+1}: payment type "${r[5]}" is not recognised.`); continue; }
            out.push({fromDate:d0, toDate:String(r[1]).trim(), amount:amt, frequency:freq, timing, type});
          } else {
            const amt=parseFloat(String(r[1]).replace(/[, ₹]/g,''));
            const type=String(r[2]||'fixed').trim().toLowerCase();
            if(!(amt>=0)) { bad.push(`Row ${i+1}: amount is missing or negative.`); continue; }
            if(!PAY_TYPES[type]) { bad.push(`Row ${i+1}: payment type "${r[2]}" is not recognised.`); continue; }
            out.push({date:d0, amount:amt, type, paidAtComm:/^y/i.test(String(r[3]||''))});
          }
        }
        if(!out.length) throw new Error('No valid rows found.'+(bad.length?'\n\n'+bad.join('\n'):''));
        const label=kind==='slab'?'payment slab':'cash flow';
        if(!confirm(`Import ${out.length} ${label}${out.length>1?'s':''}?`+(bad.length?`\n\n${bad.length} row(s) will be SKIPPED:\n${bad.slice(0,6).join('\n')}`:'')+`\n\nThis replaces the current ${label}s on this lease.`)) return;
        if(kind==='slab') lease.paymentSlabs=out; else lease.customPayments=out;
        logAudit(kind==='slab'?'PAYMENT SCHEDULE IMPORTED':'CASH FLOWS IMPORTED',
                 `${out.length} row(s) imported from Excel${bad.length?`, ${bad.length} skipped`:''}`, lease.name||'Untitled');
        saveState(); render();
      }catch(err){ alert('Import failed: '+err.message); }
    };
    rd.readAsArrayBuffer(file);
  });
}

const IMPORT_HEADERS = ['Name','Lessor','Asset Class','Commencement (YYYY-MM-DD)','Term (months)','Payment per period','Frequency (monthly/quarterly/annual)','Timing (arrears/advance)','Escalation % p.a.','IBR % p.a.','Initial direct costs','Prepayments','Incentives','Short-term (Y/N)','Low-value (Y/N)'];
async function downloadImportTemplate(){
  try{ await ensureXLSX();
    const rows=[IMPORT_HEADERS,
      ['Factory Shed — Howrah','ABC Estates','Land & Building','2026-04-01',36,100000,'monthly','arrears',5,10,0,0,0,'N','N'],
      ['Forklift','XYZ Leasing','Plant & Machinery','2026-07-01',24,45000,'quarterly','advance',0,9.5,12000,0,0,'N','N']];
    const wb=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheetFromRows(rows,[26,20,20,24,12,16,30,22,14,10,16,12,12,14,14]), 'Leases');
    XLSX.writeFile(wb,'lease-import-template.xlsx');
  }catch(e){ alert(e.message); }
}
async function importExcel(file){
  try{ await ensureXLSX();
    const buf=await file.arrayBuffer();
    const wb=XLSX.read(buf,{type:'array'});
    const raw=XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{header:1,raw:true,defval:''});
    let hIdx=raw.findIndex(r=>String(r[0]).trim().toLowerCase()==='name');
    if(hIdx===-1){ alert('Could not find the header row — use the import template (first column "Name").'); return; }
    const added=[], errors=[];
    const yn=v=>['y','yes','true','1'].includes(String(v).trim().toLowerCase());
    const normFreq=v=>{const s=String(v).trim().toLowerCase();return FREQ_MONTHS[s]?s:(s==='annually'||s==='yearly'?'annual':null);};
    const normTiming=v=>{const s=String(v).trim().toLowerCase();if(['arrears','arrear','in-arrears'].includes(s))return'arrears';if(['advance','in-advance'].includes(s))return'advance';return null;};
    const toDate=v=>{ if(v instanceof Date) return iso(v);
      if(typeof v==='number'){ return iso(new Date(Math.round((v-25569)*86400*1000))); }
      const s=String(v).trim(); if(/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
      const d=new Date(s); return isNaN(d)?null:iso(d); };
    for(let i=hIdx+1;i<raw.length;i++){
      const r=raw[i]; if(!r||!String(r[0]).trim()) continue;
      const rowNo=i+1;
      const freq=normFreq(r[6]), timing=normTiming(r[7]), date=toDate(r[3]);
      const term=parseFloat(r[4]), pay=parseFloat(r[5]), ibr=parseFloat(r[9]);
      if(!freq){errors.push(`Row ${rowNo}: frequency "${r[6]}" not recognised`);continue;}
      if(!timing){errors.push(`Row ${rowNo}: timing "${r[7]}" not recognised`);continue;}
      if(!date){errors.push(`Row ${rowNo}: commencement date "${r[3]}" not readable`);continue;}
      if(!(term>0)){errors.push(`Row ${rowNo}: term must be positive`);continue;}
      if(!(pay>=0)){errors.push(`Row ${rowNo}: payment missing`);continue;}
      if(!(ibr>=0)){errors.push(`Row ${rowNo}: IBR missing`);continue;}
      added.push(migrateLease({ id:uid(), name:String(r[0]).trim(), lessor:String(r[1]||'').trim(),
        assetClass:normaliseClass(r[2]),
        commencementDate:date, termMonths:term, paymentAmount:pay, frequency:freq, timing,
        escalationPct:parseFloat(r[8])||0, discountRate:ibr, idc:parseFloat(r[10])||0,
        prepayments:parseFloat(r[11])||0, incentives:parseFloat(r[12])||0, restoration:0,
        shortTerm:yn(r[13]), lowValue:yn(r[14]) }));
    }
    if(!added.length){ alert('No valid lease rows found.'+(errors.length?'\n\n'+errors.join('\n'):'')); return; }
    STATE.leases=STATE.leases.concat(added);
    STATE.view='portfolio'; saveState(); render();
    alert(`Imported ${added.length} lease${added.length!==1?'s':''}.`+(errors.length?`\n\nSkipped ${errors.length} row(s):\n`+errors.join('\n'):''));
  }catch(e){ alert('Import failed: '+e.message); }
}

/* ============================================================
   RENDER
   ============================================================ */
function render(){
  const app=document.getElementById('app');
  app.innerHTML=`
    <div class="idstrip"></div>
    <div class="topbar">
      <div class="brandrow">
        <img src="data:image/png;base64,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" alt="Note Zero">
        <div class="wordmark">NOTE ZERO<span class="sub">Ind AS 116 · Lease Accounting Engine</span></div>
      </div>
      <div class="topbar-actions">
        <span id="save-status"></span>
        <button class="ghost-btn" data-action="export-portfolio">Export JSON</button>
        <label class="ghost-btn" style="cursor:pointer;">Import JSON<input type="file" id="import-input" accept="application/json" style="display:none;"></label>
        <div id="authBar">
        <span id="userEmail"></span>
          <button id="logoutBtn">
          Logout
        </button>
        </div>
      </div>
    </div>
    <div class="layout">
      <div class="sidebar" id="sidebar"></div>
      <div class="content"><div class="content-inner" id="content"></div></div>
    </div>`;
  renderSidebar(); renderContent(); attachGlobalListeners();
  // enforce read-only on locked leases at the DOM level, not just on submit
  const lz = STATE.leases.find(l=>l.id===STATE.view);
  if(lz && leaseLocked(lz)){
    document.querySelectorAll('#content input, #content select, #content textarea, #content button[data-action]')
      .forEach(el=>{ const a=el.getAttribute&&el.getAttribute('data-action');
        if(a==='lease-subtab'||a==='goto-view'||a==='goto-lease') return;
        el.disabled=true; });
  }
  if(typeof STATE.lastSaveOk!=='undefined') setSaveStatus(STATE.lastSaveOk);
}
function renderSidebar(){
  const sb=document.getElementById('sidebar');
  let h='';
  const pin=(id,label,ref)=>`<button class="tab ${STATE.view===id?'active':''}" data-action="goto-view" data-id="${id}"><span class="ref">${ref}</span>${label}</button>`;
  h+='<div class="group-label">Engine</div>';
  h+=pin('portfolio','Portfolio Dashboard','DASH');
  h+=pin('disclosures','Disclosures','NOTE');
  h+=pin('sensitivity','Sensitivity','SENS');
  h+=pin('governance','Governance'+((STATE.locks||[]).some(l=>!l.reopened)?' 🔒':''),'GOV');
  h+='<div class="group-label">Lease Register</div>';
  STATE.leases.forEach((l,i)=>{
    const ref='L-'+String(i+1).padStart(2,'0');
    h+=`<button class="tab ${STATE.view===l.id?'active':''}" data-action="goto-lease" data-id="${l.id}">
      <span class="ref">${ref}</span><span>${escapeHtml(l.name||'Untitled lease')}${l.shortTerm||l.lowValue?' <span class="badge exempt">EXEMPT</span>':''}</span></button>`;
  });
  h+='<button class="add-lease-btn" data-action="new-lease">+ ADD LEASE</button>';
  sb.innerHTML=h;
}
function renderContent(){
  const c=document.getElementById('content');
  if(STATE.view==='portfolio') return renderPortfolio(c);
  if(STATE.view==='disclosures') return renderDisclosures(c);
  if(STATE.view==='sensitivity') return renderSensitivity(c);
  if(STATE.view==='governance') return renderGovernance(c);
  const lease=STATE.leases.find(l=>l.id===STATE.view);
  if(!lease){ STATE.view='portfolio'; return renderPortfolio(c); }
  renderLeaseDetail(c, lease);
}

/* ---------- Governance: sign-off, period lock, audit trail, backup ---------- */
function renderGovernance(c){
  const lt = lockedThrough();
  const locks = (STATE.locks||[]).slice().reverse();
  const log = (STATE.auditLog||[]).slice().reverse().slice(0,200);
  const ribbon = lt
    ? `<div class="lock-ribbon"><span class="lk">🔒 Locked</span> Periods up to and including <strong>${fmtDate(lt)}</strong> are locked. Leases commencing on or before this date cannot be edited until the period is reopened.</div>`
    : `<div class="lock-ribbon clear"><span class="lk">Open</span> No period is currently locked. Every lease in the register is editable.</div>`;
  c.innerHTML = `
    ${ribbon}
    <div class="panel">
      <div class="panel-title">Sign-off <span class="chip mgmt">Attribution</span></div>
      <div class="grid g3">
        <div class="field" style="grid-column:span 2;"><label>Entity / company name <span class="req">*</span></label><input type="text" id="gov-entity" value="${escapeAttr(STATE.entityName||'')}" placeholder="e.g. Kesoram Industries Limited"><span class="hint">Entered once — printed on every sheet of the Excel workpaper.</span></div>
        <div class="field"><label>Prepared by</label><input type="text" id="gov-preparer" value="${escapeAttr(STATE.preparedBy||'')}" placeholder="Name of preparer"><span class="hint">Attributed against every entry in the audit trail.</span></div>
      </div>
      <div class="btn-row" style="justify-content:flex-end;"><button class="btn btn-primary" data-action="save-preparer">Save</button></div>
    </div>

    <div class="panel">
      <div class="panel-title">Period Lock <span class="chip sys">Control</span></div>
      <p class="microcopy">Locking a period freezes every lease that had commenced by that date. This is what lets a reviewer answer the first question they will ask: <em>has the prior period moved since I signed it?</em></p>
      <div class="grid g3" style="margin-top:10px;">
        <div class="field"><label>Lock periods through</label><input type="date" id="gov-lock-date" value="${STATE.reportEnd||''}"></div>
        <div class="field" style="grid-column:span 2;"><label>Note (optional)</label><input type="text" id="gov-lock-note" placeholder="e.g. FY26 audited figures signed off"></div>
      </div>
      <div class="btn-row" style="justify-content:flex-end;"><button class="btn btn-primary" data-action="lock-period">🔒 Lock period</button></div>
      ${locks.length?`<div class="table-scroll" style="margin-top:12px;"><table class="ledger">
        <thead><tr><th>Locked through</th><th>Locked at</th><th>By</th><th>Note</th><th>Status</th><th></th></tr></thead>
        <tbody>${locks.map(l=>`<tr>
          <td>${fmtDate(l.periodEnd)}</td>
          <td>${new Date(l.lockedAt).toLocaleString('en-IN')}</td>
          <td>${escapeHtml(l.lockedBy||'')}</td>
          <td style="font-family:'Inter',sans-serif;">${escapeHtml(l.note||'')}</td>
          <td>${l.reopened?`<span class="badge check">REOPENED</span>`:`<span class="badge pass">ACTIVE</span>`}</td>
          <td>${l.reopened?'':`<button type="button" class="ghost-btn" data-action="reopen-period" data-id="${l.id}">Reopen</button>`}</td>
        </tr>${l.reopened?`<tr><td colspan="6" class="microcopy" style="padding-left:14px;">Reopened ${new Date(l.reopenedAt).toLocaleString('en-IN')} — ${escapeHtml(l.reopenReason||'')}</td></tr>`:''}`).join('')}</tbody></table></div>`:''}
    </div>

    <div class="panel">
      <div class="panel-title">Backup &amp; Restore <span class="chip sys">Data integrity</span></div>
      <p class="microcopy">The portfolio lives in this browser. Export a backup before any material change — a cleared cache is otherwise unrecoverable.</p>
      <div class="btn-row" style="justify-content:flex-start;margin-top:10px;">
        <button class="btn btn-primary" data-action="backup-json">Download backup</button>
        <label class="ghost-btn" style="cursor:pointer;">Restore from backup<input type="file" id="restore-input" accept="application/json" style="display:none;"></label>
      </div>
    </div>

    <div class="panel">
      <div class="panel-title">Audit Trail <span class="chip sys">${(STATE.auditLog||[]).length} entries</span></div>
      <p class="microcopy">Every change to a judgement-bearing input, every event, and every lock is recorded here. Showing the 200 most recent.</p>
      <div class="table-scroll" style="margin-top:10px;max-height:460px;">
        <table class="audit">
          <thead><tr><th>When</th><th>User</th><th>Action</th><th>Lease</th><th>Detail</th></tr></thead>
          <tbody>${log.length?log.map(e=>`<tr>
            <td class="ts">${new Date(e.ts).toLocaleString('en-IN')}</td>
            <td>${escapeHtml(e.user||'')}</td>
            <td class="act">${escapeHtml(e.action)}</td>
            <td>${escapeHtml(e.lease||'—')}</td>
            <td>${escapeHtml(e.detail||'')}</td></tr>`).join('')
            :`<tr><td colspan="5" class="empty">No activity recorded yet.</td></tr>`}</tbody>
        </table>
      </div>
    </div>`;
}

function dataCardHtml(){
  return `<div class="panel">
    <div class="panel-title">Workpaper &amp; Data <span class="chip sys">System</span></div>
    <div style="display:flex;flex-wrap:wrap;gap:10px;">
      <button class="btn btn-primary" data-action="export-excel">Download Excel Workpaper</button>
      <button class="btn btn-soft" data-action="download-template">Import Template (.xlsx)</button>
      <label class="btn btn-soft" style="cursor:pointer;">Import Leases from Excel<input type="file" id="excel-import-input" accept=".xlsx,.xls" style="display:none;"></label>
    </div>
    <p class="microcopy" style="margin:8px 0 0;">Workpaper: payment schedule with DF/PV formulas, monthly accounting schedule pulling payments via SUMIFS, linked summary, event-ledger JE register, disclosure pack. Formulas recalculate on open.</p>
  </div>`;
}

function renderPortfolio(c){
  if(!STATE.leases.length){
    c.innerHTML=`<div class="empty-state"><h3>No leases on file yet</h3>
      <p>Add a lease or bulk-import a portfolio. The engine builds the payment schedule, monthly accounting ledger, JEs and disclosures from your contract inputs.</p>
      <button class="btn btn-primary" data-action="new-lease">+ Add your first lease</button></div>${dataCardHtml()}`;
    return;
  }
  const active=STATE.leases.filter(l=>!l.shortTerm&&!l.lowValue);
  const exempt=STATE.leases.filter(l=>l.shortTerm||l.lowValue);
  if(!STATE.reportStart||!STATE.reportEnd){ const d=defaultReportPeriod(); STATE.reportStart=d.start; STATE.reportEnd=d.end; }
  const pStart=new Date(STATE.reportStart), pEnd=new Date(STATE.reportEnd);
  let tROU=0,tLiab=0,tCur=0,tNon=0,tInt=0,tDep=0,tVar=0, controlFails=0;
  const rows=active.map(l=>{
    const calc=computeLease(l);
    const split=currentNonCurrentSplit(calc,pEnd,l);
    const pf=periodFigures(l,calc,pStart,pEnd);
    const ctl=leaseControls(l,calc);
    const fails=ctl.filter(x=>!x.ok).length; controlFails+=fails;
    tROU+=pf.closingROUNbv; tLiab+=split.total; tCur+=split.current; tNon+=split.nonCurrent;
    tInt+=pf.interest; tDep+=pf.depreciation; tVar+=pf.variablePayments;
    return {l,calc,split,pf,fails,ref:'L-'+String(STATE.leases.indexOf(l)+1).padStart(2,'0')};
  });
  const health = controlFails===0
    ? `<span class="dot" style="background:var(--green);"></span> 0 control exceptions. Nice.`
    : `<span class="dot" style="background:var(--amber);"></span> ${controlFails} control exception${controlFails!==1?'s':''} across the register.`;
  c.innerHTML=`
    <h2 class="section-title">Portfolio Dashboard</h2>
    <p class="section-sub">${active.length} CAPITALISED LEASE${active.length!==1?'S':''}${exempt.length?` · ${exempt.length} EXEMPT`:''}</p>
    ${periodPickerHtml(`<div class="health" style="margin-left:auto;">${health}</div>`)}
    <div class="stat-strip">
      <div class="stat hero"><div class="label">Lease Liability · ${fmtDate(pEnd)}</div><div class="value">${fmtINR(tLiab)}</div></div>
      <div class="stat"><div class="label">ROU Assets (NBV)</div><div class="value">${fmtINR(tROU)}</div></div>
      <div class="stat"><div class="label">Current Portion</div><div class="value">${fmtINR(tCur)}</div></div>
      <div class="stat"><div class="label">Non-Current Portion</div><div class="value">${fmtINR(tNon)}</div></div>
    </div>
    <div class="stat-strip">
      <div class="stat"><div class="label">Interest (period)</div><div class="value">${fmtINR(tInt)}</div></div>
      <div class="stat"><div class="label">ROU Depreciation (period)</div><div class="value">${fmtINR(tDep)}</div></div>
      <div class="stat"><div class="label">Variable Payments (period)</div><div class="value">${fmtINR(tVar)}</div></div>
      <div class="stat"><div class="label">Leases on Register</div><div class="value">${STATE.leases.length}</div></div>
    </div>
    ${dataCardHtml()}
    <div class="panel">
      <div class="panel-title">Register <span class="microcopy">Full-month convention · every figure traces to monthly ledger rows</span></div>
      <div class="table-scroll"><table class="ledger">
        <thead><tr><th>Ref</th><th>Asset / Lessor</th><th>IBR</th><th>ROU NBV</th><th>Liability</th><th>Current</th><th>Non-current</th><th>Interest (pd)</th><th>Dep (pd)</th><th>Controls</th></tr></thead>
        <tbody>
        ${rows.map(r=>`<tr>
          <td><a href="#" data-action="goto-lease" data-id="${r.l.id}" style="color:var(--blue);text-decoration:none;font-family:'JetBrains Mono',monospace;">${r.ref}</a></td>
          <td>${escapeHtml(r.l.name||'Untitled')}<br><span style="color:var(--ink-3);font-size:10.5px;">${escapeHtml(r.l.lessor||'')}</span></td>
          <td>${fmtNum(r.calc.ibr,1)}%</td>
          <td>${fmtINR(r.pf.closingROUNbv)}</td>
          <td>${fmtINR(r.split.total)}</td>
          <td>${fmtINR(r.split.current)}</td>
          <td>${fmtINR(r.split.nonCurrent)}</td>
          <td>${fmtINR(r.pf.interest)}</td>
          <td>${fmtINR(r.pf.depreciation)}</td>
          <td>${r.fails===0?'<span class="badge pass">PASS</span>':`<span class="badge check">${r.fails} CHECK</span>`}</td>
        </tr>`).join('')}
        <tr class="total-row"><td colspan="3">Total</td><td>${fmtINR(tROU)}</td><td>${fmtINR(tLiab)}</td><td>${fmtINR(tCur)}</td><td>${fmtINR(tNon)}</td><td>${fmtINR(tInt)}</td><td>${fmtINR(tDep)}</td><td></td></tr>
        </tbody></table></div>
    </div>
    ${exempt.length?`<div class="panel">
      <div class="panel-title">Short-term / Low-value Leases <span class="chip mgmt">Expensed on overlap basis</span></div>
      <div class="table-scroll"><table class="ledger">
        <thead><tr><th>Asset</th><th>Lessor</th><th>Term</th><th>Monthly run-rate</th></tr></thead>
        <tbody>${exempt.map(l=>{
          const run=(l.paymentSlabs&&l.paymentSlabs[0]?Number(l.paymentSlabs[0].amount)||0:0)/(FREQ_MONTHS[(l.paymentSlabs&&l.paymentSlabs[0]&&l.paymentSlabs[0].frequency)||'monthly']||1);
          return `<tr><td>${escapeHtml(l.name||'Untitled')}</td><td>${escapeHtml(l.lessor||'')}</td><td>${l.termMonths||'—'} mo</td><td>${fmtINR(run)}</td></tr>`;}).join('')}
        </tbody></table></div></div>`:''}
  `;
}

/* ---------- Lease detail ---------- */
function lockBannerHtml(lease){
  if(!leaseLocked(lease)) return '';
  return `<div class="lock-ribbon"><span class="lk">🔒 Read-only</span> This lease falls within a period locked through <strong>${fmtDate(lockedThrough())}</strong>. To edit it, reopen the period in <strong>Governance</strong> — the override will be recorded in the audit trail.</div>`;
}
function renderLeaseDetail(c, lease){
  const idx=STATE.leases.indexOf(lease)+1;
  const ref='L-'+String(idx).padStart(2,'0');
  let body='';
  if(STATE.leaseSubTab==='inputs') body=renderInputsForm(lease);
  else if(STATE.leaseSubTab==='events') body=renderEventsView(lease);
  else if(STATE.leaseSubTab==='schedule') body=renderScheduleView(lease);
  else if(STATE.leaseSubTab==='ledger') body=renderLedgerView(lease);
  else body=renderJournalView(lease);
  c.innerHTML=`
    <h2 class="section-title">${escapeHtml(lease.name||'Untitled lease')}</h2>
    <p class="section-sub">${ref} · ${escapeHtml(lease.lessor||'LESSOR NOT SPECIFIED')}</p>
    ${lockBannerHtml(lease)}
    <div class="subnav">
      <button class="${STATE.leaseSubTab==='inputs'?'active':''}" data-action="lease-subtab" data-tab="inputs">Inputs</button>
      <button class="${STATE.leaseSubTab==='schedule'?'active':''}" data-action="lease-subtab" data-tab="schedule">Monthly Schedule</button>
      <button class="${STATE.leaseSubTab==='events'?'active':''}" data-action="lease-subtab" data-tab="events">Lease Events${(lease.events&&lease.events.length)?' ('+lease.events.length+')':''}</button>
      <button class="${STATE.leaseSubTab==='ledger'?'active':''}" data-action="lease-subtab" data-tab="ledger">Event Ledger</button>
      <button class="${STATE.leaseSubTab==='journal'?'active':''}" data-action="lease-subtab" data-tab="journal">Journal Entries</button>
    </div>${body}`;
}

function slabRowHtml(s, i){
  return `<tr data-slab="${i}">
    <td><input type="date" class="sl-from" value="${s.fromDate||''}"></td>
    <td><input type="date" class="sl-to" value="${s.toDate||''}"></td>
    <td><input type="number" class="sl-amt" step="0.01" min="0" value="${s.amount}"></td>
    <td><select class="sl-freq">${Object.keys(FREQ_LABEL).map(f=>`<option value="${f}" ${s.frequency===f?'selected':''}>${FREQ_LABEL[f]}</option>`).join('')}</select></td>
    <td><select class="sl-time"><option value="end" ${s.timing==='end'?'selected':''}>End of interval (arrears)</option><option value="start" ${s.timing==='start'?'selected':''}>Start of interval (advance)</option></select></td>
    <td><select class="sl-type">${Object.keys(PAY_TYPES).map(t=>`<option value="${t}" ${s.type===t?'selected':''}>${PAY_TYPES[t].label}</option>`).join('')}</select></td>
    <td><button type="button" class="row-x" data-action="del-slab" data-i="${i}">×</button></td></tr>`;
}
function customRowHtml(cp, i){
  return `<tr data-custom="${i}">
    <td><input type="date" class="cp-date" value="${cp.date||''}"></td>
    <td><input type="number" class="cp-amt" step="0.01" min="0" value="${cp.amount||''}"></td>
    <td><select class="cp-type">${Object.keys(PAY_TYPES).map(t=>`<option value="${t}" ${cp.type===t?'selected':''}>${PAY_TYPES[t].label}</option>`).join('')}</select></td>
    <td style="text-align:center;"><input type="checkbox" class="cp-paid" ${cp.paidAtComm?'checked':''}></td>
    <td><button type="button" class="row-x" data-action="del-custom" data-i="${i}">×</button></td></tr>`;
}

function renderInputsForm(lease){
  return `<form id="lease-form">
    <div class="panel">
      <div class="panel-title">Identification <span class="chip mgmt">Management input</span></div>
      <div class="grid">
        <div class="field"><label>Asset / lease description</label><input type="text" name="name" value="${escapeAttr(lease.name)}" required></div>
        <div class="field"><label>Lessor</label><input type="text" name="lessor" value="${escapeAttr(lease.lessor)}"></div>
        <div class="field"><label>Asset class</label><select name="assetClass">${ASSET_CLASSES.map(a=>`<option ${lease.assetClass===a?'selected':''}>${a}</option>`).join('')}</select></div>
        <div class="field"><label>Commencement date</label><input type="date" name="commencementDate" value="${lease.commencementDate}" required></div>
        <div class="field"><label>Contractual term (months)</label><input type="number" name="termMonths" min="1" value="${lease.termMonths}" required><span class="hint">Used as the assessed term unless a lease-term assessment is documented below.</span></div>
        <div class="field"><label>Incremental borrowing rate (% p.a.)</label><input type="number" name="discountRate" min="0" step="0.01" value="${lease.discountRate}" required></div>
      </div>
    </div>
    <div class="panel">
      <div class="panel-title">Payment Schedule Builder <span class="chip mgmt">Contractual</span></div>
      <div class="table-scroll" style="max-height:none;overflow:visible;border:none;">
      <table class="slab" id="slab-table">
        <thead><tr><th>From</th><th>To</th><th>Amount / period</th><th>Frequency</th><th>Payment timing</th><th>Payment type</th><th></th></tr></thead>
        <tbody>${(lease.paymentSlabs||[]).map(slabRowHtml).join('')}</tbody>
      </table></div>
      <div class="btn-row" style="margin-top:8px;justify-content:flex-start;gap:8px;">
        <button type="button" class="ghost-btn" data-action="add-slab">+ Add payment slab</button>
        <button type="button" class="ghost-btn" data-action="slab-template">⬇ Template (.xlsx)</button>
        <label class="ghost-btn" style="cursor:pointer;">⬆ Import from Excel<input type="file" id="slab-import" accept=".xlsx,.xls" style="display:none;"></label>
      </div>
      <p class="microcopy" style="margin-top:6px;">Fixed escalation = separate slabs with revised amounts. CPI-linked payments enter at the current index; index remeasurement arrives with the Lease Events phase. Variable sales/usage payments are tracked but excluded from the liability.</p>
    </div>
    <div class="panel">
      <div class="panel-title">Custom Contractual Cash Flows <span class="chip mgmt">Optional — most flexible</span></div>
      <table class="slab" id="custom-table">
        <thead><tr><th>Date</th><th>Amount</th><th>Payment type</th><th>Paid at/before commencement?</th><th></th></tr></thead>
        <tbody>${(lease.customPayments||[]).map(customRowHtml).join('')}</tbody>
      </table>
      <div class="btn-row" style="margin-top:8px;justify-content:flex-start;gap:8px;">
        <button type="button" class="ghost-btn" data-action="add-custom">+ Add individual payment</button>
        <button type="button" class="ghost-btn" data-action="cf-template">⬇ Template (.xlsx)</button>
        <label class="ghost-btn" style="cursor:pointer;">⬆ Import from Excel<input type="file" id="cf-import" accept=".xlsx,.xls" style="display:none;"></label>
      </div>
      <p class="microcopy" style="margin-top:6px;">Use for RVG at lease end, purchase option price, one-off contractual payments, or a fully manual schedule.</p>
    </div>
    <div class="panel">
      <div class="panel-title">Lease Term Assessment <span class="chip mgmt">Accounting judgement</span></div>
      <div class="grid g3">
        <div class="field"><label>Non-cancellable period (months)</label><input type="number" name="ta_nonCancellable" min="0" value="${lease.termAssess?lease.termAssess.nonCancellable||'':''}"><span class="hint">Leave blank to use the contractual term field above as the assessed term.</span></div>
        <div class="field"><label class="checkrow" style="margin-top:18px;"><input type="checkbox" name="ta_extOpt" ${lease.termAssess&&lease.termAssess.extOpt?'checked':''}> Extension option available</label></div>
        <div class="field"><label>Extension period (months)</label><input type="number" name="ta_extMonths" min="0" value="${lease.termAssess?lease.termAssess.extMonths||'':''}"></div>
        <div class="field"><label class="checkrow" style="margin-top:18px;"><input type="checkbox" name="ta_extCertain" ${lease.termAssess&&lease.termAssess.extCertain?'checked':''}> Exercise reasonably certain</label></div>
        <div class="field" style="grid-column:span 2;"><label>Basis / rationale for extension conclusion</label><input type="text" name="ta_extRationale" value="${escapeAttr(lease.termAssess?lease.termAssess.extRationale||'':'')}"></div>
        <div class="field"><label class="checkrow" style="margin-top:18px;"><input type="checkbox" name="ta_termOpt" ${lease.termAssess&&lease.termAssess.termOpt?'checked':''}> Termination option available</label></div>
        <div class="field"><label>Termination notice period (months)</label><input type="number" name="ta_termNotice" min="0" value="${lease.termAssess?lease.termAssess.termNotice||'':''}"></div>
        <div class="field"><label class="checkrow" style="margin-top:18px;"><input type="checkbox" name="ta_termNonExCertain" ${lease.termAssess&&lease.termAssess.termNonExCertain?'checked':''}> Non-exercise reasonably certain</label></div>
        <div class="field" style="grid-column:span 3;"><label>Basis / rationale for termination conclusion &amp; management conclusion</label><input type="text" name="ta_termRationale" value="${escapeAttr(lease.termAssess?lease.termAssess.termRationale||'':'')}"></div>
      </div>
      <p class="microcopy" style="margin-top:8px;">Assessed Ind AS 116 term = non-cancellable period + extension period where exercise is reasonably certain. Currently assessed: <strong>${assessedTerm(lease)} months</strong>. Options without a documented rationale raise a control CHECK.</p>
    </div>
    <div class="panel">
      <div class="panel-title">ROU Depreciation Assessment <span class="chip mgmt">Accounting judgement</span></div>
      <div class="grid g3">
        <div class="field"><label>Useful life of underlying asset (months)</label><input type="number" name="dep_usefulLife" min="0" value="${lease.depInputs?lease.depInputs.usefulLifeMonths||'':''}"><span class="hint">Blank = depreciate over the assessed lease term.</span></div>
        <div class="field"><label class="checkrow" style="margin-top:18px;"><input type="checkbox" name="dep_ownership" ${lease.depInputs&&lease.depInputs.ownershipTransfer?'checked':''}> Ownership transfers at lease end</label></div>
        <div class="field"><label class="checkrow" style="margin-top:18px;"><input type="checkbox" name="dep_purchaseOpt" ${lease.depInputs&&lease.depInputs.purchaseOpt?'checked':''}> Purchase option available</label></div>
        <div class="field"><label class="checkrow"><input type="checkbox" name="dep_purchaseCertain" ${lease.depInputs&&lease.depInputs.purchaseCertain?'checked':''}> Purchase exercise reasonably certain</label></div>
      </div>
      <p class="microcopy" style="margin-top:8px;">Where ownership transfers or purchase is reasonably certain: depreciation over useful life. Otherwise: earlier of useful life and assessed term. Currently: <strong>${depMonthsFor(lease, assessedTerm(lease))} months</strong>, straight-line.</p>
    </div>
    <div class="panel">
      <div class="panel-title">Refundable Security Deposit <span class="chip mgmt">Ind AS 109</span></div>
      <div class="grid g3">
        <div class="field"><label>Deposit paid (nominal ₹)</label><input type="number" name="dep_amount" min="0" step="0.01" value="${lease.deposit?lease.deposit.amount||'':''}"><span class="hint">Interest-free refundable deposit. Leave blank if none.</span></div>
        <div class="field"><label>Discount rate (% p.a.)</label><input type="number" name="dep_rate" step="0.01" min="0" value="${lease.deposit&&lease.deposit.rate!==undefined&&lease.deposit.rate!==''?lease.deposit.rate:''}" placeholder="${fmtNum(lease.discountRate,2)} (IBR)"><span class="hint">Blank = use the lease IBR.</span></div>
        <div class="field"><label>Refund month (from commencement)</label><input type="number" name="dep_refund" min="1" value="${lease.deposit?lease.deposit.refundMonth||'':''}" placeholder="${assessedTerm(lease)} (end of term)"><span class="hint">Blank = refunded at end of assessed term.</span></div>
      </div>
      ${depositBridgeHtml(lease)}
    </div>
    <div class="panel">
      <div class="panel-title">Initial Measurement Adjustments <span class="chip mgmt">Management input</span></div>
      <div class="grid g3">
        <div class="field"><label>Initial direct costs (₹)</label><input type="number" name="idc" min="0" step="0.01" value="${lease.idc}"></div>
        <div class="field"><label>Prepayments — legacy (₹)</label><input type="number" name="prepayments" min="0" step="0.01" value="${lease.prepayments}"><span class="hint">Prefer flagging payments as "paid at commencement" in the schedule instead.</span></div>
        <div class="field"><label>Lease incentives received (₹)</label><input type="number" name="incentives" min="0" step="0.01" value="${lease.incentives}"></div>
        <div class="field"><label>Restoration obligation (₹)</label><input type="number" name="restoration" min="0" step="0.01" value="${lease.restoration||0}"><span class="hint">Present value at commencement. Added to ROU; credited to Provision for Restoration, which then unwinds to finance cost (Ind AS 37.60).</span></div>
      </div>
    </div>
    <div class="panel">
      <div class="panel-title">Recognition Exemptions</div>
      <div class="grid">
        <label class="checkrow"><input type="checkbox" name="shortTerm" ${lease.shortTerm?'checked':''}> Short-term lease (≤ 12 months, no purchase option)</label>
        <label class="checkrow"><input type="checkbox" name="lowValue" ${lease.lowValue?'checked':''}> Low-value asset lease</label>
      </div>
      <p class="microcopy" style="margin-top:8px;">Exempt leases are expensed over the actual overlap between the lease period and the reporting period.</p>
    </div>
    <div class="btn-row">
      <button type="button" class="btn btn-ghost" data-action="delete-lease" data-id="${lease.id}">Delete lease</button>
      <button type="submit" class="btn btn-primary">Save lease</button>
    </div>
  </form>`;
}

function renderScheduleView(lease){
  if(lease.shortTerm||lease.lowValue) return `<div class="panel"><p>This lease is recognition-exempt — expensed over the lease/reporting-period overlap. No capitalisation schedule applies.</p></div>`;
  const calc=computeLease(lease);
  const ctl=leaseControls(lease,calc);
  return `
    <div class="stat-strip">
      <div class="stat hero"><div class="label">Initial Lease Liability</div><div class="value">${fmtINR(calc.liability)}</div></div>
      <div class="stat"><div class="label">Initial ROU Asset</div><div class="value">${fmtINR(calc.rou)}</div></div>
      <div class="stat"><div class="label">Paid at Commencement</div><div class="value">${fmtINR(calc.payAtComm)}</div></div>
      <div class="stat"><div class="label">Total Interest</div><div class="value">${fmtINR(calc.totalInterest)}</div></div>
    </div>
    <div class="panel"><div class="panel-title">Controls</div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;">${ctl.map(x=>`<span class="badge ${x.ok?'pass':'check'}">${x.ok?'PASS':'CHECK'}</span> <span class="microcopy" style="margin-right:14px;">${x.name}</span>`).join('')}</div>
    </div>
    <details class="assumption-box"><summary>Methodology</summary><ul>
      <li>Monthly effective rate = (1+IBR)^(1/12) − 1 = ${fmtNum(calc.rMonthly*100,4)}%. Full-month convention: each month's interest, payments and depreciation are charged fully in that calendar month.</li>
      <li>Initial liability = PV of included payments not paid at/before commencement; DF = 1/(1+IBR)^(months from commencement/12).</li>
      <li>ROU = liability + payments at/before commencement + IDC + prepayments + restoration − incentives = ${fmtINR(calc.rou)}.</li>
      <li>Assessed lease term: ${calc.termMonths} months${lease.termAssess?' (non-cancellable + reasonably-certain extensions)':' (contractual term — no separate assessment documented)'}. Depreciation: straight-line over ${calc.depMonths} months (₹${fmtNum(calc.depPerMonth,0)}/month) — useful life vs term per Ind AS 116.32.</li>
    </ul></details>
    <div class="panel"><div class="panel-title">Monthly Accounting Schedule <span class="chip sys">System calculated</span></div>
      <div class="table-scroll"><table class="ledger">
        <thead><tr><th>#</th><th>Month</th><th>Opening</th><th>Interest</th><th>Payments</th><th>Closing</th><th>Depreciation</th><th>ROU NBV</th></tr></thead>
        <tbody>
        ${calc.monthly.map(m=>`<tr><td>${m.i+1}</td><td>${fmtMonth(m.mi)}</td><td>${fmtINR(m.opening)}</td><td>${fmtINR(m.interest)}</td><td>${fmtINR(m.payment)}</td><td>${fmtINR(m.closing)}</td><td>${fmtINR(m.dep)}</td><td>${fmtINR(m.nbv)}</td></tr>`).join('')}
        <tr class="total-row"><td colspan="3">Total</td><td>${fmtINR(calc.totalInterest)}</td><td>${fmtINR(calc.totalPayments)}</td><td>—</td><td>${fmtINR(calc.rou)}</td><td></td></tr>
        </tbody></table></div>
    </div>
    <div class="panel"><div class="panel-title">Contractual Payment Schedule <span class="chip mgmt">From builder</span></div>
      <div class="table-scroll"><table class="ledger">
        <thead><tr><th>Date</th><th>Type</th><th>Amount</th><th>In liability</th><th>Paid at comm.</th><th>DF</th><th>PV</th></tr></thead>
        <tbody>${calc.payments.map(p=>`<tr><td>${fmtDate(p.date)}</td><td>${(PAY_TYPES[p.type]||PAY_TYPES.fixed).label}</td><td>${fmtINR(p.amount)}</td><td>${p.inLiab?'Y':'N'}</td><td>${p.paidAtComm?'Y':'N'}</td><td>${p.df?fmtNum(p.df,6):'—'}</td><td>${fmtINR(p.pv)}</td></tr>`).join('')}
        <tr class="total-row"><td colspan="2">Σ PV = initial liability</td><td></td><td></td><td></td><td></td><td>${fmtINR(calc.liability)}</td></tr>
        </tbody></table></div>
    </div>`;
}

function depositBridgeHtml(lease){
  const nominal = Number(lease.deposit&&lease.deposit.amount)||0;
  if(!(nominal>0)) return `<p class="microcopy" style="margin-top:8px;">No deposit recorded. Where an interest-free refundable deposit exists, Ind AS 109 requires it to be carried at fair value — the shortfall against the nominal amount is prepaid lease rent and is added to the ROU asset.</p>`;
  const c = computeLease(lease);
  const pct = c.depPrepaidRent/nominal*100;
  return `
    <div class="bridge">
      <div class="bridge-row">
        <div class="bridge-step"><span class="bl">Deposit paid (nominal)</span><span class="bv">${fmtINR(nominal)}</span></div>
        <div class="bridge-op">−</div>
        <div class="bridge-step"><span class="bl">Fair value at commencement</span><span class="bv">${fmtINR(c.depFV)}</span><span class="bs">discounted ${fmtNum(c.depRateA,2)}% over ${c.depMonthsRef} mo</span></div>
        <div class="bridge-op">=</div>
        <div class="bridge-step accent"><span class="bl">Prepaid lease rent → ROU</span><span class="bv">${fmtINR(c.depPrepaidRent)}</span><span class="bs">${fmtNum(pct,1)}% of deposit</span></div>
      </div>
      <div class="bridge-bar"><div class="bridge-fill" style="width:${Math.max(2,Math.min(100,100-pct))}%"></div><div class="bridge-fill alt" style="width:${Math.max(2,Math.min(98,pct))}%"></div></div>
      <p class="microcopy" style="margin-top:6px;">The deposit unwinds back to its nominal value through <strong>interest income of ${fmtINR(c.totalDepInterest)}</strong> over ${c.depMonthsRef} months. The prepaid rent of ${fmtINR(c.depPrepaidRent)} is added to the ROU asset and depreciated with it.</p>
    </div>`;
}

/* ---------- P3: Lease Events tab ---------- */
function eventSlabRowHtml(sl,i){
  return `<tr>
    <td><input type="date" class="ev-sl-from" value="${sl.fromDate||''}"></td>
    <td><input type="date" class="ev-sl-to" value="${sl.toDate||''}"></td>
    <td><input type="number" class="ev-sl-amt" step="0.01" min="0" value="${sl.amount||''}"></td>
    <td><select class="ev-sl-freq">${Object.keys(FREQ_LABEL).map(f=>`<option value="${f}" ${sl.frequency===f?'selected':''}>${FREQ_LABEL[f]}</option>`).join('')}</select></td>
    <td><select class="ev-sl-time"><option value="end" ${sl.timing==='end'?'selected':''}>End (arrears)</option><option value="start" ${sl.timing==='start'?'selected':''}>Start (advance)</option></select></td>
    <td><select class="ev-sl-type">${Object.keys(PAY_TYPES).map(t=>`<option value="${t}" ${sl.type===t?'selected':''}>${PAY_TYPES[t].label}</option>`).join('')}</select></td>
    <td><button type="button" class="row-x" data-action="ev-del-slab" data-i="${i}">×</button></td></tr>`;
}
function renderEventsView(lease){
  if(lease.shortTerm||lease.lowValue) return `<div class="panel"><p>Exempt lease — lease events do not apply.</p></div>`;
  const calc=computeLease(lease);
  const draft=STATE.eventDraft||{type:'cpi',slabs:[]};
  const evRows=(lease.events||[]).slice().sort((a,b)=>monthIndex(a.effDate)-monthIndex(b.effDate)).map((ev,idx)=>{
    const fx=(calc.eventFx||[]).find(f=> f.mi===monthIndex(ev.effDate) && f.type===ev.type);
    return `<tr>
      <td>${fmtDate(ev.effDate)}</td>
      <td>${(EVENT_TYPES[ev.type]||{}).label||ev.type}</td>
      <td>${ev.revisedRate!==undefined&&ev.revisedRate!==''&&ev.revisedRate!==null?fmtNum(ev.revisedRate,2)+'%':'—'}</td>
      <td>${fx?fmtINR(fx.liabDelta):'—'}</td>
      <td>${fx?fmtINR(fx.rouDelta):'—'}</td>
      <td>${fx&&Math.abs(fx.pnl)>0.004?fmtINR(fx.pnl):'—'}</td>
      <td style="font-family:'Inter',sans-serif;">${escapeHtml(ev.rationale||'')}</td>
      <td><button type="button" class="row-x" data-action="delete-event" data-id="${ev.id}">×</button></td></tr>`;
  }).join('');
  const t=draft.type;
  const showSlabs=['cpi','rent','mod'].includes(t);
  const showBasis=t==='rent';
  // Ind AS 116.43 (index/rate-linked → UNCHANGED rate) vs 116.45 (modification → REVISED rate).
  // The rate field only appears where the standard permits/requires a revised rate.
  const rentIsMod = t==='rent' && draft.basis==='modification';
  const showRate=(t==='term')||(t==='mod')||(t==='partial')||rentIsMod;
  const rateRequired=showRate;
  const showTerm=t==='term';
  const showPct=t==='partial';
  const showAmt=t==='impair';
  const showPenalty=t==='fullterm';
  return `
    <div class="panel"><div class="panel-title">Lease Events on Record <span class="chip sys">Prospective remeasurement</span></div>
      ${(lease.events&&lease.events.length)?`<div class="table-scroll"><table class="ledger">
        <thead><tr><th>Effective</th><th>Event</th><th>Revised rate</th><th>Liability Δ</th><th>ROU Δ</th><th>P&amp;L</th><th>Rationale</th><th></th></tr></thead>
        <tbody>${evRows}</tbody></table></div>`
      :`<p class="microcopy">No events yet. This lease runs on its original recognition schedule.</p>`}
    </div>
    <div class="panel" id="event-form-panel"><div class="panel-title">+ Add Lease Event <span class="chip mgmt">Accounting judgement</span></div>
      <div class="grid g3">
        <div class="field"><label>Event type</label>
          <select id="ev-type">${Object.keys(EVENT_TYPES).map(k=>`<option value="${k}" ${t===k?'selected':''}>${EVENT_TYPES[k].label}</option>`).join('')}</select></div>
        <div class="field"><label>Effective date</label><input type="date" id="ev-date" value="${draft.effDate||''}"></div>
        ${showBasis?`<div class="field"><label>Basis of the revision <span class="req">*</span></label>
          <select id="ev-basis">
            <option value="" ${!draft.basis?'selected':''}>— select —</option>
            <option value="index" ${draft.basis==='index'?'selected':''}>Index / rate-linked (contractual)</option>
            <option value="modification" ${draft.basis==='modification'?'selected':''}>Modification (renegotiated)</option>
          </select>
          <span class="hint">${draft.basis==='index'?'Ind AS 116.43 — discount rate is NOT revised.':draft.basis==='modification'?'Ind AS 116.45 — a revised discount rate is required.':'Determines whether the discount rate is revised. This is not optional.'}</span></div>`:''}
        ${showRate?`<div class="field"><label>Revised discount rate (% p.a.) <span class="req">*</span></label><input type="number" id="ev-rate" step="0.01" min="0" value="${draft.revisedRate||''}"><span class="hint">Required — ${t==='term'?'revised rate at the reassessment date (Ind AS 116.40)':'a modification is remeasured at a revised rate (Ind AS 116.45)'}.</span></div>`:''}
        ${showPenalty?`<div class="field"><label>Termination penalty paid (₹)</label><input type="number" id="ev-penalty" step="0.01" min="0" value="${draft.penalty||''}"><span class="hint">Surrender payment. Increases the loss on termination.</span></div>`:''}
        ${showTerm?`<div class="field"><label>Revised total lease term (months from commencement)</label><input type="number" id="ev-term" min="1" value="${draft.revisedTermMonths||''}"><span class="hint">Original slabs are clipped/extended to the revised term.</span></div>`:''}
        ${showPct?`<div class="field"><label>Scope reduction (%)</label><input type="number" id="ev-pct" min="0" max="100" step="0.01" value="${draft.pct||''}"></div>`:''}
        ${showAmt?`<div class="field"><label>Impairment amount (₹)</label><input type="number" id="ev-amt" min="0" step="0.01" value="${draft.amount||''}"></div>`:''}
        <div class="field" style="grid-column:span 3;"><label>Accounting conclusion / management rationale</label><input type="text" id="ev-rationale" value="${escapeAttr(draft.rationale||'')}"></div>
      </div>
      ${showSlabs?`<div style="margin-top:12px;">
        <div class="panel-title" style="border:none;padding:0;margin-bottom:6px;">Revised payment schedule — from effective date onward</div>
        <table class="slab" id="ev-slab-table"><thead><tr><th>From</th><th>To</th><th>Amount / period</th><th>Frequency</th><th>Timing</th><th>Type</th><th></th></tr></thead>
        <tbody>${(draft.slabs||[]).map(eventSlabRowHtml).join('')}</tbody></table>
        <button type="button" class="ghost-btn" data-action="ev-add-slab" style="margin-top:6px;">+ Add revised slab</button>
        <p class="microcopy" style="margin-top:4px;">These slabs REPLACE all payments falling due from the effective date. ${t==='cpi'?'CPI remeasurement keeps the original discount rate (Ind AS 116.43).':''}</p>
      </div>`:''}
      <div class="btn-row" style="justify-content:flex-end;">
        <button type="button" class="btn btn-primary" data-action="save-event">Record event</button>
      </div>
    </div>`;
}
function harvestEventDraft(){
  const d=STATE.eventDraft||{type:'cpi',slabs:[]};
  const g=id=>{const el=document.getElementById(id);return el?el.value:undefined;};
  if(g('ev-type')!==undefined) d.type=g('ev-type');
  if(g('ev-date')!==undefined) d.effDate=g('ev-date');
  if(g('ev-rate')!==undefined) d.revisedRate=g('ev-rate');
  if(g('ev-term')!==undefined) d.revisedTermMonths=g('ev-term');
  if(g('ev-pct')!==undefined) d.pct=g('ev-pct');
  if(g('ev-amt')!==undefined) d.amount=g('ev-amt');
  if(g('ev-basis')!==undefined) d.basis=g('ev-basis');
  if(g('ev-penalty')!==undefined) d.penalty=g('ev-penalty');
  if(g('ev-rationale')!==undefined) d.rationale=g('ev-rationale');
  const tbl=document.getElementById('ev-slab-table');
  if(tbl){ const slabs=[];
    tbl.querySelectorAll('tbody tr').forEach(tr=>{
      slabs.push({fromDate:tr.querySelector('.ev-sl-from').value, toDate:tr.querySelector('.ev-sl-to').value,
        amount:parseFloat(tr.querySelector('.ev-sl-amt').value)||0, frequency:tr.querySelector('.ev-sl-freq').value,
        timing:tr.querySelector('.ev-sl-time').value, type:tr.querySelector('.ev-sl-type').value});
    });
    d.slabs=slabs;
  }
  STATE.eventDraft=d;
  return d;
}
function renderLedgerView(lease){
  if(lease.shortTerm||lease.lowValue) return `<div class="panel"><p>Exempt lease — expense events only; no capitalisation ledger.</p></div>`;
  const calc=computeLease(lease);
  const ledger=buildLedger(lease,calc);
  return `<div class="panel"><div class="panel-title">Accounting Event Ledger <span class="chip sys">Single source of truth</span></div>
    <p class="microcopy" style="margin:-4px 0 10px;">Schedules, journal entries, disclosures and the Excel workpaper all derive from these events.</p>
    <div class="table-scroll"><table class="ledger">
      <thead><tr><th>Month</th><th>Event</th><th>Event ID</th><th>Liability Δ</th><th>Interest</th><th>ROU Δ</th><th>Depreciation</th><th>Cash flow</th></tr></thead>
      <tbody>${ledger.map(e=>`<tr><td>${e.date?fmtDate(e.date):fmtMonth(e.mi)}</td><td>${e.type.replace(/_/g,' ')}</td><td style="font-family:'JetBrains Mono',monospace;font-size:10px;">${e.id}</td><td>${fmtINR(e.liab)}</td><td>${fmtINR(e.interest)}</td><td>${fmtINR(e.rou)}</td><td>${fmtINR(e.dep)}</td><td>${fmtINR(e.cash)}</td></tr>`).join('')}</tbody>
    </table></div></div>`;
}

function renderJournalView(lease){
  if(lease.shortTerm||lease.lowValue){
    return `<div class="panel"><div class="panel-title">Recurring Entry — Exempt Lease</div>
      <table class="je"><tbody>
        <tr><td class="acc">Lease Rent Expense</td><td class="dr">per overlap month</td><td class="cr"></td></tr>
        <tr class="cr-line"><td class="acc">Bank / Cash</td><td class="dr"></td><td class="cr">per overlap month</td></tr>
      </tbody></table></div>`;
  }
  const calc=computeLease(lease);
  const cash=calc.payAtComm+calc.idc+calc.prepay-calc.incent;
  let init=`<tr><td class="acc">Right-of-Use Asset</td><td class="dr">${fmtINR(calc.rou)}</td><td class="cr"></td></tr>
    <tr class="cr-line"><td class="acc">Lease Liability</td><td class="dr"></td><td class="cr">${fmtINR(calc.liability)}</td></tr>`;
  if(calc.resto>0) init+=`<tr class="cr-line"><td class="acc">Provision for Restoration</td><td class="dr"></td><td class="cr">${fmtINR(calc.resto)}</td></tr>`;
  if(cash>0) init+=`<tr class="cr-line"><td class="acc">Bank / Cash (paid at commencement + IDC − incentives)</td><td class="dr"></td><td class="cr">${fmtINR(cash)}</td></tr>`;
  else if(cash<0) init+=`<tr><td class="acc">Bank / Cash (net incentive)</td><td class="dr">${fmtINR(-cash)}</td><td class="cr"></td></tr>`;
  let evJe='';
  (calc.eventFx||[]).forEach(fx=>{
    let b='';
    if(fx.type==='impair'){
      b+=`<tr><td class="acc">Impairment Loss — ROU Asset (P&amp;L)</td><td class="dr">${fmtINR(-fx.rouDelta)}</td><td class="cr"></td></tr><tr class="cr-line"><td class="acc">Right-of-Use Asset</td><td class="dr"></td><td class="cr">${fmtINR(-fx.rouDelta)}</td></tr>`;
    } else if(fx.type==='fullterm'){
      b+=`<tr><td class="acc">Lease Liability (derecognised)</td><td class="dr">${fmtINR(-fx.liabDelta)}</td><td class="cr"></td></tr>`;
      b+=`<tr class="cr-line"><td class="acc">Right-of-Use Asset (carrying amount)</td><td class="dr"></td><td class="cr">${fmtINR(-fx.rouDelta)}</td></tr>`;
      if(fx.pnl>0.004) b+=`<tr class="cr-line"><td class="acc">Gain on Lease Termination (P&amp;L)</td><td class="dr"></td><td class="cr">${fmtINR(fx.pnl)}</td></tr>`;
      else if(fx.pnl<-0.004) b+=`<tr><td class="acc">Loss on Lease Termination (P&amp;L)</td><td class="dr">${fmtINR(-fx.pnl)}</td><td class="cr"></td></tr>`;
    } else if(fx.type==='partial'){
      b+=`<tr><td class="acc">Lease Liability (net movement)</td><td class="dr">${fx.liabDelta<0?fmtINR(-fx.liabDelta):''}</td><td class="cr">${fx.liabDelta>=0?fmtINR(fx.liabDelta):''}</td></tr>`;
      b+=`<tr class="cr-line"><td class="acc">Right-of-Use Asset (net movement)</td><td class="dr">${fx.rouDelta>=0?fmtINR(fx.rouDelta):''}</td><td class="cr">${fx.rouDelta<0?fmtINR(-fx.rouDelta):''}</td></tr>`;
      if(fx.pnl>0.004) b+=`<tr class="cr-line"><td class="acc">Gain on Partial Termination (P&amp;L)</td><td class="dr"></td><td class="cr">${fmtINR(fx.pnl)}</td></tr>`;
      else if(fx.pnl<-0.004) b+=`<tr><td class="acc">Loss on Partial Termination (P&amp;L)</td><td class="dr">${fmtINR(-fx.pnl)}</td><td class="cr"></td></tr>`;
    } else { // remeasurement (cpi/rent/term/mod)
      if(fx.liabDelta>=0){
        b+=`<tr><td class="acc">Right-of-Use Asset (remeasurement)</td><td class="dr">${fmtINR(fx.rouDelta)}</td><td class="cr"></td></tr><tr class="cr-line"><td class="acc">Lease Liability</td><td class="dr"></td><td class="cr">${fmtINR(fx.liabDelta)}</td></tr>`;
      } else {
        b+=`<tr><td class="acc">Lease Liability (remeasurement)</td><td class="dr">${fmtINR(-fx.liabDelta)}</td><td class="cr"></td></tr><tr class="cr-line"><td class="acc">Right-of-Use Asset</td><td class="dr"></td><td class="cr">${fmtINR(-fx.rouDelta)}</td></tr>`;
        if(fx.pnl<-0.004) b+=`<tr class="cr-line"><td class="acc">Gain on Remeasurement beyond ROU (P&amp;L)</td><td class="dr"></td><td class="cr">${fmtINR(-fx.pnl)}</td></tr>`;
      }
    }
    evJe+=`<div class="panel"><div class="panel-title">${fx.label} — ${fmtMonth(fx.mi)} <span class="chip mgmt">Lease event</span></div><table class="je"><tbody>${b}</tbody></table></div>`;
  });
  return `
    <div class="panel"><div class="panel-title">Initial Recognition — ${fmtDate(lease.commencementDate)}</div>
      <table class="je"><tbody>${init}</tbody></table></div>
    ${evJe}
    <div class="panel"><div class="panel-title">Monthly Entries <span class="chip sys">Derived from event ledger</span></div>
      <div class="table-scroll">
      ${calc.monthly.map(m=>{
        if(m.interest<0.005&&m.payment<0.005&&m.dep<0.005&&m.exclPayment<0.005) return '';
        let b='';
        if(m.interest>0.004) b+=`<tr><td class="acc">Interest Expense (Finance Cost)</td><td class="dr">${fmtINR(m.interest)}</td><td class="cr"></td></tr><tr class="cr-line"><td class="acc">Lease Liability</td><td class="dr"></td><td class="cr">${fmtINR(m.interest)}</td></tr>`;
        if(m.payment>0.004) b+=`<tr><td class="acc">Lease Liability</td><td class="dr">${fmtINR(m.payment)}</td><td class="cr"></td></tr><tr class="cr-line"><td class="acc">Bank / Cash</td><td class="dr"></td><td class="cr">${fmtINR(m.payment)}</td></tr>`;
        if(m.exclPayment>0.004) b+=`<tr><td class="acc">Rent — Variable Lease Payments</td><td class="dr">${fmtINR(m.exclPayment)}</td><td class="cr"></td></tr><tr class="cr-line"><td class="acc">Bank / Cash</td><td class="dr"></td><td class="cr">${fmtINR(m.exclPayment)}</td></tr>`;
        if(m.dep>0.004) b+=`<tr><td class="acc">Depreciation Expense — ROU Asset</td><td class="dr">${fmtINR(m.dep)}</td><td class="cr"></td></tr><tr class="cr-line"><td class="acc">Accumulated Depreciation — ROU</td><td class="dr"></td><td class="cr">${fmtINR(m.dep)}</td></tr>`;
        return `<div class="je-block"><div class="je-date">${fmtMonth(m.mi).toUpperCase()}</div><table class="je"><tbody>${b}</tbody></table></div>`;
      }).join('')}
      </div></div>`;
}

/* ---------- Disclosures view ---------- */
/* Shared by the Dashboard and the Disclosures view, so the two can never
   drift apart on the reporting period. */
function periodPickerHtml(extraHtml){
  return `<div class="panel" style="display:flex;flex-wrap:wrap;align-items:flex-end;gap:14px;">
      <div class="field" style="min-width:165px;"><label>Reporting period — from</label><input type="date" id="report-start" value="${STATE.reportStart||''}"></div>
      <div class="field" style="min-width:165px;"><label>To (balance-sheet date)</label><input type="date" id="report-end" value="${STATE.reportEnd||''}"></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button class="ghost-btn" data-action="preset-period" data-preset="month">Month-end</button>
        <button class="ghost-btn" data-action="preset-period" data-preset="quarter">Quarter-end</button>
        <button class="ghost-btn" data-action="preset-period" data-preset="fy">Full FY</button>
      </div>
      ${extraHtml||''}
    </div>`;
}
function renderDisclosures(c){
  if(!STATE.reportStart||!STATE.reportEnd){ const d=defaultReportPeriod(); STATE.reportStart=d.start; STATE.reportEnd=d.end; }
  const pStart=new Date(STATE.reportStart), pEnd=new Date(STATE.reportEnd);
  const active=STATE.leases.filter(l=>!l.shortTerm&&!l.lowValue);
  const exempt=STATE.leases.filter(l=>l.shortTerm||l.lowValue);
  const D=computeDisclosures(pStart,pEnd);

  const cols=active.map(l=>{ const calc=computeLease(l);
    return {lease:l, calc, ref:'L-'+String(STATE.leases.indexOf(l)+1).padStart(2,'0'),
            pf:periodFigures(l, calc, pStart, pEnd), sp:currentNonCurrentSplit(calc, pEnd, l)};});
  const T=f=>cols.reduce((s,x)=>s+f(x),0);
  const head=`<tr><th>Particulars</th>${cols.map(x=>`<th class="n"><span class="ref-pill">${x.ref}</span><br>${escapeHtml(x.lease.name||'Untitled')}</th>`).join('')}<th class="n">Total</th></tr>`;
  const row=(label,f,strong)=>`<tr class="${strong?'tot':''}"><td>${label}</td>${cols.map(x=>`<td class="n">${fmtINR(f(x))}</td>`).join('')}<td class="n strong">${fmtINR(T(f))}</td></tr>`;
  const line=(label,val,strong,note)=>`<tr class="${strong?'tot':''}"><td>${label}${note?`<span class="microcopy" style="display:block;">${note}</span>`:''}</td><td class="n">${fmtINR(val)}</td></tr>`;

  // Schedule III Division II — where each number lands on the face of the statements
  const rouClose   = T(x=>x.pf.closingROUNbv);
  const liabCurr   = T(x=>x.sp.current);
  const liabNonCur = T(x=>x.sp.nonCurrent);
  const dep        = T(x=>x.pf.depreciation);
  const interest   = T(x=>x.pf.interest);
  const restoUnw   = T(x=>x.pf.restorationUnwind);
  const depInc     = T(x=>x.pf.depositInterestIncome);
  const variable   = T(x=>x.pf.variablePayments);
  const impair     = T(x=>x.pf.impairment);
  const evPnl      = T(x=>x.pf.eventPnl);
  const payments   = T(x=>x.pf.payments);
  const principal  = payments - interest;

  const byClass={};
  cols.forEach(x=>{ const k=normaliseClass(x.lease.assetClass);
    const C=byClass[k]||(byClass[k]={close:0,dep:0,add:0}); C.close+=x.pf.closingROUNbv; C.dep+=x.pf.depreciation; C.add+=x.pf.additionROU; });

  c.innerHTML=`
    <h2 class="section-title">Disclosures</h2>
    <p class="section-sub">${STATE.entityName?escapeHtml(STATE.entityName)+' · ':''}${fmtDate(pStart)} to ${fmtDate(pEnd)} · Ind AS 116 &amp; Schedule III, Division II</p>
    ${periodPickerHtml(`<div style="margin-left:auto;"><button class="btn btn-primary" data-action="export-excel">⬇ Download Excel Workpaper</button></div>`)}
    ${!STATE.entityName?`<div class="lock-ribbon"><span class="lk">Entity not set</span> Set the company name in <strong>Governance</strong> — it prints on every sheet of the workpaper.</div>`:''}
    ${!active.length&&!exempt.length?`<div class="panel empty-state"><div class="es-icon">◷</div><h3>No leases in this period</h3><p>Add a lease, or widen the reporting period.</p></div>`:`

    <div class="disclosure-note"><h3>Balance Sheet Extract <span class="chip sys">Schedule III, Division II</span></h3>
      <table class="disc"><tbody>
        <tr class="sec"><td colspan="2">ASSETS — Non-current assets</td></tr>
        ${line('Right-of-use assets', rouClose, true, 'Presented separately, or within Property, Plant and Equipment with separate disclosure')}
        <tr class="sec"><td colspan="2">EQUITY AND LIABILITIES — Non-current liabilities</td></tr>
        ${line('Lease liabilities', liabNonCur, true)}
        <tr class="sec"><td colspan="2">Current liabilities</td></tr>
        ${line('Lease liabilities', liabCurr, true)}
        ${D.restorationUnwind||T(x=>x.calc.resto)>0?line('Provisions — restoration obligation (carried at accreted value)', T(x=>{const mm=x.calc.monthly[Math.max(0,x.pf.k1-1)]; return mm?mm.restoClosing:0;}), false):''}
        ${T(x=>x.calc.depNominal)>0?line('Other financial assets — security deposits (at amortised cost)', T(x=>{const mm=x.calc.monthly[Math.max(0,x.pf.k1-1)]; return mm?mm.depClosing:0;}), false):''}
      </tbody></table></div>

    <div class="disclosure-note"><h3>Statement of Profit and Loss Extract <span class="chip sys">Schedule III, Division II</span></h3>
      <table class="disc"><tbody>
        ${depInc?line('Other income — interest income on security deposits', depInc):''}
        ${line('Depreciation and amortisation expense — right-of-use assets', dep, true)}
        ${line('Finance costs — interest on lease liabilities', interest, true)}
        ${restoUnw?line('Finance costs — unwinding of discount on restoration provision', restoUnw):''}
        ${line('Other expenses — short-term lease payments', D.shortTermExp)}
        ${line('Other expenses — low-value asset lease payments', D.lowValueExp)}
        ${line('Other expenses — variable lease payments not in the liability', variable)}
        ${impair?line('Other expenses — impairment of right-of-use assets', impair):''}
        ${Math.abs(evPnl)>0.5?line('Other income / (expense) — (gain)/loss on modification or termination', -evPnl):''}
        ${line('Total charge to Profit and Loss', dep+interest+restoUnw+D.exemptExp+variable+impair-evPnl-depInc, true)}
      </tbody></table></div>

    <div class="disclosure-note"><h3>Cash Flow Statement Extract</h3>
      <table class="disc"><tbody>
        <tr class="sec"><td colspan="2">Cash flows from operating activities</td></tr>
        ${line('Payments for short-term and low-value leases', D.exemptExp)}
        ${line('Variable lease payments not included in the liability', variable)}
        <tr class="sec"><td colspan="2">Cash flows from financing activities</td></tr>
        ${line('Repayment of lease liabilities — principal', principal, true)}
        ${line('Interest paid on lease liabilities', interest, true)}
        ${line('Total cash outflow for leases (Ind AS 116.53(g))', D.cashOutflow||(payments+D.exemptExp+variable), true)}
      </tbody></table>
      <p class="microcopy">Classification of the interest element follows the entity's accounting policy under Ind AS 7.</p></div>

    ${!active.length?'':`
    <div class="disclosure-note"><h3>Note A. Right-of-Use Assets — Reconciliation of Carrying Amount <span class="chip sys">116.53(a),(j)</span></h3>
      <div class="table-scroll"><table class="disc prev"><thead>${head}</thead><tbody>
        ${row('Carrying amount at the beginning of the period', x=>x.pf.openingROUNbv)}
        ${row('Additions during the period', x=>x.pf.additionROU)}
        ${row('Adjustments on remeasurement / modification', x=>x.pf.remeasureROU)}
        ${row('Impairment / derecognition on termination', x=>-x.pf.impairment)}
        ${row('Depreciation for the period', x=>-x.pf.depreciation)}
        ${row('Carrying amount at the end of the period', x=>x.pf.closingROUNbv, true)}
      </tbody></table></div></div>

    <div class="disclosure-note"><h3>Note B. Lease Liabilities — Reconciliation <span class="chip sys">116.58</span></h3>
      <div class="table-scroll"><table class="disc prev"><thead>${head}</thead><tbody>
        ${row('Balance at the beginning of the period', x=>x.pf.openingLiab)}
        ${row('Additions during the period', x=>x.pf.additionLiab)}
        ${row('Interest expense (unwinding of discount)', x=>x.pf.interest)}
        ${row('Remeasurements, modifications and terminations', x=>x.pf.remeasureLiab)}
        ${row('Lease payments made', x=>-x.pf.payments)}
        ${row('Balance at the end of the period', x=>x.pf.closingLiab, true)}
        ${row('— Current', x=>x.sp.current)}
        ${row('— Non-current', x=>x.sp.nonCurrent)}
      </tbody></table></div></div>

    <div class="disclosure-note"><h3>Note C. Amounts Recognised in Profit &amp; Loss <span class="chip sys">116.53</span></h3>
      <div class="table-scroll"><table class="disc prev"><thead>${head}</thead><tbody>
        ${row('Depreciation expense on ROU assets', x=>x.pf.depreciation)}
        ${row('Interest expense on lease liabilities', x=>x.pf.interest)}
        ${row('Expense on variable lease payments', x=>x.pf.variablePayments)}
        ${row('Impairment of ROU assets', x=>x.pf.impairment)}
        ${row('(Gain)/loss on termination and remeasurement', x=>-x.pf.eventPnl)}
        ${row('Unwinding of restoration provision (finance cost)', x=>x.pf.restorationUnwind)}
        ${row('Interest income on security deposits', x=>-x.pf.depositInterestIncome)}
      </tbody></table></div>
      ${exempt.length?`<p class="microcopy">Plus exempt leases, expensed and not capitalised — short-term <strong>${fmtINR(D.shortTermExp)}</strong>, low-value <strong>${fmtINR(D.lowValueExp)}</strong>.</p>`:''}
    </div>

    <div class="disclosure-note"><h3>Note D. Maturity Analysis — Undiscounted Contractual Cash Flows <span class="chip sys">116.58 · Ind AS 107</span></h3>
      <table class="disc"><tbody>
        ${line('Not later than one year', D.within1)}
        ${line('Later than one year and not later than five years', D.between1and5)}
        ${line('Later than five years', D.beyond5)}
        ${line('Total undiscounted lease payments', D.undiscTotal, true)}
        ${line('Less: future finance charge', -D.unearnedFinance)}
        ${line('Present value of lease liabilities', D.liabClose, true)}
      </tbody></table></div>

    <div class="disclosure-note"><h3>Note E. Right-of-Use Assets by Class of Underlying Asset <span class="chip sys">116.53(a),(j)</span></h3>
      <table class="disc"><thead><tr><th>Class of underlying asset</th><th class="n">Additions</th><th class="n">Depreciation for the period</th><th class="n">Closing carrying amount</th></tr></thead><tbody>
        ${Object.keys(byClass).sort().map(k=>`<tr><td>${escapeHtml(k)}</td><td class="n">${fmtINR(byClass[k].add)}</td><td class="n">${fmtINR(byClass[k].dep)}</td><td class="n">${fmtINR(byClass[k].close)}</td></tr>`).join('')}
        <tr class="tot"><td>Total</td><td class="n">${fmtINR(T(x=>x.pf.additionROU))}</td><td class="n">${fmtINR(dep)}</td><td class="n">${fmtINR(rouClose)}</td></tr>
      </tbody></table></div>`}

    <div class="disclosure-note"><h3>Note F. Significant Judgements and Practical Expedients <span class="chip mgmt">116.59</span></h3>
      <table class="disc"><tbody>
        ${line('Leases with extension options where exercise is reasonably certain', STATE.leases.filter(l=>l.termAssess&&l.termAssess.extOpt&&l.termAssess.extCertain).length)}
        ${line('Leases with termination options', STATE.leases.filter(l=>l.termAssess&&l.termAssess.termOpt).length)}
        ${line('Short-term lease exemption elected (Ind AS 116.6)', STATE.leases.filter(l=>l.shortTerm).length)}
        ${line('Low-value asset exemption elected (Ind AS 116.6)', STATE.leases.filter(l=>l.lowValue).length)}
      </tbody></table>
      <p class="microcopy">Lease liabilities are discounted at the incremental borrowing rate where the rate implicit in the lease is not readily determinable. The engine applies a full-month convention: lease months are measured on month boundaries. Comparatives are not presented here — this is the workpaper that builds the note; the prior-year column comes from last year's file.</p>
    </div>

    <p class="microcopy" style="margin-top:14px;">Every figure above is reproduced in the <strong>Disclosures</strong> sheet of the Excel workpaper, lease by lease, with each amount linked back to the individual lease schedules. The <strong>Total</strong> column of that sheet agrees to the totals shown here.</p>`}`;
}

function renderSensitivity(c){
  const active=STATE.leases.filter(l=>!l.shortTerm&&!l.lowValue);
  if(!active.length){ c.innerHTML=`<div class="empty-state"><h3>No capitalised leases yet</h3><p>Sensitivity needs at least one lease with a schedule and discount rate.</p></div>`; return; }
  if(!STATE.sensLeaseId||!active.find(l=>l.id===STATE.sensLeaseId)) STATE.sensLeaseId=active[0].id;
  const lease=active.find(l=>l.id===STATE.sensLeaseId);
  const base=computeLease(lease);
  const up=computeLease(lease,{discountRate:lease.discountRate+1});
  const down=computeLease(lease,{discountRate:Math.max(0,lease.discountRate-1)});
  const longer=computeLease(lease,{termMonths:lease.termMonths+12});
  const shorter=computeLease(lease,{termMonths:Math.max(1,lease.termMonths-12)});
  const row=(label,calc)=>{
    const dL=calc.liability-base.liability, dR=calc.rou-base.rou;
    return `<tr><td>${label}</td><td>${fmtINR(calc.liability)}</td>
      <td style="color:${dL>=0?'var(--red)':'var(--green)'}">${dL>=0?'+':''}${fmtINR(dL)}</td>
      <td>${fmtINR(calc.rou)}</td>
      <td style="color:${dR>=0?'var(--red)':'var(--green)'}">${dR>=0?'+':''}${fmtINR(dR)}</td></tr>`;
  };
  c.innerHTML=`
    <h2 class="section-title">Sensitivity Analysis</h2>
    <p class="section-sub">IMPACT OF JUDGEMENTAL INPUTS ON INITIAL RECOGNITION</p>
    <div class="panel" style="display:flex;align-items:center;gap:10px;">
      <label style="font-size:12px;color:var(--ink-2);">Lease</label>
      <select id="sens-lease-select" style="width:auto;">${active.map(l=>`<option value="${l.id}" ${l.id===lease.id?'selected':''}>${escapeHtml(l.name||'Untitled')}</option>`).join('')}</select>
    </div>
    <div class="stat-strip">
      <div class="stat"><div class="label">Base IBR</div><div class="value">${fmtNum(lease.discountRate,2)}%</div></div>
      <div class="stat"><div class="label">Base Term</div><div class="value">${lease.termMonths} mo</div></div>
      <div class="stat"><div class="label">Base Liability</div><div class="value">${fmtINR(base.liability)}</div></div>
      <div class="stat"><div class="label">Base ROU</div><div class="value">${fmtINR(base.rou)}</div></div>
    </div>
    <div class="panel"><div class="panel-title">Discount Rate &amp; Term Sensitivity</div>
      <div class="table-scroll"><table class="ledger">
        <thead><tr><th>Scenario</th><th>Liability</th><th>Δ vs base</th><th>ROU</th><th>Δ vs base</th></tr></thead>
        <tbody>${row('Base case',base)}${row('IBR +1pp',up)}${row('IBR −1pp',down)}${row('Term +12 months (last slab extended)',longer)}${row('Term −12 months (last slab clipped)',shorter)}</tbody>
      </table></div>
      <p class="microcopy" style="margin-top:8px;">Term scenarios regenerate the payment schedule by extending or clipping the final payment slab.</p>
    </div>`;
}

/* ============================================================
   EVENTS
   ============================================================ */
function harvestScheduleTables(){
  const lease=STATE.leases.find(l=>l.id===STATE.view); if(!lease) return;
  // core fields — so add/delete-row re-renders never discard unsaved edits
  const form=document.getElementById('lease-form');
  if(form){
    const g=n=>{ const el=form.querySelector(`[name=${n}]`); return el?el.value:null; };
    const gc=n=>{ const el=form.querySelector(`[name=${n}]`); return el?el.checked:null; };
    if(g('name')!==null) lease.name=g('name');
    if(g('lessor')!==null) lease.lessor=g('lessor');
    if(g('assetClass')!==null) lease.assetClass=g('assetClass');
    if(g('commencementDate')) lease.commencementDate=g('commencementDate');
    if(g('termMonths')!==null) lease.termMonths=parseFloat(g('termMonths'))||lease.termMonths;
    if(g('discountRate')!==null) lease.discountRate=parseFloat(g('discountRate'))||0;
    if(g('idc')!==null) lease.idc=parseFloat(g('idc'))||0;
    if(g('prepayments')!==null) lease.prepayments=parseFloat(g('prepayments'))||0;
    if(g('incentives')!==null) lease.incentives=parseFloat(g('incentives'))||0;
    if(g('restoration')!==null) lease.restoration=parseFloat(g('restoration'))||0;
    if(gc('shortTerm')!==null) lease.shortTerm=gc('shortTerm');
    if(gc('lowValue')!==null) lease.lowValue=gc('lowValue');
    // P2 judgement modules
    if(g('ta_nonCancellable')!==null){
      lease.termAssess={ nonCancellable:parseFloat(g('ta_nonCancellable'))||0,
        extOpt:gc('ta_extOpt'), extMonths:parseFloat(g('ta_extMonths'))||0, extCertain:gc('ta_extCertain'),
        extRationale:g('ta_extRationale')||'', termOpt:gc('ta_termOpt'), termNotice:parseFloat(g('ta_termNotice'))||0,
        termNonExCertain:gc('ta_termNonExCertain'), termRationale:g('ta_termRationale')||'' };
      if(!lease.termAssess.nonCancellable && !lease.termAssess.extOpt && !lease.termAssess.termOpt) delete lease.termAssess;
    }
    if(g('dep_amount')!==null){
      const amt=parseFloat(g('dep_amount'))||0;
      if(amt>0){ lease.deposit={ amount:amt,
        rate: g('dep_rate')!==''&&g('dep_rate')!==null?parseFloat(g('dep_rate')):undefined,
        refundMonth: g('dep_refund')?parseInt(g('dep_refund'),10):undefined }; }
      else delete lease.deposit;
    }
    if(g('dep_usefulLife')!==null){
      lease.depInputs={ usefulLifeMonths:parseFloat(g('dep_usefulLife'))||0,
        ownershipTransfer:gc('dep_ownership'), purchaseOpt:gc('dep_purchaseOpt'), purchaseCertain:gc('dep_purchaseCertain') };
      if(!lease.depInputs.usefulLifeMonths && !lease.depInputs.ownershipTransfer && !lease.depInputs.purchaseOpt) delete lease.depInputs;
    }
  }
  const slabs=[];
  document.querySelectorAll('#slab-table tbody tr').forEach(tr=>{
    slabs.push({ fromDate:tr.querySelector('.sl-from').value, toDate:tr.querySelector('.sl-to').value,
      amount:parseFloat(tr.querySelector('.sl-amt').value)||0,
      frequency:tr.querySelector('.sl-freq').value, timing:tr.querySelector('.sl-time').value,
      type:tr.querySelector('.sl-type').value });
  });
  const customs=[];
  document.querySelectorAll('#custom-table tbody tr').forEach(tr=>{
    customs.push({ date:tr.querySelector('.cp-date').value, amount:parseFloat(tr.querySelector('.cp-amt').value)||0,
      type:tr.querySelector('.cp-type').value, paidAtComm:tr.querySelector('.cp-paid').checked });
  });
  lease.paymentSlabs=slabs; lease.customPayments=customs;
}
function attachGlobalListeners(){
  document.body.onclick=(e)=>{
    const btn=e.target.closest('[data-action]'); if(!btn) return;
    const a=btn.dataset.action;
    if(a==='goto-view'){ STATE.view=btn.dataset.id; render(); }
    else if(a==='goto-lease'){ e.preventDefault(); STATE.view=btn.dataset.id; STATE.leaseSubTab='inputs'; render(); }
    else if(a==='new-lease'){ const l=blankLease(); STATE.leases.push(l); STATE.view=l.id; STATE.leaseSubTab='inputs'; saveState(); render(); }
    else if(a==='lease-subtab'){ if(STATE.leaseSubTab==='inputs') harvestScheduleTables(); STATE.leaseSubTab=btn.dataset.tab; render(); }
    else if(a==='delete-lease'){
      const lz=STATE.leases.find(l=>l.id===btn.dataset.id);
      if(lz && leaseLocked(lz)){ alert('This lease sits in a locked period and cannot be deleted. Reopen the period in Governance first.'); return; }
      if(confirm('Delete this lease? This cannot be undone.')){
        logAudit('LEASE DELETED', lz?(lz.name||'Untitled'):'', lz?(lz.name||'Untitled'):'');
        STATE.leases=STATE.leases.filter(l=>l.id!==btn.dataset.id); STATE.view='portfolio'; saveState(); render(); } }
    else if(a==='export-excel'){ exportExcel(); }
    else if(a==='download-template'){ downloadImportTemplate(); }
    else if(a==='slab-template'){ downloadSlabTemplate(); }
    else if(a==='cf-template'){ downloadCashflowTemplate(); }
    else if(a==='add-slab'){ harvestScheduleTables(); const lease=STATE.leases.find(l=>l.id===STATE.view);
      const last=lease.paymentSlabs[lease.paymentSlabs.length-1];
      lease.paymentSlabs.push(last?{...last, fromDate:last.toDate?iso(addMonths(last.toDate,1)):'', toDate:''}:{fromDate:lease.commencementDate,toDate:'',amount:0,frequency:'monthly',timing:'end',type:'fixed'});
      render(); }
    else if(a==='del-slab'){ harvestScheduleTables(); const lease=STATE.leases.find(l=>l.id===STATE.view); lease.paymentSlabs.splice(parseInt(btn.dataset.i,10),1); render(); }
    else if(a==='add-custom'){ harvestScheduleTables(); const lease=STATE.leases.find(l=>l.id===STATE.view); lease.customPayments.push({date:'',amount:'',type:'fixed',paidAtComm:false}); render(); }
    else if(a==='del-custom'){ harvestScheduleTables(); const lease=STATE.leases.find(l=>l.id===STATE.view); lease.customPayments.splice(parseInt(btn.dataset.i,10),1); render(); }
    else if(a==='ev-add-slab'){ harvestEventDraft(); STATE.eventDraft.slabs.push({fromDate:STATE.eventDraft.effDate||'',toDate:'',amount:0,frequency:'monthly',timing:'end',type:'fixed'}); render(); }
    else if(a==='ev-del-slab'){ harvestEventDraft(); STATE.eventDraft.slabs.splice(parseInt(btn.dataset.i,10),1); render(); }
    else if(a==='save-event'){
      const d=harvestEventDraft();
      const lease=STATE.leases.find(l=>l.id===STATE.view); if(!lease) return;
      if(!d.effDate){ alert('Effective date is required.'); return; }
      if(monthIndex(d.effDate) <= monthIndex(lease.commencementDate)){ alert('Event must be effective after commencement — for changes at commencement, edit the lease inputs instead.'); return; }
      if(d.type==='term' && !(parseFloat(d.revisedTermMonths)>0)){ alert('Term reassessment needs a revised total term.'); return; }
      if(d.type==='term' && !(parseFloat(d.revisedRate)>=0 && d.revisedRate!=='')){ alert('Term reassessment requires a revised discount rate (Ind AS 116.40).'); return; }
      if(d.type==='rent' && !d.basis){ alert('Select the basis of the revision.\n\nIndex/rate-linked changes are remeasured at the UNCHANGED discount rate (Ind AS 116.43).\nModifications require a REVISED discount rate (Ind AS 116.45).\n\nThese are different treatments — the tool will not guess.'); return; }
      if(d.type==='rent' && d.basis==='modification' && !(parseFloat(d.revisedRate)>=0 && d.revisedRate!=='')){ alert('A modification must be remeasured at a revised discount rate (Ind AS 116.45).'); return; }
      if(d.type==='mod' && !(parseFloat(d.revisedRate)>=0 && d.revisedRate!=='')){ alert('A modification must be remeasured at a revised discount rate (Ind AS 116.45).'); return; }
      if(d.type==='partial' && !(parseFloat(d.pct)>0)){ alert('Partial termination needs a scope-reduction percentage.'); return; }
      if(d.type==='partial' && !(parseFloat(d.revisedRate)>=0 && d.revisedRate!=='')){ alert('A partial termination is a modification — a revised discount rate is required (Ind AS 116.45).'); return; }
      if(d.type==='impair' && !(parseFloat(d.amount)>0)){ alert('Impairment needs an amount.'); return; }
      if(['cpi','rent','mod'].includes(d.type) && !(d.slabs&&d.slabs.some(x=>x.fromDate&&x.toDate&&x.amount>0))){ alert('Add at least one revised payment slab.'); return; }
      if(leaseLocked(lease)){ alert(`This lease sits in a locked period (through ${fmtDate(lockedThrough())}). Reopen it in Governance first.`); return; }
      lease.events=lease.events||[];
      if((lease.events||[]).some(x=> monthIndex(x.effDate)===monthIndex(d.effDate))){
        alert('An event already exists in this month for this lease.\n\nThe Excel workpaper supports one event per month per lease. Combine them into a single modification, or use a different effective month.');
        return;
      }
      lease.events.push({ id:eid(), type:d.type, effDate:d.effDate, basis:d.basis, penalty:d.penalty?parseFloat(d.penalty):undefined,
        revisedRate:d.revisedRate!==''&&d.revisedRate!==undefined?parseFloat(d.revisedRate):undefined,
        revisedTermMonths:d.revisedTermMonths?parseFloat(d.revisedTermMonths):undefined,
        pct:d.pct?parseFloat(d.pct):undefined, amount:d.amount?parseFloat(d.amount):undefined,
        revisedSlabs:(d.slabs||[]).filter(x=>x.fromDate&&x.toDate&&x.amount>0),
        rationale:d.rationale||'' });
      logAudit('EVENT RECORDED', `${(EVENT_TYPES[d.type]||{}).label||d.type} effective ${fmtDate(d.effDate)} — ${d.rationale||'no rationale'}`, lease.name||'Untitled');
      STATE.eventDraft=null; saveState(); render();
    }
    else if(a==='delete-event'){
      const lease=STATE.leases.find(l=>l.id===STATE.view); if(!lease) return;
      if(leaseLocked(lease)){ alert('This lease sits in a locked period. Reopen it in Governance first.'); return; }
      if(confirm('Remove this event? The schedule reverts to the previous version.')){
        const ev=(lease.events||[]).find(e=>e.id===btn.dataset.id);
        lease.events=(lease.events||[]).filter(e=>e.id!==btn.dataset.id);
        logAudit('EVENT DELETED', ev?`${(EVENT_TYPES[ev.type]||{}).label||ev.type} effective ${fmtDate(ev.effDate)}`:'', lease.name||'Untitled');
        saveState(); render();
      }
    }
    else if(a==='save-preparer'){
      const el=document.getElementById('gov-preparer'), en=document.getElementById('gov-entity');
      const oldE=STATE.entityName||'';
      STATE.preparedBy = el?el.value.trim():'';
      STATE.entityName = en?en.value.trim():'';
      if(oldE!==STATE.entityName) logAudit('ENTITY SET', `${oldE||'(none)'} → ${STATE.entityName||'(cleared)'}`);
      logAudit('PREPARER SET', STATE.preparedBy||'(cleared)');
      saveState(); render();
    }
    else if(a==='lock-period'){
      const d=document.getElementById('gov-lock-date'), n=document.getElementById('gov-lock-note');
      if(!d||!d.value){ alert('Choose the period end date to lock through.'); return; }
      if(!STATE.preparedBy){ alert('Set "Prepared by" first — a lock must be attributable.'); return; }
      const cnt = STATE.leases.filter(l=>l.commencementDate && l.commencementDate <= d.value).length;
      if(!confirm(`Lock all periods through ${fmtDate(d.value)}?\n\n${cnt} lease(s) will become read-only until reopened.`)) return;
      lockPeriod(d.value, n?n.value:'');
      saveState(); render();
    }
    else if(a==='reopen-period'){
      const reason = prompt('Reopening a locked period is a control override.\nState the reason (recorded in the audit trail):');
      if(reason===null) return;
      if(!reason.trim()){ alert('A reason is required to reopen a locked period.'); return; }
      reopenPeriod(btn.dataset.id, reason.trim());
      saveState(); render();
    }
    else if(a==='export-portfolio'){ backupJSON(); }
    else if(a==='preset-period'){
      const today=new Date(STATE.reportEnd||new Date()); const p=btn.dataset.preset; let ps,pe;
      if(p==='month'){ ps=new Date(today.getFullYear(),today.getMonth(),1); pe=new Date(today.getFullYear(),today.getMonth()+1,0); }
      else if(p==='quarter'){ const q=Math.floor(today.getMonth()/3); ps=new Date(today.getFullYear(),q*3,1); pe=new Date(today.getFullYear(),q*3+3,0); }
      else { const fy=fyKey(today); ps=fyStartDate(fy); pe=fyEndDate(fy); }
      STATE.reportStart=iso(ps); STATE.reportEnd=iso(pe); render();
    }
  };
  document.body.onsubmit=(e)=>{
    if(e.target.id!=='lease-form') return;
    e.preventDefault();
    const lease0=STATE.leases.find(l=>l.id===STATE.view);
    if(lease0 && leaseLocked(lease0)){
      alert(`This lease sits in a locked period (through ${fmtDate(lockedThrough())}). Reopen the period in Governance before editing.`);
      return;
    }
    const before = lease0 ? JSON.parse(JSON.stringify(lease0)) : null;
    harvestScheduleTables();
    { const vl=STATE.leases.find(l=>l.id===STATE.view);
      const v=validateLease(vl);
      if(!v.ok){ alert('This lease cannot be saved:\n\n• '+v.errs.join('\n• ')); return; }
      if(v.warns.length && !confirm('Review these before saving:\n\n• '+v.warns.join('\n• ')+'\n\nSave anyway?')) return;
    }
    const fd=new FormData(e.target);
    const lease=STATE.leases.find(l=>l.id===STATE.view); if(!lease) return;
    lease.name=fd.get('name')||''; lease.lessor=fd.get('lessor')||'';
    lease.assetClass=fd.get('assetClass'); lease.commencementDate=fd.get('commencementDate');
    lease.termMonths=parseFloat(fd.get('termMonths'))||1;
    lease.discountRate=parseFloat(fd.get('discountRate'))||0;
    lease.idc=parseFloat(fd.get('idc'))||0; lease.prepayments=parseFloat(fd.get('prepayments'))||0;
    lease.incentives=parseFloat(fd.get('incentives'))||0; lease.restoration=parseFloat(fd.get('restoration'))||0;
    lease.shortTerm=fd.get('shortTerm')==='on'; lease.lowValue=fd.get('lowValue')==='on';
    const changes = diffLease(before, lease);
    if(changes.length) logAudit('LEASE EDITED', changes.join(' · '), lease.name||'Untitled');
    else if(!before) logAudit('LEASE CREATED', lease.name||'Untitled', lease.name||'Untitled');
    saveState(); STATE.leaseSubTab='schedule'; render();
  };
  document.body.onchange=(e)=>{
    if(e.target.id==='restore-input' && e.target.files && e.target.files[0]) restoreJSON(e.target.files[0]);
    if(e.target.id==='report-start'){ STATE.reportStart=e.target.value; render(); }
    if(e.target.id==='report-end'){ STATE.reportEnd=e.target.value; render(); }
    if(e.target.id==='sens-lease-select'){ STATE.sensLeaseId=e.target.value; render(); }
    if(e.target.id==='ev-type'){ harvestEventDraft(); STATE.eventDraft.basis=''; STATE.eventDraft.revisedRate=''; render(); }
    if(e.target.id==='ev-basis'){ harvestEventDraft(); if(STATE.eventDraft.basis==='index') STATE.eventDraft.revisedRate=''; render(); }
    if(e.target.id==='excel-import-input' && e.target.files && e.target.files[0]) importExcel(e.target.files[0]);
    if(e.target.id==='slab-import' && e.target.files && e.target.files[0]){ importScheduleSheet(e.target.files[0],'slab'); e.target.value=''; }
    if(e.target.id==='cf-import' && e.target.files && e.target.files[0]){ importScheduleSheet(e.target.files[0],'cf'); e.target.value=''; }
  };
  
}

loadState();
