// Home: what needs you, what's coming, where the money goes, and a box to
// hand the agent a job.

import type { Deadline, Overview, Subscription, Suggestion } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { append, clear, formatDate, h, svg } from "../dom.ts";
import type { Page } from "../main.ts";
import { daysLabel, greeting, icon, money, toast, urgency } from "../ui.ts";

const EXAMPLES = ["What's due this month?", "Did any subscription get more expensive?", "Cancel my gym membership", "How much do I spend on fixed costs?"];

const SUGGESTION_STYLE: Record<Suggestion["kind"], { icon: string; cls: string; action: string }> = {
  cancel: { icon: "clock", cls: "warn", action: "Set reminder" },
  pay: { icon: "euro", cls: "primary", action: "Remind me" },
  reminder: { icon: "bell", cls: "primary", action: "Remind me" },
  price_rise: { icon: "trend", cls: "accent", action: "Draft letter" },
  review: { icon: "alert", cls: "bad", action: "Got it" },
};

const CATEGORY_COLORS = ["#3b3fd8", "#ff7a59", "#18865b", "#b86e00", "#7a3fd8", "#0e8fb3", "#c93c3c", "#5f6680"];

export const homePage: Page = async ({ root, me, navigate, refreshNav }) => {
  const head = h(
    "div",
    { class: "page-head" },
    h("div", {}, h("h1", {}, greeting(me.user.name || me.user.email)), h("p", { id: "home-sub" }, "Checking your paperwork…")),
    // The phone tab bar has no room for Settings.
    h("a", { class: "icon-btn mobile-only", href: "/settings", "data-link": true, "aria-label": "Settings", title: "Settings" }, icon("settings")),
  );
  const body = h("div", {}, h("div", { class: "skeleton", style: "height: 140px" }));
  root.append(head, agentBox(navigate), body);

  async function load(): Promise<void> {
    const ov = await api.overview();
    clear(body);
    const week = ov.deadlines.filter((d) => d.daysLeft <= 7).length;
    document.getElementById("home-sub")!.textContent =
      ov.documents === 0
        ? "Upload your first document to get started."
        : `${ov.suggestions.length ? `${ov.suggestions.length} suggestion${ov.suggestions.length === 1 ? "" : "s"} waiting for you` : "All caught up"}${week ? ` · ${week} deadline${week === 1 ? "" : "s"} this week` : ""}.`;

    if (ov.documents === 0) {
      body.append(
        h(
          "div",
          { class: "card empty" },
          icon("upload"),
          h("h2", {}, "Start with one document"),
          h("p", { style: "margin: 6px 0 14px" }, "A contract, a bill or a letter. Paperpilot reads it and tells you what to do and when."),
          h("a", { class: "btn primary", href: "/documents", "data-link": true }, "Upload documents"),
        ),
      );
      return;
    }

    append(body, [
      stats(ov),
      ov.suggestions.length ? h("div", { class: "section-title" }, h("h2", {}, "Needs your attention"), h("span", { class: "small muted" }, "Found by the autopilot · nothing happens until you click")) : null,
      ov.suggestions.length ? h("div", { class: "suggestions" }, ov.suggestions.map((s) => suggestionCard(s))) : null,
      h(
        "div",
        { class: "home-grid" },
        h("section", { class: "card pad" }, h("div", { class: "spread", style: "margin-bottom: 12px" }, h("h2", {}, "Coming up"), h("a", { class: "small", href: "/calendar", "data-link": true }, "Calendar →")), timeline(ov.deadlines)),
        h("section", { class: "card pad" }, h("div", { class: "spread", style: "margin-bottom: 12px" }, h("h2", {}, "Where your money goes"), h("span", { class: "small muted" }, "per month")), spending(ov)),
      ),
      ov.recentRuns.length
        ? h(
            "section",
            {},
            h("div", { class: "section-title" }, h("h2", {}, "Recent requests"), h("a", { class: "small", href: "/assistant", "data-link": true }, "Assistant →")),
            h(
              "div",
              { class: "card" },
              ov.recentRuns.map((r) =>
                h("a", { class: "run-row", href: `/assistant/${r.id}`, "data-link": true }, icon("spark"), h("span", { class: "grow" }, r.goal), statusBadge(r.status), h("span", { class: "tiny faint" }, formatDate(r.createdAt))),
              ),
            ),
          )
        : null,
    ]);
  }

  function suggestionCard(s: Suggestion): HTMLElement {
    const style = SUGGESTION_STYLE[s.kind];
    const accept = h("button", { class: "btn primary sm", type: "button" }, icon("check"), style.action);
    const dismiss = h("button", { class: "btn ghost sm", type: "button" }, "Not now");
    const card = h(
      "article",
      { class: "card suggestion" },
      h("div", { class: "row" }, h("span", { class: `badge ${style.cls}` }, icon(style.icon), labelFor(s.kind)), h("a", { class: "tiny faint grow", href: `/documents/${s.documentId}`, "data-link": true, style: "text-align: right" }, s.documentTitle)),
      h("h3", {}, s.title),
      h("p", { class: "small muted" }, s.detail),
      h("div", { class: "row", style: "margin-top: auto" }, accept, dismiss),
    );
    accept.addEventListener("click", async () => {
      accept.disabled = dismiss.disabled = true;
      try {
        await api.acceptSuggestion(s.id);
        toast(s.tool === "draft_letter" ? "Letter drafted. Review it under Letters." : s.tool === "create_reminder" ? `Reminder set for ${String(s.input.date)}` : "Done");
        card.classList.add("leaving");
        setTimeout(() => void load(), 250);
        refreshNav();
      } catch (err) {
        toast((err as Error).message, "bad");
        accept.disabled = dismiss.disabled = false;
      }
    });
    dismiss.addEventListener("click", async () => {
      await api.dismissSuggestion(s.id);
      card.classList.add("leaving");
      setTimeout(() => void load(), 250);
      refreshNav();
    });
    return card;
  }

  await load();
};

