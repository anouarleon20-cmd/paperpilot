// A year of paperwork for a fictional Amsterdam resident, Sam de Vries.
// Companies and people are invented. Dates are relative to today so the
// deadlines are always live when the demo is loaded.

import { deflateRawSync, deflateSync } from "node:zlib";
import { writePdf, type PdfLine } from "../server/docs/pdfwrite.ts";
import { addDays, addMonths } from "../server/extract/parsers.ts";

const DAY = 86_400_000;
export const rel = (days: number, from = new Date()): string => new Date(from.getTime() + days * DAY).toISOString().slice(0, 10);
const NL_MONTHS = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"];
const EN_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const nl = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${NL_MONTHS[m! - 1]} ${y}`;
};
const en = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${EN_MONTHS[m! - 1]} ${y}`;
};
/** First day of the month after `days` from now. */
const firstOfMonth = (days: number) => {
  const d = new Date(Date.now() + days * DAY);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
};

export interface DemoFile {
  filename: string;
  data: Buffer;
  /** What a careful human would extract; used by the eval. */
  expect: {
    docType: string;
    issuer: string;
    monthlyCost?: number;
    deadlines?: { kind: string; date: string }[];
  };
}

const H = (text: string, size = 15): PdfLine => ({ text, size, bold: true });
const P = (text: string, gap = 0): PdfLine => ({ text, gap });
const addr = (lines: string[]): PdfLine[] => lines.map((t, i) => ({ text: t, size: 9, gap: i ? 0 : 4 }));

