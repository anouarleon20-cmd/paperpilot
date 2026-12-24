import assert from "node:assert/strict";
import { test } from "node:test";
import { toIcs } from "../server/ics.ts";

test("exports deadlines and reminders as all-day events with alarms", () => {
  const ics = toIcs(
    [
      { id: 1, documentId: 2, documentTitle: "Energiecontract", kind: "cancellation", title: "Last day to cancel Nordwind Energie; a long title, with commas, that needs folding in calendars", date: "2027-01-28", amount: null, source: { page: 1, quote: "Opzegtermijn van één maand" }, status: "open", daysLeft: 35 },
      { id: 2, documentId: 2, documentTitle: "x", kind: "payment", title: "Paid already", date: "2027-01-01", amount: 5, source: null, status: "done", daysLeft: 8 },
    ],
    [{ id: 9, title: "Call landlord", date: "2026-12-31", note: "", documentId: null, done: false, createdBy: "agent", createdAt: "" }],
    { host: "paperpilot.local", now: new Date("2026-12-24T10:00:00Z") },
  );
  assert.match(ics, /^BEGIN:VCALENDAR\r\nVERSION:2.0\r\n/);
  assert.match(ics, /UID:deadline-1@paperpilot.local\r\nDTSTAMP:20261224T100000Z\r\nDTSTART;VALUE=DATE:20270128\r\nDTEND;VALUE=DATE:20270129/);
  assert.match(ics, /SUMMARY:Last day to cancel Nordwind Energie\\; a long title\\, with commas\\, \r\n that needs folding/);
  assert.match(ics, /TRIGGER:-P7D/);
  assert.ok(!ics.includes("Paid already"), "done deadlines are left out");
  assert.match(ics, /UID:reminder-9@/);
  for (const line of ics.split("\r\n")) assert.ok(Buffer.byteLength(line) <= 75, `line too long: ${line}`);
  assert.ok(ics.includes("\r\n "), "long lines are folded");
});
