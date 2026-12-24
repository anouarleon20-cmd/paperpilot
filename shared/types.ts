// Domain types shared by the server and the browser app.

export type DocType = "contract" | "invoice" | "receipt" | "payslip" | "insurance" | "tax" | "letter" | "other";

export const DOC_TYPE_LABELS: Record<DocType, string> = {
  contract: "Contract",
  invoice: "Invoice",
  receipt: "Receipt",
  payslip: "Payslip",
  insurance: "Insurance",
  tax: "Tax",
  letter: "Letter",
  other: "Other",
};

export type Period = "month" | "quarter" | "year" | "once";

/** Every extracted value remembers where it came from, so the UI can show the proof. */
export interface Source {
  page: number;
  quote: string;
}

export interface Amount extends Source {
  value: number;
  currency: string;
  period: Period;
  label: string;
}

export type DateKind = "issued" | "due" | "start" | "end" | "renewal" | "deadline" | "period";

export interface ExtractedDate extends Source {
  kind: DateKind;
  date: string; // YYYY-MM-DD
}

export interface NoticePeriod extends Source {
  days: number;
  label: string;
  /** The period in its own unit; absent (days) when Claude extracted it. */
  count?: number;
  unit?: "day" | "week" | "month" | "year";
}

export interface ExtractedFields {
  amounts: Amount[];
  dates: ExtractedDate[];
  notice: NoticePeriod | null;
  autoRenews: boolean | null;
  reference: string | null;
  iban: string | null; // masked
  /** Engine that produced these fields. */
  engine: "rules" | "claude";
}

export type DocStatus = "processing" | "ready" | "failed";

export interface DocumentSummary {
  id: number;
  title: string;
  filename: string;
  mime: string;
  size: number;
  docType: DocType;
  issuer: string | null;
  issuedOn: string | null;
  pages: number;
  status: DocStatus;
  error: string | null;
  language: "en" | "nl" | "unknown";
  createdAt: string;
  /** Monthly cost if this is a recurring charge. */
  monthlyCost: number | null;
  /** One line: what it is, the key amount and dates. */
  summary: string;
}

export interface DocumentDetail extends DocumentSummary {
  fields: ExtractedFields;
  text: { page: number; text: string }[];
}

export type DeadlineKind = "payment" | "cancellation" | "renewal" | "expiry" | "response";
export type DeadlineStatus = "open" | "done" | "dismissed";

export interface Deadline {
  id: number;
  documentId: number;
  documentTitle: string;
  kind: DeadlineKind;
  title: string;
  date: string;
  amount: number | null;
  source: Source | null;
  status: DeadlineStatus;
  /** Negative when overdue. */
  daysLeft: number;
}

export interface Subscription {
  issuer: string;
  monthlyCost: number;
  currency: string;
  documentIds: number[];
  category: string;
  /** Set when a newer document charges more than an older one for the same thing. */
  priceChange: { from: number; to: number; pct: number; documentId: number } | null;
  renewsOn: string | null;
  cancelBy: string | null;
}

export interface Reminder {
  id: number;
  title: string;
  date: string;
  note: string;
  documentId: number | null;
  done: boolean;
  createdBy: "user" | "agent";
  createdAt: string;
}

export type LetterKind = "cancellation" | "objection" | "request" | "general";

export interface Letter {
  id: number;
  documentId: number | null;
  kind: LetterKind;
  title: string;
  recipient: string;
  body: string;
  status: "draft" | "sent";
  createdBy: "user" | "agent";
  createdAt: string;
}

export interface Citation {
  documentId: number;
  page: number;
  /** As written in the answer, e.g. "doc 3 p.2". */
  label: string;
  verified: boolean;
}

export interface Passage {
  chunkId: number;
  documentId: number;
  documentTitle: string;
  page: number;
  text: string;
  score: number;
}

// ── agent ────────────────────────────────────────────────────────────────

export type RunStatus = "running" | "awaiting_approval" | "done" | "failed" | "cancelled";

export type StepType = "plan" | "tool_call" | "tool_result" | "approval" | "answer" | "error";

export interface AgentStep {
  id: number;
  index: number;
  type: StepType;
  tool: string | null;
  /** Human-readable one-liner shown in the trace. */
  title: string;
  input: unknown;
  output: unknown;
  /** For approval steps. */
  decision: "pending" | "approved" | "denied" | null;
  createdAt: string;
}

export interface AgentRun {
  id: number;
  goal: string;
  status: RunStatus;
  engine: "claude" | "planner";
  model: string | null;
  answer: string | null;
  citations: Citation[];
  steps: AgentStep[];
  createdAt: string;
}

export type SuggestionKind = "reminder" | "cancel" | "price_rise" | "pay" | "review";

/** A proposed action the autopilot found in a document, waiting for one click. */
export interface Suggestion {
  id: number;
  documentId: number;
  documentTitle: string;
  kind: SuggestionKind;
  title: string;
  detail: string;
  tool: string;
  input: Record<string, unknown>;
  status: "pending" | "accepted" | "dismissed";
  createdAt: string;
}

export interface User {
  id: number;
  email: string;
  name: string;
  createdAt: string;
}

export interface Overview {
  user: User;
  documents: number;
  processing: number;
  monthlyFixedCosts: number;
  yearlyFixedCosts: number;
  deadlines: Deadline[];
  subscriptions: Subscription[];
  suggestions: Suggestion[];
  costByCategory: { category: string; monthly: number }[];
  recentRuns: { id: number; goal: string; status: RunStatus; createdAt: string }[];
}
