/* Excel workbooks: writing with live formulas and stored values, and reading uploaded files.
 * The writer covers the parts of xlsxwriter that the Python exports use. */
import { zip, unzip } from "./zip.js";

export const esc = x => String(x).replace(/[^\t\n\r\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const colName = c => (c >= 26 ? colName(Math.floor(c / 26) - 1) : "") + String.fromCharCode(65 + (c % 26));
const ref = (r, c, fixed) => fixed ? `$${colName(c)}$${r + 1}` : `${colName(c)}${r + 1}`;
const EPOCH = Date.UTC(1899, 11, 30);
export const serial = iso => (Date.parse(iso.slice(0, 10) + "T00:00:00Z") - EPOCH) / 86400000;

class Sheet {
  constructor(name) { Object.assign(this, { name, cells: new Map(), cols: {}, rows: {}, links: [], validations: [] }); }
  put(r, c, cell) {
    if (!this.cells.has(r)) this.cells.set(r, new Map());
    this.cells.get(r).set(c, cell);
  }
  writeNumber(r, c, v, f) { this.put(r, c, { v: Number(v), f }); }
  writeString(r, c, v, f) { this.put(r, c, { v: String(v).slice(0, 32767), f }); }
  writeBlank(r, c, _, f) { if (f) this.put(r, c, { v: null, f }); }
  writeDate(r, c, day, f) { this.put(r, c, { v: typeof day === "number" ? day : serial(day), f }); }
  writeFormula(r, c, formula, f, value = 0) { this.put(r, c, { formula: formula.replace(/^=/, ""), v: value, f }); }
  write(r, c, v, f) {
    if (v === null || v === undefined || v === "") this.writeBlank(r, c, null, f);
    else if (typeof v === "number") this.put(r, c, { v, f });
    else if (typeof v === "boolean") this.put(r, c, { v, f });
    else if (String(v).startsWith("=")) this.put(r, c, { formula: String(v).slice(1), v: 0, f });
    else this.writeString(r, c, v, f);
  }
  writeLink(r, c, location, f, text) { this.writeString(r, c, text, f); this.links.push({ at: ref(r, c), location, text }); }
  setColumn(a, b, width, f) { for (let i = a; i <= b; i++) this.cols[i] = { width, f }; }
  setRow(r, height) { this.rows[r] = height; }
  freeze(r, c) { this.frozen = [r, c]; }
  repeatRow(r) { this.repeat = r; }
  autofilter(r1, c1, r2, c2) { this.filter = [r1, c1, r2, c2]; }
  validateList(r1, c1, r2, c2, values) { this.validations.push({ range: `${ref(r1, c1)}:${ref(r2, c2)}`, values }); }
}

export class Workbook {
  constructor() { this.sheets = []; this.formats = []; }
  addFormat(props) { const f = { ...props }; this.formats.push(f); return f; }
  addWorksheet(name) { const s = new Sheet(name); this.sheets.push(s); return s; }

  styles() {
    const pool = () => { const list = []; return { list, id: xml => { let i = list.indexOf(xml); if (i < 0) i = list.push(xml) - 1; return i; } }; };
    const fonts = pool(), fills = pool(), borders = pool(), xfs = pool(), numFmts = new Map();
    const color = hex => `rgb="FF${hex.slice(1)}"`;
    const side = (p, k) => (p.border || p[k]) ? `<${k} style="thin"><color ${color(p.border_color || "#000000")}/></${k}>` : `<${k}/>`;
    fonts.id('<font><sz val="11"/><name val="Calibri"/></font>');
    fills.id('<fill><patternFill patternType="none"/></fill>');
    fills.id('<fill><patternFill patternType="gray125"/></fill>');
    borders.id("<border><left/><right/><top/><bottom/><diagonal/></border>");
    xfs.id('<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>');
    const index = new Map(this.formats.map(p => {
      const font = fonts.id(`<font>${p.bold ? "<b/>" : ""}<sz val="${p.font_size || 11}"/>${p.font_color ? `<color ${color(p.font_color === "white" ? "#FFFFFF" : p.font_color)}/>` : ""}<name val="${p.font_name || "Calibri"}"/></font>`);
      const fill = p.bg_color ? fills.id(`<fill><patternFill patternType="solid"><fgColor ${color(p.bg_color)}/><bgColor indexed="64"/></patternFill></fill>`) : 0;
      const border = borders.id(`<border>${side(p, "left")}${side(p, "right")}${side(p, "top")}${side(p, "bottom")}<diagonal/></border>`);
      let num = 0;
      if (p.num_format) {
        if (p.num_format === "0") num = 1;
        else { if (!numFmts.has(p.num_format)) numFmts.set(p.num_format, 164 + numFmts.size); num = numFmts.get(p.num_format); }
      }
      const vertical = { vcenter: "center", top: "top" }[p.valign];
      const alignment = `<alignment${p.align ? ` horizontal="${p.align}"` : ""}${vertical ? ` vertical="${vertical}"` : ""}${p.text_wrap ? ' wrapText="1"' : ""}/>`;
      return [p, xfs.id(`<xf numFmtId="${num}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${alignment}</xf>`)];
    }));
    const group = (tag, list) => `<${tag} count="${list.length}">${list.join("")}</${tag}>`;
    const xml = `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      (numFmts.size ? group("numFmts", [...numFmts].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${esc(code)}"/>`)) : "") +
      group("fonts", fonts.list) + group("fills", fills.list) + group("borders", borders.list) +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' + group("cellXfs", xfs.list) +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
    return { xml, index };
  }

  sheetXml(s, index) {
    const style = f => f ? ` s="${index.get(f)}"` : "";
    const rowNumbers = [...new Set([...s.cells.keys(), ...Object.keys(s.rows).map(Number)])].sort((a, b) => a - b);
    const rows = rowNumbers.map(r => {
      const cells = [...(s.cells.get(r) || [])].sort((a, b) => a[0] - b[0]).map(([c, cell]) => {
        const open = `<c r="${ref(r, c)}"${style(cell.f)}`;
        if (cell.formula !== undefined) {
          const text = typeof cell.v === "string";
          return `${open}${text ? ' t="str"' : ""}><f>${esc(cell.formula)}</f><v>${text ? esc(cell.v) : Number.isFinite(cell.v) ? cell.v : 0}</v></c>`;
        }
        if (cell.v === null) return `${open}/>`;
        if (typeof cell.v === "number") return `${open}><v>${Number.isFinite(cell.v) ? cell.v : 0}</v></c>`;
        if (typeof cell.v === "boolean") return `${open} t="b"><v>${cell.v ? 1 : 0}</v></c>`;
        return `${open} t="inlineStr"><is><t xml:space="preserve">${esc(cell.v)}</t></is></c>`;
      }).join("");
      return `<row r="${r + 1}"${s.rows[r] ? ` ht="${s.rows[r]}" customHeight="1"` : ""}>${cells}</row>`;
    }).join("");
    let pane = "";
    if (s.frozen) {
      const [r, c] = s.frozen, active = r && c ? "bottomRight" : r ? "bottomLeft" : "topRight";
      pane = `<pane${c ? ` xSplit="${c}"` : ""}${r ? ` ySplit="${r}"` : ""} topLeftCell="${ref(r, c)}" activePane="${active}" state="frozen"/>`;
    }
    const cols = Object.entries(s.cols).map(([i, { width, f }]) => `<col min="${+i + 1}" max="${+i + 1}" width="${width + 0.7109375}"${f ? ` style="${index.get(f)}"` : ""} customWidth="1"/>`).join("");
    return `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      (s.fit ? '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' : "") +
      `<sheetViews><sheetView workbookViewId="0"${s.hideGrid ? ' showGridLines="0"' : ""}>${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>` +
      (cols ? `<cols>${cols}</cols>` : "") + `<sheetData>${rows}</sheetData>` +
      (s.filter ? `<autoFilter ref="${ref(s.filter[0], s.filter[1])}:${ref(s.filter[2], s.filter[3])}"/>` : "") +
      (s.validations.length ? `<dataValidations count="${s.validations.length}">${s.validations.map(v => `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${v.range}"><formula1>"${esc(v.values.join(","))}"</formula1></dataValidation>`).join("")}</dataValidations>` : "") +
      (s.links.length ? `<hyperlinks>${s.links.map(l => `<hyperlink ref="${l.at}" location="${esc(l.location)}" display="${esc(l.text)}"/>`).join("")}</hyperlinks>` : "") +
      '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>' +
      (s.fit ? '<pageSetup paperSize="9" orientation="landscape" fitToHeight="0"/>' : "") + "</worksheet>";
  }

  build() {
    const { xml, index } = this.styles();
    const quoted = s => `'${s.name.replace(/'/g, "''")}'`;
    const names = this.sheets.flatMap((s, i) => [
      ...(s.filter ? [`<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${esc(`${quoted(s)}!${ref(s.filter[0], s.filter[1], true)}:${ref(s.filter[2], s.filter[3], true)}`)}</definedName>`] : []),
      ...(s.repeat !== undefined ? [`<definedName name="_xlnm.Print_Titles" localSheetId="${i}">${esc(`${quoted(s)}!$${s.repeat + 1}:$${s.repeat + 1}`)}</definedName>`] : []),
    ]);
    const type = "application/vnd.openxmlformats-officedocument.spreadsheetml";
    const relation = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const rels = list => `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, kind, target]) => `<Relationship Id="${id}" Type="${relation}/${kind}" Target="${target}"/>`).join("")}</Relationships>`;
    return zip([
      ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/>${this.sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${type}.worksheet+xml"/>`).join("")}</Types>`],
      ["_rels/.rels", rels([["rId1", "officeDocument", "xl/workbook.xml"]])],
      ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${relation}"><bookViews><workbookView/></bookViews><sheets>${this.sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets>${names.length ? `<definedNames>${names.join("")}</definedNames>` : ""}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`],
      ["xl/_rels/workbook.xml.rels", rels([...this.sheets.map((_, i) => [`rId${i + 1}`, "worksheet", `worksheets/sheet${i + 1}.xml`]), [`rId${this.sheets.length + 1}`, "styles", "styles.xml"]])],
      ["xl/styles.xml", xml],
      ...this.sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, this.sheetXml(s, index)]),
    ]);
  }
}

