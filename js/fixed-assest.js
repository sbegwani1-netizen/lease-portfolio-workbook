"use strict";
/* =====================================================================
   Note Zero FAR & Control App v2 — Phase 1 (Foundation)
   Data model · controlled masters · dual-book engine · persistence
   Everything derived, nothing hard-punched, nothing hard-deleted.
   ===================================================================== */

/* ---------------- pure helpers ---------------- */
const pd=s=>{const[a,b,c]=String(s).split("-").map(Number);return new Date(Date.UTC(a,b-1,c));};
const iso=d=>d.toISOString().slice(0,10);
const fyEndOf=d=>d.getUTCMonth()>=3?d.getUTCFullYear()+1:d.getUTCFullYear();
const fyB=y=>({start:new Date(Date.UTC(y-1,3,1)),end:new Date(Date.UTC(y,2,31))});
const daysI=(a,b)=>Math.round((b-a)/864e5)+1;
const fyL=y=>`FY ${y-1}-${String(y).slice(2)}`;
function fmt(n){ if(n==null||isNaN(n))return "–"; n=Math.round(n); if(n===0)return "–";
  const neg=n<0; n=Math.abs(n);
  let s=String(n),l3=s.slice(-3),r=s.slice(0,-3); if(r)l3=","+l3;
  r=r.replace(/\B(?=(\d{2})+(?!\d))/g,",");
  const v="₹"+r+l3; return neg?"("+v+")":v; }
const esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));

/* ---------------- default masters ---------------- */
function defaultMasters(){ return {
 blocks:[
  {id:"B-BLD10",name:"Buildings (10%)",rate:0.10,addlElig:false},
  {id:"B-FUR10",name:"Furniture & fittings (10%)",rate:0.10,addlElig:false},
  {id:"B-PM15",name:"Plant & machinery — general (15%)",rate:0.15,addlElig:true},
  {id:"B-CAR15",name:"Motor cars (15%)",rate:0.15,addlElig:false},
  {id:"B-COMP40",name:"Computers incl. software (40%)",rate:0.40,addlElig:false},
  {id:"B-INT25",name:"Intangibles (25%)",rate:0.25,addlElig:false}],
 classes:[
  {id:"C-BLD-RCC",name:"Buildings — RCC frame",schLife:60,method:"SLM",residualPct:5,itBlockId:"B-BLD10",threshold:5000,bandMin:30,bandMax:80,shiftEligible:false,lhi:false},
  {id:"C-BLD-FCT",name:"Factory buildings",schLife:30,method:"SLM",residualPct:5,itBlockId:"B-BLD10",threshold:5000,bandMin:15,bandMax:45,shiftEligible:false,lhi:false},
  {id:"C-LHI",name:"Leasehold improvements",schLife:10,method:"SLM",residualPct:0,itBlockId:"B-BLD10",threshold:5000,bandMin:1,bandMax:15,shiftEligible:false,lhi:true},
  {id:"C-PM",name:"Plant & machinery — general",schLife:15,method:"SLM",residualPct:5,itBlockId:"B-PM15",threshold:5000,bandMin:5,bandMax:40,shiftEligible:true,lhi:false},
  {id:"C-FUR",name:"Furniture & fittings",schLife:10,method:"SLM",residualPct:5,itBlockId:"B-FUR10",threshold:5000,bandMin:3,bandMax:20,shiftEligible:false,lhi:false},
  {id:"C-ELEC",name:"Electrical installations",schLife:10,method:"SLM",residualPct:5,itBlockId:"B-PM15",threshold:5000,bandMin:3,bandMax:20,shiftEligible:false,lhi:false},
  {id:"C-OFF",name:"Office equipment",schLife:5,method:"SLM",residualPct:5,itBlockId:"B-PM15",threshold:5000,bandMin:2,bandMax:10,shiftEligible:false,lhi:false},
  {id:"C-CMP-EU",name:"Computers — end user",schLife:3,method:"WDV",residualPct:5,itBlockId:"B-COMP40",threshold:5000,bandMin:2,bandMax:6,shiftEligible:false,lhi:false},
  {id:"C-CMP-SRV",name:"Computers — servers & networks",schLife:6,method:"SLM",residualPct:5,itBlockId:"B-COMP40",threshold:5000,bandMin:3,bandMax:10,shiftEligible:false,lhi:false},
  {id:"C-CAR",name:"Motor vehicles — cars",schLife:8,method:"WDV",residualPct:5,itBlockId:"B-CAR15",threshold:5000,bandMin:4,bandMax:12,shiftEligible:false,lhi:false}],
 stores:[{id:"S-HOLD",code:"HOLD",name:"Capital store / holding",type:"holding"}]
};}

function freshState(){ return {version:2,seq:1000,
 settings:{entity:"Demo Entity Private Limited",holdingAgeDays:90},
 masters:defaultMasters(),leases:[],assets:[],audit:[]}; }

/* ---------------- policy resolution ---------------- */
function clsOf(st,a){return st.masters.classes.find(c=>c.id===a.classId)||null;}
function resolvePolicy(st,a){
  const c=clsOf(st,a)||{schLife:10,method:"SLM",residualPct:5,itBlockId:null,shiftEligible:false,threshold:5000,bandMin:1,bandMax:100,lhi:false};
  const pol={life:a.life!=null&&a.life!==""?+a.life:c.schLife,
    method:a.method||c.method,
    residualPct:a.residualPct!=null&&a.residualPct!==""?+a.residualPct:c.residualPct,
    itBlockId:a.itBlockId||c.itBlockId,
    shiftEligible:!!c.shiftEligible,threshold:c.threshold,band:[c.bandMin,c.bandMax],lhi:!!c.lhi};
  pol.overrides=[];
  if(a.life!=null&&a.life!==""&&+a.life!==c.schLife)pol.overrides.push("life");
  if(a.method&&a.method!==c.method)pol.overrides.push("method");
  if(a.residualPct!=null&&a.residualPct!==""&&+a.residualPct!==c.residualPct)pol.overrides.push("residual");
  if(a.itBlockId&&a.itBlockId!==c.itBlockId)pol.overrides.push("IT block");
  return pol;
}
/* leasehold cap: life limited to remaining lease term at put-to-use */
function leaseCappedLife(life,ptuDate,lease){
  if(!lease||!lease.endDate)return life;
  const rem=daysI(pd(ptuDate),pd(lease.endDate))/365;
  if(rem<=0)return 0.5;
  return Math.min(life,Math.round(rem*100)/100);
}

