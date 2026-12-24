// One document: what Paperpilot found (with the sentence that proves each
// fact), its deadlines, a page viewer with highlights, and actions.

import type { Deadline, DocumentDetail } from "../../../shared/types.ts";
import { api, type DocumentWithDeadlines } from "../api.ts";
import { append, clear, formatDate, h } from "../dom.ts";
import type { Page } from "../main.ts";
import { confirmDialog, daysLabel, docIcon, icon, money, toast, TYPE_STYLE, urgency } from "../ui.ts";

const DATE_LABELS: Record<string, string> = { issued: "Dated", due: "Payment due", start: "Starts", end: "Ends", renewal: "Renews", deadline: "Respond by", period: "Period" };
const DEADLINE_LABELS: Record<string, string> = { payment: "Payment", cancellation: "Last day to cancel", renewal: "Renewal", expiry: "Ends", response: "Respond" };

export const documentPage: Page = async ({ root, params, query, navigate }) => {
  const id = Number(params.id);
  let doc: DocumentWithDeadlines;
  try {
    doc = await api.document(id);
  } catch (err) {
    root.append(h("div", { class: "card empty" }, h("p", {}, (err as Error).message), h("a", { href: "/documents", "data-link": true }, "Back to documents")));
    return;
  }

  let page = Math.min(Math.max(1, Number(query.get("page") ?? 1)), Math.max(1, doc.text.length));
  let highlight: string | null = query.get("q");
  const viewer = h("div", { class: "card viewer" });
  const facts = h("div", { class: "stack" });

  const ask = (goal: string) => navigate(`/assistant?goal=${encodeURIComponent(goal)}`);
  const actions = h(
    "div",
    { class: "row wrap" },
    h("button", { class: "btn primary", type: "button", onclick: () => ask(`About "${doc.title}": what should I know and do?`) }, icon("spark"), "Ask about this"),
    doc.docType === "contract" || doc.docType === "insurance" ? h("button", { class: "btn", type: "button", onclick: () => ask(`Cancel ${doc.issuer ?? doc.title}`) }, icon("letter"), "Help me cancel") : null,
    doc.docType === "tax" || doc.fields.dates.some((d) => d.kind === "deadline") ? h("button", { class: "btn", type: "button", onclick: () => ask(`Help me object to ${doc.title} from ${doc.issuer ?? "the sender"}`) }, icon("letter"), "Help me object") : null,
    h("a", { class: "btn ghost", href: `/api/documents/${doc.id}/file`, download: doc.filename }, icon("download"), "Original"),
    h(
      "button",
      {
        class: "btn ghost",
        type: "button",
        onclick: async () => {
          await api.reprocess(doc.id);
          toast("Read again");
          navigate(`/documents/${doc.id}`);
        },
      },
      icon("refresh"),
      "Re-read",
    ),
    h(
      "button",
      {
        class: "btn ghost danger",
        type: "button",
        onclick: async () => {
          if (!(await confirmDialog("Delete this document?", `“${doc.title}”, its deadlines and suggestions will be removed. Letters you drafted are kept.`, "Delete", true))) return;
          await api.deleteDocument(doc.id);
          toast("Document deleted");
          navigate("/documents");
        },
      },
      icon("trash"),
      "Delete",
    ),
  );

  append(root, [
    h("a", { class: "small back", href: "/documents", "data-link": true }, "← Documents"),
    h(
      "div",
      { class: "page-head doc-head" },
      h(
        "div",
        { class: "row", style: "align-items: flex-start" },
        docIcon(doc.docType),
        h(
          "div",
          {},
          h("h1", {}, doc.title),
          h(
            "div",
            { class: "row wrap small muted", style: "margin-top: 6px" },
            h("span", { class: "badge" }, TYPE_STYLE[doc.docType].label),
            doc.issuer ? h("span", {}, doc.issuer) : null,
            doc.issuedOn ? h("span", {}, `· ${formatDate(doc.issuedOn)}`) : null,
            doc.language !== "unknown" ? h("span", { class: "badge" }, doc.language === "nl" ? "Dutch" : "English") : null,
            h("span", { class: "badge primary", title: "How the facts were extracted" }, doc.fields.engine === "claude" ? "Read by Claude" : "Read by rules"),
          ),
        ),
      ),
      actions,
    ),
    doc.error ? h("p", { class: "notice", style: "margin-bottom: 16px" }, doc.error) : null,
    h("p", { class: "summary-line" }, doc.summary),
    h("div", { class: "doc-layout" }, facts, viewer),
  ]);

  // ── facts ──
  function factRow(label: string, value: string | HTMLElement, source?: { page: number; quote: string }): HTMLElement {
    return h(
      "li",
      {},
      h("span", { class: "muted small" }, label),
      h("b", {}, value),
      source
        ? h(
            "button",
            {
              class: "src",
              type: "button",
              title: source.quote,
              onclick: () => {
                page = source.page;
                highlight = source.quote;
                renderViewer();
                viewer.scrollIntoView({ behavior: "smooth", block: "start" });
              },
            },
            `p.${source.page}`,
          )
        : h("span", {}),
    );
  }

  function renderFacts(): void {
    clear(facts);
    const f = doc.fields;
    const rows: HTMLElement[] = [];
    for (const a of f.amounts.filter((x) => x.label !== "VAT")) rows.push(factRow(a.label, `${money(a.value)}${a.period === "once" ? "" : ` / ${a.period}`}`, a));
    for (const d of f.dates) rows.push(factRow(DATE_LABELS[d.kind] ?? d.kind, formatDate(d.date), d));
    if (f.notice) rows.push(factRow("Notice period", f.notice.label, f.notice));
    if (f.autoRenews !== null) rows.push(factRow("Renews automatically", f.autoRenews ? "Yes" : "No"));
    if (f.reference) rows.push(factRow("Reference", h("span", { class: "mono" }, f.reference)));
    if (f.iban) rows.push(factRow("IBAN", h("span", { class: "mono", title: "Masked: Paperpilot never shows full account numbers" }, f.iban)));
    append(facts, [
      h("section", { class: "card pad" }, h("h2", { style: "margin-bottom: 10px" }, "What I found"), rows.length ? h("ul", { class: "facts" }, rows) : h("p", { class: "muted small" }, "No dates or amounts found in this document.")),
      h("section", { class: "card pad" }, h("h2", { style: "margin-bottom: 10px" }, "Deadlines"), deadlineList(doc.deadlines)),
    ]);
  }

  function deadlineList(items: Deadline[]): HTMLElement {
    if (!items.length) return h("p", { class: "muted small" }, "Nothing to act on.");
    return h(
      "ul",
      { class: "deadlines" },
      items.map((d) => {
        const done = d.status !== "open";
        return h(
          "li",
          { class: done ? "done" : urgency(d.daysLeft) },
          h("div", { class: "grow" }, h("span", { class: "tiny muted" }, DEADLINE_LABELS[d.kind]), h("b", {}, d.title), h("span", { class: "small muted" }, `${formatDate(d.date)} · ${done ? d.status : daysLabel(d.daysLeft)}`)),
          h(
            "button",
            {
              class: "btn sm",
              type: "button",
              onclick: async () => {
                await api.setDeadline(d.id, done ? "open" : "done");
                d.status = done ? "open" : "done";
                renderFacts();
              },
            },
            done ? "Reopen" : "Mark done",
          ),
        );
      }),
    );
  }

  // ── viewer ──
  function renderViewer(): void {
    clear(viewer);
    const total = doc.text.length;
    const text = doc.text.find((p) => p.page === page)?.text ?? "";
    const tabs = h(
      "div",
      { class: "page-tabs" },
      h("b", {}, "Pages"),
      doc.text.map((p) => h("button", { class: `chip${p.page === page ? " on" : ""}`, type: "button", onclick: () => ((page = p.page), (highlight = null), renderViewer()) }, String(p.page))),
    );
    const body = h("div", { class: "page-text" });
    if (!text.trim()) body.append(h("p", { class: "muted" }, "No text on this page. It may be a scan."));
    else body.append(...highlighted(text, highlight));
    append(viewer, [total > 1 ? tabs : h("div", { class: "page-tabs" }, h("b", {}, "Text")), body]);
    viewer.querySelector("mark")?.scrollIntoView({ block: "center" });
  }

  renderFacts();
  renderViewer();
};

/** Splits text around a quote (or query words) so they can be marked. */
function highlighted(text: string, needle: string | null): (string | HTMLElement)[] {
  if (!needle) return [text];
  const norm = (s: string) => s.replace(/\s+/g, " ").toLowerCase();
  const flat = text.replace(/[ \t]+/g, " ");
  const at = norm(flat).indexOf(norm(needle).slice(0, 80));
  if (at >= 0) {
    const len = Math.min(needle.length, flat.length - at);
    return [flat.slice(0, at), h("mark", {}, flat.slice(at, at + len)), flat.slice(at + len)];
  }
  const words = needle.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  if (!words.length) return [text];
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return text.split(re).map((part, i) => (i % 2 ? h("mark", {}, part) : part));
}

export type { DocumentDetail };
