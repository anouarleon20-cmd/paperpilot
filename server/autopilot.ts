// The proactive half of the agent. After every upload it looks at what
// changed and proposes concrete actions, each one a tool call the user
// approves with one click. Nothing is done without that click.

import type { DocumentDetail } from "../shared/types.ts";
import { addDuration, daysBetween } from "./extract/parsers.ts";
import { subscriptions } from "./insights.ts";
import { today, type Store } from "./store.ts";

const money = (v: number) => new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" }).format(v);

/** Returns how many new suggestions were created. Safe to call repeatedly: suggestions are de-duplicated. */
export function runAutopilot(store: Store, userId: number, doc: DocumentDetail, now = today()): number {
  let added = 0;
  const add = (s: Parameters<Store["addSuggestion"]>[1]) => store.addSuggestion(userId, s) && added++;
  const who = doc.issuer ?? doc.title;

  for (const d of store.deadlines(userId, { documentId: doc.id })) {
    const left = daysBetween(now, d.date);
    if (left < 0) continue;
    if (d.kind === "cancellation" && left <= 180) {
      // Remind two weeks ahead, or tomorrow if that has already passed.
      const remindOn = left > 14 ? addDuration(d.date, 14, -1) : addDuration(now, 1);
      add({
        documentId: doc.id,
        kind: "cancel",
        title: `Decide on ${who} before ${d.date}`,
        detail: `${d.title}. After that the contract ${d.title.includes("renews") ? "renews" : "continues"} on its own terms. I can remind you on ${remindOn}.`,
        tool: "create_reminder",
        input: { title: `Keep or cancel ${who}? Last day: ${d.date}`, date: remindOn, document_id: doc.id },
        dedupeKey: `cancel:${doc.id}:${d.date}`,
      });
    }
    if (d.kind === "payment") {
      const remindOn = left > 3 ? addDuration(d.date, 3, -1) : now;
      add({
        documentId: doc.id,
        kind: "pay",
        title: `${d.title} by ${d.date}`,
        detail: `Due in ${left} day${left === 1 ? "" : "s"}. I can remind you on ${remindOn}.`,
        tool: "create_reminder",
        input: { title: d.title, date: remindOn, document_id: doc.id },
        dedupeKey: `pay:${doc.id}:${d.date}`,
      });
    }
    if (d.kind === "response") {
      add({
        documentId: doc.id,
        kind: "reminder",
        title: `${d.title}: ${d.date}`,
        detail: `You have ${left} days. I can remind you a week before.`,
        tool: "create_reminder",
        input: { title: d.title, date: left > 7 ? addDuration(d.date, 7, -1) : now, document_id: doc.id },
        dedupeKey: `respond:${doc.id}:${d.date}`,
      });
    }
  }

  // Price rises: this document made an existing subscription more expensive.
  for (const s of subscriptions(store, userId)) {
    if (!s.priceChange || s.priceChange.documentId !== doc.id) continue;
    const yearly = (s.priceChange.to - s.priceChange.from) * 12;
    const objectBy = store.deadlines(userId, { documentId: doc.id }).find((d) => d.kind === "response" && daysBetween(now, d.date) >= 0)?.date ?? null;
    add({
      documentId: doc.id,
      kind: "price_rise",
      title: `${s.issuer} is raising your price ${s.priceChange.pct}%`,
      // A rent increase or a decision with an objection window calls for an
      // objection, not for leaving; anything else can be cancelled.
      detail: `${money(s.priceChange.from)} → ${money(s.priceChange.to)} a month, ${money(yearly)} more a year.${objectBy ? ` You can object until ${objectBy}.` : s.cancelBy ? ` You can cancel until ${s.cancelBy}.` : ""} I can draft ${objectBy ? "an objection" : "a cancellation"} letter for you to review.`,
      tool: "draft_letter",
      input: {
        kind: objectBy ? "objection" : "cancellation",
        document_id: doc.id,
        reason: objectBy ? `the proposed increase from ${money(s.priceChange.from)} to ${money(s.priceChange.to)} per month is higher than I can accept` : `the price increase from ${money(s.priceChange.from)} to ${money(s.priceChange.to)} per month`,
      },
      dedupeKey: `price:${doc.id}`,
    });
  }

  if (doc.text.every((p) => !p.text.trim())) {
    add({
      documentId: doc.id,
      kind: "review",
      title: `I couldn't read "${doc.title}"`,
      detail: "It looks like a scan or photo without a text layer. With Claude enabled it can be read automatically; otherwise add the key dates by hand.",
      tool: "none",
      input: {},
      dedupeKey: `review:${doc.id}`,
    });
  }
  return added;
}
