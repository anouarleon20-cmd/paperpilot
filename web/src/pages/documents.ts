// Document library: drag-and-drop upload, live processing status, filters
// and full-text search across every page.

import type { DocType, DocumentSummary, Passage } from "../../../shared/types.ts";
import { api, ApiError } from "../api.ts";
import { append, clear, formatDate, h } from "../dom.ts";
import type { Page } from "../main.ts";
import { docIcon, icon, money, toast, TYPE_STYLE } from "../ui.ts";

export const documentsPage: Page = async ({ root, refreshNav }) => {
  let docs: DocumentSummary[] = [];
  let filter: DocType | "all" = "all";
  let poll = 0;

  const picker = h("input", { type: "file", multiple: true, accept: ".pdf,.docx,.eml,.txt,.md,.png,.jpg,.jpeg,.webp", hidden: true });
  const queue = h("div", { class: "upload-queue" });
  const filters = h("div", { class: "chips" });
  const list = h("div", { class: "doc-grid" });
  const search = h("input", { type: "search", placeholder: "Search inside every document… e.g. opzegtermijn, IBAN, eigen risico", "aria-label": "Search documents" });
  const results = h("div", { class: "search-results", hidden: true });
  const drop = h(
    "div",
    { class: "dropzone", role: "button", tabindex: 0, onclick: () => picker.click(), onkeydown: (e: KeyboardEvent) => (e.key === "Enter" || e.key === " ") && picker.click() },
    icon("upload"),
    h("b", {}, "Drop bills, contracts and letters here"),
    h("span", { class: "small muted" }, "PDF, Word, email (.eml), text or a photo · up to 20 MB each"),
  );

  root.append(
    h("div", { class: "page-head" }, h("div", {}, h("h1", {}, "Documents"), h("p", {}, "Everything Paperpilot has read, and what it found.")), h("button", { class: "btn primary", type: "button", onclick: () => picker.click() }, icon("upload"), "Upload")),
    drop,
    queue,
    h("div", { class: "doc-toolbar" }, h("div", { class: "search-box" }, icon("search"), search), filters),
    results,
    list,
    picker,
  );

  picker.addEventListener("change", () => {
    void uploadAll([...(picker.files ?? [])]);
    picker.value = "";
  });

  // Drag-and-drop anywhere on the page.
  const onDragOver = (e: DragEvent) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    drop.classList.add("over");
  };
  const onDragLeave = (e: DragEvent) => {
    if (!e.relatedTarget) drop.classList.remove("over");
  };
  const onDrop = (e: DragEvent) => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    drop.classList.remove("over");
    void uploadAll([...e.dataTransfer.files]);
  };
  document.addEventListener("dragover", onDragOver);
  document.addEventListener("dragleave", onDragLeave);
  document.addEventListener("drop", onDrop);

  async function uploadAll(files: File[]): Promise<void> {
    for (const file of files) {
      const row = h("div", { class: "upload-row" }, h("span", { class: "spinner" }), h("span", { class: "grow" }, file.name), h("span", { class: "small muted" }, "Uploading…"));
      queue.prepend(row);
      try {
        await api.upload(file);
        row.replaceChildren(icon("check"), h("span", { class: "grow" }, file.name), h("span", { class: "small muted" }, "Reading…"));
        row.classList.add("ok");
      } catch (err) {
        row.replaceChildren(icon("x"), h("span", { class: "grow" }, file.name), h("span", { class: "small" }, err instanceof ApiError ? err.message : "Upload failed"));
        row.classList.add("bad");
      }
      setTimeout(() => row.remove(), 6000);
    }
    await load();
  }

  async function load(): Promise<void> {
    docs = await api.documents();
    renderFilters();
    renderList();
    // Keep refreshing while anything is still being read.
    clearTimeout(poll);
    if (docs.some((d) => d.status === "processing")) poll = window.setTimeout(() => void load(), 800);
    else refreshNav();
  }

  function renderFilters(): void {
    const counts = new Map<string, number>();
    for (const d of docs) counts.set(d.docType, (counts.get(d.docType) ?? 0) + 1);
    clear(filters);
    const chip = (key: DocType | "all", label: string, n: number) =>
      h("button", { class: `chip${filter === key ? " on" : ""}`, type: "button", "aria-pressed": String(filter === key), onclick: () => ((filter = key), renderFilters(), renderList()) }, `${label} `, h("span", { class: "faint" }, String(n)));
    filters.append(chip("all", "All", docs.length));
    for (const [type, n] of [...counts].sort((a, b) => b[1] - a[1])) filters.append(chip(type as DocType, TYPE_STYLE[type as DocType].label, n));
  }

  function renderList(): void {
    clear(list);
    const shown = docs.filter((d) => filter === "all" || d.docType === filter);
    if (docs.length === 0) {
      list.append(h("div", { class: "card empty", style: "grid-column: 1 / -1" }, icon("docs"), h("p", {}, "No documents yet. Drop a few above to get started.")));
      return;
    }
    for (const d of shown) {
      list.append(
        h(
          "a",
          { class: "card doc-card", href: `/documents/${d.id}`, "data-link": true },
          h("div", { class: "row" }, docIcon(d.docType), h("div", { class: "grow" }, h("b", { class: "doc-title" }, d.title), h("span", { class: "tiny faint" }, d.issuer ?? TYPE_STYLE[d.docType].label))),
          d.status === "processing"
            ? h("div", { class: "row small muted" }, h("span", { class: "spinner" }), "Reading…")
            : d.status === "failed"
              ? h("p", { class: "small", style: "color: var(--bad)" }, d.error ?? "Could not read this file")
              : h("p", { class: "small muted doc-summary" }, d.error ?? (d.summary || summaryLine(d))),
          h(
            "div",
            { class: "row tiny faint", style: "margin-top: auto" },
            h("span", {}, d.issuedOn ? formatDate(d.issuedOn) : formatDate(d.createdAt)),
            h("span", {}, `· ${d.pages} page${d.pages === 1 ? "" : "s"}`),
            d.language !== "unknown" ? h("span", { class: "badge" }, d.language.toUpperCase()) : null,
            d.monthlyCost ? h("span", { class: "badge primary", style: "margin-left: auto" }, `${money(d.monthlyCost)}/mo`) : null,
          ),
        ),
      );
    }
  }

  let searchTimer = 0;
  search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = window.setTimeout(async () => {
      const q = search.value.trim();
      if (!q) {
        results.hidden = true;
        return;
      }
      const hits = await api.search(q);
      renderResults(q, hits);
    }, 200);
  });

  function renderResults(q: string, hits: Passage[]): void {
    clear(results);
    results.hidden = false;
    if (hits.length === 0) {
      results.append(h("p", { class: "muted small" }, `Nothing matches “${q}”.`));
      return;
    }
    append(results, [
      h("p", { class: "small muted" }, `${hits.length} passage${hits.length === 1 ? "" : "s"} for “${q}”`),
      hits.slice(0, 6).map((p) =>
        h("a", { class: "card hit", href: `/documents/${p.documentId}?page=${p.page}&q=${encodeURIComponent(q)}`, "data-link": true }, h("b", {}, p.documentTitle), h("span", { class: "tiny faint" }, ` · page ${p.page}`), h("p", { class: "small muted" }, snippet(p.text, q))),
      ),
    ]);
  }

  await load();
  return () => {
    clearTimeout(poll);
    document.removeEventListener("dragover", onDragOver);
    document.removeEventListener("dragleave", onDragLeave);
    document.removeEventListener("drop", onDrop);
  };
};

function summaryLine(d: DocumentSummary): string {
  return `${TYPE_STYLE[d.docType].label}${d.issuer ? ` from ${d.issuer}` : ""}`;
}

/** The part of a passage around the first query word, with the words marked. */
function snippet(text: string, q: string): (string | HTMLElement)[] {
  const words = q.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  const lower = text.toLowerCase();
  const at = Math.max(0, Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i >= 0), text.length) - 60);
  const slice = (at > 0 ? "…" : "") + text.slice(at, at + 220).replace(/\s+/g, " ") + (text.length > at + 220 ? "…" : "");
  if (!words.length) return [slice];
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return slice.split(re).map((part, i) => (i % 2 ? h("mark", {}, part) : part));
}