/* ---------------- Companies Act / Ind AS book (asset-level) ---------------- */
function unitsOf(st,a){
  const pol=resolvePolicy(st,a);
  const lease=a.leaseId?st.leases.find(l=>l.id===a.leaseId):null;
  const capLife=l=>pol.lhi?leaseCappedLife(l,a.ptuDate,lease):l;
  const base={residualPct:pol.residualPct,shift:a.shift||"single",shiftEligible:pol.shiftEligible,
    method:pol.method,ptuDate:a.ptuDate,disposalDate:a.disposalDate,revisions:a.revisions||[]};
  if(a.components&&a.components.length){
    const units=a.components.map(c=>({name:c.desc,cost:+c.cost,life:capLife(+c.life),
      method:c.method||base.method,residualPct:c.residualPct!=null?+c.residualPct:base.residualPct,
      shift:base.shift,shiftEligible:base.shiftEligible,ptuDate:base.ptuDate,disposalDate:base.disposalDate,revisions:base.revisions}));
    const rem=a.cost-a.components.reduce((s,c)=>s+ +c.cost,0);
    if(rem>1)units.push({name:"Balance of asset",cost:rem,life:capLife(pol.life),...base});
    return units;
  }
  return [{name:a.desc,cost:+a.cost,life:capLife(pol.life),...base}];
}
/* timeline with change-in-estimate (Ind AS 8: prospective — carrying over revised remaining life) */
function coTimeline(u,upto){
  const cost=u.cost; if(!u.life||cost<=0)return {rows:[],capEnd:fyEndOf(pd(u.ptuDate)),nodep:true};
  let resPct=u.residualPct||0,res=cost*resPct/100,m=u.method;
  const shiftF=!u.shiftEligible?1:(u.shift==="triple"?2:u.shift==="double"?1.5:1);
  const cap=pd(u.ptuDate),disp=u.disposalDate?pd(u.disposalDate):null,capEnd=fyEndOf(cap);
  let slm=(cost-res)/u.life;
  let wr=1-Math.pow(Math.max(res,cost*.001)/cost,1/u.life);
  const rows=[];let acc=0;
  for(let y=capEnd;y<=upto;y++){
    const rev=(u.revisions||[]).find(r=>+r.fromFY===y);
    if(rev){ if(rev.residualPct!=null&&rev.residualPct!=="")
        {resPct=+rev.residualPct;res=cost*resPct/100;}
      if(rev.method)m=rev.method;
      const base=cost-acc,rl=Math.max(+rev.remLife,0.25);
      slm=Math.max((base-res)/rl,0);
      wr=base>res?1-Math.pow(Math.max(res,base*.001)/base,1/rl):0;
    }
    const {start,end}=fyB(y);
    const aS=cap>start?cap:start,aE=disp&&disp<end?disp:end;
    let dep=0;
    if(aE>=aS&&acc<cost-res-.01){
      const frac=Math.min(daysI(aS,aE)/365,1);
      dep=(m==="WDV"?(cost-acc)*wr:slm)*frac*shiftF;
      if(acc+dep>cost-res)dep=cost-res-acc;
    }
    const aO=acc;acc+=dep;
    rows.push({y,accOpen:aO,dep,accClose:acc,netClose:cost-acc,dispFY:!!disp&&disp>=start&&disp<=end});
  }
  return {rows,capEnd};
}
function assetCoFY(st,a,y){
  if(a.discarded)return {dep:0,net:0,live:false,units:[]};
  if(a.disposalDate&&pd(a.disposalDate)<fyB(y).start)return {dep:0,net:0,live:false,units:[],gone:true};
  let dep=0,net=0,live=false;
  const units=unitsOf(st,a).map(u=>{
    const tl=coTimeline(u,y);
    if(tl.nodep){const inSvc=tl.capEnd<=y;if(inSvc){net+=u.cost;live=true;}return {u,tr:null,nodep:true};}
    const tr=tl.rows.find(r=>r.y===y);
    if(tr){dep+=tr.dep;net+=tr.netClose;live=true;}
    return {u,tr,capEnd:tl.capEnd};
  });
  return {dep,net,live,units};
}
/* per-class Companies statement for one FY */
function coStatement(st,y){
  const g={};
  for(const a of st.assets){
    if(a.discarded)continue;
    if(a.disposalDate&&pd(a.disposalDate)<fyB(y).start)continue;
    const c=clsOf(st,a);const key=c?c.name:"(unmapped)";
    const b=g[key]=g[key]||{gO:0,add:0,del:0,dO:0,dY:0,dD:0};
    for(const u of unitsOf(st,a)){
      const tl=coTimeline(u,y);
      if(tl.nodep){if(tl.capEnd<y)b.gO+=u.cost;if(tl.capEnd===y)b.add+=u.cost;continue;}
      const tr=tl.rows.find(r=>r.y===y);if(!tr)continue;
      if(tl.capEnd<y){b.gO+=u.cost;b.dO+=tr.accOpen;}
      if(tl.capEnd===y)b.add+=u.cost;
      if(tr.dispFY){b.del+=u.cost;b.dD+=tr.accClose;}
      b.dY+=tr.dep;
    }
  }
  const rows=Object.entries(g).map(([cls,b])=>{
    const gC=b.gO+b.add-b.del,dC=b.dO+b.dY-b.dD;
    return {cls,...b,gC,dC,nO:b.gO-b.dO,nC:gC-dC};
  }).sort((x,z)=>x.cls.localeCompare(z.cls));
  const tot={};rows.forEach(r=>["gO","add","del","gC","dO","dY","dD","dC","nO","nC"].forEach(k=>tot[k]=(tot[k]||0)+r[k]));
  return {rows,tot};
}
/* gain/loss on a disposed asset (Companies book) */
function coDisposalGain(st,a){
  if(!a.disposalDate)return null;
  const y=fyEndOf(pd(a.disposalDate));
  let carrying=0;
  for(const u of unitsOf(st,a)){
    const tl=coTimeline(u,y);
    const tr=tl.rows.find(r=>r.y===y);
    carrying+= tr?tr.netClose:(tl.nodep&&tl.capEnd<=y?u.cost:0);
  }
  return {carrying,sale:+(a.saleValue||0),gain:+(a.saleValue||0)-carrying,fy:y};
}

/* ---------------- Income-tax book (s.32, block-level) ---------------- */
function itStatement(st,upto){
  const assets=st.assets.filter(a=>!a.discarded);
  if(!assets.length)return {years:{},order:[]};
  let minY=Infinity;
  assets.forEach(a=>{minY=Math.min(minY,fyEndOf(pd(a.ptuDate)));});
  const blocks=st.masters.blocks;
  const years={};let prev=null;
  for(let y=minY;y<=upto;y++){
    const yr={};years[y]=yr;
    for(const b of blocks){
      const open=prev&&prev[b.id]?prev[b.id].close:0;
      let addF=0,addH=0,addFel=0,addHel=0,del=0;
      for(const a of assets){
        const pol=resolvePolicy(st,a);
        if(pol.itBlockId!==b.id)continue;
        const ptu=pd(a.ptuDate);
        if(fyEndOf(ptu)===y){
          const d=daysI(ptu,fyB(y).end);
          const full=d>=180;
          if(full)addF+=+a.cost;else addH+=+a.cost;
          if(a.itAddl&&b.addlElig){if(full)addFel+=+a.cost;else addHel+=+a.cost;}
        }
        if(a.disposalDate&&fyEndOf(pd(a.disposalDate))===y)del+=+(a.saleValue||0);
      }
      const adjusted=open+addF+addH-del;
      let dep=0,addl=0,stcg=0,stcl=false,close=0;
      if(adjusted<=0){stcg=-adjusted;close=0;}
      else{
        const baseH=Math.min(addH,adjusted),baseF=adjusted-baseH;
        dep=b.rate*baseF+b.rate/2*baseH;
        addl=Math.min(0.20*addFel+0.10*addHel,Math.max(adjusted-dep,0));
        close=adjusted-dep-addl;
        const remaining=assets.some(a=>{
          const pol=resolvePolicy(st,a);
          if(pol.itBlockId!==b.id)return false;
          if(fyEndOf(pd(a.ptuDate))>y)return false;
          if(a.disposalDate&&fyEndOf(pd(a.disposalDate))<=y)return false;
          return true;});
        if(!remaining&&close>0)stcl=true;
      }
      yr[b.id]={open,addF,addH,del,adjusted,dep,addl,close,stcg,stcl};
    }
    prev=yr;
  }
  return {years,order:blocks.map(b=>b.id)};
}

