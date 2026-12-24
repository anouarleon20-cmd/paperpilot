// Rule-based understanding of a document: what it is, who sent it, which
// dates and amounts matter and why. Works offline in Dutch and English; the
// Claude extractor (ai.ts) produces the same shape when a key is set.
// Every value keeps the page and the sentence it came from.

import type { Amount, DateKind, DeadlineKind, DocType, ExtractedDate, ExtractedFields, NoticePeriod, Source } from "../../shared/types.ts";
import { addDays, detectLanguage, findAmounts, findDates, findDurations, findIban, periodNear, shift, toMonthly } from "./parsers.ts";

export interface Page {
  page: number;
  text: string;
}

// ── classification ──────────────────────────────────────────────────────

const TYPE_SIGNALS: Record<Exclude<DocType, "other">, [RegExp, number][]> = {
  invoice: [[/\b(factuur|invoice|factuurnummer|invoice number)\b/i, 3], [/\b(te betalen|amount due|total due|betaaltermijn|vervaldatum|due date)\b/i, 2], [/\b(btw|vat)\b/i, 1]],
  contract: [[/\b(overeenkomst|contract|agreement|abonnement|subscription)\b/i, 3], [/\b(looptijd|opzegtermijn|notice period|minimum term|contract term|ingangsdatum|start date)\b/i, 2], [/\b(partijen|parties|algemene voorwaarden|terms and conditions)\b/i, 1]],
  receipt: [[/\b(kassabon|receipt|bestelbevestiging|order confirmation)\b/i, 3], [/\b(betaald|paid|bedankt voor je (aankoop|bestelling)|thank you for your (order|purchase))\b/i, 2]],
  payslip: [[/\b(loonstrook|salarisstrook|payslip|pay slip|salary statement)\b/i, 4], [/\b(bruto|netto|loonheffing|gross pay|net pay|income tax)\b/i, 2]],
  insurance: [[/\b(verzekering|polis|polisblad|insurance|policy)\b/i, 3], [/\b(premie|eigen risico|premium|deductible|dekking|coverage)\b/i, 2]],
  tax: [[/\b(belastingdienst|aanslag|inkomstenbelasting|toeslag|tax assessment|hmrc|tax return)\b/i, 4], [/\b(aangifte|bezwaar|belasting|tax)\b/i, 1]],
  letter: [[/\b(geachte|dear|met vriendelijke groet|kind regards|yours sincerely)\b/i, 1]],
};

export function classify(text: string): DocType {
  let best: DocType = "other";
  let bestScore = 1;
  for (const [type, signals] of Object.entries(TYPE_SIGNALS) as [DocType, [RegExp, number][]][]) {
    const score = signals.reduce((s, [re, w]) => s + (re.test(text) ? w : 0), 0);
    if (score > bestScore) {
      best = type;
      bestScore = score;
    }
  }
  return best;
}

export const CATEGORY_BY_TYPE: Record<DocType, string> = {
  contract: "Subscriptions",
  invoice: "Bills",
  receipt: "Shopping",
  payslip: "Income",
  insurance: "Insurance",
  tax: "Tax",
  letter: "Other",
  other: "Other",
};

/** Spending category from the issuer's line of business. */
export function categorize(text: string, type: DocType): string {
  const t = text.toLowerCase();
  if (/\b(energie|energy|stroom|electricity|gas|kwh|warmte)\b/.test(t)) return "Energy";
  if (/\b(huur|rent|tenancy|verhuurder|landlord|huurovereenkomst)\b/.test(t)) return "Housing";
  if (/\b(internet|mobiel|mobile|sim|telefoon|phone|glasvezel|fibre|broadband|tv-pakket)\b/.test(t)) return "Telecom";
  if (/\b(stream\w*|netflix|spotify|films?|series|music|muziek)\b/.test(t)) return "Streaming";
  if (/\b(sportschool|gym|fitness)\b/.test(t)) return "Fitness";
  if (/\b(zorgverzekering|health insurance|zorg|eigen risico)\b/.test(t)) return "Health";
  if (type === "insurance") return "Insurance";
  return CATEGORY_BY_TYPE[type];
}

// ── issuer ──────────────────────────────────────────────────────────────

const KNOWN_ISSUERS = [
  "Belastingdienst", "DUO", "Toeslagen", "Gemeente", "Ziggo", "KPN", "Odido", "Vodafone", "Vattenfall", "Eneco", "Essent", "Greenchoice", "Budget Energie",
  "Netflix", "Spotify", "Disney+", "Videoland", "Basic-Fit", "Zilveren Kruis", "CZ", "VGZ", "Menzis", "ING", "ABN AMRO", "Rabobank", "bunq", "NS", "Coolblue",
  "bol.com", "Amazon", "Waternet", "Vitens",
];

