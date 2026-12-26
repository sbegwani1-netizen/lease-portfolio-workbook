/* A small PDF writer: wrapped paragraphs and tables in the built-in Helvetica fonts, on A4. */
import { join } from "./zip.js";

// Character widths (thousandths) for codes 32-126.
const REGULAR = "278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584".split(" ").map(Number);
const BOLD = "278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584".split(" ").map(Number);
export const FONTS = { regular: ["F1", "Helvetica", REGULAR], bold: ["F2", "Helvetica-Bold", BOLD], italic: ["F3", "Helvetica-Oblique", REGULAR] };
const WINANSI = { "\u2018": 145, "\u2019": 146, "\u201c": 147, "\u201d": 148, "\u2022": 149, "\u2013": 150, "\u2014": 151, "\u2026": 133, "\u20ac": 128 };

const code = ch => { const c = ch.codePointAt(0); return WINANSI[ch] ?? (c < 127 ? Math.max(c, 32) : c >= 160 && c <= 255 ? c : 63); };
export const clean = text => String(text).replace(/₹/g, "Rs").replace(/\s+/g, " ");
export const width = (text, font, size) => [...text].reduce((n, ch) => n + (FONTS[font][2][code(ch) - 32] ?? 556), 0) * size / 1000;

// spans: [{ text, font }] -> lines of [{ text, font }] no wider than `limit`
export function wrap(spans, size, limit) {
  const words = [];
  let glue = false;
  for (const { text, font = "regular" } of spans) {
    for (const piece of clean(text).split(/( )/)) {
      if (piece === " ") glue = false;
      else if (piece) { words.push({ text: piece, font, joined: glue }); glue = true; }
    }
  }
  const lines = [[]];
  let used = 0;
  for (let w of words) {
    const space = used && !w.joined ? width(" ", w.font, size) : 0;
    if (used && used + space + width(w.text, w.font, size) > limit) { lines.push([]); used = 0; }
    // a single word wider than the line is broken
    while (!used && width(w.text, w.font, size) > limit && w.text.length > 1) {
      let n = w.text.length - 1;
      while (n > 1 && width(w.text.slice(0, n), w.font, size) > limit) n--;
      lines[lines.length - 1].push({ text: w.text.slice(0, n), font: w.font });
      lines.push([]);
      w = { ...w, text: w.text.slice(n) };
    }
    const text = used && !w.joined ? " " + w.text : w.text;
    lines[lines.length - 1].push({ text, font: w.font });
    used += width(text, w.font, size);
  }
  return lines;
}

const rgb = hex => [0, 2, 4].map(i => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(3)).join(" ");
const literal = text => `(${[...text].map(ch => {
  const c = code(ch);
  return c === 40 || c === 41 || c === 92 ? "\\" + String.fromCharCode(c) : c < 127 ? String.fromCharCode(c) : "\\" + c.toString(8).padStart(3, "0");
}).join("")})`;

export class Page {
  constructor() { this.ops = []; }
  text(x, y, spans, size, color = "000000") {
    let at = x;
    for (const { text, font = "regular" } of spans) {
      this.ops.push(`BT /${FONTS[font][0]} ${size} Tf ${rgb(color)} rg ${at.toFixed(2)} ${y.toFixed(2)} Td ${literal(text)} Tj ET`);
      at += width(text, font, size);
    }
  }
  fill(x, y, w, h, color) { this.ops.push(`${rgb(color)} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`); }
  line(x1, y1, x2, y2, color, weight) { this.ops.push(`${rgb(color)} RG ${weight} w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`); }
}

export function assemble(pages, title) {
  const enc = new TextEncoder();
  const objects = [`<< /Type /Catalog /Pages 2 0 R >>`, null];
  const fonts = Object.values(FONTS).map(([name, base]) => {
    objects.push(`<< /Type /Font /Subtype /Type1 /BaseFont /${base} /Encoding /WinAnsiEncoding >>`);
    return `/${name} ${objects.length} 0 R`;
  });
  const kids = pages.map(p => {
    const stream = p.ops.join("\n");
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /Font << ${fonts.join(" ")} >> >> /Contents ${objects.length} 0 R >>`);
    return `${objects.length} 0 R`;
  });
  objects[1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.join(" ")}] >>`;
  objects.push(`<< /Title ${literal(title)} >>`);
  const parts = [enc.encode("%PDF-1.4\n")], offsets = [];
  let at = parts[0].length;
  objects.forEach((body, i) => {
    const part = enc.encode(`${i + 1} 0 obj\n${body}\nendobj\n`);
    offsets.push(at); at += part.length; parts.push(part);
  });
  parts.push(enc.encode(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => String(o).padStart(10, "0") + " 00000 n \n").join("")}` +
                        `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${objects.length} 0 R >>\nstartxref\n${at}\n%%EOF\n`));
  return join(parts);
}