/* ---------------- ids, audit, integrity ---------------- */
function nextAssetId(st){st.seq+=1;return "NZ-"+String(st.seq).padStart(5,"0");}
function logA(st,action,detail){st.audit.push({ts:new Date().toISOString().slice(0,19).replace("T"," "),action,detail});}
function componentCheck(a){
  if(!a.components||!a.components.length)return null;
  const s=a.components.reduce((t,c)=>t+ +c.cost,0);
  return s>+a.cost+0.5?{over:s-+a.cost}:null;
}
function lifeBandCheck(st,a){
  const pol=resolvePolicy(st,a);
  if(pol.lhi)return null;
  if(pol.life<pol.band[0]||pol.life>pol.band[1])return {life:pol.life,band:pol.band};
  return null;
}

/* ---------------- serialisation ---------------- */
function serializeState(st){return JSON.stringify({app:"notezero-far",version:st.version,exportedAt:new Date().toISOString(),state:st});}
function deserializeState(txt){
  const j=JSON.parse(txt);
  if(!j||j.app!=="notezero-far"||!j.state||j.state.version!==2)throw new Error("Not a Note Zero FAR v2 dataset");
  const st=j.state;
  ["masters","assets","leases","audit","settings"].forEach(k=>{if(!(k in st))throw new Error("Dataset missing "+k);});
  return st;
}

/* ---------------- persistence (IndexedDB → memory fallback) ---------------- */
const PERSIST={mode:"memory",db:null};
function persistInit(done){
  try{
    if(typeof indexedDB==="undefined"){done();return;}
    const rq=indexedDB.open("notezero-far-v2",1);
    rq.onupgradeneeded=e=>e.target.result.createObjectStore("kv");
    rq.onsuccess=e=>{PERSIST.db=e.target.result;PERSIST.mode="idb";
      try{
        const tx=PERSIST.db.transaction("kv","readonly").objectStore("kv").get("state");
        tx.onsuccess=()=>{if(tx.result){try{S=deserializeState(tx.result);}catch(err){}}done();};
        tx.onerror=()=>done();
      }catch(err){done();}
    };
    rq.onerror=()=>done();
  }catch(e){done();}
}
let saveT=null;
function persistSave(){
  if(PERSIST.mode!=="idb")return;
  clearTimeout(saveT);
  saveT=setTimeout(()=>{try{PERSIST.db.transaction("kv","readwrite").objectStore("kv").put(serializeState(S),"state");}catch(e){}},400);
}
function commit(){persistSave();render();}

/* ---------------- demo dataset ---------------- */
function demoData(st){
  st.settings.entity="Cosmo Retail Demo Pvt Ltd";
  st.masters.stores.push(
    {id:"S-PKS",code:"PKS",name:"Park Street store",type:"store"},
    {id:"S-HWH",code:"HWH",name:"Howrah store",type:"store"});
  st.leases.push({id:"L-1",name:"Park Street premises",storeId:"S-PKS",startDate:"2023-07-01",endDate:"2028-06-30",source:"manual"});
  const add=(o)=>{o.id=nextAssetId(st);o.status="active";st.assets.push(o);};
  add({tag:"PKS-FIT-01",desc:"Store fit-out — Park Street",classId:"C-LHI",storeId:"S-PKS",leaseId:"L-1",
    supplier:"Interio Projects",billNo:"IP/223",billDate:"2023-07-20",ptuDate:"2023-08-01",qty:1,unit:"job",cost:2400000});
  add({tag:"PKS-HVAC-01",desc:"HVAC system — Park Street",classId:"C-PM",storeId:"S-PKS",
    supplier:"Coolair",billNo:"CA/88",billDate:"2023-08-05",ptuDate:"2023-08-20",qty:1,unit:"set",cost:1000000,
    components:[{desc:"Chiller unit",cost:600000,life:10},{desc:"Ducting",cost:300000,life:15}]});
  add({tag:"PKS-RACK-01",desc:"Racking & fixtures — Park Street",classId:"C-FUR",storeId:"S-PKS",
    supplier:"Storewell",billNo:"SW/412",billDate:"2023-09-01",ptuDate:"2023-09-15",qty:40,unit:"bays",cost:850000});
  add({tag:"PKS-POS-01",desc:"POS terminals — Park Street",classId:"C-CMP-EU",storeId:"S-PKS",
    supplier:"Posiflex",billNo:"PF/91",billDate:"2024-11-10",ptuDate:"2024-11-20",qty:6,unit:"nos",cost:360000,itAddl:false});
  add({tag:"HWH-CCTV-01",desc:"CCTV & security — Howrah",classId:"C-ELEC",storeId:"S-HWH",
    supplier:"SecureVision",billNo:"SV/33",billDate:"2022-04-28",ptuDate:"2022-05-10",qty:1,unit:"set",cost:220000});
  add({tag:"VAN-01",desc:"Delivery van",classId:"C-CAR",storeId:"S-HOLD",
    supplier:"Autohub",billNo:"AH/7",billDate:"2021-06-25",ptuDate:"2021-07-01",qty:1,unit:"no",cost:980000,
    revisions:[{fromFY:2026,remLife:3}]});
  add({tag:"SGN-OLD",desc:"Old signage (disposed)",classId:"C-PM",storeId:"S-PKS",
    supplier:"SignCo",billNo:"SC/2",billDate:"2019-03-20",ptuDate:"2019-04-01",qty:1,unit:"set",cost:150000,
    disposalDate:"2024-10-10",saleValue:20000,status:"disposed"});
  add({tag:"OFF-WC-01",desc:"Water cooler",classId:"C-OFF",storeId:"S-HWH",
    supplier:"AquaServe",billNo:"AQ/5",billDate:"2024-04-02",ptuDate:"2024-04-05",qty:1,unit:"no",cost:4800});
  logA(st,"Demo","Demo dataset loaded (2 stores, 1 lease, 8 assets)");
}

