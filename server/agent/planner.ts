// The offline agent engine: recognises what the user wants (in English or
// Dutch), then plans tool calls one step at a time from what earlier steps
// returned. It is deterministic and needs no model, so the full agent
// experience (trace, approvals, letters, reminders) works without a key.

import { addDays, daysBetween, findDates } from "../extract/parsers.ts";
import { expandQuery, tokenize } from "../search/text.ts";
import type { AgentEngine, Decision, Observation, ToolCall } from "./engine.ts";
import type { ToolContext } from "./tools.ts";

export type Intent = "cancel" | "object" | "price" | "money" | "deadlines" | "remind" | "qa";

const INTENTS: [Intent, RegExp][] = [
  ["remind", /\b(remind me|herinner (me|mij)|reminder)\b/i],
  ["cancel", /\b(cancel\w*|opzeg\w*|zeg\w* .*op\b|beëindig\w*|get rid of|end my|stop (my|mijn)|terminate)\b/i],
  ["object", /\b(bezwaar|object(ion)?|appeal|disagree|niet eens)\b/i],
  ["price", /\b(price (rise|increase|hike)s?|prijsverhoging|duurder|more expensive|raising|raised|verhoogd)\b/i],
  ["money", /\b(spend\w*|cost(s)?|kosten|budget|save money|besparen|bespaar|subscriptions?|abonnementen|vaste lasten|fixed costs|how much do i pay|wat betaal ik)\b/i],
  ["deadlines", /\b(due|deadlines?|coming up|upcoming|this (week|month)|deze (week|maand)|to-?do|need to (do|pay)|moet ik|plan my|week ahead|overdue|vervalt)\b/i],
];

export function detectIntent(goal: string): Intent {
  return INTENTS.find(([, re]) => re.test(goal))?.[0] ?? "qa";
}

interface Step {
  name: string;
  input: Record<string, unknown>;
  ok: boolean;
  denied: boolean;
  data: unknown;
  error?: string;
}

export interface PlannerState {
  goal: string;
  intent: Intent;
  history: Step[];
  seq: number;
}

interface Passage {
  document_id: number;
  title: string;
  page: number;
  text: string;
}
interface DocData {
  id: number;
  title: string;
  type: string;
  issuer: string | null;
  language: string;
  summary: string;
  reference: string | null;
  amounts: { value: number; currency: string; period: string; label: string; page: number }[];
  dates: { kind: string; date: string; page: number }[];
  notice: { days: number; label: string; page: number } | null;
  auto_renews: boolean | null;
  deadlines: { id: number; kind: string; title: string; date: string; status: string; days_left: number }[];
}
interface DeadlineData {
  id: number;
  document_id: number;
  document: string;
  kind: string;
  title: string;
  date: string;
  days_left: number;
  amount: number | null;
}
interface SubsData {
  monthly_total: number;
  subscriptions: { issuer: string; monthly_cost: number; category: string; document_ids: number[]; price_change: { from: number; to: number; pct: number; documentId: number } | null; cancel_by: string | null; renews_on: string | null }[];
}

