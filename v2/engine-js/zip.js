/* Zip files (the container of .xlsx and .docx). Written without compression; read with or without it. */
const CRC = new Uint32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
export const crc32 = bytes => {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const enc = new TextEncoder(), dec = new TextDecoder();
export const join = parts => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const record = (size, fields) => {
  const bytes = new Uint8Array(size), view = new DataView(bytes.buffer);
  for (const [at, width, value] of fields) view[width === 2 ? "setUint16" : "setUint32"](at, value, true);
  return bytes;
};

// files: [[name, string or bytes]]
export function zip(files) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, content] of files) {
    const data = typeof content === "string" ? enc.encode(content) : content;
    const label = enc.encode(name), crc = crc32(data);
    const common = [[0, 4, 0x04034b50], [4, 2, 20], [6, 2, 0x800], [12, 2, 0x21], [14, 4, crc], [18, 4, data.length], [22, 4, data.length], [26, 2, label.length]];
    local.push(record(30, common), label, data);
    central.push(record(46, [[0, 4, 0x02014b50], [4, 2, 20], [6, 2, 20], [8, 2, 0x800], [14, 2, 0x21], [16, 4, crc], [20, 4, data.length],
                             [24, 4, data.length], [28, 2, label.length], [42, 4, offset]]), label);
    offset += 30 + label.length + data.length;
  }
  const directory = join(central);
  const end = record(22, [[0, 4, 0x06054b50], [8, 2, files.length], [10, 2, files.length], [12, 4, directory.length], [16, 4, offset]]);
  return join([...local, directory, end]);
}

const LIMIT = 200 * 1024 * 1024;  // a small upload must not expand without bound

// Raw deflate (RFC 1951).
export function inflate(src) {
  let out = new Uint8Array(src.length * 3 + 64), n = 0, at = 0, bit = 0, buffer = 0;
  const bits = count => {
    while (bit < count) {
      if (at >= src.length) throw new Error("The compressed data ends early");
      buffer |= src[at++] << bit; bit += 8;
    }
    const v = buffer & ((1 << count) - 1);
    buffer >>>= count; bit -= count;
    return v;
  };
  const room = extra => {
    if (n + extra <= out.length) return;
    if (n + extra > LIMIT) throw new Error("The file is too large when unpacked");
    const bigger = new Uint8Array(Math.max(out.length * 2, n + extra));
    bigger.set(out.subarray(0, n));
    out = bigger;
  };
  const table = lengths => {
    const count = new Array(16).fill(0), symbols = [];
    for (const l of lengths) count[l]++;
    count[0] = 0;
    const start = [0];
    for (let l = 1; l < 16; l++) start[l] = start[l - 1] + count[l - 1];
    lengths.forEach((l, s) => { if (l) symbols[start[l]++] = s; });
    return { count, symbols };
  };
  const decode = t => {
    let code = 0, first = 0, index = 0;
    for (let l = 1; l < 16; l++) {
      code |= bits(1);
      const count = t.count[l];
      if (code - first < count) return t.symbols[index + code - first];
      index += count; first = (first + count) << 1; code <<= 1;
    }
    throw new Error("The compressed data is damaged");
  };
  const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DEXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  let last = 0;
  while (!last) {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      buffer = 0; bit = 0;
      const length = src[at] | (src[at + 1] << 8);
      at += 4; room(length);
      out.set(src.subarray(at, at + length), n);
      at += length; n += length;
      continue;
    }
    if (type === 3) throw new Error("The compressed data is damaged");
    let lit, dist;
    if (type === 1) {
      lit = table([...Array(288)].map((_, i) => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8));
      dist = table(Array(30).fill(5));
    } else {
      const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
      const codes = Array(19).fill(0);
      for (let i = 0; i < hclen; i++) codes[ORDER[i]] = bits(3);
      const t = table(codes), lengths = [];
      while (lengths.length < hlit + hdist) {
        const s = decode(t);
        if (s < 16) lengths.push(s);
        else {
          const value = s === 16 ? lengths[lengths.length - 1] : 0;
          for (let r = s === 16 ? 3 + bits(2) : s === 17 ? 3 + bits(3) : 11 + bits(7); r; r--) lengths.push(value);
        }
      }
      lit = table(lengths.slice(0, hlit)); dist = table(lengths.slice(hlit));
    }
    for (;;) {
      let s = decode(lit);
      if (s === 256) break;
      if (s < 256) { room(1); out[n++] = s; continue; }
      s -= 257;
      const length = LBASE[s] + bits(LEXTRA[s]);
      const d = decode(dist), back = DBASE[d] + bits(DEXTRA[d]);
      if (back > n) throw new Error("The compressed data is damaged");
      room(length);
      for (let i = 0; i < length; i++, n++) out[n] = out[n - back];
    }
  }
  return out.slice(0, n);
}

// name -> a function returning the file's bytes
export function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("Not a zip file");
  const files = {};
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i; i--) {
    const method = view.getUint16(at + 10, true), size = view.getUint32(at + 20, true), length = view.getUint16(at + 28, true);
    const extra = view.getUint16(at + 30, true), comment = view.getUint16(at + 32, true), head = view.getUint32(at + 42, true);
    const name = dec.decode(bytes.subarray(at + 46, at + 46 + length));
    const start = head + 30 + view.getUint16(head + 26, true) + view.getUint16(head + 28, true);
    const data = bytes.subarray(start, start + size);
    files[name] = () => method === 0 ? data : inflate(data);
    at += 46 + length + extra + comment;
  }
  return files;
}
