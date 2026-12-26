/* Applies the engine to stored leases. Port of backend/app/services/ledger.py. */
import { compute, ENGINE_VERSION } from "./core.js";
import { daysInMonth } from "./schedule.js";
import { DEFAULT_POLICY } from "./rules.js";
import { sha256 } from "./sha256.js";

export class Locked extends Error {}

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const per = iso => +iso.slice(0, 4) * 100 + +iso.slice(5, 7);
export const pend = period => {
  const y = Math.floor(period / 100), m = period % 100;
  return `${y}-${String(m).padStart(2, "0")}-${daysInMonth(y, m)}`;
};
export const padd = (period, n) => {
  const k = Math.floor(period / 100) * 12 + period % 100 - 1 + n;
  return Math.floor(k / 12) * 100 + k - Math.floor(k / 12) * 12 + 1;
};
export const fyLabel = period => {
  const y = period % 100 >= 4 ? Math.floor(period / 100) : Math.floor(period / 100) - 1;
  return `FY ${y}-${String(y + 1).slice(2)}`;
};
export const policy = company => ({ ...DEFAULT_POLICY, ...(company.policy || {}) });
export const plain = x => x === undefined ? null : JSON.parse(JSON.stringify(x));  // amounts become strings

const evDict = e => ({ ...(e.data || {}), type: e.type, date: e.date, id: `EV${e.id}`, seq: e.id });

export function approvedEvents(db, leaseId) {
  return db.all("event", e => e.lease_id === leaseId && e.status === "APPROVED")
    .sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id).map(evDict);
}

// Ledger lines up to the lock, summed by month, account and type.
function lockedTotals(rows, lockedTo) {
  const totals = {};
  for (const m of rows) {
    const period = m.period ?? per(m.date);
    if (period <= lockedTo) totals[`${period} ${m.role} ${m.mtype}`] = (totals[`${period} ${m.role} ${m.mtype}`] || 0) + m.amount;
  }
  return Object.fromEntries(Object.entries(totals).filter(([, v]) => v));
}

// Recompute, guard locked periods, archive the previous schedule and install the new one.
export function recalc(db, lease, entity, reason, userId, events = approvedEvents(db, lease.id)) {
  const res = compute(lease.terms, events);
  const cid = lease.company_id;
  if (entity.locked_to && lease.source !== "MIG_LOADING") {
    const old = lease.version ? lockedTotals(db.all("movement", m => m.lease_id === lease.id && m.src === "ENGINE"), entity.locked_to) : {};
    const fresh = lockedTotals(res.movements, entity.locked_to);
    const changed = [...new Set([...Object.keys(old), ...Object.keys(fresh)])].filter(k => old[k] !== fresh[k]);
    if (changed.length) {
      const months = [...new Set(changed.map(k => +k.split(" ")[0]))].sort((a, b) => a - b).slice(0, 6);
      throw new Locked(`This would change results already locked for ${months.map(p => `${MONTHS[p % 100 - 1].slice(0, 3)} ${Math.floor(p / 100)}`).join(", ")}. ` +
                       "Use an effective date in an open period, or have the period reopened with approval.");
    }
  }
  const previous = lease.version ? db.find("version", v => v.lease_id === lease.id && v.version === lease.version) : null;
  if (previous)
    previous.schedule = db.all("balance", b => b.lease_id === lease.id).sort((a, b) => a.period - b.period)
      .map(b => [b.period, b.liability, b.current, b.rou, b.dep_ac]);
  db.remove("balance", b => b.lease_id === lease.id);
  db.remove("due", d => d.lease_id === lease.id);
  db.remove("movement", m => m.lease_id === lease.id && m.src === "ENGINE");
  lease.version = (lease.version || 0) + 1;
  for (const m of res.movements)
    db.add("movement", { company_id: cid, lease_id: lease.id, date: m.date, period: per(m.date), mtype: m.mtype, role: m.role,
                         amount: m.amount, grp: m.grp, ref: m.ref, src: "ENGINE" });
  for (const { b, ...balance } of res.balances)
    db.add("balance", { company_id: cid, lease_id: lease.id, ...balance, ...Object.fromEntries(b.map((v, i) => [`b${i + 1}`, v])) });
  for (const q of res.payments) db.add("due", { company_id: cid, lease_id: lease.id, period: per(q.date), ...q });
  db.add("version", { company_id: cid, lease_id: lease.id, version: lease.version, engine: ENGINE_VERSION,
                      input_hash: sha256(JSON.stringify({ e: events, t: lease.terms })), reason, terms: plain(lease.terms),
                      events: plain(events), segments: plain(res.segments), trace: plain(res.trace), warnings: res.warnings,
                      initial: plain(res.initial), created_by: userId });
  lease.end = res.end;
  if (res.terminated) lease.status = "TERMINATED";
  lease.ibr = lease.exemption ? null : res.balances[res.balances.length - 1].rate;
  if (!lease.exemption && res.segments.length) lease.ibr = res.segments[res.segments.length - 1].rate.toNumber() * 100;
  return res;
}
