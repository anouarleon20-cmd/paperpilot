import assert from "node:assert/strict";
import { after, test } from "node:test";
import { client, startApp } from "./helpers.ts";

const app = await startApp();
after(() => app.close());

const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);


test("runs the agent over HTTP with a live trace and approvals", async () => {
  const c = client(app.base);
  await c("POST", "/api/auth/register", { email: "sam@example.nl", password: "long-enough-password", name: "Sam" });
  const up = await c("POST", "/api/documents", new Uint8Array(Buffer.from(`FitFabriek B.V.\nLidmaatschap sportschool\nLidnummer: FF-1\nEinddatum: ${future(60)}\nWordt stilzwijgend verlengd.\nContributie € 29,99 per maand\nOpzegtermijn: 1 maand`)), { "x-filename": "gym.txt" });
  for (let i = 0; i < 100 && (await c("GET", `/api/documents/${up.data.id}`)).data.status === "processing"; i++) await new Promise((r) => setTimeout(r, 10));

  const start = await c("POST", "/api/agent/runs", { goal: "Cancel my gym membership" });
  assert.equal(start.status, 200);
  const id = start.data.id;
  const run = await app.runner.settle((await c("GET", "/api/me")).data.user, id);
  assert.equal(run.status, "awaiting_approval");

  const approval = run.steps.find((s) => s.type === "approval")!;
  const bad = await c("POST", `/api/agent/runs/${id}/steps/${approval.id}/decision`, { decision: "maybe" });
  assert.equal(bad.status, 400);
  const ok = await c("POST", `/api/agent/runs/${id}/steps/${approval.id}/decision`, { decision: "approved" });
  assert.equal(ok.status, 200);
  const again = await c("POST", `/api/agent/runs/${id}/steps/${approval.id}/decision`, { decision: "approved" });
  assert.equal(again.status, 409);

  // Deny the reminder, then read the full trace back as an event stream.
  const after1 = await app.runner.settle((await c("GET", "/api/me")).data.user, id);
  const reminder = after1.steps.findLast((s) => s.type === "approval" && s.decision === "pending");
  if (reminder) await c("POST", `/api/agent/runs/${id}/steps/${reminder.id}/decision`, { decision: "denied" });
  await app.runner.settle((await c("GET", "/api/me")).data.user, id);

  assert.equal((await fetch(`${app.base}/api/agent/runs/${id}/events`)).status, 401, "the stream needs a session");
  const stream = await c("GET", `/api/agent/runs/${id}/events`);
  const replay = (stream.data as string).split("\n\n").filter((b) => b.startsWith("event:")).map((b) => b.split("\n")[0]!.slice(7));
  assert.equal(replay[0], "step");
  assert.ok(replay.includes("answer"));
  assert.deepEqual(replay.slice(-2), ["answer", "status"], "the answer arrives before the final status");

  const letters = app.store.letters((await c("GET", "/api/me")).data.user.id);
  assert.equal(letters.length, 1);
  assert.equal((await c("GET", "/api/agent/runs")).data[0].status, "done");
  assert.equal((await c("POST", `/api/agent/runs/${id}/cancel`)).status, 409);
});

test("rejects empty and oversized requests, and other users' runs", async () => {
  const a = client(app.base);
  const b = client(app.base);
  await a("POST", "/api/auth/register", { email: "a@example.nl", password: "long-enough-password" });
  await b("POST", "/api/auth/register", { email: "b@example.nl", password: "long-enough-password" });
  assert.equal((await a("POST", "/api/agent/runs", { goal: " " })).status, 400);
  assert.equal((await a("POST", "/api/agent/runs", { goal: "x".repeat(1001) })).status, 400);
  const run = await a("POST", "/api/agent/runs", { goal: "What's due this week?" });
  assert.equal((await b("GET", `/api/agent/runs/${run.data.id}`)).status, 404);
  assert.equal((await b("GET", `/api/agent/runs/${run.data.id}/events`)).status, 404);
});
