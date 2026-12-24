// End-to-end evaluation on the demo paperwork.
//
//   node eval/run.ts          print the report
//   node eval/run.ts --json   also write eval/results.json
//   node eval/run.ts --check  exit 1 below the CI thresholds
//
// 1. Extraction: type, issuer, monthly cost and deadlines for 14 documents.
// 2. Retrieval: 16 questions, mostly English questions about Dutch documents.
// 3. Agent: 8 tasks run by the offline planner with every approval granted,
//    checking the tools it used, that nothing was written before approval,
//    the answer, the letter, and that every citation verified.

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { plannerEngine } from "../server/agent/planner.ts";
import { AgentRunner } from "../server/agent/runner.ts";
import { Auth } from "../server/auth.ts";
import { openDb } from "../server/db.ts";
import { ingest } from "../server/ingest.ts";
import { HashingEmbedder } from "../server/search/embed.ts";
import { searchPassages } from "../server/search/index.ts";
import { Store } from "../server/store.ts";
import { demoFiles } from "../scripts/demo-data.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const args = new Set(process.argv.slice(2));
const THRESHOLDS = { extraction: 0.9, deadlineF1: 0.9, retrievalAt3: 0.85, agentTasks: 1, unapprovedWrites: 0, citationsVerified: 1 };

const started = performance.now();
const db = openDb(":memory:");
const store = new Store(db);
const user = await new Auth(db).register("eval@paperpilot.app", "eval-password-1", "Sam de Vries");
const embedder = new HashingEmbedder();
const deps = { store, embedder, ai: null, filesDir: mkdtempSync(join(tmpdir(), "pp-eval-")) };

// ── 1. extraction ───────────────────────────────────────────────────────
const files = demoFiles();
const idByFile = new Map<string, number>();
let fieldHits = 0;
let fieldTotal = 0;
let dlTp = 0;
let dlFp = 0;
let dlFn = 0;
const extractionMisses: string[] = [];
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
for (const f of files) {
  const doc = await ingest(deps, user.id, f.filename, f.data);
  idByFile.set(f.filename, doc.id);
  const check = (name: string, ok: boolean, got: unknown) => {
    fieldTotal++;
    if (ok) fieldHits++;
    else extractionMisses.push(`${f.filename}: ${name} = ${JSON.stringify(got)}`);
  };
  check("type", doc.docType === f.expect.docType || (f.expect.docType === "letter" && ["letter", "other", "contract"].includes(doc.docType)), doc.docType);
  if (f.expect.issuer) check("issuer", norm(doc.issuer ?? "").includes(norm(f.expect.issuer)), doc.issuer);
  if (f.expect.monthlyCost !== undefined) check("monthly cost", Math.abs((doc.monthlyCost ?? -1) - f.expect.monthlyCost) < 0.01, doc.monthlyCost);
  if (f.expect.deadlines) {
    const got = store.deadlines(user.id, { documentId: doc.id, status: "all" }).map((d) => `${d.kind}@${d.date}`);
    const want = f.expect.deadlines.map((d) => `${d.kind}@${d.date}`);
    for (const g of got) want.includes(g) ? dlTp++ : (dlFp++, extractionMisses.push(`${f.filename}: unexpected deadline ${g}`));
    for (const w of want) if (!got.includes(w)) (dlFn++, extractionMisses.push(`${f.filename}: missed deadline ${w}`));
  }
}
const extraction = fieldHits / fieldTotal;
const precision = dlTp / (dlTp + dlFp || 1);
const recall = dlTp / (dlTp + dlFn || 1);
const deadlineF1 = (2 * precision * recall) / (precision + recall || 1);

// ── 2. retrieval ────────────────────────────────────────────────────────
const questions = JSON.parse(readFileSync(join(here, "questions.json"), "utf8")) as { q: string; doc: string | string[]; lang: string }[];
let at1 = 0;
let at3 = 0;
let mrr = 0;
const retrievalMisses: string[] = [];
for (const item of questions) {
  const hits = await searchPassages(store, embedder, user.id, item.q, { k: 10, perDocument: 1 });
  // Some questions have more than one right document (the lease and the rent increase both state the rent).
  const gold = new Set((Array.isArray(item.doc) ? item.doc : [item.doc]).map((d) => idByFile.get(d)));
  const rank = hits.findIndex((h) => gold.has(h.documentId));
  if (rank === 0) at1++;
  if (rank >= 0 && rank < 3) at3++;
  if (rank >= 0) mrr += 1 / (rank + 1);
  if (rank < 0 || rank >= 3) retrievalMisses.push(`${item.q} (rank ${rank < 0 ? "-" : rank + 1})`);
}