/* =====================================================================
   UI  (Phase 1 surface)
   ===================================================================== */
let S=freshState();
const TABS=[["dash","Dashboard"],["reg","Register"],["masters","Masters"],["leases","Leases"],
 ["books","Books (dual)"],["data","Data & control"],["scope","Scope & limitations"]];
const UI={tab:"dash",fy:2026,form:null,edit:null,arm:null,sel:{}};
const YEARS=[2022,2023,2024,2025,2026,2027];

const fld=(id,l,t,v,extra)=>`<label class="field"><span>${l}</span><input id="${id}" type="${t}" value="${esc(v)}" ${extra||""}></label>`;
const fsel=(id,l,opts,v)=>`<label class="field"><span>${l}</span><select id="${id}">${opts.map(o=>`<option value="${esc(o[0])}" ${o[0]===v?"selected":""}>${esc(o[1])}</option>`).join("")}</select></label>`;

function vDash(){
  const y=UI.fy,co=coStatement(S,y),it=itStatement(S,y);
  const ity=it.years[y]||{};
  let itDep=0,itClose=0,stcgN=0;
  Object.values(ity).forEach(r=>{itDep+=r.dep+r.addl;itClose+=r.close;if(r.stcg>0)stcgN++;});
  const holding=S.assets.filter(a=>!a.discarded&&!a.disposalDate&&(S.masters.stores.find(s=>s.id===a.storeId)||{}).type==="holding");
  const ovr=S.assets.filter(a=>!a.discarded&&resolvePolicy(S,a).overrides.length);
  return `<div class="kpis">
   <div class="kpi"><div class="l1">Companies book — net block</div><div class="v">${fmt(co.tot.nC||0)}</div><div class="s">dep ${fyL(y)}: ${fmt(co.tot.dY||0)}</div></div>
   <div class="kpi"><div class="l1">IT book — closing WDV</div><div class="v">${fmt(itClose)}</div><div class="s">s.32 dep: ${fmt(itDep)}</div></div>
   <div class="kpi"><div class="l1">Book difference (dep)</div><div class="v">${fmt((co.tot.dY||0)-itDep)}</div><div class="s">feeds deferred tax</div></div>
   <div class="kpi ${holding.length?"":""}" style="${holding.length?"border-left:3px solid var(--amber)":""}"><div class="l1">In holding location</div><div class="v">${holding.length}</div><div class="s">to allocate to stores</div></div>
   <div class="kpi" style="${ovr.length?"border-left:3px solid var(--amber)":""}"><div class="l1">Policy overrides</div><div class="v">${ovr.length}</div><div class="s">lines deviating from class policy</div></div>
   <div class="kpi" style="${stcgN?"border-left:3px solid var(--red)":""}"><div class="l1">s.50 events</div><div class="v">${stcgN}</div><div class="s">block STCG flags ${fyL(y)}</div></div>
  </div>
  <div class="card"><div class="ch"><span class="ct">Phase status</span><span class="cs">v2 build — Phase 1 of 5 live</span></div>
   <div class="np">Live now: data model with immutable AssetIDs, controlled masters with policy-driven depreciation, dual-book engine (Schedule II asset-level + s.32 block-level with the 180-day rule and s.50 flags), change-in-estimate (Ind AS 8, prospective), leasehold life caps from the lease master, component accounting, soft discard, audit log, IndexedDB persistence with JSON hand-off. Coming: P2 import + Exception Engine A–F · P3 movement events, roll-forward, GL tie-out, period lock, maker-checker · P4 PV/QR, impairment, revaluation · P5 disclosure suite + styled workpaper + adversarial audit.</div></div>`;
}

