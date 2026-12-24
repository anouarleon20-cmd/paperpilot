import assert from "node:assert/strict";
import { test } from "node:test";
import { Auth } from "../server/auth.ts";
import { openDb } from "../server/db.ts";
import { HashingEmbedder } from "../server/search/embed.ts";
import { chunkPages, indexDocument, searchPassages } from "../server/search/index.ts";
import { decompound, stem, tokenize } from "../server/search/text.ts";
import { Store } from "../server/store.ts";

test("tokenizes Dutch words with accents and drops Dutch stopwords", () => {
  const t = tokenize("Opzeggen kan met een opzegtermijn van één maand; beëindigen per e-mail");
  assert.ok(t.includes("opzeggen") || t.includes("opzegg"));
  assert.ok(t.some((x) => x.startsWith("beëindig")));
  assert.ok(!t.includes("een") && !t.includes("van"));
});

test("splits Dutch compounds into known parts", () => {
  assert.deepEqual(decompound(stem("energiecontract")).sort(), ["contract", stem("energie")].sort());
  assert.deepEqual(decompound(stem("zorgverzekering")).sort(), [stem("verzekering"), "zorg"].sort());
  assert.deepEqual(decompound("contract"), [], "short or simple words stay whole");
});

test("chunks long pages with overlap on sentence boundaries", () => {
  const text = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} talks about the contract.`).join(" ");
  const chunks = chunkPages([{ page: 2, text }]);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((c) => c.page === 2 && c.text.length <= 700));
  assert.ok(chunks[0]!.text.endsWith("."));
});

test("searches across languages and keeps users apart", async () => {
  const db = openDb(":memory:");
  const store = new Store(db);
  const auth = new Auth(db);
  const a = await auth.register("a@x.nl", "password-one-1");
  const b = await auth.register("b@x.nl", "password-two-2");
  const embedder = new HashingEmbedder();
  const add = async (user: number, title: string, text: string) => {
    const id = store.createDocument(user, { title, filename: `${title}.txt`, mime: "text/plain", size: 1, sha256: title + user, storage: "x" });
    await indexDocument(store, embedder, user, id, title, [{ page: 1, text }]);
    return id;
  };
  const energy = await add(a.id, "Energiecontract", "Opzeggen kan met een opzegtermijn van één maand. Maandbedrag € 124,50.");
  await add(a.id, "Gym", "Basic membership, 24 euro per month, cancel anytime online.");
  await add(b.id, "Secret", "Opzegtermijn van drie maanden voor deze huurovereenkomst.");

  const hits = await searchPassages(store, embedder, a.id, "how much notice do I need to cancel my energy contract?");
  assert.equal(hits[0]!.documentId, energy, "English question finds the Dutch contract");
  assert.ok(hits.every((h) => h.documentTitle !== "Secret"), "never another user's documents");
  const scoped = await searchPassages(store, embedder, a.id, "cancel", { documentIds: [energy] });
  assert.ok(scoped.every((h) => h.documentId === energy));
});
