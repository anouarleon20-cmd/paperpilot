// The agent: hand it a job, watch it plan and use tools live, approve or
// decline anything that would change your data, and get an answer with
// citations that open the exact page.

import type { AgentRun, AgentStep, Citation, RunStatus } from "../../../shared/types.ts";
import { api, watchRun } from "../api.ts";
import { append, clear, formatDate, h, relativeTime } from "../dom.ts";
import type { Page } from "../main.ts";
import { renderMarkdown, type CiteState } from "../markdown.ts";
import { icon, toast } from "../ui.ts";
import { statusBadge } from "./home.ts";

const TASKS = [
  { icon: "letter", title: "Cancel a contract", goal: "Cancel my gym membership", hint: "Finds the notice period, drafts the letter, reminds you" },
  { icon: "trend", title: "Check price rises", goal: "Did any of my subscriptions get more expensive?", hint: "Compares old and new prices per company" },
  { icon: "calendar", title: "Plan my month", goal: "What's due this month?", hint: "Payments, cancel windows and objection deadlines" },
  { icon: "euro", title: "Fixed costs", goal: "How much do I spend on fixed costs?", hint: "Totals by category, with ways to save" },
  { icon: "alert", title: "Object to a decision", goal: "Help me object to the tax assessment", hint: "Drafts a bezwaar before the deadline" },
  { icon: "search", title: "Ask a question", goal: "What is my deductible for health insurance?", hint: "Answers from your documents, with page links" },
];

const TOOL_ICON: Record<string, string> = {
  search_documents: "search",
  list_documents: "docs",
  get_document: "file",
  list_deadlines: "calendar",
  list_subscriptions: "euro",
  calculate_date: "clock",
  create_reminder: "bell",
  draft_letter: "letter",
  update_deadline: "check",
};

