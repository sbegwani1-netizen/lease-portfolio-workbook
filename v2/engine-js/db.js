/* The data that version 2 kept in SQLite, held as plain tables and saved as one compressed file. */
export const FORMAT = "nz-lease-js-1";

export const now = () => new Date().toISOString().slice(0, -1);  // UTC, without the zone, as the Python engine writes it

// Every column of every table, with its default. Rows are always complete, so screens see the same fields.
const COLUMNS = {
  company: { name: null, is_demo: false, policy: {}, created_at: now },
  user: { email: null, name: null },
  membership: { user_id: null, company_id: null, role: null },
  entity: { company_id: null, code: null, name: null, cin: null, go_live: null, locked_to: 0 },
  store: { company_id: null, entity_id: null, code: null, name: null, brand: null, format: null, region: null, state: null, city: null,
           cost_centre: null, profit_centre: null, status: "ACTIVE", opened: null, closed: null, carpet_area: null,
           chargeable_area: null, address: null, owner: null },
  lease: { company_id: null, entity_id: null, store_id: null, ref: null, landlord: null, landlord_pan: null, asset_class: "Buildings",
           description: null, status: "DRAFT", agreement_date: null, possession_date: null, available_date: null, rent_start: null,
           commencement: null, end: null, lock_in_end: null, notice_months: null, exemption: null, ibr: null,
           renewal_status: "NOT_DUE", area: null, source: "NEW", terms: {}, judgement: {}, version: 0, parent_id: null,
           migration_id: null, maker_id: null, checker_id: null, approved_at: null, created_at: now },
  event: { company_id: null, lease_id: null, type: null, date: null, status: "DRAFT", data: {}, rationale: null, impact: null,
           version: null, maker_id: null, checker_id: null, created_at: now, approved_at: null },
  version: { company_id: null, lease_id: null, version: null, engine: null, input_hash: null, reason: null, terms: null, events: null,
             segments: null, trace: null, warnings: null, initial: null, schedule: null, created_at: now, created_by: null },
  movement: { company_id: null, lease_id: null, date: null, period: null, mtype: null, role: null, amount: null, grp: null, ref: null, src: "ENGINE" },
  balance: { company_id: null, lease_id: null, period: null, liability: null, current: null, rou: null, b1: null, b2: null, b3: null,
             b4: null, b5: null, b6: null, exempt_commit: null, dep_face: null, dep_ac: null, dep_current: null, dep_overdue: null,
             rate: null, end: null },
  due: { company_id: null, lease_id: null, date: null, ps: null, pe: null, period: null, amount: null, interest: null, principal: null,
         category: null, kind: null, gst: 0, tds: 0 },
  ibr: { company_id: null, entity_id: null, currency: "INR", valid_from: null, valid_to: null, tenure_from: null, tenure_to: null,
         rate: null, methodology: null, environment: null, status: "PENDING", version: 1, maker_id: null, checker_id: null, approved_at: null },
  gl: { company_id: null, role: null, code: null, name: null },
  approval: { company_id: null, kind: null, ref_id: null, title: null, payload: {}, status: "PENDING", reason: null, maker_id: null,
              checker_id: null, comment: null, created_at: now, decided_at: null },
  settlement: { company_id: null, lease_id: null, date: null, due_date: null, period: null, amount: null, utr: null, source: null, by: null, batch: null },
  charge: { company_id: null, lease_id: null, date: null, role: null, amount: null, gst: 0, tds: 0, note: null, by: null },
  period: { company_id: null, entity_id: null, period: null, status: "OPEN", steps: {}, gl: {}, locked_at: null, locked_by: null, snapshot: null, history: [] },
  batch: { company_id: null, entity_id: null, period: null, seq: null, number: null, kind: null, status: "DRAFT", posting_date: null, debit: null,
           credit: null, lines: null, hash: null, erp_ref: null, maker_id: null, checker_id: null, created_at: now, approved_at: null, exports: 0 },
  jline: { company_id: null, batch_id: null, lease_id: null, mtype: null, role: null, amount: null, version: null },
  sales: { company_id: null, store_id: null, period: null, amount: null },
  narrative: { company_id: null, entity_id: null, fy: null, key: null, text: null, done: false, by: null, at: now },
  scenario: { company_id: null, name: null, lease_id: null, input: null, result: null, by: null, created_at: now },
  document: { company_id: null, lease_id: null, kind: null, name: null, sha256: null, size: null, content: null, uploaded_by: null, uploaded_at: now },
  migration: { company_id: null, entity_id: null, method: null, cutover: null, status: "DRAFT", filename: null, sha256: null, source: null, mapping: null,
               headers: null, tb: {}, tolerance: 0.5, log: [], maker_id: null, checker_id: null, created_at: now, approved_at: null },
  mrow: { company_id: null, migration_id: null, row_no: null, raw: null, data: null, errors: null, warnings: null, status: null, resolution: null,
          note: null, calc: null, lease_id: null },
  audit: { company_id: null, at: now, user_id: null, user_name: null, action: null, object: null, object_id: null, label: null,
           before: null, after: null, reason: null, impact: null, ip: null, prev_hash: null, hash: null },
};

export class DB {
  constructor(tables) {
    this.tables = tables || Object.fromEntries(Object.keys(COLUMNS).map(t => [t, []]));
    for (const t of Object.keys(COLUMNS)) this.tables[t] ||= [];
  }

  // Ids follow SQLite: one more than the largest in the table.
  add(table, values) {
    const rows = this.tables[table], row = { id: rows.length ? rows[rows.length - 1].id + 1 : 1 };
    for (const [column, fallback] of Object.entries(COLUMNS[table])) {
      let v = values[column];
      if (v === undefined || v === null)
        v = typeof fallback === "function" ? fallback() : fallback && typeof fallback === "object" ? structuredClone(fallback) : fallback;
      row[column] = v;
    }
    rows.push(row);
    return row;
  }

  all(table, test) { return test ? this.tables[table].filter(test) : [...this.tables[table]]; }
  find(table, test) { return this.tables[table].find(test); }
  byId(table, id) { return this.tables[table].find(r => r.id === Number(id)); }
  remove(table, test) { this.tables[table] = this.tables[table].filter(r => !test(r)); }

  // Runs a change completely or not at all.
  atomic(work) {
    const before = structuredClone(this.tables);
    try { return work(); }
    catch (error) { this.tables = before; throw error; }
  }
}

async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

export function toBytes(db) {
  return pipe(new TextEncoder().encode(JSON.stringify({ format: FORMAT, tables: db.tables, legacy: db.legacy })), new CompressionStream("gzip"));
}

export async function fromBytes(bytes) {
  const saved = JSON.parse(new TextDecoder().decode(await pipe(bytes, new DecompressionStream("gzip"))));
  if (saved.format !== FORMAT) throw new Error("This saved data is not in a format this version can read");
  const db = new DB(saved.tables);
  if (saved.legacy) db.legacy = saved.legacy;  // the Python engine's data, kept as it was
  return db;
}
