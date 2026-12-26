/* Reads every table of a SQLite database file. Only what is needed to bring across data the Python engine saved. */
const text = new TextDecoder();

export function readSqlite(bytes) {
  if (text.decode(bytes.subarray(0, 15)) !== "SQLite format 3") throw new Error("The saved data does not hold a database");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pageSize = view.getUint16(16) === 1 ? 65536 : view.getUint16(16), usable = pageSize - bytes[20];

  // A variable-length integer of up to nine bytes: [value, position after it].
  const varint = (b, at) => {
    let v = 0n;
    for (let i = 0; i < 8; i++) {
      const byte = b[at++];
      v = (v << 7n) | BigInt(byte & 127);
      if (byte < 128) return [Number(BigInt.asIntN(64, v)), at];
    }
    return [Number(BigInt.asIntN(64, (v << 8n) | BigInt(b[at++]))), at];
  };

  function record(payload) {
    let [headerSize, at] = varint(payload, 0), body = headerSize;
    const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength), out = [];
    while (at < headerSize) {
      let type;
      [type, at] = varint(payload, at);
      if (type === 0) out.push(null);
      else if (type <= 6) {
        const size = [0, 1, 2, 3, 4, 6, 8][type];
        let v = 0n;
        for (let i = 0; i < size; i++) v = (v << 8n) | BigInt(payload[body + i]);
        out.push(Number(BigInt.asIntN(size * 8, v)));
        body += size;
      } else if (type === 7) { out.push(dv.getFloat64(body)); body += 8; }
      else if (type === 8 || type === 9) out.push(type - 8);
      else {
        const size = (type - 12 - (type & 1)) / 2, piece = payload.subarray(body, body + size);
        out.push(type & 1 ? text.decode(piece) : piece.slice());
        body += size;
      }
    }
    return out;
  }

  // Rows of the table whose root is the given page, in row-id order: [rowid, values].
  function walk(page, out) {
    const start = (page - 1) * pageSize, head = start + (page === 1 ? 100 : 0);
    const kind = bytes[head], cells = view.getUint16(head + 3);
    if (kind !== 5 && kind !== 13) throw new Error("The saved database could not be read");
    for (let i = 0; i < cells; i++) {
      let at = start + view.getUint16(head + (kind === 5 ? 12 : 8) + 2 * i);
      if (kind === 5) { walk(view.getUint32(at), out); continue; }
      let size, rowid;
      [size, at] = varint(bytes, at);
      [rowid, at] = varint(bytes, at);
      let local = size;
      if (size > usable - 35) {
        const least = Math.floor((usable - 12) * 32 / 255) - 23, fit = least + (size - least) % (usable - 4);
        local = fit <= usable - 35 ? fit : least;
      }
      let payload = bytes.subarray(at, at + local);
      if (local < size) {
        const whole = new Uint8Array(size);
        whole.set(payload);
        let next = view.getUint32(at + local), filled = local;
        while (next && filled < size) {
          const from = (next - 1) * pageSize, take = Math.min(usable - 4, size - filled);
          whole.set(bytes.subarray(from + 4, from + 4 + take), filled);
          filled += take;
          next = view.getUint32(from);
        }
        payload = whole;
      }
      out.push([rowid, record(payload)]);
    }
    if (kind === 5) walk(view.getUint32(head + 8), out);
    return out;
  }

  // Column names, in order, from a CREATE TABLE statement.
  function columns(sql) {
    const inside = sql.slice(sql.indexOf("(") + 1, sql.lastIndexOf(")"));
    const parts = [];
    let depth = 0, from = 0;
    for (let i = 0; i < inside.length; i++) {
      if (inside[i] === "(") depth++;
      else if (inside[i] === ")") depth--;
      else if (inside[i] === "," && !depth) { parts.push(inside.slice(from, i)); from = i + 1; }
    }
    parts.push(inside.slice(from));
    return parts.map(p => p.trim()).filter(p => !/^(PRIMARY|UNIQUE|FOREIGN|CHECK|CONSTRAINT)\b/i.test(p))
      .map(p => ({ name: p.match(/^("([^"]+)"|\S+)/)[0].replace(/"/g, ""), isKey: /^\S+\s+INTEGER\b/i.test(p) }))
      .map((c, _, all) => ({ ...c, isKey: c.name === "id" && (c.isKey || new RegExp(`PRIMARY KEY \\(id\\)`, "i").test(sql)) }));
  }

  const tables = {};
  for (const [, [type, name, , root, sql]] of walk(1, [])) {
    if (type !== "table" || name.startsWith("sqlite_")) continue;
    const cols = columns(sql);
    // an INTEGER PRIMARY KEY is stored as the row id, not in the record
    tables[name] = walk(root, []).map(([rowid, values]) => Object.fromEntries(cols.map((c, i) => [c.name, c.isKey ? rowid : values[i] ?? null])));
  }
  return tables;
}