function vReg(){
  const y=UI.fy;
  const selN=Object.keys(UI.sel).filter(k=>UI.sel[k]).length;
  let rows="";
  for(const a of S.assets){
    const pol=resolvePolicy(S,a),r=assetCoFY(S,a,y),cls=clsOf(S,a),store=S.masters.stores.find(s=>s.id===a.storeId);
    const below=+a.cost<pol.threshold&&!a.components;
    const band=lifeBandCheck(S,a);
    const gl=a.disposalDate?coDisposalGain(S,a):null;
    rows+=`<tr${a.discarded?' style="opacity:.55"':""}>
     <td style="width:24px"><input type="checkbox" data-act="sel" data-id="${a.id}" ${UI.sel[a.id]?"checked":""}></td>
     <td class="l"><b>${esc(a.desc)}</b>${a.discarded?' <span class="badge b-bad">Discarded</span>':""}${a.disposalDate?' <span class="badge b-warn">Disposed</span>':""}
       <div style="font-size:10.5px;color:var(--sub);font-family:'JetBrains Mono'">${a.id} · ${esc(a.tag||"–")}</div></td>
     <td class="l" style="font-size:11.5px;color:var(--sub)">${esc(cls?cls.name:"(unmapped)")}${pol.overrides.length?`<div class="ovr">override: ${pol.overrides.join(", ")}</div>`:""}${below?'<div><span class="badge b-info">below threshold</span></div>':""}${band?`<div><span class="badge b-warn">life ${band.life}y outside band ${band.band[0]}–${band.band[1]}</span></div>`:""}</td>
     <td class="l" style="font-size:11.5px">${esc(store?store.name:"–")}${store&&store.type==="holding"?' <span class="badge b-warn">holding</span>':""}</td>
     <td>${esc(a.ptuDate||"–")}</td>
     <td>${a.components&&a.components.length?`<span style="color:var(--blue);font-weight:600">${unitsOf(S,a).length} parts</span>`:pol.life+"y · "+pol.method}</td>
     <td>${fmt(a.cost)}</td>
     <td style="color:var(--red)">${r.live?fmt(r.dep):"–"}</td>
     <td style="color:var(--blue);font-weight:600">${r.live?fmt(r.net):"–"}</td>
     <td class="l">${gl?`<span class="badge ${gl.gain>=0?"b-ok":"b-bad"}">${gl.gain>=0?"Gain":"Loss"} ${fmt(Math.abs(gl.gain))}</span>`:`<button class="btn plain" style="padding:4px 9px;font-size:11px" data-act="edit" data-id="${a.id}">Edit</button>`}</td></tr>`;
  }
  const nD=S.assets.filter(a=>UI.sel[a.id]&&a.discarded).length;
  const nA=S.assets.filter(a=>UI.sel[a.id]&&!a.discarded).length;
  return `<div class="card"><div class="ch"><div><span class="ct">Asset register</span><div class="cs">${S.assets.length} lines · policy-driven · derived for ${fyL(y)}</div></div>
   <div style="display:flex;gap:8px">
    ${nA?`<button class="btn ${UI.arm?"danger":"plain"}" data-act="${UI.arm?"delGo":"delArm"}" style="${UI.arm?"":"color:var(--red);border-color:var(--red)"}">${UI.arm?"Confirm discard "+nA:"Discard ("+nA+")"}</button>`:""}
    ${nD?`<button class="btn ghost" data-act="restGo">Restore (${nD})</button>`:""}
    <button class="btn" data-act="new">+ Add asset</button></div></div>
   <div class="scroll"><table><thead><tr><th></th><th class="l">Asset</th><th class="l">Class / flags</th><th class="l">Store</th><th>Put to use</th><th>Basis</th><th>Cost</th><th>Dep ${fyL(y)}</th><th>Net</th><th class="l"></th></tr></thead>
   <tbody>${rows||'<tr><td class="l" colspan="10">Register empty — add assets or load the demo dataset from Data & control.</td></tr>'}</tbody></table></div></div>
   ${UI.form==="asset"?assetForm():""}`;
}
function assetForm(){
  const a=UI.edit?S.assets.find(x=>x.id===UI.edit):{};
  const cls=S.masters.classes.map(c=>[c.id,c.name]);
  const stores=S.masters.stores.map(s=>[s.id,s.name]);
  const leases=[["",""],...S.leases.map(l=>[l.id,l.name])];
  const blocks=[["","(from class policy)"],...S.masters.blocks.map(b=>[b.id,b.name])];
  const comps=(a.components||[]).map((c,i)=>`<tr><td class="l">${esc(c.desc)}</td><td>${fmt(c.cost)}</td><td>${c.life}y</td>
    <td class="l"><button class="btn plain" style="padding:3px 8px;font-size:10.5px" data-act="compDel" data-i="${i}">remove</button></td></tr>`).join("");
  const revs=(a.revisions||[]).map((r,i)=>`<tr><td class="l">from ${fyL(+r.fromFY)}</td><td>rem. life ${r.remLife}y</td><td>${r.residualPct!=null&&r.residualPct!==""?"res "+r.residualPct+"%":"–"}</td>
    <td class="l"><button class="btn plain" style="padding:3px 8px;font-size:10.5px" data-act="revDel" data-i="${i}">remove</button></td></tr>`).join("");
  return `<div class="card" style="border-color:var(--blue)"><div class="ch"><span class="ct">${a.id?"Edit "+a.id:"New asset"}</span>
    <span class="cs">life / method / residual / IT block derive from class policy — fill only to override (reason required)</span></div>
   <div class="fgrid">
    ${fld("f_desc","Description","text",a.desc||"")}
    ${fld("f_tag","Tag no.","text",a.tag||"")}
    ${fsel("f_cls","Asset class",cls,a.classId||cls[0][0])}
    ${fsel("f_store","Store / location",stores,a.storeId||stores[0][0])}
    ${fld("f_sup","Supplier","text",a.supplier||"")}
    ${fld("f_bill","Bill no.","text",a.billNo||"")}
    ${fld("f_bdate","Bill date","date",a.billDate||"")}
    ${fld("f_ptu","Put-to-use date","date",a.ptuDate||"")}
    ${fld("f_qty","Qty","number",a.qty!=null?a.qty:1)}
    ${fld("f_unit","Unit","text",a.unit||"nos")}
    ${fld("f_cost","Cost (₹)","number",a.cost!=null?a.cost:"")}
    ${fld("f_life","Life override (yrs)","number",a.life!=null?a.life:"")}
    ${fsel("f_method","Method override",[["","(policy)"],["SLM","SLM"],["WDV","WDV"]],a.method||"")}
    ${fld("f_res","Residual % override","number",a.residualPct!=null?a.residualPct:"")}
    ${fsel("f_shift","Shift usage",[["single","Single"],["double","Double"],["triple","Triple"]],a.shift||"single")}
    ${fsel("f_lease","Linked lease (LHI)",leases,a.leaseId||"")}
    ${fsel("f_itb","IT block override",blocks,a.itBlockId||"")}
    ${fsel("f_addl","Addl. dep eligible (s.32(1)(iia))",[["no","No"],["yes","Yes"]],a.itAddl?"yes":"no")}
    ${fld("f_disp","Disposal date","date",a.disposalDate||"")}
    ${fld("f_sale","Sale value (₹)","number",a.saleValue!=null?a.saleValue:"")}
    ${fld("f_reason","Override reason","text",(a.override&&a.override.reason)||"")}
   </div>
   <div class="mini"><div class="mt">Components (separate lives — Sch II Part A / Ind AS 16.43)</div>
    <table><tbody>${comps||'<tr><td class="l" style="color:var(--sub)">none — asset depreciates as one unit</td></tr>'}</tbody></table>
    <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
     <input id="c_desc" placeholder="Component" style="width:160px"><input id="c_cost" type="number" placeholder="Cost" style="width:110px"><input id="c_life" type="number" placeholder="Life yrs" style="width:90px">
     <button class="btn ghost" data-act="compAdd">+ component</button></div></div>
   <div class="mini"><div class="mt">Useful-life revisions (Ind AS 8 — prospective)</div>
    <table><tbody>${revs||'<tr><td class="l" style="color:var(--sub)">none</td></tr>'}</tbody></table>
    <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
     <select id="r_fy">${YEARS.map(z=>`<option value="${z}">${fyL(z)}</option>`).join("")}</select>
     <input id="r_rem" type="number" placeholder="Remaining life" style="width:130px"><input id="r_res" type="number" placeholder="Residual % (opt)" style="width:130px">
     <button class="btn ghost" data-act="revAdd">+ revision</button></div></div>
   <div class="ffoot"><button class="btn" data-act="saveAsset">${a.id?"Save changes":"Save to register"}</button>
    <button class="btn plain" data-act="closeForm">Cancel</button>
    <span id="formErr" style="color:var(--red);font-size:12px;align-self:center"></span></div></div>`;
}

function vMasters(){
  const cRows=S.masters.classes.map(c=>`<tr><td class="l"><b>${esc(c.name)}</b>${c.lhi?' <span class="badge b-info">LHI</span>':""}${c.shiftEligible?"":' <span class="badge b-info">NESD</span>'}</td>
   <td>${c.schLife}y</td><td>${c.method}</td><td>${c.residualPct}%</td>
   <td class="l" style="font-size:11.5px">${esc((S.masters.blocks.find(b=>b.id===c.itBlockId)||{}).name||"–")}</td>
   <td>${fmt(c.threshold)}</td><td>${c.bandMin}–${c.bandMax}y</td></tr>`).join("");
  const bRows=S.masters.blocks.map(b=>`<tr><td class="l">${esc(b.name)}</td><td>${(b.rate*100).toFixed(0)}%</td><td class="l">${b.addlElig?"Yes":"–"}</td></tr>`).join("");
  const sRows=S.masters.stores.map(s=>`<tr><td class="l">${esc(s.code)}</td><td class="l">${esc(s.name)}</td><td class="l">${s.type==="holding"?'<span class="badge b-warn">holding</span>':"store"}</td></tr>`).join("");
  return `<div class="card"><div class="ch"><span class="ct">Asset classes (policy master)</span><span class="cs">depreciation derives from here — line overrides are counted deviations</span></div>
   <div class="scroll"><table><thead><tr><th class="l">Class</th><th>Sch II life</th><th>Method</th><th>Residual</th><th class="l">IT block</th><th>Cap. threshold</th><th>Sane band</th></tr></thead><tbody>${cRows}</tbody></table></div></div>
  <div class="card"><div class="ch"><span class="ct">Income-tax blocks (s.32)</span><span class="cs">rates editable in P2 masters editor — verify against current IT rules before filing</span></div>
   <div class="scroll"><table><thead><tr><th class="l">Block</th><th>Rate</th><th class="l">Addl. dep eligible</th></tr></thead><tbody>${bRows}</tbody></table></div></div>
  <div class="card"><div class="ch"><div><span class="ct">Stores / locations</span><div class="cs">holding is a control state, not a resting place (age limit ${S.settings.holdingAgeDays} days)</div></div>
   <div style="display:flex;gap:8px"><input id="s_code" placeholder="Code" style="width:90px"><input id="s_name" placeholder="Store name" style="width:200px"><button class="btn" data-act="storeAdd">+ Store</button></div></div>
   <div class="scroll"><table><thead><tr><th class="l">Code</th><th class="l">Name</th><th class="l">Type</th></tr></thead><tbody>${sRows}</tbody></table></div></div>`;
}

