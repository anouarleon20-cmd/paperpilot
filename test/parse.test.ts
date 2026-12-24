import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { decodeHeader, htmlToText, parseEmail, parseFile, readZipEntry, sniffMime, UnsupportedFile } from "../server/docs/parse.ts";
import { writePdf } from "../server/docs/pdfwrite.ts";

/** Minimal zip writer for tests (deflate entries). */
function zip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = deflateRawSync(Buffer.from(content));
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

test("reads DOCX paragraphs, entities and page breaks", () => {
  const doc = zip({
    "word/document.xml":
      '<w:document><w:body><w:p><w:r><w:t>Huurovereenkomst</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">Huur: € 1.250 &amp; servicekosten </w:t></w:r></w:p>' +
      '<w:p><w:r><w:br w:type="page"/><w:t>Pagina 2</w:t></w:r></w:p></w:body></w:document>',
    "docProps/core.xml": "<cp:coreProperties><dc:title>Rental agreement</dc:title></cp:coreProperties>",
  });
  assert.equal(readZipEntry(doc, "missing.xml"), null);
  const mime = sniffMime(doc, "huur.docx");
  const parsed = parseFile(doc, mime);
  assert.equal(parsed.kind, "docx");
  assert.deepEqual(parsed.pages, ["Huurovereenkomst\nHuur: € 1.250 & servicekosten", "Pagina 2"]);
  assert.equal(parsed.title, "Rental agreement");
});

test("decodes multipart emails with quoted-printable and encoded headers", () => {
  const eml = [
    "From: =?utf-8?Q?Ziggo_Klantenservice?= <noreply@ziggo.example>",
    "Subject: =?utf-8?B?SmUgbmlldXdlIHRhcmllZg==?=",
    "Date: Mon, 2 Dec 2026 09:00:00 +0100",
    'Content-Type: multipart/alternative; boundary="b1"',
    "",
    "--b1",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: quoted-printable",
    "",
    "Vanaf 1 februari betaal je =E2=82=AC 54,95 per maand.=",
    " Opzeggen kan tot 31 januari.",
    "--b1",
    "Content-Type: text/html",
    "",
    "<p>ignored</p>",
    "--b1--",
  ].join("\r\n");
  const parsed = parseEmail(eml);
  assert.equal(parsed.title, "Je nieuwe tarief");
  assert.match(parsed.pages[0]!, /From: Ziggo Klantenservice/);
  assert.match(parsed.pages[0]!, /betaal je € 54,95 per maand\. Opzeggen kan tot 31 januari\./);
  assert.equal(decodeHeader("plain"), "plain");
  assert.equal(htmlToText("<p>a&amp;b</p><script>x()</script><br>c"), "a&b\n\nc");
});

test("sniffs types by content and rejects unknown files", () => {
  assert.equal(sniffMime(writePdf([{ text: "x" }]), "renamed.txt"), "application/pdf");
  assert.equal(sniffMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]), "scan.png"), "image/png");
  assert.equal(parseFile(Buffer.from([0xff, 0xd8, 0xff]), "image/jpeg").needsVision, true);
  assert.deepEqual(parseFile(Buffer.from("page one\fpage two"), "text/plain").pages, ["page one", "page two"]);
  assert.throws(() => sniffMime(Buffer.from("MZ..."), "virus.exe"), UnsupportedFile);
});
