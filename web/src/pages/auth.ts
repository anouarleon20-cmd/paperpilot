// Sign in / create account, beside a hero that shows what the app does.

import { api, ApiError } from "../api.ts";
import { clear, h } from "../dom.ts";
import { LOGO } from "../ui.ts";

export function authPage(root: HTMLElement, onSignedIn: () => void): void {
  let mode: "login" | "register" = location.pathname === "/register" ? "register" : "login";
  const formHost = h("div", { class: "auth-form" });

  const hero = h(
    "section",
    { class: "auth-hero" },
    h("a", { class: "brand", href: "/" }, LOGO(), "Paperpilot"),
    h(
      "div",
      {},
      h("h1", {}, "Your paperwork, handled."),
      h("p", {}, "Drop in bills, contracts and letters. Paperpilot finds every deadline, notice period and price rise, and its agent drafts the letters and reminders. You approve every step."),
      h(
        "div",
        { class: "paper-stack", "aria-hidden": "true" },
        h("div", { class: "paper" }, h("b", {}, "Energiecontract"), "Opzegtermijn ", h("span", { class: "hl" }, "één maand"), h("br"), "Stilzwijgend verlengd"),
        h("div", { class: "paper" }, h("b", {}, "Your new price"), "From next month ", h("span", { class: "hl" }, "€ 54,95"), " per month"),
        h("div", { class: "paper" }, h("b", {}, "✦ Paperpilot"), "Last day to cancel: 20 Jan. Draft the cancellation letter?"),
      ),
    ),
    h("p", { class: "tiny", style: "color:#b9bbff" }, "Your documents stay on this server. Nothing is shared without your approval."),
  );

  function renderForm(): void {
    clear(formHost);
    const error = h("div", { class: "error-box", role: "alert", hidden: true });
    const name = h("input", { type: "text", name: "name", autocomplete: "name", placeholder: "Sam de Vries" });
    const email = h("input", { type: "email", name: "email", autocomplete: "email", required: true, placeholder: "you@example.com" });
    const password = h("input", { type: "password", name: "password", autocomplete: mode === "login" ? "current-password" : "new-password", required: true, minlength: 10 });
    const submit = h("button", { class: "btn primary", type: "submit" }, mode === "login" ? "Sign in" : "Create account");
    const form = h(
      "form",
      {
        onsubmit: async (e: Event) => {
          e.preventDefault();
          error.hidden = true;
          submit.disabled = true;
          try {
            if (mode === "login") await api.login(email.value, password.value);
            else await api.register(name.value, email.value, password.value);
            onSignedIn();
          } catch (err) {
            error.textContent = err instanceof ApiError ? err.message : "Something went wrong. Try again.";
            error.hidden = false;
          } finally {
            submit.disabled = false;
          }
        },
      },
      h("h1", {}, mode === "login" ? "Welcome back" : "Create your account"),
      h("p", { class: "muted" }, mode === "login" ? "Sign in to see what needs your attention." : "It takes ten seconds. No card needed."),
      mode === "register" ? h("label", { class: "field" }, "Name", name) : null,
      h("label", { class: "field" }, "Email", email),
      h("label", { class: "field" }, "Password", password, mode === "register" ? h("span", { class: "tiny faint" }, "At least 10 characters.") : null),
      error,
      submit,
      mode === "login" ? h("div", { class: "demo-hint" }, "Trying it out? Run ", h("code", {}, "npm run demo"), " and sign in as demo@paperpilot.app / paperpilot-demo.") : null,
      h(
        "p",
        { class: "switch" },
        mode === "login" ? "New here? " : "Already have an account? ",
        h(
          "a",
          {
            href: mode === "login" ? "/register" : "/login",
            onclick: (e: Event) => {
              e.preventDefault();
              mode = mode === "login" ? "register" : "login";
              history.replaceState(null, "", `/${mode}`);
              renderForm();
            },
          },
          mode === "login" ? "Create an account" : "Sign in",
        ),
      ),
    );
    formHost.append(form);
    (mode === "register" ? name : email).focus();
  }

  root.append(h("div", { class: "auth" }, hero, formHost));
  renderForm();
}
