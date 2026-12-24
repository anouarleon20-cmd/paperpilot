import assert from "node:assert/strict";
import { after, test } from "node:test";
import { extractPdfText } from "../server/docs/pdf.ts";
import { client, startApp } from "./helpers.ts";

const app = await startApp();
after(() => app.close());
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

async function withContract() {
  const c = client(app.base);
  await c("POST", "/api/auth/register", { email: `u${Math.random()}@example.nl`, password: "long-enough-password", name: "Sam" });
  const up = await c("POST", "/api/documents", new Uint8Array(Buffer.from(`Kabelnet B.V.\nInternet abonnement\nKlantnummer: KN-1\nEinddatum: ${future(40)}\nWordt automatisch verlengd.\nMaandbedrag € 49,95 per maand\nOpzegtermijn: 1 maand`)), { "x-filename": "kabelnet.txt" });
  for (let i = 0; i < 100 && (await c("GET", `/api/documents/${up.data.id}`)).data.status === "processing"; i++) await new Promise((r) => setTimeout(r, 10));
  return { c, docId: up.data.id as number };
}

test("accepting an autopilot suggestion runs its tool once", async () => {
  const { c } = await withContract();
  const [s] = (await c("GET", "/api/suggestions")).data;
  assert.equal(s.kind, "cancel");
  const accepted = await c("POST", `/api/suggestions/${s.id}/accept`);
  assert.equal(accepted.status, 200);
  assert.equal((await c("GET", "/api/reminders")).data.length, 1);
  assert.equal((await c("POST", `/api/suggestions/${s.id}/accept`)).status, 404, "only once");
  assert.deepEqual((await c("GET", "/api/suggestions")).data, []);
});

test("deadlines, reminders and the calendar feed", async () => {
  const { c } = await withContract();
  const deadlines = (await c("GET", "/api/deadlines")).data;
  assert.deepEqual(deadlines.map((d: { kind: string }) => d.kind), ["cancellation", "renewal"]);
  assert.equal((await c("PATCH", `/api/deadlines/${deadlines[1].id}`, { status: "done" })).status, 200);
  assert.equal((await c("PATCH", `/api/deadlines/${deadlines[1].id}`, { status: "nope" })).status, 400);

  const r = await c("POST", "/api/reminders", { title: "Call Kabelnet", date: future(3), note: "", documentId: null });
  assert.equal(r.status, 200);
  assert.equal((await c("POST", "/api/reminders", { title: "x", date: "tomorrow" })).status, 400);
  assert.equal((await c("PATCH", `/api/reminders/${r.data.id}`, { done: true })).status, 200);

  const ics = await c("GET", "/api/calendar.ics");
  assert.match(ics.headers.get("content-type")!, /text\/calendar/);
  assert.match(ics.data, /SUMMARY:Last day to cancel Kabelnet/);
  assert.ok(!ics.data.includes("renews automatically"), "done deadlines are left out");
  assert.ok(!ics.data.includes("Call Kabelnet"), "done reminders are left out");
});

test("letters: draft via the agent tool, edit, download as PDF, mark sent", async () => {
  const { c } = await withContract();
  const run = await c("POST", "/api/agent/runs", { goal: "Opzeggen Kabelnet" });
  const me = (await c("GET", "/api/me")).data.user;
  let state = await app.runner.settle(me, run.data.id);
  await c("POST", `/api/agent/runs/${run.data.id}/steps/${state.steps.at(-1)!.id}/decision`, { decision: "approved" });
  await app.runner.settle(me, run.data.id);
  const [letter] = (await c("GET", "/api/letters")).data;
  assert.equal(letter.title, "Opzegging Kabelnet");
  const edited = await c("PATCH", `/api/letters/${letter.id}`, { body: `${letter.body}\n\nPS: graag per e-mail bevestigen.` });
  assert.match(edited.data.body, /PS: graag/);
  const pdf = await fetch(`${app.base}/api/letters/${letter.id}/pdf`);
  assert.equal(pdf.status, 401);
  const res = await c("GET", `/api/letters/${letter.id}/pdf`);
  assert.equal(res.headers.get("content-type"), "application/pdf");
  const text = extractPdfText(res.data).pages.join("\n");
  assert.match(text, /Betreft: opzegging/);
  assert.equal((await c("PATCH", `/api/letters/${letter.id}`, { status: "sent" })).data.status, "sent");
});
