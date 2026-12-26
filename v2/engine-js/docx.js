/* A small Word document writer: headings, paragraphs and tables. */
import { zip } from "./zip.js";
import { esc } from "./xlsx.js";

const run = ({ text, bold, italic, size, color }) => {
  const props = `${bold ? "<w:b/>" : ""}${italic ? "<w:i/>" : ""}${color ? `<w:color w:val="${color}"/>` : ""}${size ? `<w:sz w:val="${size * 2}"/>` : ""}`;
  return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
};
export const paragraph = (runs, { style, right } = {}) => {
  const props = `${style ? `<w:pStyle w:val="${style}"/>` : ""}${right ? '<w:jc w:val="right"/>' : ""}`;
  return `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ""}${[].concat(runs).map(r => run(typeof r === "string" ? { text: r } : r)).join("")}</w:p>`;
};

// head: [text]; rows: [{ cells: [text], bold, right: [boolean] }]
export function table(head, rows) {
  const width = Math.floor(9638 / head.length);
  const cell = (content, fill) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${fill ? `<w:shd w:val="clear" w:fill="${fill}"/>` : ""}</w:tcPr>${content}</w:tc>`;
  const edges = ["top", "left", "bottom", "right", "insideH", "insideV"].map(e => `<w:${e} w:val="single" w:sz="4" w:space="0" w:color="000000"/>`).join("");
  return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${edges}</w:tblBorders></w:tblPr><w:tblGrid>${head.map(() => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>` +
    `<w:tr><w:trPr><w:tblHeader/></w:trPr>${head.map(h => cell(paragraph({ text: h, bold: true, size: 8.5, color: "FFFFFF" }), "0D1540")).join("")}</w:tr>` +
    rows.map(r => `<w:tr>${r.cells.map((v, i) => cell(paragraph({ text: v, size: 8.5, bold: r.bold }, { right: r.right[i] }))).join("")}</w:tr>`).join("") + "</w:tbl>";
}

export function document(blocks) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const font = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial" w:eastAsia="Arial"/>';
  const heading = (n, size) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr>${font}<w:b/><w:color w:val="0D1540"/><w:sz w:val="${size * 2}"/></w:rPr></w:style>`;
  const relation = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const rels = (kind, target) => `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relation}/${kind}" Target="${target}"/></Relationships>`;
  const type = "application/vnd.openxmlformats-officedocument.wordprocessingml";
  return zip([
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${type}.styles+xml"/></Types>`],
    ["_rels/.rels", rels("officeDocument", "word/document.xml")],
    ["word/_rels/document.xml.rels", rels("styles", "styles.xml")],
    ["word/styles.xml", `<?xml version="1.0" encoding="UTF-8"?><w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${font}<w:sz w:val="20"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="100"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${heading(1, 16)}${heading(2, 12)}</w:styles>`],
    ["word/document.xml", `<?xml version="1.0" encoding="UTF-8"?><w:document ${ns}><w:body>${blocks.join("")}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`],
  ]);
}