function vLeases(){
  const rows=S.leases.map(l=>{
    const st=S.masters.stores.find(s=>s.id===l.storeId);
    return `<tr><td class="l"><b>${esc(l.name)}</b></td><td class="l">${esc(st?st.name:"–")}</td><td>${esc(l.startDate)}</td><td>${esc(l.endDate)}</td>
     <td class="l">${l.source==="import"?'<span class="badge b-info">Lease Engine</span>':"manual"}</td></tr>`;}).join("");
  return `<div class="card"><div class="ch"><div><span class="ct">Lease master</span><div class="cs">leasehold-improvement lives cap at the shorter of policy life and remaining lease term (Ind AS 116 link)</div></div>
   <div style="display:flex;gap:8px;flex-wrap:wrap">
    <input id="l_name" placeholder="Lease name" style="width:170px">
    <select id="l_store">${S.masters.stores.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join("")}</select>
    <input id="l_start" type="date"><input id="l_end" type="date">
    <button class="btn" data-act="leaseAdd">+ Lease</button>
    <label class="btn ghost" style="display:inline-flex;align-items:center">Import Lease Engine JSON<input id="leaseFile" type="file" accept=".json" style="display:none"></label></div></div>
   <div class="scroll"><table><thead><tr><th class="l">Lease</th><th class="l">Store</th><th>Start</th><th>End</th><th class="l">Source</th></tr></thead>
   <tbody>${rows||'<tr><td class="l" colspan="5">No leases yet.</td></tr>'}</tbody></table></div></div>`;
}

function vBooks(){
  const y=UI.fy,co=coStatement(S,y),it=itStatement(S,y),ity=it.years[y]||{};
  const coRows=co.rows.map(r=>`<tr><td class="l" style="font-size:12px">${esc(r.cls)}</td><td>${fmt(r.gO)}</td><td style="color:var(--blue)">${fmt(r.add)}</td><td style="color:var(--red)">${fmt(r.del)}</td><td>${fmt(r.gC)}</td><td style="color:var(--red)">${fmt(r.dY)}</td><td>${fmt(r.dC)}</td><td style="color:var(--blue);font-weight:600">${fmt(r.nC)}</td></tr>`).join("");
  const t=co.tot;
  let itRows="",itDep=0,itClose=0;
  for(const bid of it.order){
    const r=ity[bid];if(!r)continue;
    if(!(r.open||r.addF||r.addH||r.del||r.close))continue;
    const b=S.masters.blocks.find(x=>x.id===bid);
    itDep+=r.dep+r.addl;itClose+=r.close;
    itRows+=`<tr><td class="l" style="font-size:12px">${esc(b.name)}</td><td>${fmt(r.open)}</td><td>${fmt(r.addF)}</td><td>${fmt(r.addH)}</td><td style="color:var(--red)">${fmt(r.del)}</td><td style="color:var(--red)">${fmt(r.dep)}</td><td>${fmt(r.addl)}</td><td style="font-weight:600">${fmt(r.close)}</td>
     <td class="l">${r.stcg>0?`<span class="badge b-bad">s.50 STCG ${fmt(r.stcg)}</span>`:r.stcl?'<span class="badge b-warn">s.50 STCL — block empty</span>':"–"}</td></tr>`;
  }
  return `<div class="card"><div class="ch"><div><span class="ct">Companies Act / Ind AS book — ${fyL(y)}</span><div class="cs">asset-level · Schedule II · pro-rata by days · components · revisions</div></div></div>
   <div class="scroll"><table><thead><tr><th class="l">Class</th><th>Gross open</th><th>Additions</th><th>Disposals</th><th>Gross close</th><th>Dep for year</th><th>Acc. dep close</th><th>Net close</th></tr></thead>
   <tbody>${coRows}<tr class="tot"><td class="l">Total</td><td>${fmt(t.gO)}</td><td>${fmt(t.add)}</td><td>${fmt(t.del)}</td><td>${fmt(t.gC)}</td><td>${fmt(t.dY)}</td><td>${fmt(t.dC)}</td><td>${fmt(t.nC)}</td></tr></tbody></table></div></div>
  <div class="card"><div class="ch"><div><span class="ct">Income-tax book — ${fyL(y)}</span><div class="cs">block-level s.32 · 180-day rule on additions · additional depreciation · s.50 flags</div></div></div>
   <div class="scroll"><table><thead><tr><th class="l">Block</th><th>Opening WDV</th><th>Add ≥180d</th><th>Add &lt;180d</th><th>Deletions</th><th>Depreciation</th><th>Addl. dep</th><th>Closing WDV</th><th class="l">s.50</th></tr></thead>
   <tbody>${itRows||'<tr><td class="l" colspan="9">No block activity.</td></tr>'}</tbody></table></div>
   <div class="np" style="padding:10px 18px">Book-vs-tax depreciation difference for ${fyL(y)}: <b>${fmt((t.dY||0)-itDep)}</b> (Companies ${fmt(t.dY||0)} vs IT ${fmt(itDep)}) — feeds the deferred-tax schedule in P5.</div></div>`;
}