function labelFor(kind: Suggestion["kind"]): string {
  return { cancel: "Cancel window", pay: "Payment", reminder: "Deadline", price_rise: "Price rise", review: "Needs a look" }[kind];
}

function agentBox(navigate: (to: string) => void): HTMLElement {
  const input = h("input", { type: "text", placeholder: "Ask anything or give me a job, e.g. “cancel my gym and remind me to send it”", "aria-label": "Ask Paperpilot", maxlength: 1000 });
  const go = (goal: string) => goal.trim() && navigate(`/assistant?goal=${encodeURIComponent(goal.trim())}`);
  return h(
    "section",
    { class: "agent-box" },
    h(
      "form",
      { onsubmit: (e: Event) => (e.preventDefault(), go(input.value)) },
      h("span", { class: "agent-icon" }, icon("spark")),
      input,
      h("button", { class: "btn primary", type: "submit" }, "Go", icon("arrow")),
    ),
    h("div", { class: "chips" }, EXAMPLES.map((ex) => h("button", { class: "chip", type: "button", onclick: () => go(ex) }, ex))),
  );
}

function stats(ov: Overview): HTMLElement {
  const rises = ov.subscriptions.filter((s) => s.priceChange);
  const extra = rises.reduce((t, s) => t + (s.priceChange!.to - s.priceChange!.from) * 12, 0);
  const soon = ov.deadlines.filter((d) => d.daysLeft >= 0 && d.daysLeft <= 30).length;
  const stat = (label: string, value: string, hint: string, cls = "") => h("div", { class: `card stat ${cls}` }, h("span", { class: "small muted" }, label), h("b", {}, value), h("span", { class: "tiny faint" }, hint));
  return h(
    "div",
    { class: "stats" },
    stat("Fixed costs", money(ov.monthlyFixedCosts), `${money(ov.yearlyFixedCosts)} a year`),
    stat("Next 30 days", `${soon} deadline${soon === 1 ? "" : "s"}`, ov.deadlines.some((d) => d.daysLeft < 0) ? "some overdue" : "nothing overdue", soon ? "warn" : ""),
    stat("Price rises", rises.length ? `+${money(extra)}` : "None", rises.length ? `a year across ${rises.length} compan${rises.length === 1 ? "y" : "ies"}` : "all prices stable", rises.length ? "accent" : ""),
    stat("Documents", String(ov.documents), ov.processing ? `${ov.processing} still reading` : "all read"),
  );
}