export function findIssuer(pages: Page[], title: string | null): string | null {
  const text = pages.map((p) => p.text).join("\n");
  const from = /^From:\s*"?([^"<\n]+?)"?\s*(<|$)/m.exec(text);
  if (from?.[1]?.trim()) return cleanIssuer(from[1]);
  const company = /\b([A-Z][\w&'.-]*(?:\s+[A-Z][\w&'.-]*){0,3})\s+(B\.V\.|N\.V\.|BV|NV|Ltd\.?|GmbH|Inc\.?|LLC)(?=[\s,.]|$)/m.exec(text);
  if (company) return cleanIssuer(company[1]!);
  for (const name of KNOWN_ISSUERS) if (new RegExp(`(^|[^\\w])${name.replace(/[.+]/g, "\\$&")}([^\\w]|$)`).test(text)) return name;
  const first = pages[0]?.text.split("\n").map((l) => l.trim()).find((l) => l.length >= 3 && l.length <= 40 && !/\d{3,}|:/.test(l));
  return first ? cleanIssuer(first) : title;
}

const cleanIssuer = (s: string) => s.replace(/\s+(klantenservice|customer service|support|billing|team)$/i, "").trim();

// ── fields ──────────────────────────────────────────────────────────────

const DATE_CONTEXT: [DateKind, RegExp][] = [
  ["renewal", /(verlengd op|verlengingsdatum|renewal date|renews on|wordt verlengd)\s*:?\s*$/i],
  ["deadline", /(reageer|reageren|bezwaar|opzeggen kan|cancel by|respond by|reply by|deadline|uiterlijk|vóór|voor)\s*(\w+\s*){0,3}:?\s*$/i],
  ["due", /(vervaldatum|betaaldatum|te betalen (vóór|voor|op)|betaal (vóór|voor)|due date|due by|due on|pay by|payment due|afgeschreven (op|rond)|incasso op)\s*:?\s*$/i],
  ["end", /(einddatum|eindigt op|loopt tot|looptijd tot|tot en met|t\/m|geldig tot|end date|ends on|expires?( on)?|expiry date|valid until|until)\s*:?\s*$/i],
  ["start", /(ingangsdatum|startdatum|begint op|ingaande|start date|starts on|effective( date| from)?|commencing|vanaf)\s*:?\s*$/i],
  ["issued", /(factuurdatum|briefdatum|dagtekening|datum|invoice date|date of issue|issued on|date)\s*:?\s*$/i],
  ["period", /(periode|period|over de maand)\s*:?\s*$/i],
];

const sentenceAround = (text: string, index: number, length: number): string => {
  const start = Math.max(text.lastIndexOf("\n", index) + 1, text.lastIndexOf(". ", index) + 2, 0);
  // Run to the end of the sentence, across PDF line wraps, but stop at a
  // line that ends without punctuation (the next field of a form).
  const rest = text.slice(index + length, index + length + 220);
  const stop = /[.!?](?=\s|$)|\n(?=[A-Z\p{Lu}][^\n]*:)|\n\n/u.exec(rest);
  const lineEnd = rest.search(/\n/);
  const end = index + length + (stop ? stop.index + (stop[0] === "." || stop[0] === "!" || stop[0] === "?" ? 1 : 0) : lineEnd < 0 ? rest.length : lineEnd);
  return text.slice(start, end).replace(/\s*\n\s*/g, " ").trim().slice(0, 220);
};

function dateKind(text: string, index: number): DateKind | null {
  const lineStart = text.lastIndexOf("\n", index) + 1;
  const before = text.slice(Math.max(lineStart, index - 70), index);
  // The "deadline" pattern's bare "voor" is only a deadline when paying is not involved.
  for (const [kind, re] of DATE_CONTEXT) {
    if (!re.test(before)) continue;
    if (kind === "deadline" && /betal|pay|afgeschreven/i.test(before)) return "due";
    return kind;
  }
  return null;
}

const AMOUNT_LABELS: [RegExp, string][] = [
  [/(subtotal|subtotaal|sub-total)/i, "Subtotal"],
  [/(netto|net pay|uit te betalen)/i, "Net pay"],
  [/(bruto|gross)/i, "Gross pay"],
  [/(huur|rent)/i, "Rent"],
  [/(premie|premium)/i, "Premium"],
  [/(maandbedrag|per maand|monthly|maandtermijn|voorschot)/i, "Monthly amount"],
  [/(totaal|total|te betalen|amount due|balance due|openstaand)/i, "Total"],
  [/(eigen risico|deductible)/i, "Deductible"],
  [/(vergoeding|boete|administratiekosten|fee|penalty|charge of)/i, "Fee"],
  [/(btw|vat|tax)/i, "VAT"],
];