const money = (v: number) => new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" }).format(v);
const when = (days: number) => (days < 0 ? `${-days} day${days === -1 ? "" : "s"} overdue` : days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`);
const cite = (docId: number, page = 1) => `[doc ${docId} p.${page}]`;

/** Strips the request wording so search sees the subject: "cancel my gym membership" -> "gym membership". */
export function subjectOf(goal: string): string {
  const s = goal
    .replace(/\b(please|can you|could you|help me|i want to|i'd like to|ik wil|kun je|kan je|graag|mijn|my|the|de|het|een|a|an)\b/gi, " ")
    .replace(/\b(cancel\w*|opzeg\w*|zeg\w*|op|beëindig\w*|get rid of|end|stop|terminate|draft|write|a letter|brief|remind me|herinner (me|mij)|to|om|for|voor|about|over)\b/gi, " ")
    .replace(/[?!.]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s || goal;
}

export function plannerEngine(): AgentEngine<PlannerState> {
  return {
    name: "planner",
    model: null,
    init: (goal) => ({ goal, intent: detectIntent(goal), history: [], seq: 0 }),
    async next(state, ctx) {
      const decision = plan(state, ctx);
      if (decision.type === "tools") {
        decision.calls = decision.calls.map((c) => ({ ...c, id: `p${++state.seq}` }));
      }
      return { decision, state };
    },
    observe(state, obs: Observation[]) {
      for (const o of obs) {
        state.history.push({ name: o.call.name, input: o.call.input, ok: !!o.result && !o.denied && !o.error, denied: !!o.denied, data: o.result?.data ?? null, error: o.error });
      }
      return state;
    },
  };
}

const call = (name: string, input: Record<string, unknown>): ToolCall => ({ id: "", name, input });
const tools = (thought: string, ...calls: ToolCall[]): Decision => ({ type: "tools", thought, calls });
const answer = (text: string): Decision => ({ type: "answer", text });

function last(state: PlannerState, name: string): Step | undefined {
  return [...state.history].reverse().find((s) => s.name === name);
}

/** Picks the document a request is about: the best-ranked passage, preferring contracts for cancellations. */
function pickDocument(passages: Passage[], prefer: RegExp | null, docs?: Map<number, string>): number | null {
  if (!passages.length) return null;
  if (prefer && docs) {
    const hit = passages.find((p) => prefer.test(docs.get(p.document_id) ?? ""));
    if (hit) return hit.document_id;
  }
  return passages[0]!.document_id;
}

function plan(state: PlannerState, ctx: ToolContext): Decision {
  switch (state.intent) {
    case "cancel":
      return planLetter(state, ctx, "cancellation");
    case "object":
      return planLetter(state, ctx, "objection");
    case "price":
      return planPrice(state);
    case "money":
      return planMoney(state);
    case "deadlines":
      return planDeadlines(state, ctx);
    case "remind":
      return planRemind(state, ctx);
    default:
      return planQa(state);
  }
}

function planLetter(state: PlannerState, ctx: ToolContext, kind: "cancellation" | "objection"): Decision {
  const subject = subjectOf(state.goal);
  const search = last(state, "search_documents");
  if (!search) return tools(`Find the document about "${subject}"`, call("search_documents", { query: `${subject} ${kind === "cancellation" ? "opzeggen cancel contract" : "bezwaar objection"}`, document_id: null }));
  const passages = (search.data as Passage[] | null) ?? [];
  const docSteps = state.history.filter((s) => s.name === "get_document");
  if (docSteps.length === 0) {
    // Prefer documents whose title or text matches the subject words best.
    const words = tokenize(subject);
    const scored = [...passages].sort((a, b) => score(b) - score(a));
    function score(p: Passage) {
      const t = new Set(tokenize(`${p.title} ${p.text}`));
      return words.filter((w) => t.has(w)).length;
    }
    const id = pickDocument(scored, null);
    if (id === null) return answer(`I couldn't find a document about "${subject}". Upload the contract or letter first, then ask again.`);
    return tools("Read the document's terms", call("get_document", { document_id: id }));
  }
  const doc = docSteps.at(-1)!.data as DocData | null;
  if (!doc) return answer("I couldn't open that document.");

  const letter = last(state, "draft_letter");
  if (!letter) return tools(`Draft the ${kind} letter`, call("draft_letter", { kind, document_id: doc.id, reason: null, body: null }));

  const deadline = doc.deadlines.find((d) => d.status === "open" && (kind === "cancellation" ? d.kind === "cancellation" : d.kind === "response"));
  const reminder = last(state, "create_reminder");
  if (letter.ok && deadline && deadline.days_left >= 0 && !reminder) {
    const remindOn = deadline.days_left > 3 ? addDays(deadline.date, -3) : ctx.today;
    return tools(
      "Make sure the letter goes out in time",
      call("create_reminder", { title: `Send ${kind} letter to ${doc.issuer ?? doc.title}`, date: remindOn, document_id: doc.id, note: `Last day: ${deadline.date}` }),
    );
  }

  const lines: string[] = [];
  const who = doc.issuer ?? doc.title;
  if (kind === "cancellation") {
    lines.push(doc.notice ? `${who} has a notice period of ${doc.notice.label} ${cite(doc.id, doc.notice.page)}.` : `I couldn't find a notice period in the ${who} document.`);
    if (deadline) lines.push(`The last day to cancel is **${deadline.date}** (${when(deadline.days_left)})${doc.auto_renews ? ", after which it renews automatically" : ""}.`);
  } else if (deadline) {
    lines.push(`You can object until **${deadline.date}** (${when(deadline.days_left)}) ${cite(doc.id)}.`);
  }
  if (letter.ok) {
    lines.push(`I drafted a ${kind} letter${doc.reference ? ` quoting your reference ${doc.reference}` : ""}, in ${doc.language === "nl" ? "Dutch" : "English"} like the original. Review it under **Letters**, then send it yourself.`);
  } else if (letter.denied) {
    lines.push("You chose not to draft the letter, so nothing was saved.");
  } else lines.push(`I couldn't draft the letter: ${letter.error ?? "unknown error"}.`);
  if (reminder?.ok) lines.push(`I'll remind you on ${(reminder.input.date as string) ?? ""}.`);
  if (deadline && deadline.days_left < 0) lines.push(`Note: that deadline has passed, so the cancellation will likely take effect a term later.`);
  return answer(lines.join(" "));
}

