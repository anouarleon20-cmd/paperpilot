import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ClaudeClient } from "../server/ai.ts";
import { claudeEngine } from "../server/agent/claude.ts";
import { plannerEngine } from "../server/agent/planner.ts";
import { AgentRunner, verifyCitations } from "../server/agent/runner.ts";
import { Auth } from "../server/auth.ts";
import { openDb } from "../server/db.ts";
import { textToPdf } from "../server/docs/pdfwrite.ts";
import { ingest } from "../server/ingest.ts";
import { HashingEmbedder } from "../server/search/embed.ts";
import { Store } from "../server/store.ts";

const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const nlDate = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"][m! - 1]} ${y}`;
};

async function world() {
  const db = openDb(":memory:");
  const store = new Store(db);
  const user = await new Auth(db).register("sam@example.nl", "long-enough-password", "Sam de Vries");
  const embedder = new HashingEmbedder();
  const deps = { store, embedder, ai: null, filesDir: mkdtempSync(join(tmpdir(), "pp-")) };
  const gym = await ingest(
    deps,
    user.id,
    "fitfabriek.pdf",
    textToPdf(`FitFabriek B.V.\nLidmaatschapsovereenkomst\nLidnummer: FF-7781\nEinddatum: ${nlDate(future(45))}\nDaarna wordt het lidmaatschap stilzwijgend verlengd.\nContributie € 29,99 per maand\nOpzegtermijn: 1 maand`, "Sportschool FitFabriek"),
  );
  await ingest(deps, user.id, "kabelnet.txt", Buffer.from(`Kabelnet Ltd\nInvoice number: INV-1\nInvoice date: ${future(-5)}\nTotal due € 54,95\nDue date: ${future(9)}`));
  return { store, user, embedder, gym };
}

test("planner cancels a contract: search, read, draft (approved), remind (denied), answer", async () => {
  const { store, user, embedder, gym } = await world();
  const runner = new AgentRunner(store, embedder, { planner: plannerEngine() });
  const runId = runner.start(user, "Cancel my gym membership");

  let run = await runner.settle(user, runId);
  assert.equal(run.status, "awaiting_approval");
  assert.deepEqual(run.steps.map((s) => s.type), ["plan", "tool_call", "tool_result", "plan", "tool_call", "tool_result", "plan", "tool_call", "approval"]);
  const letterApproval = run.steps.at(-1)!;
  assert.equal(letterApproval.tool, "draft_letter");
  assert.equal(store.letters(user.id).length, 0, "nothing written before approval");

  assert.ok(await runner.decide(user, runId, letterApproval.id, "approved"));
  run = await runner.settle(user, runId);
  assert.equal(run.status, "awaiting_approval");
  assert.equal(store.letters(user.id).length, 1);
  assert.match(store.letters(user.id)[0]!.body, /Hierbij zeg ik mijn overeenkomst met nummer FF-7781 op/);

  const reminderApproval = run.steps.at(-1)!;
  assert.equal(reminderApproval.tool, "create_reminder");
  assert.ok(await runner.decide(user, runId, reminderApproval.id, "denied"));
  assert.equal(await runner.decide(user, runId, reminderApproval.id, "approved"), false, "decisions are final");
  run = await runner.settle(user, runId);
  assert.equal(run.status, "done");
  assert.equal(store.reminders(user.id).length, 0);
  assert.match(run.answer!, /notice period of 1 month \[doc \d+ p\.1\]/);
  assert.match(run.answer!, /I drafted a cancellation letter quoting your reference FF-7781, in Dutch/);
  assert.ok(run.citations.length > 0 && run.citations.every((c) => c.verified && c.documentId === gym.id));
});

test("planner answers deadline, money and question requests with cited facts", async () => {
  const { store, user, embedder } = await world();
  const runner = new AgentRunner(store, embedder, { planner: plannerEngine() });
  const ask = async (goal: string) => runner.settle(user, runner.start(user, goal));

  const due = await ask("What's due this month?");
  assert.equal(due.status, "done");
  assert.match(due.answer!, /Pay Kabelnet €54\.95/);

  const money = await ask("How much do I spend on subscriptions?");
  assert.match(money.answer!, /You pay \*\*€29\.99 a month\*\*/);

  const qa = await ask("How much is the gym per month?");
  assert.match(qa.answer!, /€29\.99\*\* per month/);
  assert.ok(qa.citations.every((c) => c.verified));
});

test("Claude engine: tool calls, approvals and exact replay of assistant content", async () => {
  const { store, user, embedder, gym } = await world();
  const requests: { messages: { role: string; content: unknown }[]; tools: { name: string; strict: boolean }[] }[] = [];
  const replies = [
    { stop_reason: "tool_use", content: [{ type: "thinking", thinking: "", signature: "sig-1" }, { type: "text", text: "Let me look." }, { type: "tool_use", id: "tu_1", name: "get_document", input: { document_id: gym.id } }] },
    { stop_reason: "tool_use", content: [{ type: "tool_use", id: "tu_2", name: "create_reminder", input: { title: "Cancel gym", date: future(10), document_id: gym.id, note: "" } }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: `Your notice period is 1 month [doc ${gym.id} p.1]; reminder set. Also see [doc 999 p.1].` }] },
  ];
  const fake = {
    beta: {
      messages: {
        create: async (p: (typeof requests)[number]) => {
          requests.push(structuredClone(p));
          return replies[requests.length - 1];
        },
      },
    },
  } as unknown as ClaudeClient;
  const runner = new AgentRunner(store, embedder, { planner: plannerEngine(), claude: claudeEngine(fake, "claude-opus-5-5") });
  assert.equal(runner.defaultEngine, "claude");
  const runId = runner.start(user, "When can I cancel the gym? Remind me.");
  let run = await runner.settle(user, runId);
  assert.equal(run.status, "awaiting_approval");
  assert.ok(requests[0]!.tools.every((t) => t.strict));
  await runner.decide(user, runId, run.steps.at(-1)!.id, "approved");
  run = await runner.settle(user, runId);
  assert.equal(run.status, "done");
  assert.equal(store.reminders(user.id)[0]!.title, "Cancel gym");

  // Second request replays the first assistant turn byte-for-byte, thinking block included.
  assert.deepEqual(requests[1]!.messages[1], { role: "assistant", content: replies[0]!.content });
  const toolResult = (requests[1]!.messages[2]!.content as { type: string; tool_use_id: string }[])[0]!;
  assert.deepEqual([toolResult.type, toolResult.tool_use_id], ["tool_result", "tu_1"]);
  assert.deepEqual(
    run.citations.map((c) => [c.documentId, c.verified]),
    [
      [gym.id, true],
      [999, false],
    ],
  );
});

test("citations to unseen pages or other users' documents do not verify", async () => {
  const { store, user, gym } = await world();
  const c = verifyCitations(store, user.id, `[doc ${gym.id} p.1] [doc ${gym.id} p.9]`, [`${gym.id}:1`]);
  assert.deepEqual(c.map((x) => x.verified), [true, false]);
  assert.equal(verifyCitations(store, user.id, `[doc ${gym.id} p.1]`, [])[0]!.verified, false);
});
