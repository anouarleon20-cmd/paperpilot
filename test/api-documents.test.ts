import assert from "node:assert/strict";
import { after, test } from "node:test";
import { textToPdf } from "../server/docs/pdfwrite.ts";
import { client, startApp } from "./helpers.ts";

const app = await startApp();
after(() => app.close());

async function signedIn(email: string) {
  const c = client(app.base);
  await c("POST", "/api/auth/register", { email, password: "long-enough-password", name: email.split("@")[0] });
  return c;
}

async function waitReady(c: ReturnType<typeof client>, id: number) {
  for (let i = 0; i < 200; i++) {
    const d = await c("GET", `/api/documents/${id}`);
    if (d.data.status !== "processing") return d.data;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("document never finished processing");
}

test("upload, process, read back, download and delete a document", async () => {
  const c = await signedIn("sam@example.nl");
  assert.equal((await client(app.base)("GET", "/api/documents")).status, 401, "needs a session");
  const pdf = textToPdf("Zorgplus Verzekeringen N.V.\nPolisblad zorgverzekering 2027\nPolisnummer: ZP-55120\nPremie € 142,00 per maand\nEinddatum: 31 december 2027\nOpzegtermijn: 1 maand", "Zorgverzekering 2027");
  const up = await c("POST", "/api/documents", new Uint8Array(pdf), { "x-filename": encodeURIComponent("polis 2027.pdf"), "content-type": "application/pdf" });
  assert.equal(up.status, 200);
  assert.equal(up.data.status, "processing");

  const doc = await waitReady(c, up.data.id);
  assert.equal(doc.status, "ready");
  assert.equal(doc.docType, "insurance");
  assert.equal(doc.issuer, "Zorgplus Verzekeringen");
  assert.equal(doc.monthlyCost, 142);
  assert.deepEqual(doc.deadlines.map((d: { kind: string }) => d.kind), ["cancellation", "expiry"]);

  const dup = await c("POST", "/api/documents", new Uint8Array(pdf), { "x-filename": "again.pdf" });
  assert.equal(dup.status, 409);
  const exe = await c("POST", "/api/documents", new Uint8Array(Buffer.from("MZ\x90\x00")), { "x-filename": "setup.exe" });
  assert.equal(exe.status, 415);

  const file = await fetch(`${app.base}/api/documents/${doc.id}/file`, { headers: { cookie: "" } });
  assert.equal(file.status, 401);
  const dl = await c("GET", `/api/documents/${doc.id}/file`);
  assert.match(dl.headers.get("content-disposition")!, /attachment; filename\*=UTF-8''polis%202027\.pdf/);
  assert.match(dl.headers.get("content-security-policy")!, /sandbox/);

  const search = await c("GET", "/api/search?q=deductible%20insurance%20premium");
  assert.equal(search.data[0].documentId, doc.id);
  const ov = await c("GET", "/api/overview");
  assert.equal(ov.data.monthlyFixedCosts, 142);

  assert.equal((await c("DELETE", `/api/documents/${doc.id}`)).status, 200);
  assert.equal((await c("GET", `/api/documents/${doc.id}`)).status, 404);
});

test("users cannot see or touch each other's documents", async () => {
  const a = await signedIn("alice@example.nl");
  const b = await signedIn("bob@example.nl");
  const up = await a("POST", "/api/documents", new Uint8Array(Buffer.from("Private letter about rent")), { "x-filename": "private.txt" });
  await waitReady(a, up.data.id);
  assert.equal((await b("GET", `/api/documents/${up.data.id}`)).status, 404);
  assert.equal((await b("GET", `/api/documents/${up.data.id}/file`)).status, 404);
  assert.equal((await b("DELETE", `/api/documents/${up.data.id}`)).status, 404);
  assert.deepEqual((await b("GET", "/api/documents")).data, []);
  assert.deepEqual((await b("GET", "/api/search?q=rent")).data, []);
});
