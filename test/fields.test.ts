import assert from "node:assert/strict";
import { test } from "node:test";
import { categorize, classify, deriveDeadlines, extractFields, findIssuer, monthlyCost, primaryAmount, summarize } from "../server/extract/fields.ts";

const ENERGY_NL = `Nordwind Energie B.V.
Energieovereenkomst Stroom & Gas
Klantnummer: NW-448812
Ingangsdatum: 1 maart 2026
Looptijd: 12 maanden. Daarna wordt de overeenkomst stilzwijgend verlengd voor onbepaalde tijd.
Maandbedrag (voorschot): € 124,50 per maand
Opzeggen kan met een opzegtermijn van één maand.
IBAN: NL91 ABNA 0417 1643 00`;

const INVOICE_EN = `Kabelnet Ltd
Invoice number: INV-2026-1188
Invoice date: 2 December 2026
Fibre 500 internet, December 2026
Subtotal € 45,41
VAT 21% € 9,54
Total due € 54,95
Due date: 16 December 2026
Please pay by bank transfer.`;

const TAX_NL = `Belastingdienst
Dagtekening: 20 november 2026
Voorlopige aanslag inkomstenbelasting 2027
U moet € 1.240,00 betalen in 11 termijnen.
Bent u het niet eens met deze aanslag? Dan kunt u binnen zes weken na de dagtekening bezwaar maken.`;

const page = (text: string) => [{ page: 1, text }];

test("classifies documents in both languages", () => {
  assert.equal(classify(ENERGY_NL), "contract");
  assert.equal(classify(INVOICE_EN), "invoice");
  assert.equal(classify(TAX_NL), "tax");
  assert.equal(classify("Loonstrook november\nBruto salaris € 3.900,00\nNetto uit te betalen € 2.870,12"), "payslip");
  assert.equal(classify("Polisblad zorgverzekering\nPremie € 142,00 per maand\nEigen risico € 385"), "insurance");
  assert.equal(classify("hello world"), "other");
  assert.equal(categorize(ENERGY_NL, "contract"), "Energy");
  assert.equal(categorize(INVOICE_EN, "invoice"), "Telecom");
});

test("extracts a Dutch energy contract: term, auto-renewal, notice, monthly cost", () => {
  const f = extractFields(page(ENERGY_NL));
  assert.equal(findIssuer(page(ENERGY_NL), null), "Nordwind Energie");
  assert.deepEqual(f.dates.find((d) => d.kind === "start")?.date, "2026-03-01");
  assert.equal(f.dates.find((d) => d.kind === "end")?.date, "2027-02-28", "start + 12 months - 1 day");
  assert.equal(f.notice?.days, 30);
  assert.equal(f.autoRenews, true);
  assert.equal(f.reference, "NW-448812");
  assert.equal(f.iban, "NL91 •••• •••• 4300");
  assert.equal(monthlyCost(f, "contract"), 124.5);

  const deadlines = deriveDeadlines("contract", f, "Nordwind Energie");
  assert.deepEqual(
    deadlines.map((d) => [d.kind, d.date]),
    [
      ["cancellation", "2027-01-28"],
      ["renewal", "2027-02-28"],
    ],
  );
  assert.match(deadlines[0]!.source!.quote, /opzegtermijn van één maand/);
});

test("extracts an English invoice: total, due date and a payment deadline", () => {
  const f = extractFields(page(INVOICE_EN));
  assert.equal(findIssuer(page(INVOICE_EN), null), "Kabelnet");
  assert.equal(primaryAmount(f, "invoice")?.value, 54.95);
  assert.equal(f.dates.find((d) => d.kind === "issued")?.date, "2026-12-02");
  const [pay] = deriveDeadlines("invoice", f, "Kabelnet");
  assert.equal(pay!.kind, "payment");
  assert.equal(pay!.date, "2026-12-16");
  assert.equal(pay!.title, "Pay Kabelnet €54.95");
  assert.match(summarize("invoice", f, "Kabelnet", page(INVOICE_EN)), /^Invoice from Kabelnet · €54.95 · due 2026-12-16/);
});

test("computes relative objection deadlines from the letter date", () => {
  const f = extractFields(page(TAX_NL));
  const response = deriveDeadlines("tax", f, "Belastingdienst").find((d) => d.kind === "response");
  assert.equal(response?.date, "2027-01-01", "20 Nov + 6 weeks");
  assert.equal(response?.title, "Deadline to object to Belastingdienst");
});

test("reads the sender from an email and recognises known issuers", () => {
  assert.equal(findIssuer(page("From: StreamFlix Billing\nSubject: Price update"), null), "StreamFlix");
  assert.equal(findIssuer(page("Uw factuur van Ziggo voor december"), null), "Ziggo");
});

test("labels fees and keeps them out of the primary amount", () => {
  const f = extractFields(page("Maandbedrag € 124,50 per maand.\nBij tussentijdse opzegging brengen wij een opzegvergoeding van € 50,00 in rekening."));
  assert.deepEqual(f.amounts.map((a) => a.label), ["Monthly amount", "Fee"]);
  assert.equal(primaryAmount(f, "contract")?.value, 124.5);
});
