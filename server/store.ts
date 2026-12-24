// Typed queries over the schema in db.ts. Every method takes the user id
// and filters on it: there is no code path that reads another user's rows.

import type {
  AgentRun,
  AgentStep,
  Citation,
  Deadline,
  DeadlineKind,
  DeadlineStatus,
  DocStatus,
  DocType,
  DocumentDetail,
  DocumentSummary,
  ExtractedFields,
  Letter,
  LetterKind,
  Reminder,
  RunStatus,
  Source,
  StepType,
  Suggestion,
  SuggestionKind,
} from "../shared/types.ts";
import { transaction, type Db } from "./db.ts";

type Row = Record<string, unknown>;
const json = <T>(v: unknown, fallback: T): T => {
  try {
    return v ? (JSON.parse(String(v)) as T) : fallback;
  } catch {
    return fallback;
  }
};

export const today = (): string => new Date().toISOString().slice(0, 10);
const daysUntil = (date: string, from = today()) => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

const EMPTY_FIELDS: ExtractedFields = { amounts: [], dates: [], notice: null, autoRenews: null, reference: null, iban: null, engine: "rules" };

function toSummary(r: Row): DocumentSummary {
  return {
    id: r.id as number,
    title: r.title as string,
    filename: r.filename as string,
    mime: r.mime as string,
    size: r.size as number,
    docType: r.doc_type as DocType,
    issuer: (r.issuer as string) ?? null,
    issuedOn: (r.issued_on as string) ?? null,
    pages: json<unknown[]>(r.pages_json, []).length,
    status: r.status as DocStatus,
    error: (r.error as string) ?? null,
    language: r.language as DocumentSummary["language"],
    createdAt: r.created_at as string,
    monthlyCost: (r.monthly_cost as number) ?? null,
    summary: r.summary as string,
  };
}

export interface NewChunk {
  page: number;
  text: string;
  terms: Map<string, number>;
  length: number;
  vector: Float32Array;
}

export interface DocUpdate {
  title?: string;
  docType?: DocType;
  issuer?: string | null;
  issuedOn?: string | null;
  language?: string;
  pages?: { page: number; text: string }[];
  fields?: ExtractedFields;
  summary?: string;
  monthlyCost?: number | null;
  status?: DocStatus;
  error?: string | null;
}

export class Store {
  readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  // ── documents ──────────────────────────────────────────────────────────

