// Low-level parsers for the things that matter in paperwork, in English and
// Dutch: dates, money, billing periods, notice periods and durations.

import type { Period } from "../../shared/types.ts";

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, januari: 1,
  feb: 2, february: 2, februari: 2,
  mar: 3, march: 3, mrt: 3, maart: 3,
  apr: 4, april: 4,
  may: 5, mei: 5,
  jun: 6, june: 6, juni: 6,
  jul: 7, july: 7, juli: 7,
  aug: 8, august: 8, augustus: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, okt: 10, oktober: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};
const MONTH_RE = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join("|");

export interface FoundDate {
  date: string;
  index: number;
  length: number;
}

const iso = (y: number, m: number, d: number): string | null => {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null; // 31 februari
  return dt.toISOString().slice(0, 10);
};

/**
 * Every date in a text. Numeric dates are read day-first (European), except
 * ISO YYYY-MM-DD; "March 5, 2027" and "5 maart 2027" are both understood.
 */
export function findDates(text: string): FoundDate[] {
  const out: FoundDate[] = [];
  const push = (date: string | null, index: number, length: number) => {
    if (date && !out.some((o) => index < o.index + o.length && o.index < index + length)) out.push({ date, index, length });
  };
  for (const m of text.matchAll(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g)) push(iso(+m[1]!, +m[2]!, +m[3]!), m.index!, m[0].length);
  for (const m of text.matchAll(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/g)) push(iso(+m[3]!, +m[2]!, +m[1]!), m.index!, m[0].length);
  const dayFirst = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th|e)?\\s+(${MONTH_RE})\\.?,?\\s+(\\d{4})\\b`, "gi");
  for (const m of text.matchAll(dayFirst)) push(iso(+m[3]!, MONTHS[m[2]!.toLowerCase()]!, +m[1]!), m.index!, m[0].length);
  const monthFirst = new RegExp(`\\b(${MONTH_RE})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, "gi");
  for (const m of text.matchAll(monthFirst)) push(iso(+m[3]!, MONTHS[m[1]!.toLowerCase()]!, +m[2]!), m.index!, m[0].length);
  return out.sort((a, b) => a.index - b.index);
}

export interface FoundAmount {
  value: number;
  currency: string;
  index: number;
  length: number;
}

/** "1.250,00" (Dutch), "1,250.00" (English), "54,95", "54.95", "1250". */
export function parseNumber(raw: string): number | null {
  let s = raw.replace(/\s/g, "").replace(/,-$/, "");
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) s = s.replace(/,/g, "");
  else if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(",", ".");
  else if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function findAmounts(text: string): FoundAmount[] {
  const out: FoundAmount[] = [];
  const num = String.raw`(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?(?:,-)?|\d+(?:[.,]\d{1,2})?)`;
  const re = new RegExp(String.raw`(€|EUR|eur|\$|USD|£|GBP)\s?${num}|${num}\s?(€|EUR|euro)\b`, "g");
  for (const m of text.matchAll(re)) {
    const symbol = m[1] ?? m[4] ?? "€";
    const value = parseNumber(m[2] ?? m[3]!);
    if (value === null || value === 0) continue;
    const currency = /\$|USD/.test(symbol) ? "USD" : /£|GBP/.test(symbol) ? "GBP" : "EUR";
    out.push({ value, currency, index: m.index!, length: m[0].length });
  }
  return out;
}

/** The billing period mentioned right after (or just before) an amount. */
export function periodNear(text: string, index: number, length: number): Period {
  const after = text.slice(index + length, index + length + 40).toLowerCase();
  const before = text.slice(Math.max(0, index - 40), index).toLowerCase();
  const near = `${before} | ${after}`;
  if (/^\s*(per|\/|p\/?)\s*(maand|month|mnd|mo\b|m\b)|\bmonthly\b|\bmaandelijks|\bmaandbedrag|\bper maand\b|\bmonthly (fee|premium|price|cost)/.test(after) || /(maandbedrag|maandelijks|monthly|per maand|maandpremie|maandtermijn|month)\s*:?\s*$/.test(before)) return "month";
  if (/^\s*(per|\/)\s*(kwartaal|quarter)|\bquarterly\b|\bper kwartaal\b/.test(after) || /(kwartaal|quarterly)\s*:?\s*$/.test(before)) return "quarter";
  if (/^\s*(per|\/|p\/?)\s*(jaar|year|yr|j\b)|\bannually\b|\bjaarlijks|\bper jaar\b/.test(after) || /(jaarbedrag|jaarpremie|jaarlijks|annual|yearly|per jaar|year)\s*:?\s*$/.test(before)) return "year";
  void near;
  return "once";
}

