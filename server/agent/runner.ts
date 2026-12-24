// Runs an agent engine against the tool registry. Read tools execute right
// away; write tools create an approval step and the run pauses, persisted in
// SQLite, until the user approves or denies. Progress is published to
// listeners so the UI can stream the trace live.

import { EventEmitter } from "node:events";
import type { AgentRun, Citation, User } from "../../shared/types.ts";
import type { Embedder } from "../search/embed.ts";
import { today, type Store } from "../store.ts";
import type { AgentEngine, Observation, ToolCall } from "./engine.ts";
import { toolByName, type ToolContext, type ToolResult, runTool } from "./tools.ts";

interface Pending {
  call: ToolCall;
  callStepId: number;
  approvalStepId: number;
  decision: "pending" | "approved" | "denied";
}

interface RunState {
  engine: "claude" | "planner";
  engineState: unknown;
  /** Read results from this turn, waiting with the pending writes. */
  done: Observation[];
  pending: Pending[];
  /** Documents and pages the agent has seen, to verify citations. */
  seen: string[];
}

export type RunEvent = { type: "step"; step: AgentRun["steps"][number] } | { type: "status"; status: AgentRun["status"] } | { type: "answer"; answer: string; citations: Citation[] };

const MAX_STEPS = 24;

export class AgentRunner {
  readonly events = new EventEmitter();
  private readonly store: Store;
  private readonly embedder: Embedder;
  private readonly engines: Record<string, AgentEngine>;
  private readonly active = new Set<number>();

  constructor(store: Store, embedder: Embedder, engines: { planner: AgentEngine; claude?: AgentEngine | null }) {
    this.store = store;
    this.embedder = embedder;
    this.engines = { planner: engines.planner, ...(engines.claude ? { claude: engines.claude } : {}) };
    this.events.setMaxListeners(200);
  }

  get defaultEngine(): "claude" | "planner" {
    return this.engines.claude ? "claude" : "planner";
  }

  private ctx(user: User): ToolContext {
    return { store: this.store, embedder: this.embedder, user, today: today() };
  }

  private emit(runId: number, e: RunEvent): void {
    this.events.emit(`run:${runId}`, e);
  }

  private step(runId: number, s: Parameters<Store["addStep"]>[1]) {
    const step = this.store.addStep(runId, s);
    this.emit(runId, { type: "step", step });
    return step;
  }

  /** Creates the run and starts it in the background; returns its id immediately. */
  start(user: User, goal: string, engineName?: "claude" | "planner"): number {
    const name = engineName && this.engines[engineName] ? engineName : this.defaultEngine;
    const engine = this.engines[name]!;
    const runId = this.store.createRun(user.id, goal.slice(0, 1000), name, engine.model);
    const state: RunState = { engine: name, engineState: engine.init(goal, this.ctx(user)), done: [], pending: [], seen: [] };
    this.store.updateRun(user.id, runId, { state });
    this.store.log(user.id, "user", "agent", `Asked: ${goal.slice(0, 200)}`);
    void this.loop(user, runId, state);
    return runId;
  }

  /** Records the user's decision on an approval step and resumes the run once nothing is pending. */
  async decide(user: User, runId: number, stepId: number, decision: "approved" | "denied"): Promise<boolean> {
    const run = this.store.getRun(user.id, runId);
    const state = this.store.runState<RunState>(user.id, runId);
    if (!run || !state || run.status !== "awaiting_approval") return false;
    const pending = state.pending.find((p) => p.approvalStepId === stepId && p.decision === "pending");
    if (!pending || !this.store.decideStep(runId, stepId, decision)) return false;
    pending.decision = decision;
    this.emit(runId, { type: "step", step: this.store.steps(runId).find((s) => s.id === stepId)! });
    this.store.log(user.id, "user", decision === "approved" ? "approve" : "deny", `${decision === "approved" ? "Approved" : "Declined"}: ${toolByName(pending.call.name)?.describe(pending.call.input, this.ctx(user)) ?? pending.call.name}`);
    this.store.updateRun(user.id, runId, { state });
    if (state.pending.some((p) => p.decision === "pending")) return true;

    // Everything decided: run what was approved, then continue the loop.
    const ctx = this.ctx(user);
    for (const p of state.pending) {
      if (p.decision === "denied") {
        state.done.push({ call: p.call, result: null, denied: true });
        this.store.setStepOutput(runId, p.callStepId, { denied: true });
        continue;
      }
      state.done.push(await this.execute(runId, p.call, p.callStepId, ctx, state));
    }
    state.pending = [];
    this.setStatus(user, runId, "running");
    void this.loop(user, runId, this.feed(state));
    return true;
  }

  cancel(user: User, runId: number): boolean {
    const run = this.store.getRun(user.id, runId);
    if (!run || run.status === "done" || run.status === "failed" || run.status === "cancelled") return false;
    this.setStatus(user, runId, "cancelled");
    return true;
  }

  private setStatus(user: User, runId: number, status: AgentRun["status"]): void {
    this.store.updateRun(user.id, runId, { status });
    this.emit(runId, { type: "status", status });
  }