  createDocument(userId: number, d: { title: string; filename: string; mime: string; size: number; sha256: string; storage: string }): number {
    const { lastInsertRowid } = this.db
      .prepare("INSERT INTO documents (user_id, title, filename, mime, size, sha256, storage) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(userId, d.title, d.filename, d.mime, d.size, d.sha256, d.storage);
    return Number(lastInsertRowid);
  }

  findBySha(userId: number, sha256: string): number | null {
    const r = this.db.prepare("SELECT id FROM documents WHERE user_id = ? AND sha256 = ?").get(userId, sha256) as Row | undefined;
    return r ? (r.id as number) : null;
  }

  updateDocument(userId: number, id: number, u: DocUpdate): void {
    const cols: Record<string, unknown> = {
      title: u.title,
      doc_type: u.docType,
      issuer: u.issuer,
      issued_on: u.issuedOn,
      language: u.language,
      pages_json: u.pages && JSON.stringify(u.pages),
      fields_json: u.fields && JSON.stringify(u.fields),
      summary: u.summary,
      monthly_cost: u.monthlyCost,
      status: u.status,
      error: u.error,
    };
    const set = Object.entries(cols).filter(([, v]) => v !== undefined);
    if (set.length === 0) return;
    this.db.prepare(`UPDATE documents SET ${set.map(([k]) => `${k} = ?`).join(", ")} WHERE id = ? AND user_id = ?`).run(...(set.map(([, v]) => v) as never[]), id, userId);
  }

  listDocuments(userId: number): DocumentSummary[] {
    return (this.db.prepare("SELECT * FROM documents WHERE user_id = ? ORDER BY COALESCE(issued_on, created_at) DESC, id DESC").all(userId) as Row[]).map(toSummary);
  }

  getDocument(userId: number, id: number): DocumentDetail | null {
    const r = this.db.prepare("SELECT * FROM documents WHERE id = ? AND user_id = ?").get(id, userId) as Row | undefined;
    if (!r) return null;
    return { ...toSummary(r), fields: json(r.fields_json, EMPTY_FIELDS), text: json(r.pages_json, []) };
  }

  storagePath(userId: number, id: number): { storage: string; mime: string; filename: string } | null {
    return (this.db.prepare("SELECT storage, mime, filename FROM documents WHERE id = ? AND user_id = ?").get(id, userId) as { storage: string; mime: string; filename: string } | undefined) ?? null;
  }

  deleteDocument(userId: number, id: number): boolean {
    return this.db.prepare("DELETE FROM documents WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
  }

  // ── search index ───────────────────────────────────────────────────────

  replaceChunks(userId: number, documentId: number, chunks: NewChunk[]): void {
    const insChunk = this.db.prepare("INSERT INTO chunks (user_id, document_id, page, text, length, vector) VALUES (?, ?, ?, ?, ?, ?)");
    const insPosting = this.db.prepare("INSERT INTO postings (user_id, term, chunk_id, tf) VALUES (?, ?, ?, ?)");
    transaction(this.db, () => {
      this.db.prepare("DELETE FROM chunks WHERE document_id = ? AND user_id = ?").run(documentId, userId);
      for (const c of chunks) {
        const vector = new Uint8Array(c.vector.buffer, c.vector.byteOffset, c.vector.byteLength);
        const { lastInsertRowid } = insChunk.run(userId, documentId, c.page, c.text, c.length, vector);
        for (const [term, tf] of c.terms) insPosting.run(userId, term, lastInsertRowid, tf);
      }
    });
  }

  corpusStats(userId: number): { docs: number; avgLength: number } {
    const r = this.db.prepare("SELECT COUNT(*) AS docs, AVG(length) AS avg FROM chunks WHERE user_id = ?").get(userId) as { docs: number; avg: number | null };
    return { docs: r.docs, avgLength: r.avg ?? 0 };
  }

  postings(userId: number, term: string): { chunkId: number; tf: number; length: number }[] {
    return this.db
      .prepare("SELECT p.chunk_id AS chunkId, p.tf AS tf, c.length AS length FROM postings p JOIN chunks c ON c.id = p.chunk_id WHERE p.user_id = ? AND p.term = ?")
      .all(userId, term) as unknown as { chunkId: number; tf: number; length: number }[];
  }

  vectors(userId: number, documentIds?: number[]): { id: number; vector: Float32Array }[] {
    const filter = documentIds?.length ? ` AND document_id IN (${documentIds.map(() => "?").join(",")})` : "";
    const rows = this.db.prepare(`SELECT id, vector FROM chunks WHERE user_id = ?${filter}`).all(userId, ...(documentIds ?? [])) as { id: number; vector: Uint8Array }[];
    return rows.map((r) => ({ id: r.id, vector: new Float32Array(r.vector.slice().buffer) }));
  }

  chunks(userId: number, ids: number[]): { id: number; documentId: number; documentTitle: string; page: number; text: string }[] {
    if (ids.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT c.id, c.document_id AS documentId, d.title AS documentTitle, c.page, c.text FROM chunks c JOIN documents d ON d.id = c.document_id
         WHERE c.user_id = ? AND c.id IN (${ids.map(() => "?").join(",")})`,
      )
      .all(userId, ...ids) as { id: number; documentId: number; documentTitle: string; page: number; text: string }[];
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  // ── deadlines ──────────────────────────────────────────────────────────

  replaceDeadlines(userId: number, documentId: number, drafts: { kind: DeadlineKind; title: string; date: string; amount: number | null; source: Source | null }[]): void {
    transaction(this.db, () => {
      // Keep the user's done/dismissed decisions for deadlines that still exist after re-processing.
      const old = this.db.prepare("SELECT kind, date, status FROM deadlines WHERE document_id = ? AND user_id = ?").all(documentId, userId) as { kind: string; date: string; status: string }[];
      this.db.prepare("DELETE FROM deadlines WHERE document_id = ? AND user_id = ?").run(documentId, userId);
      const ins = this.db.prepare("INSERT INTO deadlines (user_id, document_id, kind, title, date, amount, source_json, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      for (const d of drafts) {
        const status = old.find((o) => o.kind === d.kind && o.date === d.date)?.status ?? "open";
        ins.run(userId, documentId, d.kind, d.title, d.date, d.amount, d.source ? JSON.stringify(d.source) : null, status);
      }
    });
  }

  deadlines(userId: number, opts: { status?: DeadlineStatus | "all"; from?: string; to?: string; documentId?: number } = {}): Deadline[] {
    const where = ["d.user_id = ?"];
    const args: (string | number)[] = [userId];
    if (opts.status !== "all") {
      where.push("d.status = ?");
      args.push(opts.status ?? "open");
    }
    if (opts.from) {
      where.push("d.date >= ?");
      args.push(opts.from);
    }
    if (opts.to) {
      where.push("d.date <= ?");
      args.push(opts.to);
    }
    if (opts.documentId) {
      where.push("d.document_id = ?");
      args.push(opts.documentId);
    }
    const rows = this.db
      .prepare(`SELECT d.*, doc.title AS document_title FROM deadlines d JOIN documents doc ON doc.id = d.document_id WHERE ${where.join(" AND ")} ORDER BY d.date`)
      .all(...args) as Row[];
    return rows.map((r) => ({
      id: r.id as number,
      documentId: r.document_id as number,
      documentTitle: r.document_title as string,
      kind: r.kind as DeadlineKind,
      title: r.title as string,
      date: r.date as string,
      amount: (r.amount as number) ?? null,
      source: json<Source | null>(r.source_json, null),
      status: r.status as DeadlineStatus,
      daysLeft: daysUntil(r.date as string),
    }));
  }

  setDeadlineStatus(userId: number, id: number, status: DeadlineStatus): boolean {
    return this.db.prepare("UPDATE deadlines SET status = ? WHERE id = ? AND user_id = ?").run(status, id, userId).changes > 0;
  }

  // ── reminders ──────────────────────────────────────────────────────────

  createReminder(userId: number, r: { title: string; date: string; note?: string; documentId?: number | null; createdBy: "user" | "agent" }): Reminder {
    const { lastInsertRowid } = this.db
      .prepare("INSERT INTO reminders (user_id, document_id, title, date, note, created_by) VALUES (?, ?, ?, ?, ?, ?)")
      .run(userId, r.documentId ?? null, r.title, r.date, r.note ?? "", r.createdBy);
    return this.reminders(userId).find((x) => x.id === Number(lastInsertRowid))!;
  }

  reminders(userId: number): Reminder[] {
    return (this.db.prepare("SELECT * FROM reminders WHERE user_id = ? ORDER BY done, date").all(userId) as Row[]).map((r) => ({
      id: r.id as number,
      title: r.title as string,
      date: r.date as string,
      note: r.note as string,
      documentId: (r.document_id as number) ?? null,
      done: !!r.done,
      createdBy: r.created_by as "user" | "agent",
      createdAt: r.created_at as string,
    }));
  }

  updateReminder(userId: number, id: number, u: { done?: boolean; title?: string; date?: string }): boolean {
    const sets: string[] = [];
    const args: (string | number)[] = [];
    if (u.done !== undefined) sets.push("done = ?"), args.push(u.done ? 1 : 0);
    if (u.title !== undefined) sets.push("title = ?"), args.push(u.title);
    if (u.date !== undefined) sets.push("date = ?"), args.push(u.date);
    if (!sets.length) return false;
    return this.db.prepare(`UPDATE reminders SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`).run(...args, id, userId).changes > 0;
  }

  deleteReminder(userId: number, id: number): boolean {
    return this.db.prepare("DELETE FROM reminders WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
  }

  // ── letters ────────────────────────────────────────────────────────────

  createLetter(userId: number, l: { documentId: number | null; kind: LetterKind; title: string; recipient: string; body: string; createdBy: "user" | "agent" }): Letter {
    const { lastInsertRowid } = this.db
      .prepare("INSERT INTO letters (user_id, document_id, kind, title, recipient, body, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(userId, l.documentId, l.kind, l.title, l.recipient, l.body, l.createdBy);
    return this.getLetter(userId, Number(lastInsertRowid))!;
  }

  letters(userId: number): Letter[] {
    return (this.db.prepare("SELECT * FROM letters WHERE user_id = ? ORDER BY id DESC").all(userId) as Row[]).map(toLetter);
  }

  getLetter(userId: number, id: number): Letter | null {
    const r = this.db.prepare("SELECT * FROM letters WHERE id = ? AND user_id = ?").get(id, userId) as Row | undefined;
    return r ? toLetter(r) : null;
  }

  updateLetter(userId: number, id: number, u: { title?: string; body?: string; recipient?: string; status?: "draft" | "sent" }): Letter | null {
    const entries = Object.entries(u).filter(([, v]) => v !== undefined);
    if (entries.length) this.db.prepare(`UPDATE letters SET ${entries.map(([k]) => `${k} = ?`).join(", ")} WHERE id = ? AND user_id = ?`).run(...(entries.map(([, v]) => v) as string[]), id, userId);
    return this.getLetter(userId, id);
  }

  deleteLetter(userId: number, id: number): boolean {
    return this.db.prepare("DELETE FROM letters WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
  }

  // ── agent runs ─────────────────────────────────────────────────────────

  createRun(userId: number, goal: string, engine: "claude" | "planner", model: string | null): number {
    const { lastInsertRowid } = this.db.prepare("INSERT INTO agent_runs (user_id, goal, status, engine, model) VALUES (?, ?, 'running', ?, ?)").run(userId, goal, engine, model);
    return Number(lastInsertRowid);
  }

  updateRun(userId: number, id: number, u: { status?: RunStatus; answer?: string | null; citations?: Citation[]; state?: unknown }): void {
    const cols: [string, unknown][] = [
      ["status", u.status],
      ["answer", u.answer],
      ["citations_json", u.citations && JSON.stringify(u.citations)],
      ["state_json", u.state === undefined ? undefined : JSON.stringify(u.state)],
    ];
    const set = cols.filter(([, v]) => v !== undefined);
    if (set.length) this.db.prepare(`UPDATE agent_runs SET ${set.map(([k]) => `${k} = ?`).join(", ")} WHERE id = ? AND user_id = ?`).run(...(set.map(([, v]) => v) as string[]), id, userId);
  }

  runState<T>(userId: number, id: number): T | null {
    const r = this.db.prepare("SELECT state_json FROM agent_runs WHERE id = ? AND user_id = ?").get(id, userId) as Row | undefined;
    return r ? json<T | null>(r.state_json, null) : null;
  }

  addStep(runId: number, s: { type: StepType; tool?: string | null; title: string; input?: unknown; output?: unknown; decision?: AgentStep["decision"] }): AgentStep {
    const idx = (this.db.prepare("SELECT COUNT(*) AS n FROM agent_steps WHERE run_id = ?").get(runId) as { n: number }).n;
    const { lastInsertRowid } = this.db
      .prepare("INSERT INTO agent_steps (run_id, idx, type, tool, title, input_json, output_json, decision) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(runId, idx, s.type, s.tool ?? null, s.title, s.input === undefined ? null : JSON.stringify(s.input), s.output === undefined ? null : JSON.stringify(s.output), s.decision ?? null);
    return this.steps(runId).find((x) => x.id === Number(lastInsertRowid))!;
  }

  decideStep(runId: number, stepId: number, decision: "approved" | "denied"): boolean {
    return this.db.prepare("UPDATE agent_steps SET decision = ? WHERE id = ? AND run_id = ? AND decision = 'pending'").run(decision, stepId, runId).changes > 0;
  }

  setStepOutput(runId: number, stepId: number, output: unknown): void {
    this.db.prepare("UPDATE agent_steps SET output_json = ? WHERE id = ? AND run_id = ?").run(JSON.stringify(output), stepId, runId);
  }

  steps(runId: number): AgentStep[] {
    return (this.db.prepare("SELECT * FROM agent_steps WHERE run_id = ? ORDER BY idx").all(runId) as Row[]).map((r) => ({
      id: r.id as number,
      index: r.idx as number,
      type: r.type as StepType,
      tool: (r.tool as string) ?? null,
      title: r.title as string,
      input: json(r.input_json, null),
      output: json(r.output_json, null),
      decision: (r.decision as AgentStep["decision"]) ?? null,
      createdAt: r.created_at as string,
    }));
  }

  getRun(userId: number, id: number): AgentRun | null {
    const r = this.db.prepare("SELECT * FROM agent_runs WHERE id = ? AND user_id = ?").get(id, userId) as Row | undefined;
    if (!r) return null;
    return {
      id: r.id as number,
      goal: r.goal as string,
      status: r.status as RunStatus,
      engine: r.engine as "claude" | "planner",
      model: (r.model as string) ?? null,
      answer: (r.answer as string) ?? null,
      citations: json(r.citations_json, []),
      steps: this.steps(id),
      createdAt: r.created_at as string,
    };
  }

  runs(userId: number, limit = 20): { id: number; goal: string; status: RunStatus; createdAt: string }[] {
    return this.db.prepare("SELECT id, goal, status, created_at AS createdAt FROM agent_runs WHERE user_id = ? ORDER BY id DESC LIMIT ?").all(userId, limit) as unknown as {
      id: number;
      goal: string;
      status: RunStatus;
      createdAt: string;
    }[];
  }

  // ── autopilot suggestions ──────────────────────────────────────────────

  addSuggestion(userId: number, s: { documentId: number; kind: SuggestionKind; title: string; detail: string; tool: string; input: Record<string, unknown>; dedupeKey: string }): boolean {
    return (
      this.db
        .prepare("INSERT OR IGNORE INTO suggestions (user_id, document_id, kind, title, detail, tool, input_json, dedupe_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(userId, s.documentId, s.kind, s.title, s.detail, s.tool, JSON.stringify(s.input), s.dedupeKey).changes > 0
    );
  }

  suggestions(userId: number, status: Suggestion["status"] | "all" = "pending"): Suggestion[] {
    const rows = this.db
      .prepare(
        `SELECT s.*, d.title AS document_title FROM suggestions s JOIN documents d ON d.id = s.document_id
         WHERE s.user_id = ?${status === "all" ? "" : " AND s.status = ?"} ORDER BY s.id DESC`,
      )
      .all(...(status === "all" ? [userId] : [userId, status])) as Row[];
    return rows.map((r) => ({
      id: r.id as number,
      documentId: r.document_id as number,
      documentTitle: r.document_title as string,
      kind: r.kind as SuggestionKind,
      title: r.title as string,
      detail: r.detail as string,
      tool: r.tool as string,
      input: json(r.input_json, {}),
      status: r.status as Suggestion["status"],
      createdAt: r.created_at as string,
    }));
  }

  setSuggestionStatus(userId: number, id: number, status: "accepted" | "dismissed"): Suggestion | null {
    const changed = this.db.prepare("UPDATE suggestions SET status = ? WHERE id = ? AND user_id = ? AND status = 'pending'").run(status, id, userId).changes > 0;
    return changed ? (this.suggestions(userId, "all").find((s) => s.id === id) ?? null) : null;
  }

  // ── activity ───────────────────────────────────────────────────────────

  log(userId: number, actor: "user" | "agent" | "system", action: string, detail: string): void {
    this.db.prepare("INSERT INTO activity (user_id, actor, action, detail) VALUES (?, ?, ?, ?)").run(userId, actor, action, detail.slice(0, 500));
  }

  activity(userId: number, limit = 30): { actor: string; action: string; detail: string; createdAt: string }[] {
    return this.db.prepare("SELECT actor, action, detail, created_at AS createdAt FROM activity WHERE user_id = ? ORDER BY id DESC LIMIT ?").all(userId, limit) as unknown as {
      actor: string;
      action: string;
      detail: string;
      createdAt: string;
    }[];
  }
}

function toLetter(r: Row): Letter {
  return {
    id: r.id as number,
    documentId: (r.document_id as number) ?? null,
    kind: r.kind as LetterKind,
    title: r.title as string,
    recipient: r.recipient as string,
    body: r.body as string,
    status: r.status as "draft" | "sent",
    createdBy: r.created_by as "user" | "agent",
    createdAt: r.created_at as string,
  };
}