function timeline(deadlines: Deadline[]): HTMLElement {
  if (deadlines.length === 0) return h("p", { class: "muted small" }, "Nothing in the next four months.");
  return h(
    "ol",
    { class: "timeline" },
    deadlines.slice(0, 7).map((d) =>
      h(
        "li",
        { class: urgency(d.daysLeft) },
        h("div", { class: "when" }, h("b", {}, formatDate(d.date, { day: "numeric", month: "short" })), h("span", {}, daysLabel(d.daysLeft))),
        h("div", { class: "grow" }, h("a", { href: `/documents/${d.documentId}`, "data-link": true, class: "t-title" }, d.title), d.source ? h("p", { class: "tiny faint quote", title: d.source.quote }, `“${d.source.quote}” · p.${d.source.page}`) : null),
      ),
    ),
  );
}

function spending(ov: Overview): HTMLElement {
  const total = ov.costByCategory.reduce((s, c) => s + c.monthly, 0);
  if (!total) return h("p", { class: "muted small" }, "No recurring costs found yet.");
  // Donut: one arc per category.
  const r = 52;
  const c = 2 * Math.PI * r;
  let offset = 0;
  const ring = svg("svg", { viewBox: "0 0 140 140", class: "donut", role: "img", "aria-label": ov.costByCategory.map((x) => `${x.category} ${money(x.monthly)}`).join(", ") });
  ring.append(svg("circle", { cx: 70, cy: 70, r, fill: "none", stroke: "var(--surface-2)", "stroke-width": 18 }));
  ov.costByCategory.forEach((cat, i) => {
    const len = (cat.monthly / total) * c;
    ring.append(svg("circle", { cx: 70, cy: 70, r, fill: "none", stroke: CATEGORY_COLORS[i % CATEGORY_COLORS.length]!, "stroke-width": 18, "stroke-dasharray": `${Math.max(len - 2, 0.1)} ${c}`, "stroke-dashoffset": -offset, transform: "rotate(-90 70 70)" }));
    offset += len;
  });
  ring.append(svg("text", { x: 70, y: 66, "text-anchor": "middle", class: "donut-total" }, money(total)), svg("text", { x: 70, y: 84, "text-anchor": "middle", class: "donut-label" }, "a month"));

  const subs = (s: Subscription) =>
    h(
      "li",
      {},
      h("span", { class: "grow" }, h("a", { href: `/documents/${s.documentIds.at(-1)}`, "data-link": true }, s.issuer), h("span", { class: "tiny faint" }, ` · ${s.category}`)),
      s.priceChange ? h("span", { class: "badge accent", title: `${money(s.priceChange.from)} → ${money(s.priceChange.to)}` }, icon("trend"), `+${s.priceChange.pct}%`) : null,
      h("b", {}, money(s.monthlyCost)),
    );
  return h(
    "div",
    { class: "spending" },
    h("div", { class: "donut-wrap" }, ring, h("ul", { class: "legend" }, ov.costByCategory.map((cat, i) => h("li", {}, h("i", { style: `background: ${CATEGORY_COLORS[i % CATEGORY_COLORS.length]}` }), cat.category, h("b", {}, money(cat.monthly)))))),
    h("ul", { class: "subs" }, ov.subscriptions.slice(0, 8).map(subs)),
  );
}

export function statusBadge(status: string): HTMLElement {
  const map: Record<string, [string, string]> = {
    running: ["primary", "Working"],
    awaiting_approval: ["warn", "Needs approval"],
    done: ["ok", "Done"],
    failed: ["bad", "Failed"],
    cancelled: ["", "Cancelled"],
  };
  const [cls, label] = map[status] ?? ["", status];
  return h("span", { class: `badge ${cls}` }, label);
}