  /** Hands this turn's observations to the engine. */
  private feed(state: RunState): RunState {
    if (state.done.length) {
      state.engineState = this.engines[state.engine]!.observe(state.engineState, state.done);
      state.done = [];
    }
    return state;
  }

  private async execute(runId: number, call: ToolCall, callStepId: number, ctx: ToolContext, state: RunState): Promise<Observation> {
    let result: ToolResult | null = null;
    let error: string | undefined;
    try {
      result = await runTool(call.name, call.input, ctx);
      for (const p of result.passages ?? []) state.seen.push(`${p.documentId}:${p.page}`);
      if (call.name === "get_document" || call.name === "list_deadlines" || call.name === "list_subscriptions" || call.name === "list_documents") {
        // Structured results reveal document ids; citing their first page is legitimate.
        for (const id of JSON.stringify(result.data).match(/"(?:id|document_id|documentId)":(\d+)/g) ?? []) state.seen.push(`${id.split(":")[1]}:1`);
        for (const ids of JSON.stringify(result.data).match(/"document_ids":\[([\d,]+)\]/g) ?? []) for (const id of ids.replace(/\D+/g, " ").trim().split(" ")) state.seen.push(`${id}:1`);
      }
    } catch (err) {
      error = (err as Error).message;
    }
    this.store.setStepOutput(runId, callStepId, error ? { error } : result);
    this.step(runId, { type: "tool_result", tool: call.name, title: error ? `Failed: ${error}` : result!.summary, output: error ? { error } : result!.data });
    return { call, result, error };
  }

  private async loop(user: User, runId: number, state: RunState): Promise<void> {
    if (this.active.has(runId)) return;
    this.active.add(runId);
    const engine = this.engines[state.engine]!;
    const ctx = this.ctx(user);
    try {
      for (let i = 0; i < MAX_STEPS; i++) {
        if (this.store.getRun(user.id, runId)?.status === "cancelled") return;
        const { decision, state: engineState } = await engine.next(state.engineState, ctx);
        state.engineState = engineState;
        if (decision.type === "answer") {
          const citations = verifyCitations(this.store, user.id, decision.text, state.seen);
          this.step(runId, { type: "answer", title: "Answer", output: { text: decision.text } });
          this.store.updateRun(user.id, runId, { status: "done", answer: decision.text, citations, state });
          this.emit(runId, { type: "answer", answer: decision.text, citations });
          this.emit(runId, { type: "status", status: "done" });
          return;
        }
        if (decision.thought) this.step(runId, { type: "plan", title: decision.thought });
        for (const call of decision.calls) {
          const tool = toolByName(call.name);
          const callStep = this.step(runId, { type: "tool_call", tool: call.name, title: tool?.describe(call.input, ctx) ?? call.name, input: call.input });
          if (tool?.effect === "write") {
            const approval = this.step(runId, { type: "approval", tool: call.name, title: tool.describe(call.input, ctx), input: call.input, decision: "pending" });
            state.pending.push({ call, callStepId: callStep.id, approvalStepId: approval.id, decision: "pending" });
          } else {
            state.done.push(await this.execute(runId, call, callStep.id, ctx, state));
          }
        }
        if (state.pending.length) {
          this.store.updateRun(user.id, runId, { status: "awaiting_approval", state });
          this.emit(runId, { type: "status", status: "awaiting_approval" });
          return;
        }
        this.feed(state);
        this.store.updateRun(user.id, runId, { state });
      }
      this.step(runId, { type: "error", title: "Stopped: too many steps" });
      this.setStatus(user, runId, "failed");
    } catch (err) {
      this.step(runId, { type: "error", title: `Something went wrong: ${(err as Error).message.slice(0, 200)}` });
      this.store.updateRun(user.id, runId, { status: "failed", state });
      this.emit(runId, { type: "status", status: "failed" });
    } finally {
      this.active.delete(runId);
    }
  }

  /** Waits until the run stops (done, failed, cancelled or awaiting approval). For tests and the CLI. */
  async settle(user: User, runId: number, timeoutMs = 10_000): Promise<AgentRun> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const run = this.store.getRun(user.id, runId)!;
      if (run.status !== "running" && !this.active.has(runId)) return run;
      if (Date.now() > until) throw new Error(`Run ${runId} did not settle`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }
}

/** Every [doc N p.P] must name the user's document, a page it has, and something the agent actually looked at. */
export function verifyCitations(store: Store, userId: number, text: string, seen: string[]): Citation[] {
  const seenSet = new Set(seen);
  const out: Citation[] = [];
  for (const m of text.matchAll(/\[doc (\d+) p\.(\d+)\]/g)) {
    const documentId = Number(m[1]);
    const page = Number(m[2]);
    if (out.some((c) => c.documentId === documentId && c.page === page)) continue;
    const doc = store.getDocument(userId, documentId);
    const verified = !!doc && page >= 1 && page <= Math.max(1, doc.pages) && (seenSet.has(`${documentId}:${page}`) || seenSet.has(`${documentId}:1`));
    out.push({ documentId, page, label: m[0], verified });
  }
  return out;
}
