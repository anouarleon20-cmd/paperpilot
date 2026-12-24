// Typed client for the Paperpilot API. Every write carries X-Paperpilot,
// which the server requires as a CSRF guard.

import type {
  AgentRun,
  AgentStep,
  Citation,
  Deadline,
  DeadlineStatus,
  DocumentDetail,
  DocumentSummary,
  Letter,
  Overview,
  Passage,
  Reminder,
  RunStatus,
  Suggestion,
  User,
} from "../../shared/types.ts";

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Called on any 401 so the app can show the sign-in screen. */
export let onUnauthorized: () => void = () => {};
export const setUnauthorizedHandler = (fn: () => void) => (onUnauthorized = fn);

async function request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const raw = body instanceof Blob || body instanceof ArrayBuffer;
  const res = await fetch(path, {
    method,
    headers: { ...(method !== "GET" ? { "x-paperpilot": "1" } : {}), ...(body !== undefined && !raw ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : raw ? (body as BodyInit) : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (res.status === 401 && !path.startsWith("/api/auth/")) onUnauthorized();
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export interface Me {
  user: User | null;
  agent: "claude" | "planner";
  model: string | null;
}

export type DocumentWithDeadlines = DocumentDetail & { deadlines: Deadline[] };

export const api = {
  me: () => request<Me>("GET", "/api/me"),
  login: (email: string, password: string) => request<{ user: User }>("POST", "/api/auth/login", { email, password }),
  register: (name: string, email: string, password: string) => request<{ user: User }>("POST", "/api/auth/register", { name, email, password }),
  logout: () => request<{ ok: true }>("POST", "/api/auth/logout"),
  changePassword: (current: string, next: string) => request<{ ok: true }>("POST", "/api/me/password", { current, next }),
  deleteAccount: (password: string) => request<{ ok: true }>("DELETE", "/api/me", { password }),

  overview: () => request<Overview>("GET", "/api/overview"),
  documents: () => request<DocumentSummary[]>("GET", "/api/documents"),
  document: (id: number) => request<DocumentWithDeadlines>("GET", `/api/documents/${id}`),
  upload: (file: File) => request<DocumentSummary>("POST", "/api/documents", file, { "x-filename": encodeURIComponent(file.name), "content-type": file.type || "application/octet-stream" }),
  reprocess: (id: number) => request<DocumentDetail>("POST", `/api/documents/${id}/reprocess`),
  deleteDocument: (id: number) => request<{ ok: true }>("DELETE", `/api/documents/${id}`),
  search: (q: string) => request<Passage[]>("GET", `/api/search?q=${encodeURIComponent(q)}`),
  activity: () => request<{ actor: string; action: string; detail: string; createdAt: string }[]>("GET", "/api/activity"),

  deadlines: (status: DeadlineStatus | "all" = "all") => request<Deadline[]>("GET", `/api/deadlines?status=${status}`),
  setDeadline: (id: number, status: DeadlineStatus) => request<{ ok: true }>("PATCH", `/api/deadlines/${id}`, { status }),
  reminders: () => request<Reminder[]>("GET", "/api/reminders"),
  addReminder: (r: { title: string; date: string; note?: string; documentId?: number | null }) => request<Reminder>("POST", "/api/reminders", r),
  updateReminder: (id: number, u: { done?: boolean; title?: string; date?: string }) => request<{ ok: true }>("PATCH", `/api/reminders/${id}`, u),
  deleteReminder: (id: number) => request<{ ok: true }>("DELETE", `/api/reminders/${id}`),

  letters: () => request<Letter[]>("GET", "/api/letters"),
  letter: (id: number) => request<Letter>("GET", `/api/letters/${id}`),
  updateLetter: (id: number, u: Partial<Pick<Letter, "title" | "body" | "recipient" | "status">>) => request<Letter>("PATCH", `/api/letters/${id}`, u),
  deleteLetter: (id: number) => request<{ ok: true }>("DELETE", `/api/letters/${id}`),

  suggestions: () => request<Suggestion[]>("GET", "/api/suggestions"),
  acceptSuggestion: (id: number) => request<{ suggestion: Suggestion; result: unknown }>("POST", `/api/suggestions/${id}/accept`),
  dismissSuggestion: (id: number) => request<{ ok: true }>("POST", `/api/suggestions/${id}/dismiss`),

  runs: () => request<{ id: number; goal: string; status: RunStatus; createdAt: string }[]>("GET", "/api/agent/runs"),
  run: (id: number) => request<AgentRun>("GET", `/api/agent/runs/${id}`),
  startRun: (goal: string) => request<AgentRun>("POST", "/api/agent/runs", { goal }),
  decide: (runId: number, stepId: number, decision: "approved" | "denied") => request<AgentRun>("POST", `/api/agent/runs/${runId}/steps/${stepId}/decision`, { decision }),
  cancelRun: (id: number) => request<AgentRun>("POST", `/api/agent/runs/${id}/cancel`),
};

export interface RunHandlers {
  step(step: AgentStep): void;
  status(status: RunStatus): void;
  answer(answer: string, citations: Citation[]): void;
}

/** Live trace of a run. Replays past steps first; closes when the run stops. */
export function watchRun(id: number, handlers: RunHandlers): () => void {
  const source = new EventSource(`/api/agent/runs/${id}/events`);
  source.addEventListener("step", (e) => handlers.step(JSON.parse((e as MessageEvent<string>).data) as AgentStep));
  source.addEventListener("status", (e) => {
    const { status } = JSON.parse((e as MessageEvent<string>).data) as { status: RunStatus };
    handlers.status(status);
    if (status !== "running") source.close();
  });
  source.addEventListener("answer", (e) => {
    const { answer, citations } = JSON.parse((e as MessageEvent<string>).data) as { answer: string; citations: Citation[] };
    handlers.answer(answer, citations);
  });
  source.onerror = () => source.close();
  return () => source.close();
}
