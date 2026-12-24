// The agent's tools. Read tools run immediately; write tools change the
// user's data and only run after the user approves that exact call.
// Both agent engines (Claude and the offline planner) use this registry.

import type { LetterKind, Passage, User } from "../../shared/types.ts";
import { addDuration, daysBetween } from "../extract/parsers.ts";
import { subscriptions } from "../insights.ts";
import type { Embedder } from "../search/embed.ts";
import { searchPassages } from "../search/index.ts";
import { today, type Store } from "../store.ts";
import { draftLetter } from "./letters.ts";

export interface ToolContext {
  store: Store;
  embedder: Embedder;
  user: User;
  today: string;
}

export interface ToolResult {
  /** One line for the trace in the UI. */
  summary: string;
  data: unknown;
  /** Passages the result exposed, so answers citing them can be verified. */
  passages?: Passage[];
}

export interface Tool {
  name: string;
  description: string;
  /** "write" tools pause the run for approval. */
  effect: "read" | "write";
  inputSchema: { type: "object"; properties: Record<string, unknown>; required: string[]; additionalProperties: false };
  /** How the approval card describes this call. */
  describe(input: Record<string, unknown>, ctx: ToolContext): string;
  run(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> | ToolResult;
}

export class ToolError extends Error {}

const nullable = (type: string, description: string) => ({ type: [type, "null"], description });
const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const num = (v: unknown, name: string): number => {
  if (typeof v !== "number" || !Number.isInteger(v)) throw new ToolError(`${name} must be an integer`);
  return v;
};
const str = (v: unknown, name: string, max = 500): string => {
  if (typeof v !== "string" || !v.trim()) throw new ToolError(`${name} is required`);
  return v.trim().slice(0, max);
};
const date = (v: unknown, name: string): string => {
  const s = str(v, name, 10);
  if (!isoDate.test(s) || Number.isNaN(Date.parse(s))) throw new ToolError(`${name} must be YYYY-MM-DD`);
  return s;
};
const money = (v: number) => new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" }).format(v);

function docOrThrow(ctx: ToolContext, id: unknown) {
  const doc = ctx.store.getDocument(ctx.user.id, num(id, "document_id"));
  if (!doc) throw new ToolError(`No document with id ${String(id)}`);
  return doc;
}

export const TOOLS: Tool[] = [
  {
    name: "search_documents",
    description: "Search the user's documents (bills, contracts, letters; English and Dutch) for passages relevant to a question. Returns passages with document id and page, to cite as [doc ID p.PAGE].",
    effect: "read",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "What to look for, in any language" }, document_id: nullable("integer", "Limit to one document") },
      required: ["query", "document_id"],
      additionalProperties: false,
    },
    describe: (i) => `Search documents for "${String(i.query)}"`,
    async run(input, ctx) {
      const query = str(input.query, "query", 300);
      const ids = input.document_id === null || input.document_id === undefined ? undefined : [num(input.document_id, "document_id")];
      const passages = await searchPassages(ctx.store, ctx.embedder, ctx.user.id, query, { k: 6, documentIds: ids });
      return {
        summary: passages.length ? `Found ${passages.length} passages in ${new Set(passages.map((p) => p.documentId)).size} documents` : "Nothing found",
        data: passages.map((p) => ({ document_id: p.documentId, title: p.documentTitle, page: p.page, text: p.text })),
        passages,
      };
    },
  },
  {
    name: "list_documents",
    description: "List the user's documents with id, type, issuer, date and one-line summary.",
    effect: "read",
    inputSchema: { type: "object", properties: { doc_type: nullable("string", "contract, invoice, receipt, payslip, insurance, tax, letter or other") }, required: ["doc_type"], additionalProperties: false },
    describe: () => "List documents",
    run(input, ctx) {
      const docs = ctx.store.listDocuments(ctx.user.id).filter((d) => !input.doc_type || d.docType === input.doc_type);
      return {
        summary: `${docs.length} documents`,
        data: docs.map((d) => ({ id: d.id, title: d.title, type: d.docType, issuer: d.issuer, issued_on: d.issuedOn, monthly_cost: d.monthlyCost, status: d.status })),
      };
    },
  },
  {
    name: "get_document",
    description: "Everything known about one document: extracted amounts, dates, notice period, auto-renewal, reference number and its deadlines.",
    effect: "read",
    inputSchema: { type: "object", properties: { document_id: { type: "integer" } }, required: ["document_id"], additionalProperties: false },
    describe: (i, ctx) => `Read ${ctx.store.getDocument(ctx.user.id, Number(i.document_id))?.title ?? `document ${String(i.document_id)}`}`,
    run(input, ctx) {
      const d = docOrThrow(ctx, input.document_id);
      const deadlines = ctx.store.deadlines(ctx.user.id, { documentId: d.id, status: "all" });
      return {
        summary: `${d.title}: ${d.summary}`,
        data: {
          id: d.id,
          title: d.title,
          type: d.docType,
          issuer: d.issuer,
          language: d.language,
          summary: d.summary,
          reference: d.fields.reference,
          amounts: d.fields.amounts.map(({ value, currency, period, label, page }) => ({ value, currency, period, label, page })),
          dates: d.fields.dates.map(({ kind, date: dt, page }) => ({ kind, date: dt, page })),
          notice: d.fields.notice && { days: d.fields.notice.days, label: d.fields.notice.label, page: d.fields.notice.page },
          auto_renews: d.fields.autoRenews,
          deadlines: deadlines.map((x) => ({ id: x.id, kind: x.kind, title: x.title, date: x.date, status: x.status, days_left: x.daysLeft })),
        },
        passages: d.text.slice(0, 3).map((p) => ({ chunkId: 0, documentId: d.id, documentTitle: d.title, page: p.page, text: p.text.slice(0, 800), score: 1 })),
      };
    },
  },
  {
    name: "list_deadlines",
    description: "Open deadlines (payments, last day to cancel, renewals, contract ends, objection deadlines) from today up to N days ahead, including overdue ones.",
    effect: "read",
    inputSchema: { type: "object", properties: { days_ahead: { type: "integer", description: "1 to 730" } }, required: ["days_ahead"], additionalProperties: false },
    describe: (i) => `Check deadlines for the next ${String(i.days_ahead)} days`,
    run(input, ctx) {
      const days = Math.min(730, Math.max(1, num(input.days_ahead, "days_ahead")));
      const items = ctx.store.deadlines(ctx.user.id, { from: addDuration(ctx.today, 31, -1), to: addDuration(ctx.today, days) });
      return {
        summary: `${items.length} open deadlines`,
        data: items.map((d) => ({ id: d.id, document_id: d.documentId, document: d.documentTitle, kind: d.kind, title: d.title, date: d.date, days_left: daysBetween(ctx.today, d.date), amount: d.amount })),
      };
    },
  },
  {
    name: "list_subscriptions",
    description: "Recurring costs grouped by company, with monthly cost, category, price rises and the last day to cancel.",
    effect: "read",
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    describe: () => "Review subscriptions and fixed costs",
    run(_input, ctx) {
      const subs = subscriptions(ctx.store, ctx.user.id);
      const total = subs.reduce((s, x) => s + x.monthlyCost, 0);
      return {
        summary: `${subs.length} subscriptions, ${money(total)} a month`,
        data: {
          monthly_total: Math.round(total * 100) / 100,
          subscriptions: subs.map((s) => ({ issuer: s.issuer, monthly_cost: s.monthlyCost, category: s.category, document_ids: s.documentIds, price_change: s.priceChange, cancel_by: s.cancelBy, renews_on: s.renewsOn })),
        },
      };
    },
  },
  {
    name: "calculate_date",
    description: "Date arithmetic: add or subtract days or months from a date (months clamp to month end), and how many days that is from today.",
    effect: "read",
    inputSchema: {
      type: "object",
      properties: { date: { type: "string", description: "YYYY-MM-DD" }, days: { type: "integer", description: "Negative to go back" }, months: { type: "integer", description: "Negative to go back" } },
      required: ["date", "days", "months"],
      additionalProperties: false,
    },
    describe: (i) => `Calculate ${String(i.date)} ${Number(i.months) ? `${Number(i.months) > 0 ? "+" : ""}${String(i.months)} months ` : ""}${Number(i.days) ? `${Number(i.days) > 0 ? "+" : ""}${String(i.days)} days` : ""}`.trim(),
    run(input, ctx) {
      let d = date(input.date, "date");
      const months = typeof input.months === "number" ? input.months : 0;
      const days = typeof input.days === "number" ? input.days : 0;
      if (months) d = addDuration(d, Math.abs(months) * 30, months < 0 ? -1 : 1);
      if (days) d = addDuration(d, Math.abs(days), days < 0 ? -1 : 1);
      return { summary: d, data: { date: d, days_from_today: daysBetween(ctx.today, d) } };
    },
  },
  {
    name: "create_reminder",
    description: "Create a reminder for the user on a date. Requires the user's approval.",
    effect: "write",
    inputSchema: {
      type: "object",
      properties: { title: { type: "string" }, date: { type: "string", description: "YYYY-MM-DD, today or later" }, document_id: nullable("integer", "Related document"), note: { type: "string" } },
      required: ["title", "date", "document_id", "note"],
      additionalProperties: false,
    },
    describe: (i) => `Add reminder "${String(i.title)}" on ${String(i.date)}`,
    run(input, ctx) {
      const d = date(input.date, "date");
      if (d < ctx.today) throw new ToolError("Reminders must be today or later");
      const documentId = input.document_id === null || input.document_id === undefined ? null : docOrThrow(ctx, input.document_id).id;
      const r = ctx.store.createReminder(ctx.user.id, { title: str(input.title, "title", 140), date: d, note: typeof input.note === "string" ? input.note.slice(0, 500) : "", documentId, createdBy: "agent" });
      ctx.store.log(ctx.user.id, "agent", "reminder", `Reminder "${r.title}" on ${r.date}`);
      return { summary: `Reminder set for ${r.date}`, data: { reminder_id: r.id, date: r.date } };
    },
  },
  {
    name: "draft_letter",
    description:
      "Draft a letter about a document (cancellation, objection or request) and save it for the user to review and send themselves. Leave body null to use the standard template in the document's language. Requires the user's approval.",
    effect: "write",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["cancellation", "objection", "request"] },
        document_id: { type: "integer" },
        reason: nullable("string", "Short reason, written to fit the sentence 'The reason is ...'"),
        body: nullable("string", "Full letter text, if you write it yourself"),
      },
      required: ["kind", "document_id", "reason", "body"],
      additionalProperties: false,
    },
    describe: (i, ctx) => `Draft a ${String(i.kind)} letter for ${ctx.store.getDocument(ctx.user.id, Number(i.document_id))?.issuer ?? "this document"}`,
    run(input, ctx) {
      const doc = docOrThrow(ctx, input.document_id);
      const kind = str(input.kind, "kind", 20) as LetterKind;
      if (!["cancellation", "objection", "request"].includes(kind)) throw new ToolError("kind must be cancellation, objection or request");
      const end = ctx.store.deadlines(ctx.user.id, { documentId: doc.id, status: "all" }).find((d) => d.kind === "renewal" || d.kind === "expiry")?.date ?? null;
      const draft = draftLetter(kind, doc, ctx.user, { reason: typeof input.reason === "string" ? input.reason : undefined, today: ctx.today, endDate: end });
      const body = typeof input.body === "string" && input.body.trim() ? input.body.trim().slice(0, 8000) : draft.body;
      const letter = ctx.store.createLetter(ctx.user.id, { documentId: doc.id, kind, title: draft.title, recipient: draft.recipient, body, createdBy: "agent" });
      ctx.store.log(ctx.user.id, "agent", "letter", `Drafted "${letter.title}"`);
      return { summary: `Saved draft "${letter.title}"`, data: { letter_id: letter.id, title: letter.title, preview: body.slice(0, 400) } };
    },
  },
  {
    name: "update_deadline",
    description: "Mark a deadline as done or dismissed (for example after the user paid or cancelled). Requires the user's approval.",
    effect: "write",
    inputSchema: { type: "object", properties: { deadline_id: { type: "integer" }, status: { type: "string", enum: ["done", "dismissed", "open"] } }, required: ["deadline_id", "status"], additionalProperties: false },
    describe: (i, ctx) => `Mark "${ctx.store.deadlines(ctx.user.id, { status: "all" }).find((d) => d.id === Number(i.deadline_id))?.title ?? "deadline"}" as ${String(i.status)}`,
    run(input, ctx) {
      const status = str(input.status, "status", 10) as "done" | "dismissed" | "open";
      if (!ctx.store.setDeadlineStatus(ctx.user.id, num(input.deadline_id, "deadline_id"), status)) throw new ToolError("No such deadline");
      return { summary: `Deadline marked ${status}`, data: { ok: true } };
    },
  },
];

export const toolByName = (name: string) => TOOLS.find((t) => t.name === name);

/** Validates the input against the tool's schema shape before running (models can send anything). */
export function checkInput(tool: Tool, input: unknown): Record<string, unknown> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new ToolError("Tool input must be an object");
  const obj = input as Record<string, unknown>;
  for (const key of Object.keys(obj)) if (!(key in tool.inputSchema.properties)) throw new ToolError(`Unknown field "${key}"`);
  return obj;
}

export async function runTool(name: string, input: unknown, ctx: ToolContext): Promise<ToolResult> {
  const tool = toolByName(name);
  if (!tool) throw new ToolError(`Unknown tool ${name}`);
  return tool.run(checkInput(tool, input), ctx);
}

export const toolContext = (store: Store, embedder: Embedder, user: User): ToolContext => ({ store, embedder, user, today: today() });
