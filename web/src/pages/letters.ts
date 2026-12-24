// Letters the agent drafted (or you wrote): edit, copy, download as PDF and
// mark as sent. Paperpilot never sends anything on its own.

import type { Letter } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { append, clear, formatDate, h } from "../dom.ts";
import type { Page } from "../main.ts";
import { confirmDialog, icon, toast } from "../ui.ts";

const KIND_LABEL: Record<string, string> = { cancellation: "Cancellation", objection: "Objection", request: "Request", general: "Letter" };

export const lettersPage: Page = async ({ root, query, navigate }) => {
  let letters = await api.letters();
  let selected = Number(query.get("id")) || letters[0]?.id || null;
  const list = h("aside", { class: "card letter-list" });
  const editor = h("section", { class: "card letter-editor" });

  root.append(
    h("div", { class: "page-head" }, h("div", {}, h("h1", {}, "Letters"), h("p", {}, "Drafts from the agent and the autopilot. Review, edit and send them yourself."))),
    letters.length
      ? h("div", { class: "letters" }, list, editor)
      : h(
          "div",
          { class: "card empty" },
          icon("letter"),
          h("h2", {}, "No letters yet"),
          h("p", { style: "margin: 6px 0 14px" }, "Ask the assistant to cancel a contract or object to a decision, and the draft lands here."),
          h("button", { class: "btn primary", type: "button", onclick: () => navigate("/assistant?goal=Cancel%20my%20gym%20membership") }, icon("spark"), "Try “Cancel my gym membership”"),
        ),
  );
  if (!letters.length) return;

  function renderList(): void {
    clear(list);
    list.append(
      h(
        "ul",
        {},
        letters.map((l) =>
          h(
            "li",
            {},
            h(
              "button",
              { type: "button", class: l.id === selected ? "on" : "", onclick: () => select(l.id) },
              h("b", {}, l.title),
              h("span", { class: "row tiny faint" }, h("span", { class: `badge ${l.status === "sent" ? "ok" : "warn"}` }, l.status === "sent" ? "Sent" : "Draft"), KIND_LABEL[l.kind], "·", formatDate(l.createdAt), l.createdBy === "agent" ? h("span", { title: "Drafted by the agent" }, "· ✦") : null),
            ),
          ),
        ),
      ),
    );
  }

  function select(id: number): void {
    selected = id;
    history.replaceState(null, "", `/letters?id=${id}`);
    renderList();
    renderEditor();
  }

  function renderEditor(): void {
    clear(editor);
    const letter = letters.find((l) => l.id === selected);
    if (!letter) return;
    const title = h("input", { type: "text", value: letter.title, "aria-label": "Letter title" });
    const body = h("textarea", { class: "letter-body", spellcheck: "true", "aria-label": "Letter text" });
    body.value = letter.body;
    const saved = h("span", { class: "tiny faint" }, "Saved");
    let timer = 0;
    const save = async (patch: Partial<Pick<Letter, "title" | "body" | "status">>) => {
      saved.textContent = "Saving…";
      const updated = await api.updateLetter(letter.id, patch);
      letters = letters.map((l) => (l.id === updated.id ? updated : l));
      saved.textContent = "Saved";
      if (patch.title || patch.status) renderList();
    };
    const autosave = () => {
      saved.textContent = "Editing…";
      clearTimeout(timer);
      timer = window.setTimeout(() => void save({ title: title.value, body: body.value }), 600);
    };
    title.addEventListener("input", autosave);
    body.addEventListener("input", autosave);

    append(editor, [
      h(
        "div",
        { class: "spread wrap", style: "margin-bottom: 12px" },
        h("div", { class: "row" }, h("span", { class: "badge primary" }, KIND_LABEL[letter.kind]), letter.recipient ? h("span", { class: "small muted" }, `To ${letter.recipient}`) : null, letter.documentId ? h("a", { class: "small", href: `/documents/${letter.documentId}`, "data-link": true }, "Source document →") : null),
        saved,
      ),
      title,
      body,
      h(
        "div",
        { class: "row wrap", style: "margin-top: 12px" },
        h("a", { class: "btn primary", href: `/api/letters/${letter.id}/pdf`, download: `${letter.title}.pdf` }, icon("download"), "Download PDF"),
        h(
          "button",
          {
            class: "btn",
            type: "button",
            onclick: async () => {
              await navigator.clipboard.writeText(body.value).then(
                () => toast("Copied. Paste it into an email or the company's contact form."),
                () => toast("Could not copy; select the text instead.", "bad"),
              );
            },
          },
          icon("copy"),
          "Copy text",
        ),
        letter.status === "draft"
          ? h("button", { class: "btn", type: "button", onclick: async () => (await save({ status: "sent" }), toast("Marked as sent"), renderEditor()) }, icon("check"), "Mark as sent")
          : h("button", { class: "btn ghost", type: "button", onclick: async () => (await save({ status: "draft" }), renderEditor()) }, "Back to draft"),
        h("span", { class: "grow" }),
        h(
          "button",
          {
            class: "btn ghost danger",
            type: "button",
            onclick: async () => {
              if (!(await confirmDialog("Delete this letter?", `“${letter.title}” will be removed.`, "Delete", true))) return;
              await api.deleteLetter(letter.id);
              letters = letters.filter((l) => l.id !== letter.id);
              if (!letters.length) return navigate("/letters");
              select(letters[0]!.id);
            },
          },
          icon("trash"),
        ),
      ),
      h("p", { class: "tiny faint", style: "margin-top: 10px" }, "Tip: cancellations are safest by registered mail or the company's own form. Keep the confirmation."),
    ]);
  }

  renderList();
  renderEditor();
};