export const assistantPage: Page = async ({ root, params, query, navigate, me, refreshNav }) => {
  const runId = params.id ? Number(params.id) : null;
  const goal = query.get("goal");
  if (!runId && goal) {
    // Started from elsewhere (home box, document page): create the run, then show it.
    try {
      const run = await api.startRun(goal);
      history.replaceState(null, "", `/assistant/${run.id}`);
      navigate(`/assistant/${run.id}`);
    } catch (err) {
      toast((err as Error).message, "bad");
      navigate("/assistant");
    }
    return;
  }

  const titles = new Map((await api.documents().catch(() => [])).map((d) => [d.id, d.title]));
  const history_ = h("aside", { class: "run-list card" });
  const main = h("section", { class: "run-main" });
  root.append(h("div", { class: "assistant" }, main, history_));
  void renderHistory();

  const composer = (placeholder: string) => {
    const input = h("textarea", { rows: 1, placeholder, "aria-label": "What should Paperpilot do?", maxlength: 1000 });
    const send = h("button", { class: "btn primary", type: "submit", "aria-label": "Send" }, icon("send"));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        form.requestSubmit();
      }
    });
    input.addEventListener("input", () => {
      input.style.height = "auto";
      input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
    });
    const form = h(
      "form",
      {
        class: "composer",
        onsubmit: async (e: Event) => {
          e.preventDefault();
          const g = input.value.trim();
          if (!g) return;
          send.disabled = true;
          try {
            const run = await api.startRun(g);
            navigate(`/assistant/${run.id}`);
          } catch (err) {
            toast((err as Error).message, "bad");
            send.disabled = false;
          }
        },
      },
      input,
      send,
    );
    return { form, input };
  };

  async function renderHistory(): Promise<void> {
    const runs = await api.runs().catch(() => []);
    clear(history_);
    append(history_, [
      h("div", { class: "spread", style: "padding: 14px 16px 6px" }, h("h3", {}, "History"), h("a", { class: "btn sm", href: "/assistant", "data-link": true }, icon("plus"), "New")),
      runs.length
        ? h(
            "ul",
            {},
            runs.map((r) => h("li", {}, h("a", { href: `/assistant/${r.id}`, "data-link": true, class: r.id === runId ? "on" : "" }, h("span", { class: "goal" }, r.goal), h("span", { class: "row tiny faint" }, statusBadge(r.status), relativeTime(r.createdAt))))),
          )
        : h("p", { class: "small muted", style: "padding: 0 16px 16px" }, "Your requests will appear here."),
    ]);
  }

  // ── empty state: what the agent can do ──
  if (!runId) {
    const { form, input } = composer("Give me a job, e.g. “cancel my gym membership and remind me to send the letter”");
    append(main, [
      h(
        "div",
        { class: "assistant-hero" },
        h("span", { class: "hero-icon" }, icon("spark")),
        h("h1", {}, "What can I take off your plate?"),
        h("p", { class: "muted" }, me.agent === "claude" ? `Claude (${me.model}) plans each step and uses your documents as tools.` : "I plan each step, look things up in your documents and ask before I change anything."),
      ),
      form,
      h(
        "div",
        { class: "tasks" },
        TASKS.map((t) =>
          h(
            "button",
            { class: "card task", type: "button", onclick: () => ((input.value = t.goal), form.requestSubmit()) },
            h("span", { class: "task-icon" }, icon(t.icon)),
            h("b", {}, t.title),
            h("span", { class: "small muted" }, `“${t.goal}”`),
            h("span", { class: "tiny faint" }, t.hint),
          ),
        ),
      ),
      h("p", { class: "tiny faint", style: "text-align: center; margin-top: 18px" }, "Reminders, letters and deadline changes always wait for your approval."),
    ]);
    input.focus();
    return;
  }

  // ── a run ──
  let run: AgentRun;
  try {
    run = await api.run(runId);
  } catch (err) {
    main.append(h("div", { class: "card empty" }, (err as Error).message));
    return;
  }

  const steps = new Map<number, AgentStep>();
  const trace = h("ol", { class: "trace" });
  const statusLine = h("div", { class: "status-line" });
  const answerBox = h("div", { class: "answer-box", hidden: true });
  const cites: CiteState = { verified: new Map(), titles };
  let stop: (() => void) | null = null;

  append(main, [
    h("div", { class: "bubble user" }, h("span", { class: "avatar" }, (me.user.name || me.user.email).slice(0, 1).toUpperCase()), h("div", {}, h("p", {}, run.goal), h("span", { class: "tiny faint" }, `${formatDate(run.createdAt, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · ${run.engine === "claude" ? `Claude ${run.model ?? ""}` : "Built-in agent"}`))),
    h("div", { class: "agent-turn" }, h("span", { class: "agent-avatar" }, icon("spark")), h("div", { class: "grow" }, trace, statusLine, answerBox)),
    composer("Ask a follow-up or give another job").form,
  ]);

  function renderTrace(): void {
    clear(trace);
    const ordered = [...steps.values()].sort((a, b) => a.index - b.index);
    for (let i = 0; i < ordered.length; i++) {
      const s = ordered[i]!;
      if (s.type === "answer" || s.type === "tool_result") continue;
      if (s.type === "plan") trace.append(h("li", { class: "step plan" }, h("span", { class: "dot" }), h("span", {}, s.title)));
      else if (s.type === "tool_call") {
        // A write call's approval card follows it; show the call inside the card instead.
        const next = ordered[i + 1];
        if (next?.type === "approval") continue;
        const result = ordered.slice(i + 1).find((x) => x.type === "tool_result" && x.tool === s.tool);
        trace.append(toolStep(s, result));
      } else if (s.type === "approval") {
        const result = ordered.slice(i + 1).find((x) => x.type === "tool_result" && x.tool === s.tool);
        trace.append(approvalCard(s, result));
      } else if (s.type === "error") trace.append(h("li", { class: "step error" }, icon("alert"), h("span", {}, s.title)));
    }
  }

  function toolStep(s: AgentStep, result: AgentStep | undefined): HTMLElement {
    const details = h("details", {}, h("summary", { class: "tiny faint" }, "Details"), h("pre", { class: "json" }, JSON.stringify({ input: s.input, output: result?.output ?? null }, null, 2).slice(0, 4000)));
    return h(
      "li",
      { class: `step tool${result ? "" : " pending"}` },
      h("span", { class: "tool-icon" }, icon(TOOL_ICON[s.tool ?? ""] ?? "tool")),
      h("div", { class: "grow" }, h("b", {}, s.title), result ? h("span", { class: "small muted" }, result.title) : h("span", { class: "small muted row" }, h("span", { class: "spinner" }), "Working…"), details),
    );
  }

  function approvalCard(s: AgentStep, result: AgentStep | undefined): HTMLElement {
    const input = (s.input ?? {}) as Record<string, unknown>;
    const preview =
      s.tool === "create_reminder"
        ? h("dl", {}, h("dt", {}, "Reminder"), h("dd", {}, String(input.title ?? "")), h("dt", {}, "On"), h("dd", {}, formatDate(String(input.date ?? ""))))
        : s.tool === "draft_letter"
          ? h("dl", {}, h("dt", {}, "Letter"), h("dd", {}, `${String(input.kind)} · ${titles.get(Number(input.document_id)) ?? "document"}`), input.reason ? h("dt", {}, "Reason") : null, input.reason ? h("dd", {}, String(input.reason)) : null)
          : h("pre", { class: "json" }, JSON.stringify(input, null, 2));
    const card = h("li", { class: `approval ${s.decision ?? "pending"}` }, h("div", { class: "row" }, h("span", { class: "tool-icon" }, icon(TOOL_ICON[s.tool ?? ""] ?? "tool")), h("div", { class: "grow" }, h("span", { class: "tiny muted" }, "Paperpilot wants to"), h("b", {}, s.title))), preview);
    if (s.decision === "pending") {
      const yes = h("button", { class: "btn primary sm", type: "button" }, icon("check"), "Approve");
      const no = h("button", { class: "btn sm", type: "button" }, icon("x"), "Decline");
      const decide = async (d: "approved" | "denied") => {
        yes.disabled = no.disabled = true;
        try {
          await api.decide(run.id, s.id, d);
          if (d === "approved") toast(s.tool === "draft_letter" ? "Letter drafted" : s.tool === "create_reminder" ? "Reminder added" : "Done");
          watch(); // the run resumes; follow it again
          refreshNav();
        } catch (err) {
          toast((err as Error).message, "bad");
          yes.disabled = no.disabled = false;
        }
      };
      yes.addEventListener("click", () => void decide("approved"));
      no.addEventListener("click", () => void decide("denied"));
      card.append(h("div", { class: "row", style: "margin-top: 10px" }, yes, no, h("span", { class: "tiny faint" }, "Nothing changes until you approve.")));
    } else {
      card.append(
        h(
          "p",
          { class: `small decision ${s.decision}` },
          s.decision === "approved" ? icon("check") : icon("x"),
          s.decision === "approved" ? (result ? result.title : "Approved") : "You declined this",
          s.tool === "draft_letter" && s.decision === "approved" ? h("a", { href: "/letters", "data-link": true, style: "margin-left: 8px" }, "Open letters →") : null,
        ),
      );
    }
    return card;
  }

  function renderStatus(status: RunStatus): void {
    clear(statusLine);
    if (status === "running") statusLine.append(h("span", { class: "row small muted" }, h("span", { class: "spinner" }), "Working…"));
    if (status === "awaiting_approval") statusLine.append(h("span", { class: "row small", style: "color: var(--warn)" }, icon("bell"), "Waiting for your approval"));
    if (status === "failed") statusLine.append(h("span", { class: "error-box" }, "This request failed. Try rephrasing it."));
    if (status === "cancelled") statusLine.append(h("span", { class: "small muted" }, "Cancelled."));
    if (status === "running" || status === "awaiting_approval") {
      statusLine.append(
        h(
          "button",
          {
            class: "btn ghost sm",
            type: "button",
            onclick: async () => {
              await api.cancelRun(run.id).catch(() => {});
              renderStatus("cancelled");
              void renderHistory();
            },
          },
          "Stop",
        ),
      );
    }
  }

  function renderAnswer(answer: string, citations: Citation[]): void {
    for (const c of citations) cites.verified.set(`${c.documentId}:${c.page}`, c.verified);
    answerBox.hidden = false;
    answerBox.innerHTML = renderMarkdown(answer, cites);
    const bad = citations.filter((c) => !c.verified).length;
    if (citations.length) {
      answerBox.append(
        h("p", { class: `tiny ${bad ? "warn-text" : "faint"}`, style: "margin-top: 12px" }, bad ? `${bad} of ${citations.length} citations could not be verified and are struck through.` : `All ${citations.length} citation${citations.length === 1 ? "" : "s"} checked against your documents.`),
      );
    }
  }

  function watch(): void {
    stop?.();
    stop = watchRun(run.id, {
      step: (s) => {
        steps.set(s.id, s);
        renderTrace();
      },
      status: (status) => {
        run.status = status;
        renderStatus(status);
        if (status !== "running") void renderHistory();
      },
      answer: renderAnswer,
    });
  }

  for (const s of run.steps) steps.set(s.id, s);
  renderTrace();
  renderStatus(run.status);
  if (run.answer) renderAnswer(run.answer, run.citations);
  if (run.status === "running" || run.status === "awaiting_approval") watch();
  return () => stop?.();
};