function vData(){
  const aud=S.audit.slice(-60).reverse().map(a=>`<tr><td class="l" style="font-size:11.5px">${a.ts}</td><td class="l"><b>${esc(a.action)}</b></td><td class="l" style="font-size:12px">${esc(a.detail)}</td></tr>`).join("");
  return `<div class="card"><div class="ch"><div><span class="ct">Dataset</span><div class="cs">JSON export is the authoritative hand-off between reviewers</div></div>
   <div style="display:flex;gap:8px;flex-wrap:wrap">
    <button class="btn" data-act="jsonExp">Export JSON</button>
    <label class="btn ghost" style="display:inline-flex;align-items:center">Import JSON<input id="jsonFile" type="file" accept=".json" style="display:none"></label>
    <button class="btn ghost" data-act="demo">Load demo dataset</button>
    <button class="btn ${UI.arm==="wipe"?"danger":"plain"}" data-act="${UI.arm==="wipe"?"wipeGo":"wipeArm"}">${UI.arm==="wipe"?"Confirm wipe":"Wipe dataset"}</button></div></div>
   <div class="np">Persistence: <b>${PERSIST.mode==="idb"?"IndexedDB active — the register survives closing this file":"memory only — this browser blocks IndexedDB for local files; export JSON before closing"}</b>. Import replaces the whole dataset after validation; the audit trail travels inside the JSON.</div></div>
  <div class="card"><div class="ch"><span class="ct">Audit trail</span><span class="cs">${S.audit.length} event(s) · immutable within the app · exported with the dataset</span></div>
   ${S.audit.length?`<div class="scroll"><table><thead><tr><th class="l">When (UTC)</th><th class="l">Action</th><th class="l">Detail</th></tr></thead><tbody>${aud}</tbody></table></div>`:'<div class="np" style="color:var(--sub)">No events yet.</div>'}</div>`;
}

function vScope(){
  const done=[["Immutable AssetID + tag field; store mandatory from master","P1 ✓"],
   ["Policy-driven depreciation; overrides counted with reason","P1 ✓"],
   ["Dual books from one master (Sch II asset-level · s.32 block-level, 180-day, s.50)","P1 ✓"],
   ["Change-in-estimate (Ind AS 8, prospective)","P1 ✓"],
   ["Leasehold life cap from lease master + Lease Engine JSON import","P1 ✓"],
   ["Component accounting with auto-balance","P1 ✓"],
   ["Soft discard, audit log, IndexedDB + JSON hand-off","P1 ✓"],
   ["Schema-drift XLSX import, normalisation, Exception Engine A–F","P2"],
   ["Movement events, roll-forward G-rules, GL tie-out, period lock, maker-checker","P3"],
   ["Physical verification, QR labels, impairment, revaluation, borrowing costs","P4"],
   ["Disclosure suite, styled formula-linked workpaper, audit pack, adversarial audit","P5"]];
  return `<div class="card"><div class="ch"><span class="ct">Scope &amp; limitations</span><span class="cs">stated plainly, per the build charter</span></div>
   <div class="scroll"><table><thead><tr><th class="l">Capability</th><th class="l">Status</th></tr></thead>
   <tbody>${done.map(d=>`<tr><td class="l">${d[0]}</td><td class="l">${d[1].includes("✓")?'<span class="badge b-ok">'+d[1]+'</span>':'<span class="badge b-info">'+d[1]+'</span>'}</td></tr>`).join("")}</tbody></table></div>
   <div class="np">Known limits at P1: shift uplift applies whole-year (per-period shift lands with movement events in P3); IT block rates are editable defaults — verify against the current Income-tax rules; very large browsers-side imports (&gt;~50&nbsp;MB) need per-sheet CSV (P2); IndexedDB on file:// varies by browser — the JSON export is always authoritative. Not a substitute for professional judgement; auditor review required before filing.</div></div>`;
}

