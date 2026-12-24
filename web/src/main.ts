// App shell: session gate, client-side router, sidebar and mobile tab bar.

import type { User } from "../../shared/types.ts";
import { api, setUnauthorizedHandler, type Me } from "./api.ts";
import { clear, h, initials } from "./dom.ts";
import { authPage } from "./pages/auth.ts";
import { icon, LOGO } from "./ui.ts";

export interface PageContext {
  root: HTMLElement;
  params: Record<string, string>;
  query: URLSearchParams;
  me: Me & { user: User };
  navigate: (to: string) => void;
  /** Re-reads badge counts in the navigation (e.g. after accepting a suggestion). */
  refreshNav: () => void;
}

export type Page = (ctx: PageContext) => void | (() => void) | Promise<void | (() => void)>;

interface Route {
  pattern: RegExp;
  page: () => Promise<Page>;
  nav: string;
}

// Pages load on demand so the first paint only fetches the shell.
const routes: Route[] = [
  { pattern: /^\/$/, page: async () => (await import("./pages/home.ts")).homePage, nav: "home" },
  { pattern: /^\/documents$/, page: async () => (await import("./pages/documents.ts")).documentsPage, nav: "documents" },
  { pattern: /^\/documents\/(?<id>\d+)$/, page: async () => (await import("./pages/document.ts")).documentPage, nav: "documents" },
  { pattern: /^\/assistant$/, page: async () => (await import("./pages/assistant.ts")).assistantPage, nav: "assistant" },
  { pattern: /^\/assistant\/(?<id>\d+)$/, page: async () => (await import("./pages/assistant.ts")).assistantPage, nav: "assistant" },
  { pattern: /^\/calendar$/, page: async () => (await import("./pages/calendar.ts")).calendarPage, nav: "calendar" },
  { pattern: /^\/letters$/, page: async () => (await import("./pages/letters.ts")).lettersPage, nav: "letters" },
  { pattern: /^\/settings$/, page: async () => (await import("./pages/settings.ts")).settingsPage, nav: "settings" },
];

const NAV = [
  { key: "home", href: "/", label: "Home", icon: "home" },
  { key: "documents", href: "/documents", label: "Documents", icon: "docs" },
  { key: "assistant", href: "/assistant", label: "Assistant", icon: "spark" },
  { key: "calendar", href: "/calendar", label: "Calendar", icon: "calendar" },
  { key: "letters", href: "/letters", label: "Letters", icon: "letter" },
  { key: "settings", href: "/settings", label: "Settings", icon: "settings" },
];

const root = document.getElementById("root")!;
let me: Me | null = null;
let cleanup: (() => void) | void;
let renderId = 0;
let pendingCount = 0;

export function navigate(to: string): void {
  if (to !== location.pathname + location.search) history.pushState(null, "", to);
  void render();
}

async function render(): Promise<void> {
  const id = ++renderId;
  cleanup?.();
  cleanup = undefined;
  if (!me?.user) {
    clear(root);
    authPage(root, async () => {
      me = await api.me();
      navigate(location.pathname === "/login" ? "/" : location.pathname + location.search);
    });
    return;
  }
  const match = routes.map((r) => ({ r, m: r.pattern.exec(location.pathname) })).find((x) => x.m);
  const main = h("main", { id: "main", tabindex: -1 });
  clear(root);
  root.append(shell(main, match?.r.nav ?? ""));
  if (!match) {
    main.append(h("div", { class: "empty" }, h("h1", {}, "Page not found"), h("p", {}, h("a", { href: "/", "data-link": true }, "Go home"))));
    return;
  }
  const page = await match.r.page();
  if (id !== renderId) return;
  const result = await page({
    root: main,
    params: (match.m!.groups ?? {}) as Record<string, string>,
    query: new URLSearchParams(location.search),
    me: me as Me & { user: User },
    navigate,
    refreshNav: () => void refreshCounts(),
  });
  if (id === renderId) cleanup = result;
  else result?.();
}

function shell(main: HTMLElement, active: string): HTMLElement {
  const user = me!.user!;
  const link = (n: (typeof NAV)[number], cls: string) =>
    h("a", { class: cls, href: n.href, "data-link": true, "aria-current": active === n.key ? "page" : null, "data-nav": n.key }, icon(n.icon), h("span", {}, n.label));
  const sidebar = h(
    "aside",
    { class: "sidebar" },
    h("a", { class: "brand", href: "/", "data-link": true }, LOGO(), "Paperpilot"),
    NAV.map((n) => link(n, "nav-link")),
    h("div", { class: "spacer" }),
    h("div", { class: "engine-chip" }, h("b", {}, me!.agent === "claude" ? "Claude agent" : "Built-in agent"), me!.agent === "claude" ? me!.model : "Works offline. Add an API key for Claude."),
    h(
      "div",
      { class: "user-row" },
      h("span", { class: "avatar" }, initials(user.name || user.email)),
      h("span", { class: "name", title: user.email }, user.name || user.email),
      h("button", { class: "icon-btn", type: "button", title: "Toggle dark mode", "aria-label": "Toggle dark mode", onclick: toggleTheme }, icon("moon")),
      h(
        "button",
        {
          class: "icon-btn",
          type: "button",
          title: "Sign out",
          "aria-label": "Sign out",
          onclick: async () => {
            await api.logout();
            me = { ...me!, user: null };
            void render();
          },
        },
        icon("logout"),
      ),
    ),
  );
  const tabbar = h("nav", { class: "tabbar", "aria-label": "Main" }, NAV.filter((n) => n.key !== "settings").map((n) => link(n, "")));
  setTimeout(() => void refreshCounts(), 0);
  return h("div", { class: "shell" }, sidebar, main, tabbar);
}

async function refreshCounts(): Promise<void> {
  const suggestions = await api.suggestions().catch(() => []);
  pendingCount = suggestions.length;
  for (const el of document.querySelectorAll<HTMLElement>('[data-nav="home"]')) {
    el.querySelector(".count, .dot")?.remove();
    if (pendingCount) el.append(el.classList.contains("nav-link") ? h("span", { class: "count", title: `${pendingCount} suggestions` }, String(pendingCount)) : h("span", { class: "dot" }));
  }
}

function toggleTheme(): void {
  const current = document.documentElement.dataset.theme ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const next = current === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem("pp-theme", next);
  } catch {
    /* storage unavailable */
  }
}

try {
  const t = localStorage.getItem("pp-theme");
  if (t) document.documentElement.dataset.theme = t;
} catch {
  /* storage unavailable */
}

document.addEventListener("click", (e) => {
  const a = (e.target as Element).closest<HTMLAnchorElement>("a[data-link]");
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  navigate(a.getAttribute("href")!);
});
window.addEventListener("popstate", () => void render());
setUnauthorizedHandler(() => {
  if (me?.user) {
    me = { ...me, user: null };
    void render();
  }
});

me = await api.me().catch(() => ({ user: null, agent: "planner" as const, model: null }));
void render();
