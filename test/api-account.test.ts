import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { after, test } from "node:test";
import { client, startApp } from "./helpers.ts";

const app = await startApp();
after(() => app.close());

test("export everything, change password, delete account and files", async () => {
  const c = client(app.base);
  await c("POST", "/api/auth/register", { email: "gdpr@example.nl", password: "long-enough-password", name: "Sam" });
  const up = await c("POST", "/api/documents", new Uint8Array(Buffer.from("Huurovereenkomst\nHuur € 1.250,00 per maand")), { "x-filename": "huur.txt" });
  for (let i = 0; i < 100 && (await c("GET", `/api/documents/${up.data.id}`)).data.status === "processing"; i++) await new Promise((r) => setTimeout(r, 10));

  const exp = await c("GET", "/api/me/export");
  assert.match(exp.headers.get("content-disposition")!, /paperpilot-export-/);
  assert.equal(exp.data.documents.length, 1);
  assert.equal(exp.data.documents[0].monthlyCost, 1250);
  const userId = exp.data.user.id;
  const file = app.store.storagePath(userId, up.data.id)!.storage;
  assert.ok(existsSync(file));

  assert.equal((await c("POST", "/api/me/password", { current: "wrong", next: "brand-new-password" })).status, 400);
  assert.equal((await c("POST", "/api/me/password", { current: "long-enough-password", next: "brand-new-password" })).status, 200);
  assert.equal((await c("GET", "/api/documents")).status, 401, "signed out everywhere");
  await c("POST", "/api/auth/login", { email: "gdpr@example.nl", password: "brand-new-password" });

  assert.equal((await c("DELETE", "/api/me", { password: "nope" })).status, 400);
  assert.equal((await c("DELETE", "/api/me", { password: "brand-new-password" })).status, 200);
  assert.ok(!existsSync(file), "stored files are removed");
  assert.equal(app.store.listDocuments(userId).length, 0);
  assert.equal((await c("POST", "/api/auth/login", { email: "gdpr@example.nl", password: "brand-new-password" })).status, 400);
});
