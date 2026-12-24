// Month view of every deadline and reminder, an agenda list, quick-add
// reminders, and an .ics export for any calendar app.

import type { Deadline, Reminder } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { append, clear, formatDate, h } from "../dom.ts";
import type { Page } from "../main.ts";
import { daysLabel, icon, toast, urgency } from "../ui.ts";

type Item = { date: string; title: string; kind: string; href: string | null; done: boolean; id: number; source: "deadline" | "reminder" };

const KIND_CLASS: Record<string, string> = { payment: "pay", cancellation: "cancel", renewal: "renew", expiry: "renew", response: "respond", reminder: "remind" };
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export const calendarPage: Page = async ({ root }) => {
  let deadlines: Deadline[] = [];
  let reminders: Reminder[] = [];
  const now = new Date();
  let month = new Date(now.getFullYear(), now.getMonth(), 1);

  const grid = h("div", { class: "card cal" });
  const agenda = h("div", { class: "card pad agenda" });
  const title = h("input", { type: "text", placeholder: "Call the landlord about the boiler", "aria-label": "Reminder title", maxlength: 140 });
  const date = h("input", { type: "date", value: iso(new Date(Date.now() + 86_400_000)), "aria-label": "Reminder date" });
  const add = h(
    "form",
    {
      class: "quick-add",
      onsubmit: async (e: Event) => {
        e.preventDefault();
        if (!title.value.trim()) return title.focus();
        try {
          await api.addReminder({ title: title.value.trim(), date: date.value, documentId: null });
          title.value = "";
          toast("Reminder added");
          await load();
        } catch (err) {
          toast((err as Error).message, "bad");
        }
      },
    },
    icon("bell"),
    title,
    date,
    h("button", { class: "btn primary", type: "submit" }, "Add"),
  );

  root.append(
    h(
      "div",
      { class: "page-head" },
      h("div", {}, h("h1", {}, "Calendar"), h("p", {}, "Every payment, cancel window and objection deadline from your documents, plus your reminders.")),
      h("a", { class: "btn", href: "/api/calendar.ics", download: "paperpilot.ics", title: "Import into Google Calendar, Outlook or Apple Calendar" }, icon("download"), "Export .ics"),
    ),
    add,
    h("div", { class: "cal-layout" }, grid, agenda),
  );

  async function load(): Promise<void> {
    [deadlines, reminders] = await Promise.all([api.deadlines("all"), api.reminders()]);
    renderGrid();
    renderAgenda();
  }

  function items(): Item[] {
    return [
      ...deadlines.filter((d) => d.status !== "dismissed").map((d) => ({ date: d.date, title: d.title, kind: d.kind, href: `/documents/${d.documentId}`, done: d.status === "done", id: d.id, source: "deadline" as const })),
      ...reminders.map((r) => ({ date: r.date, title: r.title, kind: "reminder", href: r.documentId ? `/documents/${r.documentId}` : null, done: r.done, id: r.id, source: "reminder" as const })),
    ].sort((a, b) => a.date.localeCompare(b.date));
  }

  function renderGrid(): void {
    clear(grid);
    const byDay = new Map<string, Item[]>();
    for (const it of items()) byDay.set(it.date, [...(byDay.get(it.date) ?? []), it]);
    const first = new Date(month);
    const start = new Date(first);
    start.setDate(1 - ((first.getDay() + 6) % 7)); // Monday-first weeks
    const todayIso = iso(now);
    const head = h(
      "div",
      { class: "cal-head" },
      h("button", { class: "icon-btn", type: "button", "aria-label": "Previous month", onclick: () => ((month = new Date(month.getFullYear(), month.getMonth() - 1, 1)), renderGrid()) }, "‹"),
      h("h2", {}, month.toLocaleDateString(undefined, { month: "long", year: "numeric" })),
      h("button", { class: "icon-btn", type: "button", "aria-label": "Next month", onclick: () => ((month = new Date(month.getFullYear(), month.getMonth() + 1, 1)), renderGrid()) }, "›"),
      h("button", { class: "btn sm ghost", type: "button", onclick: () => ((month = new Date(now.getFullYear(), now.getMonth(), 1)), renderGrid()) }, "Today"),
    );
    const days = h("div", { class: "cal-grid", role: "grid" });
    for (const d of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) days.append(h("div", { class: "dow" }, d));
    for (let i = 0; i < 42; i++) {
      const day = new Date(start);
      day.setDate(start.getDate() + i);
      const key = iso(day);
      const dayItems = byDay.get(key) ?? [];
      days.append(
        h(
          "div",
          { class: `day${day.getMonth() !== month.getMonth() ? " other" : ""}${key === todayIso ? " today" : ""}`, role: "gridcell", "aria-label": `${formatDate(key)}: ${dayItems.length} items` },
          h("span", { class: "num" }, String(day.getDate())),
          dayItems.slice(0, 3).map((it) =>
            it.href
              ? h("a", { class: `ev ${KIND_CLASS[it.kind] ?? ""}${it.done ? " done" : ""}`, href: it.href, "data-link": true, title: it.title }, it.title)
              : h("span", { class: `ev ${KIND_CLASS[it.kind] ?? ""}${it.done ? " done" : ""}`, title: it.title }, it.title),
          ),
          dayItems.length > 3 ? h("span", { class: "more" }, `+${dayItems.length - 3} more`) : null,
        ),
      );
    }
    append(grid, [head, days, h("div", { class: "legend-row" }, ["pay:Payment", "cancel:Last day to cancel", "renew:Renewal / end", "respond:Respond by", "remind:Reminder"].map((x) => h("span", {}, h("i", { class: `ev ${x.split(":")[0]}` }), x.split(":")[1])))]);
  }

  function renderAgenda(): void {
    clear(agenda);
    const upcoming = items().filter((it) => !it.done && it.date >= iso(new Date(Date.now() - 31 * 86_400_000)));
    append(agenda, [
      h("h2", { style: "margin-bottom: 10px" }, "Agenda"),
      upcoming.length === 0
        ? h("p", { class: "muted small" }, "Nothing open. Nice.")
        : h(
            "ul",
            { class: "agenda-list" },
            upcoming.slice(0, 14).map((it) => {
              const days = Math.round((Date.parse(`${it.date}T12:00:00`) - Date.parse(`${iso(now)}T12:00:00`)) / 86_400_000);
              return h(
                "li",
                { class: urgency(days) },
                h("i", { class: `ev ${KIND_CLASS[it.kind] ?? ""}` }),
                h("div", { class: "grow" }, it.href ? h("a", { href: it.href, "data-link": true }, it.title) : h("span", {}, it.title), h("span", { class: "tiny faint" }, `${formatDate(it.date)} · ${daysLabel(days)}`)),
                h(
                  "button",
                  {
                    class: "icon-btn",
                    type: "button",
                    title: "Mark done",
                    "aria-label": `Mark "${it.title}" done`,
                    onclick: async () => {
                      if (it.source === "deadline") await api.setDeadline(it.id, "done");
                      else await api.updateReminder(it.id, { done: true });
                      await load();
                    },
                  },
                  icon("check"),
                ),
              );
            }),
          ),
    ]);
  }

  await load();
};