export function extractFields(pages: Page[]): ExtractedFields {
  const amounts: Amount[] = [];
  const dates: ExtractedDate[] = [];
  let notice: NoticePeriod | null = null;
  let autoRenews: boolean | null = null;
  let reference: string | null = null;

  for (const { page, text } of pages) {
    for (const a of findAmounts(text)) {
      // Label from the same line only: the next line's "Total" must not relabel this amount.
      const lineEnd = text.indexOf("\n", a.index + a.length);
      const context = text.slice(Math.max(text.lastIndexOf("\n", a.index) + 1, a.index - 60), Math.min(lineEnd < 0 ? text.length : lineEnd, a.index + a.length + 30));
      const label = AMOUNT_LABELS.find(([re]) => re.test(context))?.[1] ?? "Amount";
      amounts.push({ value: a.value, currency: a.currency, period: periodNear(text, a.index, a.length), label, page, quote: sentenceAround(text, a.index, a.length) });
    }
    for (const d of findDates(text)) {
      dates.push({ kind: dateKind(text, d.index) ?? "issued", date: d.date, page, quote: sentenceAround(text, d.index, d.length) });
    }
    if (!notice) {
      for (const dur of findDurations(text)) {
        const ctx = text.slice(Math.max(0, dur.index - 90), dur.index + dur.length + 20);
        if (/(opzegtermijn|opzeggen|notice|cancel)/i.test(ctx) && !/(looptijd|minimum term|contract term|duur)/i.test(text.slice(Math.max(0, dur.index - 40), dur.index))) {
          notice = { days: dur.days, label: dur.label, count: dur.count, unit: dur.unit, page, quote: sentenceAround(text, dur.index, dur.length) };
          break;
        }
      }
    }
    if (autoRenews === null) {
      if (/(stilzwijgend|automatisch verlengd|wordt (daarna )?(automatisch )?verlengd|automatically renew|auto-?renew|renews automatically|rolling (monthly|contract))/i.test(text)) autoRenews = true;
      else if (/(eindigt automatisch|wordt niet verlengd|does not renew|will not renew|ends automatically)/i.test(text)) autoRenews = false;
    }
    reference ??= /(factuurnummer|klantnummer|polisnummer|lidnummer|lidmaatschapsnummer|abonnementsnummer|ordernummer|kenmerk|contractnummer|member(?:ship)? (?:number|no.?)|customer (?:number|no.?)|invoice (?:number|no\.?)|reference|policy number|account number)\s*:?\s*([A-Z0-9][A-Z0-9-/]{3,24})/i.exec(text)?.[2] ?? null;
  }

  // Contract term without an explicit end date: end = start + term.
  const start = dates.find((d) => d.kind === "start");
  if (start && !dates.some((d) => d.kind === "end")) {
    for (const { page, text } of pages) {
      const term = findDurations(text).find((d) => /(looptijd|minimum term|contract term|duur van|term of|voor de duur)/i.test(text.slice(Math.max(0, d.index - 50), d.index)));
      if (term) {
        dates.push({ kind: "end", date: addDays(shift(start.date, term), -1), page, quote: sentenceAround(text, term.index, term.length) });
        break;
      }
    }
  }

  // Relative deadlines: "binnen zes weken na de datum van deze brief", "within 30 days of this letter".
  const issued = dates.find((d) => d.kind === "issued");
  if (issued) {
    for (const { page, text } of pages) {
      for (const dur of findDurations(text)) {
        const ctx = text.slice(Math.max(0, dur.index - 60), dur.index + dur.length + 60);
        if (/(binnen|within)\s*$/i.test(text.slice(Math.max(0, dur.index - 10), dur.index)) && /(dagtekening|datum van deze brief|date of this (letter|notice)|of receiving|na ontvangst|bezwaar|respond|reageren|object)/i.test(ctx)) {
          dates.push({ kind: "deadline", date: shift(issued.date, dur), page, quote: sentenceAround(text, dur.index, dur.length) });
        }
      }
    }
  }

  return { amounts, dates, notice, autoRenews, reference, iban: findIban(pages.map((p) => p.text).join("\n")), engine: "rules" };
}

/** The one amount that best describes the document (the bill total, the monthly fee...). */
export function primaryAmount(fields: ExtractedFields, type: DocType): Amount | null {
  const a = fields.amounts.filter((x) => x.label !== "VAT" && x.label !== "Deductible" && x.label !== "Fee");
  if (a.length === 0) return null;
  const by = (label: string) => a.find((x) => x.label === label);
  if (type === "payslip") return by("Net pay") ?? a[0]!;
  const recurring = a.find((x) => x.period !== "once");
  if ((type === "contract" || type === "insurance") && recurring) return recurring;
  return by("Total") ?? recurring ?? a.reduce((m, x) => (x.value > m.value ? x : m));
}