function planPrice(state: PlannerState): Decision {
  const subs = last(state, "list_subscriptions");
  if (!subs) return tools("Compare what each company charged before and now", call("list_subscriptions", {}));
  const data = subs.data as SubsData;
  const rises = data.subscriptions.filter((s) => s.price_change).sort((a, b) => b.price_change!.to - b.price_change!.from - (a.price_change!.to - a.price_change!.from));
  if (rises.length === 0) return answer("None of your documents show a price increase. Every company's latest price matches the one before it.");
  const top = rises[0]!;
  const letter = last(state, "draft_letter");
  if (!letter && top.cancel_by) {
    return tools(`The biggest rise is ${top.issuer}; prepare a cancellation in case you want to leave`, call("draft_letter", { kind: "cancellation", document_id: top.price_change!.documentId, reason: `the price increase from ${money(top.price_change!.from)} to ${money(top.price_change!.to)} per month`, body: null }));
  }
  const yearly = rises.reduce((s, r) => s + (r.price_change!.to - r.price_change!.from) * 12, 0);
  const lines = rises.map((r) => `- **${r.issuer}**: ${money(r.price_change!.from)} → ${money(r.price_change!.to)} a month (+${r.price_change!.pct}%) ${cite(r.price_change!.documentId)}${r.cancel_by ? `, cancel by ${r.cancel_by}` : ""}`);
  return answer(
    `${rises.length === 1 ? "One company raised its price" : `${rises.length} companies raised their prices`}, costing you ${money(yearly)} more a year:\n\n${lines.join("\n")}` +
      (letter?.ok ? `\n\nI drafted a cancellation letter for ${top.issuer} in case you'd rather switch. It's under **Letters**.` : letter?.denied ? "\n\nNo letter drafted, as you asked." : ""),
  );
}