const WORD_NUMBERS: Record<string, number> = {
  one: 1, een: 1, één: 1, a: 1, an: 1,
  two: 2, twee: 2,
  three: 3, drie: 3,
  four: 4, vier: 4,
  six: 6, zes: 6,
  twelve: 12, twaalf: 12,
  thirty: 30, dertig: 30,
};

export type DurationUnit = "day" | "week" | "month" | "year";

export interface Duration {
  count: number;
  unit: DurationUnit;
  /** Approximate length, for sorting and display only. Use `shift` for dates. */
  days: number;
  label: string;
  index: number;
  length: number;
}

/** "1 maand", "30 days", "twee maanden", "six weeks" -> days. */
export function findDurations(text: string): Duration[] {
  const out: Duration[] = [];
  // A lookbehind instead of \b: \b does not see "één" as a word in JS regexes.
  const re = /(?<![\p{L}\d])(\d{1,3}|one|two|three|four|six|twelve|thirty|een|één|twee|drie|vier|zes|twaalf|dertig|a|an)\s+(kalender)?(dagen|dag|days?|weken|week|weeks?|maanden|maand|months?|jaar|years?)\b(['’]s)?/giu;
  for (const m of text.matchAll(re)) {
    const raw = m[1]!.toLowerCase();
    const n = /^\d+$/.test(raw) ? Number(raw) : WORD_NUMBERS[raw];
    if (!n) continue;
    const unit = m[3]!.toLowerCase();
    const u: DurationUnit = /^(dag|day)/.test(unit) ? "day" : /^(week|weken)/.test(unit) ? "week" : /^(maand|month)/.test(unit) ? "month" : "year";
    const per = { day: 1, week: 7, month: 30, year: 365 }[u];
    out.push({ count: n, unit: u, days: n * per, label: `${n} ${u}${n > 1 ? "s" : ""}`, index: m.index!, length: m[0].length });
  }
  return out;
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Calendar months, the way people mean them: one month after 31 January is 28 February. */
export function addMonths(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

/** Moves a date by a duration in its own unit: "30 days" and "1 month" are not the same. */
export function shift(date: string, d: { count: number; unit: DurationUnit }, sign: 1 | -1 = 1): string {
  if (d.unit === "day") return addDays(date, sign * d.count);
  if (d.unit === "week") return addDays(date, sign * 7 * d.count);
  return addMonths(date, sign * d.count * (d.unit === "year" ? 12 : 1));
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export function toMonthly(value: number, period: Period): number | null {
  if (period === "month") return value;
  if (period === "quarter") return value / 3;
  if (period === "year") return value / 12;
  return null;
}

/** NL IBAN or any IBAN-shaped string, masked to the last four digits. */
export function findIban(text: string): string | null {
  const m = /\b([A-Z]{2}\d{2})\s?([A-Z]{4})\s?((?:\d\s?){10})\b/.exec(text) ?? /\b([A-Z]{2}\d{2})((?:\s?[A-Z0-9]{4}){3,7})\b/.exec(text);
  if (!m) return null;
  const compact = m[0].replace(/\s/g, "");
  return `${compact.slice(0, 4)} •••• •••• ${compact.slice(-4)}`;
}

export function detectLanguage(text: string): "en" | "nl" | "unknown" {
  const words = text.toLowerCase().match(/[a-zà-ü]+/g) ?? [];
  let nl = 0;
  let en = 0;
  const NL = new Set(["de", "het", "een", "van", "en", "voor", "uw", "je", "is", "met", "op", "niet", "wij", "bij", "aan", "deze", "wordt", "tot", "maand", "betalen", "maanden", "daarna", "looptijd", "opzegtermijn", "verlengd", "bedrag", "factuur", "geachte", "ons", "per maand"]);
  const EN = new Set(["the", "and", "of", "to", "your", "you", "is", "for", "with", "on", "not", "we", "this", "will", "be", "by", "month", "pay", "please", "our", "months", "invoice", "dear", "notice", "date", "after", "per month"]);
  for (const w of words) {
    if (NL.has(w)) nl++;
    if (EN.has(w)) en++;
  }
  if (nl + en < 3) return "unknown";
  return nl > en ? "nl" : "en";
}