// ------------------------------------------------------------ reading
export class DateCell {
  constructor(serialNumber) { this.iso = new Date(EPOCH + Math.round(serialNumber * 86400) * 1000).toISOString().slice(0, 19); }
  toString() { return this.iso.replace("T", " "); }
}

const decode = s => s.replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (_, e) =>
  e[0] === "#" ? String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : +e.slice(1)) : { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e])
  .replace(/_x([0-9a-fA-F]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
// Every <tag> element of the XML, whatever its namespace prefix: [attributes, inner text]
const elements = (xml, tag) => [...xml.matchAll(new RegExp(`<(?:\\w+:)?${tag}(?=[\\s/>])((?:[^>"']|"[^"]*"|'[^']*')*?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${tag}>)`, "g"))]
  .map(m => [Object.fromEntries([...m[1].matchAll(/([\w:]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(a => [a[1], decode(a[2] ?? a[3])])), m[2] ?? ""]);
const textOf = xml => elements(xml.replace(/<(?:\w+:)?rPh[\s\S]*?<\/(?:\w+:)?rPh>/g, ""), "t").map(([, t]) => decode(t)).join("");

const isDateFormat = code => /[dmyhs]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, ""));

// [{ name, rows: [[value]], cells: Map("A1" -> { value, formula, format }) }]
export function readWorkbook(bytes) {
  const files = unzip(bytes), text = name => files[name] ? new TextDecoder().decode(files[name]()) : "";
  const shared = elements(text("xl/sharedStrings.xml"), "si").map(([, x]) => textOf(x));
  const styles = text("xl/styles.xml");
  const custom = Object.fromEntries(elements(styles, "numFmt").map(([a]) => [a.numFmtId, a.formatCode]));
  const cellXfs = elements(styles, "cellXfs")[0]?.[1] || "";
  const formats = elements(cellXfs, "xf").map(([a]) => {
    const id = +a.numFmtId || 0;
    const code = custom[id] ?? (id >= 14 && id <= 22 || id >= 45 && id <= 47 ? "d-mmm-yy" : id === 1 ? "0" : "General");
    return { code, date: isDateFormat(code) };
  });
  const targets = Object.fromEntries(elements(text("xl/_rels/workbook.xml.rels"), "Relationship").map(([a]) => [a.Id, a.Target]));
  const book = elements(text("xl/workbook.xml"), "sheet");
  if (!book.length) throw new Error("No sheets found");
  let total = 0;
  return book.map(([a]) => {
    const target = targets[a["r:id"]];
    const xml = text(target.startsWith("/") ? target.slice(1) : "xl/" + target);
    const rows = [], cells = new Map();
    let width = 0, rowAt = 0;
    for (const [ra, inner] of elements(xml, "row")) {
      rowAt = ra.r ? +ra.r : rowAt + 1;
      if (rowAt > 100000) throw new Error("The sheet has too many rows");
      const row = [];
      let colAt = -1;
      for (const [ca, body] of elements(inner, "c")) {
        const letters = ca.r ? ca.r.match(/^[A-Z]+/)[0] : null;
        colAt = letters ? [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : colAt + 1;
        if (colAt > 500) continue;
        const v = elements(body, "v")[0]?.[1], format = formats[+ca.s || 0] || { code: "General" };
        let value = null;
        if (ca.t === "inlineStr") value = textOf(body);
        else if (v !== undefined && v !== "") {
          if (ca.t === "s") value = shared[+v] ?? null;
          else if (ca.t === "str" || ca.t === "e") value = decode(v);
          else if (ca.t === "b") value = v === "1";
          else value = format.date ? new DateCell(+v) : +v;
        }
        const formula = elements(body, "f")[0]?.[1];
        row[colAt] = value;
        if (++total > 2000000) throw new Error("The file has too many cells");
        cells.set(`${colName(colAt)}${rowAt}`, { value, formula: formula === undefined ? null : decode(formula), format: format.code });
        if (value !== null) width = Math.max(width, colAt + 1);
      }
      rows[rowAt - 1] = row;
    }
    return { name: a.name, rows: Array.from(rows, r => Array.from({ length: width }, (_, i) => r?.[i] ?? null)), cells };
  });
}