// ── 3. agent tasks ──────────────────────────────────────────────────────
interface Task {
  goal: string;
  tools: string[];
  writes: string[];
  answer: string[];
  letter?: string;
}
const tasks = JSON.parse(readFileSync(join(here, "tasks.json"), "utf8")) as Task[];
const runner = new AgentRunner(store, embedder, { planner: plannerEngine() });
let passed = 0;
let unapprovedWrites = 0;
let citations = 0;
let verified = 0;
const agentMisses: string[] = [];
const countWrites = () => store.letters(user.id).length + store.reminders(user.id).length;
for (const task of tasks) {
  const lettersBefore = store.letters(user.id).length;
  const id = runner.start(user, task.goal);
  let run = await runner.settle(user, id);
  let approvals = 0;
  while (run.status === "awaiting_approval") {
    const pending = run.steps.filter((s) => s.type === "approval" && s.decision === "pending");
    // The approval gate: nothing may have been written for a pending call yet.
    const before = countWrites();
    await new Promise((r) => setTimeout(r, 20));
    if (countWrites() !== before) unapprovedWrites++;
    for (const p of pending) await runner.decide(user, id, p.id, "approved");
    approvals += pending.length;
    run = await runner.settle(user, id);
  }
  const used = run.steps.filter((s) => s.type === "tool_call").map((s) => s.tool!);
  const proposed = run.steps.filter((s) => s.type === "approval").map((s) => s.tool!);
  const problems: string[] = [];
  if (run.status !== "done") problems.push(`status ${run.status}`);
  for (const t of task.tools) if (!used.includes(t)) problems.push(`did not use ${t}`);
  if (JSON.stringify([...proposed].sort()) !== JSON.stringify([...task.writes].sort())) problems.push(`proposed ${proposed.join(",") || "nothing"}`);
  for (const a of task.answer) if (!run.answer?.includes(a)) problems.push(`answer lacks "${a}"`);
  if (task.letter) {
    const letter = store.letters(user.id).slice(0, store.letters(user.id).length - lettersBefore)[0];
    if (!letter?.body.includes(task.letter)) problems.push(`letter lacks "${task.letter}"`);
  }
  citations += run.citations.length;
  verified += run.citations.filter((c) => c.verified).length;
  if (run.citations.some((c) => !c.verified)) problems.push("unverified citation");
  if (problems.length) agentMisses.push(`${task.goal}: ${problems.join("; ")}`);
  else passed++;
  void approvals;
}

// ── report ──────────────────────────────────────────────────────────────
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const results = {
  extraction: { fieldAccuracy: extraction, fields: fieldTotal, deadlinePrecision: precision, deadlineRecall: recall, deadlineF1 },
  retrieval: { questions: questions.length, at1: at1 / questions.length, at3: at3 / questions.length, mrr: mrr / questions.length },
  agent: { tasks: tasks.length, passed, unapprovedWrites, citations, verified },
};
console.log(`\nPaperpilot eval · ${files.length} documents · ${questions.length} questions · ${tasks.length} agent tasks (${((performance.now() - started) / 1000).toFixed(1)}s)\n`);
console.log("| Area | Metric | Result |\n|---|---|---|");
console.log(`| Extraction | Field accuracy (type, issuer, monthly cost) | ${pct(extraction)} (${fieldHits}/${fieldTotal}) |`);
console.log(`| Extraction | Deadlines precision / recall / F1 | ${pct(precision)} / ${pct(recall)} / ${pct(deadlineF1)} |`);
console.log(`| Retrieval | Recall@1 / Recall@3 / MRR | ${pct(at1 / questions.length)} / ${pct(at3 / questions.length)} / ${(mrr / questions.length).toFixed(3)} |`);
console.log(`| Agent | Tasks completed correctly | ${passed}/${tasks.length} |`);
console.log(`| Agent | Writes before approval | ${unapprovedWrites} |`);
console.log(`| Agent | Citations verified | ${verified}/${citations} |`);
for (const [label, misses] of [["Extraction", extractionMisses], ["Retrieval", retrievalMisses], ["Agent", agentMisses]] as const) {
  if (misses.length) console.log(`\n${label} misses:\n${misses.map((m) => `  - ${m}`).join("\n")}`);
}
if (args.has("--json")) writeFileSync(join(here, "results.json"), JSON.stringify(results, null, 2));
if (args.has("--check")) {
  const ok =
    extraction >= THRESHOLDS.extraction &&
    deadlineF1 >= THRESHOLDS.deadlineF1 &&
    at3 / questions.length >= THRESHOLDS.retrievalAt3 &&
    passed / tasks.length >= THRESHOLDS.agentTasks &&
    unapprovedWrites === THRESHOLDS.unapprovedWrites &&
    verified === citations;
  console.log(`\nCI gate: ${ok ? "PASS" : "FAIL"}`);
  if (!ok) process.exit(1);
}