function zip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = deflateRawSync(Buffer.from(content));
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(Buffer.byteLength(content), 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(Buffer.byteLength(content), 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    centrals.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

function docx(title: string, paragraphs: string[]): Buffer {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const body = paragraphs.map((p) => `<w:p><w:r><w:t xml:space="preserve">${esc(p)}</w:t></w:r></w:p>`).join("");
  return zip({
    "[Content_Types].xml": '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
    "word/document.xml": `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
    "docProps/core.xml": `<?xml version="1.0"?><cp:coreProperties xmlns:cp="x" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(title)}</dc:title></cp:coreProperties>`,
  });
}

/** A small grey PNG standing in for a phone photo of a paper letter (no text layer). */
function scanPng(): Buffer {
  const w = 40;
  const h = 56;
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 0; // greyscale
  const rows = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rows[y * (w + 1) + 1 + x] = y % 6 === 0 && x > 4 && x < 34 ? 140 : 236;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

export function demoFiles(): DemoFile[] {
  const sam = ["Sam de Vries", "Ruysdaelkade 41-2", "1072 AL Amsterdam"];

  const energyEnd = rel(58);
  const energyStart = rel(58 - 365 + 1);
  const gymEnd = rel(76);
  const carRenew = rel(41);
  const taxIssued = rel(-12);
  const phoneDue = rel(9);
  const priceFrom = firstOfMonth(20);
  const rentFrom = firstOfMonth(70);

  return [
    {
      filename: "Nordwind energiecontract.pdf",
      data: writePdf(
        [
          H("Nordwind Energie B.V."),
          ...addr(sam),
          P(`Amsterdam, ${nl(rel(-307))}`, 10),
          H("Energieovereenkomst Stroom & Gas", 12),
          P("Klantnummer: NW-448812", 6),
          P(`Ingangsdatum: ${nl(energyStart)}`),
          P(`Einddatum: ${nl(energyEnd)}`),
          P("Na de einddatum wordt de overeenkomst stilzwijgend verlengd voor onbepaalde tijd tegen het dan geldende variabele tarief.", 6),
          P("Maandbedrag (voorschot): € 124,50 per maand, maandelijks automatisch afgeschreven.", 6),
          P("Opzeggen kan schriftelijk of via Mijn Nordwind, met een opzegtermijn van één maand.", 6),
          P("IBAN incasso: NL91 ABNA 0417 1643 00", 6),
          { text: "\f" },
          H("Algemene voorwaarden (samenvatting)", 12),
          P("Bij tussentijdse opzegging van een contract met vaste looptijd brengen wij een opzegvergoeding van € 50,00 in rekening.", 6),
          P("Wijzigingen in tarieven worden minimaal 30 dagen van tevoren aangekondigd."),
        ],
        { title: "Energiecontract Nordwind" },
      ),
      expect: { docType: "contract", issuer: "Nordwind Energie", monthlyCost: 124.5, deadlines: [{ kind: "cancellation", date: addMonths(energyEnd, -1) }, { kind: "renewal", date: energyEnd }] },
    },
    {
      filename: "Kabelnet abonnement.pdf",
      data: writePdf(
        [H("Kabelnet B.V."), ...addr(sam), P(`Datum: ${nl(rel(-420))}`, 10), H("Bevestiging Internet 500 Mbit/s", 12), P("Klantnummer: KN-20931", 6), P("Je betaalt € 49,95 per maand.", 6), P("Het abonnement loopt per maand door en is maandelijks opzegbaar met een opzegtermijn van 1 maand.", 6)],
        { title: "Kabelnet abonnement" },
      ),
      expect: { docType: "contract", issuer: "Kabelnet", monthlyCost: 49.95 },
    },
    {
      filename: "Kabelnet nieuw tarief.eml",
      data: Buffer.from(
        [
          "From: Kabelnet <noreply@kabelnet.example>",
          `Date: ${new Date(Date.now() - 6 * DAY).toUTCString()}`,
          "Subject: =?utf-8?Q?Je_nieuwe_maandprijs?=",
          "MIME-Version: 1.0",
          "Content-Type: text/plain; charset=utf-8",
          "Content-Transfer-Encoding: quoted-printable",
          "",
          "Beste Sam,",
          "",
          `Datum: ${nl(rel(-6))}`,
          `Vanaf ${nl(priceFrom)} betaal je =E2=82=AC 54,95 per maand voor Internet 500 Mbit/s.`,
          "Niet akkoord? Je kunt je abonnement kosteloos opzeggen tot de nieuwe prijs ingaat.",
          "",
          "Klantnummer: KN-20931",
          "Groet, Team Kabelnet",
        ].join("\r\n"),
      ),
      expect: { docType: "contract", issuer: "Kabelnet", monthlyCost: 54.95 },
    },
    {
      filename: "StreamFlix receipt.pdf",
      data: writePdf(
        [H("StreamFlix Ltd"), P(`Receipt date: ${en(rel(-70))}`, 8), P("Standard plan, billed monthly", 6), P("Monthly price: € 13,99 per month", 4), P("Payment received with thanks.", 6)],
        { title: "StreamFlix receipt" },
      ),
      expect: { docType: "receipt", issuer: "StreamFlix" },
    },
    {
      filename: "StreamFlix price update.eml",
      data: Buffer.from(
        [
          "From: StreamFlix <info@streamflix.example>",
          `Date: ${new Date(Date.now() - 3 * DAY).toUTCString()}`,
          "Subject: An update to your StreamFlix plan",
          "Content-Type: text/plain; charset=utf-8",
          "",
          "Hi Sam,",
          `Date: ${en(rel(-3))}`,
          `From ${en(priceFrom)}, your Standard plan will cost € 15,99 per month.`,
          "You can cancel at any time in your account settings.",
        ].join("\r\n"),
      ),
      expect: { docType: "letter", issuer: "StreamFlix", monthlyCost: 15.99 },
    },
    {
      filename: "FitFabriek lidmaatschap.pdf",
      data: writePdf(
        [
          H("FitFabriek B.V."),
          ...addr(sam),
          H("Lidmaatschapsovereenkomst", 12),
          P("Lidnummer: FF-7781", 6),
          P(`Einddatum: ${nl(gymEnd)}`),
          P("Daarna wordt het lidmaatschap stilzwijgend verlengd met telkens een maand.", 4),
          P("Contributie € 29,99 per maand", 6),
          P("Opzegtermijn: 1 maand. Opzeggen kan alleen schriftelijk of aan de balie.", 6),
        ],
        { title: "Sportschool FitFabriek" },
      ),
      expect: { docType: "contract", issuer: "FitFabriek", monthlyCost: 29.99, deadlines: [{ kind: "cancellation", date: addMonths(gymEnd, -1) }, { kind: "renewal", date: gymEnd }] },
    },
    {
      filename: "Zorgplus polis.pdf",
      data: writePdf(
        [
          H("Zorgplus Verzekeringen N.V."),
          ...addr(sam),
          H("Polisblad zorgverzekering", 12),
          P("Polisnummer: ZP-55120", 6),
          P("Basisverzekering + Aanvullend Tand 250", 4),
          P("Premie € 142,00 per maand", 4),
          P("Verplicht eigen risico € 385", 4),
          P(`Einddatum: ${nl(`${new Date().getUTCFullYear() + 1}-12-31`)}`, 4),
          P("Daarna wordt de verzekering automatisch verlengd. Opzegtermijn: 1 maand.", 4),
        ],
        { title: "Zorgverzekering Zorgplus" },
      ),
      expect: { docType: "insurance", issuer: "Zorgplus Verzekeringen", monthlyCost: 142 },
    },
    {
      filename: "Autoveilig car insurance renewal.pdf",
      data: writePdf(
        [
          H("Autoveilig Insurance Ltd"),
          ...addr(sam),
          P(`Date: ${en(rel(-15))}`, 8),
          H("Your car insurance renewal", 12),
          P("Policy number: AV-90314-NL", 6),
          P(`Your policy ends on ${en(carRenew)} and renews automatically for another year.`, 4),
          P("Annual premium for the coming year: € 612,00 per year (last year € 540,00 per year).", 4),
          P("If you do not want to renew, please give 30 days notice before the end date.", 4),
        ],
        { title: "Car insurance renewal" },
      ),
      expect: { docType: "insurance", issuer: "Autoveilig Insurance", monthlyCost: 51, deadlines: [{ kind: "cancellation", date: addDays(carRenew, -30) }, { kind: "renewal", date: carRenew }] },
    },
    {
      filename: "Huurovereenkomst Ruysdaelkade.docx",
      data: docx("Huurovereenkomst Ruysdaelkade 41-2", [
        "Woonstede Verhuur B.V.",
        "Huurovereenkomst woonruimte",
        "Adres: Ruysdaelkade 41-2, Amsterdam",
        "Contractnummer: WV-2291",
        `Ingangsdatum: ${nl(rel(-640))}`,
        "De huurovereenkomst is aangegaan voor onbepaalde tijd.",
        "Huur: € 1.250,00 per maand, te voldoen vóór de eerste van iedere maand.",
        "De huurder kan de overeenkomst opzeggen met een opzegtermijn van één maand.",
      ]),
      expect: { docType: "contract", issuer: "Woonstede Verhuur", monthlyCost: 1250 },
    },
    {
      filename: "Huurverhoging.pdf",
      data: writePdf(
        [
          H("Woonstede Verhuur B.V."),
          ...addr(sam),
          P(`Datum: ${nl(rel(-9))}`, 8),
          H("Voorstel huurverhoging", 12),
          P("Contractnummer: WV-2291", 6),
          P(`Per ${nl(rentFrom)} wordt uw huur € 1.312,50 per maand.`, 4),
          P("Bent u het niet eens met dit voorstel? Dan kunt u binnen zes weken na de dagtekening bezwaar maken bij de verhuurder.", 4),
        ],
        { title: "Huurverhoging Woonstede" },
      ),
      expect: { docType: "letter", issuer: "Woonstede Verhuur", monthlyCost: 1312.5, deadlines: [{ kind: "response", date: rel(-9 + 42) }] },
    },
    {
      filename: "Belastingdienst voorlopige aanslag.pdf",
      data: writePdf(
        [
          H("Belastingdienst"),
          ...addr(sam),
          P(`Dagtekening: ${nl(taxIssued)}`, 8),
          H(`Voorlopige aanslag inkomstenbelasting ${new Date().getUTCFullYear() + 1}`, 12),
          P("Aanslagnummer: 1234.56.789.H.76", 6),
          P("U moet € 1.240,00 betalen in 11 termijnen.", 4),
          P("Bent u het niet eens met deze aanslag? Dan kunt u binnen zes weken na de dagtekening bezwaar maken.", 4),
        ],
        { title: "Voorlopige aanslag" },
      ),
      expect: { docType: "tax", issuer: "Belastingdienst", deadlines: [{ kind: "response", date: rel(-12 + 42) }] },
    },
    {
      filename: "Belmobiel invoice December.pdf",
      data: writePdf(
        [H("Belmobiel Ltd"), ...addr(sam), P("Invoice number: BM-2026-7731", 8), P(`Invoice date: ${en(rel(-5))}`), P("Mobile Unlimited, 1 month", 6), P("Subtotal € 20,25"), P("VAT 21% € 4,25"), P("Total due € 24,50", 2), P(`Due date: ${en(phoneDue)}`, 6), P("Please pay to NL20 INGB 0001 2345 67 quoting the invoice number.", 6)],
        { title: "Belmobiel invoice" },
      ),
      expect: { docType: "invoice", issuer: "Belmobiel", deadlines: [{ kind: "payment", date: phoneDue }] },
    },
    {
      filename: "Loonstrook november.pdf",
      data: writePdf(
        [H("Grachtsoft B.V."), H("Loonstrook november", 12), P("Werknemer: S. de Vries", 6), P("Bruto salaris € 4.100,00"), P("Loonheffing € 1.012,40"), P("Netto uit te betalen € 3.087,60", 4)],
        { title: "Loonstrook november" },
      ),
      expect: { docType: "payslip", issuer: "Grachtsoft" },
    },
    { filename: "Brief gemeente (foto).png", data: scanPng(), expect: { docType: "other", issuer: "" } },
  ];
}

export const DEMO_ACCOUNT = { email: "demo@paperpilot.app", password: "paperpilot-demo", name: "Sam de Vries" };
