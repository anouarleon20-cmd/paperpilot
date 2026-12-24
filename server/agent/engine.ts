// The contract between the agent runner and an engine. An engine looks at
// the run so far and decides: call these tools, or give the final answer.
// The runner executes tools, pauses for approvals, persists state between
// requests, and feeds results back with `observe`.

import type { ToolContext, ToolResult } from "./tools.ts";

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export type Decision =
  | { type: "tools"; calls: ToolCall[]; /** Why, shown as a plan step. */ thought?: string }
  | { type: "answer"; text: string };

export interface Observation {
  call: ToolCall;
  result: ToolResult | null;
  error?: string;
  denied?: boolean;
}

export interface AgentEngine<S = unknown> {
  readonly name: "claude" | "planner";
  readonly model: string | null;
  init(goal: string, ctx: ToolContext): S;
  next(state: S, ctx: ToolContext): Promise<{ decision: Decision; state: S }>;
  observe(state: S, observations: Observation[]): S;
}

/** What a tool result looks like to a model: compact JSON, or the error / refusal. */
export function observationText(o: Observation): string {
  if (o.denied) return "The user declined this action. Do not retry it; continue without it or explain what they can do instead.";
  if (o.error) return `Error: ${o.error}`;
  return JSON.stringify(o.result?.data ?? null);
}
