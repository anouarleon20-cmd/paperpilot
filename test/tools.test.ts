import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { draftLetter } from "../server/agent/letters.ts";
import { runTool, ToolError, TOOLS } from "../server/agent/tools.ts";
import { Auth } from "../server/auth.ts";
import { openDb } from "../server/db.ts";
import { ingest } from "../server/ingest.ts";
import { HashingEmbedder } from "../server/search/embed.ts";
import { Store } from "../server/store.ts";

const db = openDb(":memory:");
const store = new Store(db);
const user = await new Auth(db).register("sam@example.nl", "long-enough-password", "Sam de Vries");
const other = await new Auth(db).register("eve@example.nl", "long-enough-password", "Eve");
const embedder = new HashingEmbedder();
const deps = { store, embedder, ai: null, filesDir: mkdtempSync(join(tmpdir(), "pp-")) };
const doc = await ingest(deps, user.id, "gym.txt", Buffer.from("FitFabriek B.V.\nLidmaatschapsovereenkomst\nLidnummer: FF-7781\nIngangsdatum: 1 februari 2026\nLooptijd: 12 maanden, daarna stilzwijgend verlengd.\nContributie € 29,99 per maand\nOpzegtermijn: 1 maand"));
const ctx = { store, embedder, user, today: "2026-12-24" };

test("every tool has a strict schema the API accepts", () => {
  for (const t of TOOLS) {
    assert.equal(t.inputSchema.additionalProperties, false, t.name);
    assert.deepEqual([...t.inputSchema.required].sort(), Object.keys(t.inputSchema.properties).sort(), `${t.name}: strict mode needs every property required`);
  }
});

test("read tools search, inspect and compute", async () => {
  const search = await runTool("search_documents", { query: "how do I cancel the gym", document_id: null }, ctx);
  assert.ok(search.passages!.some((p) => p.documentId === doc.id));
  const got = (await runTool("get_document", { document_id: doc.id }, ctx)).data as { reference: string; notice: { days: number } };
  assert.equal(got.reference, "FF-7781");
  assert.equal(got.notice.days, 30);
  const dl = (await runTool("list_deadlines", { days_ahead: 120 }, ctx)).data as { kind: string; date: string }[];
  assert.deepEqual(dl.map((d) => [d.kind, d.date]), [["cancellation", "2026-12-31"], ["renewal", "2027-01-31"]]);
  const calc = (await runTool("calculate_date", { date: "2027-01-31", days: -7, months: 0 }, ctx)).data as { date: string; days_from_today: number };
  assert.deepEqual(calc, { date: "2027-01-24", days_from_today: 31 });
  const subs = (await runTool("list_subscriptions", {}, ctx)).data as { monthly_total: number };
  assert.equal(subs.monthly_total, 29.99);
});

test("write tools validate input and cannot touch other users' data", async () => {
  await assert.rejects(runTool("create_reminder", { title: "x", date: "2020-01-01", document_id: null, note: "" }, ctx), /today or later/);
  await assert.rejects(runTool("create_reminder", { title: "x", date: "2027-01-01", document_id: doc.id, note: "", hack: 1 }, ctx), /Unknown field/);
  await assert.rejects(runTool("get_document", { document_id: doc.id }, { ...ctx, user: other }), ToolError);
  const r = await runTool("create_reminder", { title: "Cancel gym?", date: "2026-12-28", document_id: doc.id, note: "" }, ctx);
  assert.match(r.summary, /2026-12-28/);
  assert.equal(store.reminders(user.id)[0]!.createdBy, "agent");
  const letter = await runTool("draft_letter", { kind: "cancellation", document_id: doc.id, reason: null, body: null }, ctx);
  assert.match((letter.data as { preview: string }).preview, /Hierbij zeg ik mijn overeenkomst met nummer FF-7781 op per 31 januari 2027/);
});

test("letters follow the document's language", () => {
  const en = draftLetter("objection", { ...store.getDocument(user.id, doc.id)!, language: "en", issuer: "City Council" }, user, { today: "2026-12-24", reason: "the assessment uses the wrong floor area" });
  assert.match(en.body, /^City Council\nCustomer Service\n\n24 December 2026/);
  assert.match(en.body, /I disagree because the assessment uses the wrong floor area\./);
});
