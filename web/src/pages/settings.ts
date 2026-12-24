// Account, privacy and the activity log: change password, export every
// piece of data, delete the account.

import { api, ApiError } from "../api.ts";
import { append, h, relativeTime } from "../dom.ts";
import type { Page } from "../main.ts";
import { confirmDialog, icon, toast } from "../ui.ts";

export const settingsPage: Page = async ({ root, me }) => {
  const activity = await api.activity().catch(() => []);
  const current = h("input", { type: "password", autocomplete: "current-password" });
  const next = h("input", { type: "password", autocomplete: "new-password", minlength: 10 });
  const del = h("input", { type: "password", autocomplete: "current-password", placeholder: "Your password" });

  append(root, [
    h("div", { class: "page-head" }, h("div", {}, h("h1", {}, "Settings"), h("p", {}, me.user.email))),
    h(
      "div",
      { class: "settings" },
      h(
        "section",
        { class: "card pad stack" },
        h("h2", {}, "Assistant"),
        h("p", { class: "muted small" }, me.agent === "claude" ? `The agent runs on Claude (${me.model}). Documents are also read by Claude, and every fact it extracts is checked against the page it came from.` : "The agent runs on the built-in planner: fast, private and offline. Set ANTHROPIC_API_KEY on the server to let Claude plan, read scans and write letters."),
        h("p", { class: "small" }, h("span", { class: "badge ok" }, icon("shield"), "Approval required"), " Reminders, letters and deadline changes always wait for your click."),
      ),
      h(
        "section",
        { class: "card pad" },
        h("h2", { style: "margin-bottom: 12px" }, "Password"),
        h(
          "form",
          {
            class: "stack",
            onsubmit: async (e: Event) => {
              e.preventDefault();
              try {
                await api.changePassword(current.value, next.value);
                toast("Password changed. Please sign in again.");
                setTimeout(() => location.assign("/login"), 900);
              } catch (err) {
                toast(err instanceof ApiError ? err.message : "Could not change the password", "bad");
              }
            },
          },
          h("label", { class: "field" }, "Current password", current),
          h("label", { class: "field" }, "New password", next, h("span", { class: "tiny faint" }, "At least 10 characters. You'll be signed out on every device.")),
          h("div", {}, h("button", { class: "btn primary", type: "submit" }, "Change password")),
        ),
      ),
      h(
        "section",
        { class: "card pad stack" },
        h("h2", {}, "Your data"),
        h("p", { class: "muted small" }, "Download everything Paperpilot holds about you: documents' text and extracted facts, deadlines, letters, reminders and every agent run."),
        h("div", {}, h("a", { class: "btn", href: "/api/me/export", download: "" }, icon("download"), "Export as JSON")),
        h("hr", { class: "sep" }),
        h("h3", { style: "color: var(--bad)" }, "Delete account"),
        h("p", { class: "muted small" }, "Removes your account, every document file and all data. This cannot be undone."),
        h(
          "form",
          {
            class: "row wrap",
            onsubmit: async (e: Event) => {
              e.preventDefault();
              if (!(await confirmDialog("Delete your account?", "All documents, letters and history will be permanently deleted.", "Delete everything", true))) return;
              try {
                await api.deleteAccount(del.value);
                location.assign("/");
              } catch (err) {
                toast(err instanceof ApiError ? err.message : "Could not delete the account", "bad");
              }
            },
          },
          h("div", { class: "grow", style: "min-width: 200px" }, del),
          h("button", { class: "btn danger", type: "submit" }, icon("trash"), "Delete account"),
        ),
      ),
      h(
        "section",
        { class: "card pad" },
        h("h2", { style: "margin-bottom: 10px" }, "Activity"),
        activity.length
          ? h(
              "ul",
              { class: "activity" },
              activity.map((a) => h("li", {}, h("span", { class: `badge ${a.actor === "agent" ? "primary" : a.actor === "system" ? "" : "ok"}` }, a.actor), h("span", { class: "grow small" }, a.detail), h("span", { class: "tiny faint" }, relativeTime(a.createdAt)))),
            )
          : h("p", { class: "muted small" }, "Nothing yet."),
      ),
    ),
  ]);
};