function planMoney(state: PlannerState): Decision {
  const subs = last(state, "list_subscriptions");
  if (!subs) return tools("Add up recurring costs from your contracts and bills", call("list_subscriptions", {}));
  const data = subs.data as SubsData;
  if (data.subscriptions.length === 0) return answer("I haven't found any recurring costs yet. Upload contracts or recurring bills and I'll add them up.");
  const byCat = new Map<string, number>();
  for (const s of data.subscriptions) byCat.set(s.category, (byCat.get(s.category) ?? 0) + s.monthly_cost);
  const cats = [...byCat].sort((a, b) => b[1] - a[1]).map(([c, v]) => `${c} ${money(v)}`);
  const lines = data.subscriptions.slice(0, 8).map((s) => `- ${s.issuer} (${s.category}): ${money(s.monthly_cost)}/month ${cite(s.document_ids.at(-1)!)}${s.price_change ? ` (up ${s.price_change.pct}%)` : ""}`);
  const tips: string[] = [];
  for (const s of data.subscriptions) {
    if (s.price_change) tips.push(`${s.issuer} went up ${s.price_change.pct}%: compare alternatives${s.cancel_by ? ` before ${s.cancel_by}` : ""}.`);
    else if (s.cancel_by) tips.push(`${s.issuer} can be cancelled until ${s.cancel_by}; decide whether you still use it.`);
  }
  return answer(
    `You pay **${money(data.monthly_total)} a month** (${money(data.monthly_total * 12)} a year) in fixed costs: ${cats.join(", ")}.\n\n${lines.join("\n")}` +
      (tips.length ? `\n\nWhere you could save:\n${tips.slice(0, 4).map((t) => `- ${t}`).join("\n")}` : ""),
  );
}