/* ---------------- render + events ---------------- */
function render(){
  const t=document.getElementById("tabs");
  if(t)t.innerHTML=TABS.map(([k,l])=>`<button class="tab ${UI.tab===k?"on":""}" data-act="tab" data-tab="${k}">${l}</button>`).join("");
  const e=document.getElementById("entity");if(e&&document.activeElement!==e)e.value=S.settings.entity;
  const pb=document.getElementById("persistBadge");
  if(pb){pb.textContent=PERSIST.mode==="idb"?"● saved locally":"◌ memory only — export JSON";pb.className="badge "+(PERSIST.mode==="idb"?"b-ok":"b-warn");}
  const v={dash:vDash,reg:vReg,masters:vMasters,leases:vLeases,books:vBooks,data:vData,scope:vScope}[UI.tab];
  const m=document.getElementById("view");
  if(m)m.innerHTML=v()+`<p class="hint">Note Zero FAR &amp; Control App v2 · Phase 1 · Schedule II lives and IT block rates are editable defaults — verify against current notifications before filing.</p>`;
}
const val=id=>{const e=document.getElementById(id);return e?e.value:"";};
function draftFromForm(){
  const a=UI.edit?{...S.assets.find(x=>x.id===UI.edit)}:{components:[],revisions:[]};
  a.desc=val("f_desc");a.tag=val("f_tag");a.classId=val("f_cls");a.storeId=val("f_store");
  a.supplier=val("f_sup");a.billNo=val("f_bill");a.billDate=val("f_bdate");a.ptuDate=val("f_ptu");
  a.qty=+val("f_qty")||1;a.unit=val("f_unit");a.cost=+val("f_cost");
  a.life=val("f_life")===""?null:+val("f_life");
  a.method=val("f_method")||null;a.residualPct=val("f_res")===""?null:+val("f_res");
  a.shift=val("f_shift");a.leaseId=val("f_lease")||null;a.itBlockId=val("f_itb")||null;
  a.itAddl=val("f_addl")==="yes";
  a.disposalDate=val("f_disp")||null;a.saleValue=val("f_sale")===""?null:+val("f_sale");
  a.override={reason:val("f_reason")};
  return a;
}
function assetErrors(a){
  const errs=[];
  if(!a.desc)errs.push("description");
  if(!a.ptuDate)errs.push("put-to-use date");
  if(!(a.cost>0))errs.push("positive cost");
  if(a.billDate&&a.ptuDate&&pd(a.ptuDate)<pd(a.billDate))errs.push("PTU before bill date");
  if(a.disposalDate&&pd(a.disposalDate)<pd(a.ptuDate))errs.push("disposal before PTU");
  const pol=resolvePolicy(S,a);
  if(pol.overrides.length&&!(a.override&&a.override.reason))errs.push("override reason (policy deviation)");
  const cc=componentCheck(a);if(cc)errs.push("components exceed cost by "+fmt(cc.over));
  return errs;
}
if(typeof document!=="undefined"&&document.addEventListener){
document.addEventListener("click",ev=>{
  const el=ev.target.closest("[data-act]");if(!el)return;
  const act=el.dataset.act;
  if(act==="tab"){UI.tab=el.dataset.tab;UI.form=null;UI.edit=null;UI.arm=null;render();}
  else if(act==="sel"){UI.sel[el.dataset.id]=!UI.sel[el.dataset.id];UI.arm=null;render();}
  else if(act==="new"){UI.form="asset";UI.edit=null;render();}
  else if(act==="edit"){UI.form="asset";UI.edit=el.dataset.id;render();}
  else if(act==="closeForm"){UI.form=null;UI.edit=null;render();}
  else if(act==="compAdd"){
    const d=val("c_desc"),c=+val("c_cost"),l=+val("c_life");
    if(!d||!(c>0)||!(l>0))return;
    const a=draftFromForm();a.components=[...(a.components||[]),{desc:d,cost:c,life:l}];
    if(UI.edit){Object.assign(S.assets.find(x=>x.id===UI.edit),a);}else{UI.stash=a;}
    if(!UI.edit){/* keep in-form via stash */S._draft=a;}
    render(); if(!UI.edit&&S._draft)restoreDraft(S._draft);
  }
  else if(act==="compDel"){
    const a=draftFromForm();a.components.splice(+el.dataset.i,1);
    if(UI.edit)Object.assign(S.assets.find(x=>x.id===UI.edit),a);else S._draft=a;
    render(); if(!UI.edit&&S._draft)restoreDraft(S._draft);
  }
  else if(act==="revAdd"){
    const fy=+val("r_fy"),rem=+val("r_rem");
    if(!(rem>0))return;
    const a=draftFromForm();a.revisions=[...(a.revisions||[]),{fromFY:fy,remLife:rem,residualPct:val("r_res")===""?null:+val("r_res")}];
    if(UI.edit)Object.assign(S.assets.find(x=>x.id===UI.edit),a);else S._draft=a;
    render(); if(!UI.edit&&S._draft)restoreDraft(S._draft);
  }
  else if(act==="revDel"){
    const a=draftFromForm();a.revisions.splice(+el.dataset.i,1);
    if(UI.edit)Object.assign(S.assets.find(x=>x.id===UI.edit),a);else S._draft=a;
    render(); if(!UI.edit&&S._draft)restoreDraft(S._draft);
  }
  else if(act==="saveAsset"){
    const a=draftFromForm();
    const errs=assetErrors(a);
    if(errs.length){const fe=document.getElementById("formErr");if(fe)fe.textContent="Fix: "+errs.join("; ");return;}
    if(UI.edit){Object.assign(S.assets.find(x=>x.id===UI.edit),a);logA(S,"Edit",a.id+" "+a.desc);}
    else{a.id=nextAssetId(S);a.status=a.disposalDate?"disposed":"active";S.assets.push(a);logA(S,"Add",a.id+" "+a.desc);}
    S._draft=null;UI.form=null;UI.edit=null;commit();
  }
  else if(act==="delArm"){UI.arm="del";render();}
  else if(act==="delGo"){
    const names=[];S.assets.forEach(x=>{if(UI.sel[x.id]&&!x.discarded){x.discarded=true;names.push(x.id);}});
    if(names.length)logA(S,"Discard",names.join(", "));
    UI.sel={};UI.arm=null;commit();
  }
  else if(act==="restGo"){
    const names=[];S.assets.forEach(x=>{if(UI.sel[x.id]&&x.discarded){delete x.discarded;names.push(x.id);}});
    if(names.length)logA(S,"Restore",names.join(", "));
    UI.sel={};UI.arm=null;commit();
  }
  else if(act==="storeAdd"){
    const c=val("s_code"),n=val("s_name");if(!c||!n)return;
    S.masters.stores.push({id:"S-"+c.toUpperCase(),code:c.toUpperCase(),name:n,type:"store"});
    logA(S,"Master","Store added: "+n);commit();
  }
  else if(act==="leaseAdd"){
    const n=val("l_name"),st=val("l_store"),s1=val("l_start"),e1=val("l_end");
    if(!n||!s1||!e1)return;
    S.leases.push({id:"L-"+(S.leases.length+1),name:n,storeId:st,startDate:s1,endDate:e1,source:"manual"});
    logA(S,"Lease","Added: "+n+" (ends "+e1+")");commit();
  }
  else if(act==="demo"){demoData(S);commit();}
  else if(act==="wipeArm"){UI.arm="wipe";render();}
  else if(act==="wipeGo"){S=freshState();logA(S,"Wipe","Dataset reset");UI.arm=null;UI.sel={};commit();}
  else if(act==="jsonExp"){
    try{
      const blob=new Blob([serializeState(S)],{type:"application/json"});
      const a=document.createElement("a");a.href=URL.createObjectURL(blob);
      a.download="NoteZero_FARv2_"+new Date().toISOString().slice(0,10)+".json";a.click();
      logA(S,"Export","Dataset JSON exported");persistSave();
    }catch(e){}
  }
});
function restoreDraft(d){
  const set=(id,v)=>{const e=document.getElementById(id);if(e)e.value=v==null?"":v;};
  set("f_desc",d.desc);set("f_tag",d.tag);set("f_cls",d.classId);set("f_store",d.storeId);
  set("f_sup",d.supplier);set("f_bill",d.billNo);set("f_bdate",d.billDate);set("f_ptu",d.ptuDate);
  set("f_qty",d.qty);set("f_unit",d.unit);set("f_cost",d.cost);set("f_life",d.life);
  set("f_method",d.method||"");set("f_res",d.residualPct);set("f_shift",d.shift||"single");
  set("f_lease",d.leaseId||"");set("f_itb",d.itBlockId||"");set("f_addl",d.itAddl?"yes":"no");
  set("f_disp",d.disposalDate);set("f_sale",d.saleValue);set("f_reason",d.override&&d.override.reason);
}
document.addEventListener("change",ev=>{
  if(ev.target.id==="entity"){S.settings.entity=ev.target.value;persistSave();}
  if(ev.target.id==="fySel"){UI.fy=+ev.target.value;render();}
  if(ev.target.id==="jsonFile"){
    const f=ev.target.files[0];if(!f)return;
    const rd=new FileReader();
    rd.onload=e=>{try{S=deserializeState(e.target.result);logA(S,"Import","Dataset JSON imported: "+f.name);commit();}
      catch(err){logA(S,"Import failed",String(err.message||err));commit();}};
    rd.readAsText(f);
  }
  if(ev.target.id==="leaseFile"){
    const f=ev.target.files[0];if(!f)return;
    const rd=new FileReader();
    rd.onload=e=>{
      try{
        const j=JSON.parse(e.target.result);
        const arr=Array.isArray(j)?j:(j.leases||[]);
        let n=0;
        arr.forEach(l=>{
          const end=l.endDate||l.end||l.lease_end;const start=l.startDate||l.start||l.lease_start;
          const name=l.name||l.lessor||l.description||("Imported lease "+(S.leases.length+1));
          if(!end)return;
          S.leases.push({id:"L-"+(S.leases.length+1),name,storeId:l.storeId||"",startDate:start||"",endDate:end,source:"import"});n++;
        });
        logA(S,"Lease import",n+" lease(s) from "+f.name);commit();
      }catch(err){logA(S,"Lease import failed",String(err.message||err));commit();}
    };
    rd.readAsText(f);
  }
});
}
function init(){
  const sel=document.getElementById("fySel");
  if(sel){sel.innerHTML=YEARS.map(y=>`<option value="${y}" ${y===UI.fy?"selected":""}>${fyL(y)}</option>`).join("");}
  persistInit(()=>render());
}
if (typeof document !== "undefined" && document.addEventListener) {
    document.addEventListener("DOMContentLoaded", init);
}