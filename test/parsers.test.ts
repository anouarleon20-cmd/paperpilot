import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addDays,
  addMonths,
  daysBetween,
  detectLanguage,
  findAmounts,
  findDates,
  findDurations,
  findIban,
  parseNumber,
  periodNear,
  shift,
  toMonthly,
} from "../server/extract/parsers.ts";

test("finds dates in Dutch, English and numeric forms", () => {
  const dates = findDates("Ingangsdatum 1 maart 2026, einddatum 28-02-2027. Due by January 15th, 2027 or 2027-01-20. Not a date: 31-02-2027.");
  assert.deepEqual(
    dates.map((d) => d.date),
    ["2026-03-01", "2027-02-28", "2027-01-15", "2027-01-20"],
  );
  assert.deepEqual(findDates("5 okt. 2026 en March 3, 2027").map((d) => d.date), ["2026-10-05", "2027-03-03"]);
});

test("parses European and English money formats", () => {
  assert.equal(parseNumber("1.250,00"), 1250);
  assert.equal(parseNumber("1,250.00"), 1250);
  assert.equal(parseNumber("54,95"), 54.95);
  assert.equal(parseNumber("12,-"), 12);
  const amounts = findAmounts("Maandbedrag € 124,50 en jaarpremie EUR 1.380,00; refund $19.99 or 45 euro");
  assert.deepEqual(
    amounts.map((a) => [a.value, a.currency]),
    [
      [124.5, "EUR"],
      [1380, "EUR"],
      [19.99, "USD"],
      [45, "EUR"],
    ],
  );
});

test("detects the billing period around an amount", () => {
  const t = (s: string) => {
    const [a] = findAmounts(s);
    return periodNear(s, a!.index, a!.length);
  };
  assert.equal(t("Je betaalt € 54,95 per maand"), "month");
  assert.equal(t("Maandbedrag: € 124,50"), "month");
  assert.equal(t("Premium €19.99/month"), "month");
  assert.equal(t("Jaarpremie € 410,00"), "year");
  assert.equal(t("€ 90 per kwartaal"), "quarter");
  assert.equal(t("Totaal te betalen € 312,40"), "once");
  assert.equal(toMonthly(120, "year"), 10);
  assert.equal(toMonthly(5, "once"), null);
});

test("durations, calendar-aware date arithmetic and IBAN masking", () => {
  assert.deepEqual(findDurations("opzegtermijn van één maand; respond within 30 days; binnen zes weken").map((d) => d.days), [30, 30, 42]);
  assert.equal(findDurations("one month's notice")[0]!.label, "1 month");
  assert.equal(addMonths("2027-01-31", 1), "2027-02-28");
  assert.equal(addMonths("2027-03-31", -1), "2027-02-28");
  assert.equal(addMonths("2026-06-30", 12), "2027-06-30");
  assert.equal(addDays("2026-12-20", 42), "2027-01-31");
  assert.equal(shift("2027-02-03", { count: 30, unit: "day" }, -1), "2027-01-04", "30 days is not a month");
  assert.equal(shift("2027-02-03", { count: 1, unit: "month" }, -1), "2027-01-03");
  assert.equal(daysBetween("2026-12-24", "2027-01-01"), 8);
  assert.equal(findIban("IBAN: NL91 ABNA 0417 1643 00 t.n.v."), "NL91 •••• •••• 4300");
  assert.equal(detectLanguage("Wij hebben uw betaling van de maand ontvangen en het is voor deze factuur"), "nl");
  assert.equal(detectLanguage("Thank you for your payment, we will send the next invoice this month"), "en");
});
