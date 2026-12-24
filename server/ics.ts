// iCalendar (RFC 5545) export of deadlines and reminders, so they show up
// in Google Calendar, Outlook or Apple Calendar.

import type { Deadline, Reminder } from "../shared/types.ts";

/** Escapes TEXT values and folds lines at 75 octets. */
function escape(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

function fold(line: string): string {
  const bytes = Buffer.from(line, "utf8");
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(bytes.length, start + (start === 0 ? 75 : 74));
    // Never split a UTF-8 sequence.
    while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
    parts.push(bytes.subarray(start, end).toString("utf8"));
    start = end;
  }
  return parts.join("\r\n ");
}

const day = (iso: string) => iso.replaceAll("-", "");
const nextDay = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return day(d.toISOString().slice(0, 10));
};

export function toIcs(deadlines: Deadline[], reminders: Reminder[], opts: { host: string; now?: Date }): string {
  const stamp = (opts.now ?? new Date()).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Paperpilot//Deadlines//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:Paperpilot"];
  const event = (uid: string, date: string, summary: string, description: string, alarmDays: number) => {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${uid}@${opts.host}`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${day(date)}`,
      `DTEND;VALUE=DATE:${nextDay(date)}`,
      `SUMMARY:${escape(summary)}`,
      `DESCRIPTION:${escape(description)}`,
      "TRANSP:TRANSPARENT",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escape(summary)}`,
      `TRIGGER:-P${alarmDays}D`,
      "END:VALARM",
      "END:VEVENT",
    );
  };
  for (const d of deadlines.filter((x) => x.status === "open")) {
    event(`deadline-${d.id}`, d.date, d.title, `${d.documentTitle}${d.source ? `\n"${d.source.quote}" (page ${d.source.page})` : ""}`, d.kind === "cancellation" ? 7 : 2);
  }
  for (const r of reminders.filter((x) => !x.done)) event(`reminder-${r.id}`, r.date, r.title, r.note, 0);
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
