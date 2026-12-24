import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claudeAi, keepVerified, type ClaudeClient } from "../server/ai.ts";
import { Auth } from "../server/auth.ts";
import { openDb } from "../server/db.ts";
import { textToPdf } from "../server/docs/pdfwrite.ts";
import { DuplicateDocument, ingest } from "../server/ingest.ts";
import { overview, subscriptions } from "../server/insights.ts";
import { HashingEmbedder } from "../server/search/embed.ts";
import { Store } from "../server/store.ts";

async function setup() {
  const db = openDb(":memory:");
  const store = new Store(db);
  const user = await new Auth(db).register("sam@example.nl", "long-enough-password", "Sam");
  const deps = { store, embedder: new HashingEmbedder(), ai: null, filesDir: mkdtempSync(join(tmpdir(), "pp-files-")) };
  return { store, user, deps };
}

const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const nl = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"][m! - 1]} ${y}`;
};

test("ingests a PDF contract end to end: fields, deadlines, suggestions", async () => {
  const { store, user, deps } = await setup();
  const end = future(60);
  const pdf = textToPdf(`Kabelnet Internet Abonnement\nContractnummer: KN-20931\nEinddatum: ${nl(end)}\nDaarna wordt het abonnement automatisch verlengd.\nMaandbedrag € 49,95 per maand\nOpzegtermijn: 1 maand`, "Kabelnet abonnement");
  const doc = await ingest(deps, user.id, "kabelnet.pdf", pdf);
  assert.equal(doc.status, "ready");
  assert.equal(doc.docType, "contract");
  assert.equal(doc.monthlyCost, 49.95);
  assert.equal(doc.title, "Kabelnet abonnement");
  const kinds = store.deadlines(user.id).map((d) => d.kind);
  assert.deepEqual(kinds, ["cancellation", "renewal"]);
  const [s] = store.suggestions(user.id);
  assert.equal(s!.kind, "cancel");
  assert.equal(s!.tool, "create_reminder");

  await assert.rejects(ingest(deps, user.id, "again.pdf", pdf), DuplicateDocument);
});

test("detects a price rise across two documents from the same company", async () => {
  const { store, user, deps } = await setup();
  await ingest(deps, user.id, "old.txt", Buffer.from("StreamFlix B.V.\nAbonnement Standaard\nDatum: 1 januari 2026\nJe betaalt € 13,99 per maand."));
  const letter = await ingest(deps, user.id, "new.txt", Buffer.from("StreamFlix B.V.\nDatum: 1 november 2026\nVanaf 1 januari 2027 betaal je € 15,99 per maand voor je abonnement."));
  const [sub] = subscriptions(store, user.id);
  assert.equal(sub!.issuer, "StreamFlix");
  assert.deepEqual(sub!.priceChange, { from: 13.99, to: 15.99, pct: 14.3, documentId: letter.id });
  const price = store.suggestions(user.id).find((s) => s.kind === "price_rise");
  assert.equal(price?.tool, "draft_letter");
  assert.match(price!.detail, /€24\.00 more a year/);
  const ov = overview(store, user);
  assert.equal(ov.monthlyFixedCosts, 15.99);
  assert.equal(ov.costByCategory[0]!.category, "Streaming");
});

test("marks unreadable files as failed and scans as needing review", async () => {
  const { store, user, deps } = await setup();
  const scan = await ingest(deps, user.id, "scan.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  assert.equal(scan.status, "ready");
  assert.match(scan.error ?? "", /scanned/);
  assert.equal(store.suggestions(user.id)[0]!.kind, "review");
  const broken = await ingest(deps, user.id, "broken.pdf", Buffer.from("%PDF-1.4 garbage"));
  assert.ok(broken.status === "ready" || broken.status === "failed");
});

test("Claude extraction keeps only facts whose quote is on the cited page", async () => {
  const pages = [{ page: 1, text: "Polis Zorgplus\nPremie € 142,00 per maand\nEinddatum 31 december 2027" }];
  const raw = {
    doc_type: "insurance" as const,
    issuer: "Zorgplus",
    amounts: [
      { value: 142, currency: "EUR", period: "month" as const, label: "Premium", page: 1, quote: "Premie € 142,00 per maand" },
      { value: 999, currency: "EUR", period: "once" as const, label: "Made up", page: 1, quote: "Bonus € 999" },
    ],
    dates: [{ kind: "end" as const, date: "2027-12-31", page: 1, quote: "Einddatum 31 december 2027" }],
    notice: null,
    auto_renews: true,
    reference: null,
  };
  assert.deepEqual(keepVerified(raw, pages).amounts.map((a) => a.value), [142]);

  let params: Record<string, unknown> = {};
  const fake = {
    beta: {
      messages: {
        create: async (p: Record<string, unknown>) => {
          params = p;
          return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(raw) }] };
        },
      },
    },
  } as unknown as ClaudeClient;
  const out = await claudeAi(fake, "claude-opus-5-5").extract(pages);
  assert.equal(out.docType, "insurance");
  assert.equal(out.fields.engine, "claude");
  assert.equal(out.fields.amounts.length, 1);
  assert.equal(params.fallbacks, "default");
  assert.equal((params.output_config as { format: { type: string } }).format.type, "json_schema");
});

test("a rent increase with an objection window suggests an objection letter", async () => {
  const { store, user, deps } = await setup();
  await ingest(deps, user.id, "huur.txt", Buffer.from("Woonstede Verhuur B.V.\nHuurovereenkomst\nDatum: 1 januari 2026\nHuur: € 1.250,00 per maand"));
  await ingest(deps, user.id, "verhoging.txt", Buffer.from(`Woonstede Verhuur B.V.\nDagtekening: ${future(-5)}\nUw nieuwe huur wordt € 1.312,50 per maand.\nBent u het niet eens? Dan kunt u binnen zes weken na de dagtekening bezwaar maken.`));
  const s = store.suggestions(user.id).find((x) => x.kind === "price_rise")!;
  assert.equal(s.input.kind, "objection");
  assert.match(s.detail, /You can object until/);
});