export function monthlyCost(fields: ExtractedFields, type: DocType): number | null {
  if (type === "payslip" || type === "tax") return null;
  const recurring = fields.amounts.find((x) => x.period !== "once" && x.label !== "VAT" && x.label !== "Deductible");
  if (!recurring) return null;
  const m = toMonthly(recurring.value, recurring.period);
  return m === null ? null : Math.round(m * 100) / 100;
}

export function issuedOn(fields: ExtractedFields): string | null {
  // A document is dated by its letter date, never by a future end or due date.
  const today = new Date().toISOString().slice(0, 10);
  return fields.dates.find((d) => d.kind === "issued" && d.date <= today)?.date ?? fields.dates.find((d) => d.date <= today)?.date ?? null;
}

// ── deadlines ───────────────────────────────────────────────────────────

export interface DeadlineDraft {
  kind: DeadlineKind;
  title: string;
  date: string;
  amount: number | null;
  source: Source | null;
}

const fmtMoney = (v: number, c = "EUR") => new Intl.NumberFormat("en-IE", { style: "currency", currency: c }).format(v);

export function deriveDeadlines(type: DocType, fields: ExtractedFields, issuer: string | null): DeadlineDraft[] {
  const who = issuer ?? "this document";
  const out: DeadlineDraft[] = [];
  const src = (d: ExtractedDate | NoticePeriod): Source => ({ page: d.page, quote: d.quote });
  const total = primaryAmount(fields, type);

  for (const d of fields.dates.filter((x) => x.kind === "due")) {
    out.push({ kind: "payment", title: `Pay ${who}${total ? ` ${fmtMoney(total.value, total.currency)}` : ""}`, date: d.date, amount: total?.value ?? null, source: src(d) });
  }
  const end = fields.dates.filter((x) => x.kind === "end").sort((a, b) => b.date.localeCompare(a.date))[0];
  if (end && (type === "contract" || type === "insurance")) {
    if (fields.notice) {
      out.push({ kind: "cancellation", title: `Last day to cancel ${who} (${fields.notice.label} notice)`, date: shift(end.date, { count: fields.notice.count ?? fields.notice.days, unit: fields.notice.unit ?? "day" }, -1), amount: null, source: src(fields.notice) });
    }
    out.push(
      fields.autoRenews
        ? { kind: "renewal", title: `${who} renews automatically`, date: end.date, amount: null, source: src(end) }
        : { kind: "expiry", title: `${who} ${type === "insurance" ? "policy" : "contract"} ends`, date: end.date, amount: null, source: src(end) },
    );
  }
  for (const d of fields.dates.filter((x) => x.kind === "renewal")) {
    if (!out.some((o) => o.kind === "renewal" && o.date === d.date)) out.push({ kind: "renewal", title: `${who} renews`, date: d.date, amount: null, source: src(d) });
  }
  for (const d of fields.dates.filter((x) => x.kind === "deadline")) {
    out.push({ kind: "response", title: /bezwaar|object/i.test(d.quote) ? `Deadline to object to ${who}` : `Respond to ${who}`, date: d.date, amount: null, source: src(d) });
  }
  // One deadline per kind and date.
  return out.filter((d, i) => out.findIndex((o) => o.kind === d.kind && o.date === d.date) === i);
}

export function summarize(type: DocType, fields: ExtractedFields, issuer: string | null, pages: Page[]): string {
  const parts: string[] = [];
  const amount = primaryAmount(fields, type);
  const label = { contract: "Contract", invoice: "Invoice", receipt: "Receipt", payslip: "Payslip", insurance: "Insurance policy", tax: "Tax letter", letter: "Letter", other: "Document" }[type];
  parts.push(`${label}${issuer ? ` from ${issuer}` : ""}`);
  if (amount) parts.push(`${fmtMoney(amount.value, amount.currency)}${amount.period === "once" ? "" : ` per ${amount.period}`}`);
  const due = fields.dates.find((d) => d.kind === "due");
  if (due) parts.push(`due ${due.date}`);
  const end = fields.dates.find((d) => d.kind === "end");
  if (end) parts.push(`${fields.autoRenews ? "renews" : "ends"} ${end.date}`);
  if (fields.notice) parts.push(`${fields.notice.label} notice`);
  const deadline = fields.dates.find((d) => d.kind === "deadline");
  if (deadline) parts.push(`respond by ${deadline.date}`);
  const lang = detectLanguage(pages.map((p) => p.text).join(" "));
  return parts.join(" · ") + (lang === "nl" ? " (Dutch)" : "");
}
