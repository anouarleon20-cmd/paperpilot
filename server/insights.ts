// What the paperwork adds up to: recurring costs, subscriptions, price
// rises and the overview shown on the dashboard.

import type { DocumentDetail, Overview, Subscription, User } from "../shared/types.ts";
import { categorize, monthlyCost } from "./extract/fields.ts";
import type { Store } from "./store.ts";
import { today } from "./store.ts";

const normIssuer = (s: string) => s.toLowerCase().replace(/\b(b\.?v\.?|n\.?v\.?|ltd|inc|klantenservice|billing)\b/g, "").replace(/[^a-z0-9]+/g, "");

/**
 * Groups recurring charges by issuer. When a newer document from the same
 * issuer charges more per month (a new contract, a price letter), that is a
 * price rise worth acting on.
 */
export function subscriptions(store: Store, userId: number): Subscription[] {
  const docs = store
    .listDocuments(userId)
    .filter((d) => d.status === "ready" && d.issuer && d.monthlyCost !== null)
    .map((d) => store.getDocument(userId, d.id)!)
    .sort((a, b) => (a.issuedOn ?? a.createdAt).localeCompare(b.issuedOn ?? b.createdAt));

  const groups = new Map<string, DocumentDetail[]>();
  for (const d of docs) {
    const key = normIssuer(d.issuer!);
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  const deadlines = store.deadlines(userId);
  const subs: Subscription[] = [];
  for (const group of groups.values()) {
    const latest = group.at(-1)!;
    const current = monthlyCost(latest.fields, latest.docType) ?? latest.monthlyCost!;
    let priceChange: Subscription["priceChange"] = null;
    for (const older of group.slice(0, -1).reverse()) {
      const before = older.monthlyCost!;
      if (current > before + 0.005) {
        priceChange = { from: before, to: current, pct: Math.round(((current - before) / before) * 1000) / 10, documentId: latest.id };
        break;
      }
    }
    const ids = group.map((d) => d.id);
    const mine = deadlines.filter((d) => ids.includes(d.documentId));
    const text = group.map((d) => d.text.map((p) => p.text).join(" ")).join(" ");
    subs.push({
      issuer: latest.issuer!,
      monthlyCost: Math.round(current * 100) / 100,
      currency: latest.fields.amounts[0]?.currency ?? "EUR",
      documentIds: ids,
      category: categorize(text, latest.docType),
      priceChange,
      renewsOn: mine.find((d) => d.kind === "renewal" || d.kind === "expiry")?.date ?? null,
      cancelBy: mine.find((d) => d.kind === "cancellation")?.date ?? null,
    });
  }
  return subs.sort((a, b) => b.monthlyCost - a.monthlyCost);
}

export function overview(store: Store, user: User): Overview {
  const docs = store.listDocuments(user.id);
  const subs = subscriptions(store, user.id);
  const monthly = subs.reduce((s, x) => s + x.monthlyCost, 0);
  const byCategory = new Map<string, number>();
  for (const s of subs) byCategory.set(s.category, (byCategory.get(s.category) ?? 0) + s.monthlyCost);
  const horizon = new Date(Date.now() + 120 * 86_400_000).toISOString().slice(0, 10);
  // Overdue items stay visible until handled, so look back a month too.
  const from = new Date(Date.now() - 31 * 86_400_000).toISOString().slice(0, 10);
  return {
    user,
    documents: docs.length,
    processing: docs.filter((d) => d.status === "processing").length,
    monthlyFixedCosts: Math.round(monthly * 100) / 100,
    yearlyFixedCosts: Math.round(monthly * 12 * 100) / 100,
    deadlines: store.deadlines(user.id, { from, to: horizon }),
    subscriptions: subs,
    suggestions: store.suggestions(user.id),
    costByCategory: [...byCategory].map(([category, m]) => ({ category, monthly: Math.round(m * 100) / 100 })).sort((a, b) => b.monthly - a.monthly),
    recentRuns: store.runs(user.id, 6),
  };
}

export { today };