function planDeadlines(state: PlannerState, ctx: ToolContext): Decision {
  const days = /\b(this|deze) week\b|\bweek ahead\b/i.test(state.goal) ? 7 : /\b(this|deze) month\b|\bmaand\b/i.test(state.goal) ? 31 : /\byear|jaar\b/i.test(state.goal) ? 365 : 60;
  const list = last(state, "list_deadlines");
  if (!list) return tools(`Collect deadlines for the next ${days} days`, call("list_deadlines", { days_ahead: days }));
  const items = (list.data as DeadlineData[]).filter((d) => daysBetween(ctx.today, d.date) <= days);
  if (items.length === 0) return answer(`Nothing is due in the next ${days} days. Enjoy the quiet.`);
  const overdue = items.filter((d) => d.days_left < 0);
  const upcoming = items.filter((d) => d.days_left >= 0);
  const fmt = (d: DeadlineData) => `- **${d.date}** (${when(d.days_left)}): ${d.title} ${cite(d.document_id)}`;
  const total = upcoming.filter((d) => d.amount).reduce((s, d) => s + d.amount!, 0);
  return answer(
    [
      overdue.length ? `**Overdue**\n${overdue.map(fmt).join("\n")}` : "",
      upcoming.length ? `**Coming up in the next ${days} days**\n${upcoming.map(fmt).join("\n")}` : "",
      total ? `Payments due in this period add up to ${money(total)}.` : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
}

/** "tomorrow", "next week", "in 5 days", "on 3 January 2027", "a week before ..." */
export function reminderDate(goal: string, today: string): string | null {
  const explicit = findDates(goal)[0]?.date;
  if (explicit) return explicit;
  if (/\b(tomorrow|morgen)\b/i.test(goal)) return addDays(today, 1);
  if (/\b(next week|volgende week)\b/i.test(goal)) return addDays(today, 7);
  const inN = /\bin (\d+) (days?|dagen|weeks?|weken)\b/i.exec(goal);
  if (inN) return addDays(today, Number(inN[1]) * (/week|weken/i.test(inN[2]!) ? 7 : 1));
  return null;
}

function planRemind(state: PlannerState, ctx: ToolContext): Decision {
  const subject = subjectOf(state.goal.replace(/\b(tomorrow|morgen|next week|volgende week|in \d+ \w+|on \d.*$)\b/gi, ""));
  const search = last(state, "search_documents");
  if (!search) return tools(`Find what "${subject}" refers to`, call("search_documents", { query: subject, document_id: null }));
  const passages = (search.data as Passage[] | null) ?? [];
  const docId = passages[0]?.document_id ?? null;
  const doc = docId === null ? null : (last(state, "get_document")?.data as DocData | undefined);
  if (docId !== null && !doc) return tools("Check the document's dates", call("get_document", { document_id: docId }));

  const reminder = last(state, "create_reminder");
  let date = reminderDate(state.goal, ctx.today);
  // "remind me about the gym" with no date: a few days before its next open deadline.
  const next = doc?.deadlines.filter((d) => d.status === "open" && d.days_left >= 0).sort((a, b) => a.days_left - b.days_left)[0];
  if (!date && next) date = next.days_left > 3 ? addDays(next.date, -3) : ctx.today;
  if (!date) return answer(`When should I remind you? Say a date, like "remind me on 15 January about ${subject}".`);
  if (!reminder) {
    return tools("Schedule the reminder", call("create_reminder", { title: next && !reminderDate(state.goal, ctx.today) ? `${next.title} (${next.date})` : subject.charAt(0).toUpperCase() + subject.slice(1), date, document_id: doc?.id ?? null, note: state.goal }));
  }
  if (reminder.denied) return answer("OK, I didn't set a reminder.");
  if (!reminder.ok) return answer(`I couldn't set the reminder: ${reminder.error}.`);
  return answer(`Done: I'll remind you on **${date}**${doc ? ` about ${doc.title} ${cite(doc.id)}` : ""}.${next ? ` Its next deadline is ${next.date}: ${next.title}.` : ""}`);
}

function planQa(state: PlannerState): Decision {
  const search = last(state, "search_documents");
  if (!search) return tools("Search your documents", call("search_documents", { query: state.goal, document_id: null }));
  const passages = (search.data as Passage[] | null) ?? [];
  if (passages.length === 0) return answer("I couldn't find anything about that in your documents.");
  const top = passages[0]!;
  const doc = last(state, "get_document");
  if (!doc) return tools(`Check the facts in "${top.title}"`, call("get_document", { document_id: top.document_id }));
  const data = doc.data as DocData;

  // Sentences from the passages that share the most words with the question,
  // counting English-Dutch synonyms ("deductible" ~ "eigen risico") at a lower weight.
  const weights = expandQuery(tokenize(state.goal));
  const sentences: { text: string; doc: number; page: number; score: number }[] = [];
  passages.slice(0, 4).forEach((p, rank) => {
    for (const s of p.text.split(/(?<=[.!?])\s+|\n+/)) {
      const t = s.trim();
      if (t.length < 8 || t.length > 260) continue;
      const overlap = [...new Set(tokenize(t))].reduce((sum, w) => sum + (weights.get(w) ?? 0), 0);
      if (overlap >= 0.7) sentences.push({ text: t, doc: p.document_id, page: p.page, score: overlap / (1 + rank * 0.5) });
    }
  });
  const best = sentences.sort((a, b) => b.score - a.score).slice(0, 3);
  const facts: string[] = [];
  if (/\b(when|wanneer|date|datum|until|tot|deadline|end|ends|eindigt)\b/i.test(state.goal)) {
    for (const d of data.deadlines.filter((x) => x.status === "open")) facts.push(`${d.title}: **${d.date}** (${when(d.days_left)})`);
  }
  // Amounts when the question asks about money, or names the amount ("deductible", "premium").
  const asksMoney = /\b(how much|hoeveel|cost|kost|price|prijs|pay|betaal|amount|bedrag)\b/i.test(state.goal);
  const named = data.amounts.filter((a) => tokenize(a.label).some((w) => weights.get(w) === 1));
  for (const a of named.length ? named : asksMoney ? data.amounts.slice(0, 3) : []) {
    facts.push(`${a.label}: **${money(a.value)}**${a.period === "once" ? "" : ` per ${a.period}`} ${cite(data.id, a.page)}`);
  }
  const lead = `From **${top.title}**${data.issuer ? ` (${data.issuer})` : ""}:`;
  const quoted = best.map((s) => `- "${s.text}" ${cite(s.doc, s.page)}`);
  return answer([lead, facts.length ? facts.map((f) => `- ${f}`).join("\n") : "", quoted.join("\n")].filter(Boolean).join("\n"));
}
