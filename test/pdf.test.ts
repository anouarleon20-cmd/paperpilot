import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { contentToText, extractPdfText, parseToUnicode } from "../server/docs/pdf.ts";
import { textToPdf, writePdf } from "../server/docs/pdfwrite.ts";

test("round-trips text, euro signs and accents through writer and reader", () => {
  const pdf = writePdf(
    [
      { text: "Energiecontract Vattenval", bold: true, size: 16 },
      { text: "Maandbedrag: € 124,50 (incl. btw)" },
      { text: "Opzegtermijn: één maand (tekst met haakjes) en \\ backslash" },
      { text: "\f" },
      { text: "Pagina twee" },
    ],
    { title: "Energy contract" },
  );
  const out = extractPdfText(pdf);
  assert.equal(out.pages.length, 2);
  assert.equal(out.title, "Energy contract");
  assert.match(out.pages[0]!, /^Energiecontract Vattenval\nMaandbedrag: € 124,50 \(incl\. btw\)/);
  assert.match(out.pages[0]!, /één maand \(tekst met haakjes\) en \\ backslash/);
  assert.equal(out.pages[1], "Pagina twee");
  assert.equal(out.scanned, false);
});

test("wraps long paragraphs onto several lines and pages", () => {
  const long = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ");
  const out = extractPdfText(textToPdf(`${long}\n\f\nEnd`, "Long"));
  assert.ok(out.pages.length >= 2);
  assert.match(out.pages.join(" "), /word0 word1/);
  assert.match(out.pages.at(-1)!, /End/);
});

test("decodes TJ kerning, T* line breaks and hex strings", () => {
  const text = contentToText("BT /F1 10 Tf 14 TL 72 700 Td [(Hel) -20 (lo) -300 (World)] TJ T* <4E657874> Tj ET");
  assert.equal(text, "Hello World\nNext");
});

test("maps two-byte Identity-H codes through a ToUnicode CMap", () => {
  const cmap = parseToUnicode("beginbfchar <0003> <0020> endbfchar beginbfrange <0024> <0026> <0041> <0050> <0050> [<20AC>] endbfrange");
  assert.equal(cmap.get(0x24), "A");
  assert.equal(cmap.get(0x26), "C");
  assert.equal(cmap.get(0x50), "€");
  const fonts = new Map([["F1", { bytes: 2 as const, map: cmap }]]);
  assert.equal(contentToText("BT /F1 12 Tf 0 0 Td <002400250003002600030050> Tj ET", fonts), "AB C €");
});

test("reads object streams (PDF 1.5) and flags scans", () => {
  // Hand-built PDF whose page and font objects live inside a compressed object stream.
  const content = deflateSync(Buffer.from("BT /F1 12 Tf 50 700 Td (Inside an object stream) Tj ET"));
  const pagesObj = "<< /Type /Pages /Kids [3 0 R] /Count 1 >> ";
  const pageObj = "<< /Type /Page /Parent 2 0 R /Resources << >> /Contents 4 0 R >>";
  const header = `2 0 3 ${pagesObj.length} `;
  const objstm = deflateSync(Buffer.from(header + pagesObj + pageObj));
  const pdf = Buffer.concat([
    Buffer.from("%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"),
    Buffer.from(`4 0 obj\n<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`),
    content,
    Buffer.from(`\nendstream\nendobj\n5 0 obj\n<< /Type /ObjStm /N 2 /First ${header.length} /Length ${objstm.length} /Filter /FlateDecode >>\nstream\n`),
    objstm,
    Buffer.from("\nendstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF"),
  ]);
  const out = extractPdfText(pdf);
  assert.deepEqual(out.pages, ["Inside an object stream"]);

  const scan = writePdf([{ text: "" }]);
  assert.equal(extractPdfText(scan).scanned, true);
  assert.throws(() => extractPdfText(Buffer.from("hello")), /Not a PDF/);
});
