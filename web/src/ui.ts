// Shared UI pieces: icons, formatting, toasts, confirm dialogs, badges.

import type { DocType } from "../../shared/types.ts";
import { h, svg } from "./dom.ts";

const PATHS: Record<string, string> = {
  home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  docs: "M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm7 0v5h5M9 13h6M9 17h6",
  spark: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z",
  calendar: "M4 6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM4 10h16M8 3v4M16 3v4",
  letter: "M3 6h18v12H3zM3 7l9 6 9-6",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  upload: "M12 16V4m0 0-4 4m4-4 4 4M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3",
  check: "M5 12.5l4.5 4.5L19 7.5",
  x: "M6 6l12 12M18 6 6 18",
  bell: "M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0",
  euro: "M17 6.5A6.5 6.5 0 0 0 7.2 9M7.2 15A6.5 6.5 0 0 0 17 17.5M5 10.5h8M5 13.5h7",
  alert: "M12 9v4m0 3.5v.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  trend: "M3 17l6-6 4 4 8-8M15 7h6v6",
  send: "M4 12 20 4l-6 16-3-7z",
  clock: "M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4",
  download: "M12 4v12m0 0 4-4m-4 4-4-4M4 20h16",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  refresh: "M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4",
  shield: "M12 3l7 3v6c0 4.4-3 8-7 9-4-1-7-4.6-7-9V6z",
  logout: "M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 17l5-5-5-5M15 12H4",
  moon: "M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z",
  arrow: "M5 12h14m-5-5 5 5-5 5",
  tool: "M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z",
  plan: "M4 6h16M4 12h10M4 18h7",
  file: "M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z",
  plus: "M12 5v14M5 12h14",
  copy: "M8 8h11v12H8zM5 16V4h11",
};

export function icon(name: keyof typeof PATHS | string): SVGElement {
  return svg("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, svg("path", { d: PATHS[name] ?? PATHS.file! }));
}

export const LOGO = () =>
  svg(
    "svg",
    { viewBox: "0 0 64 64", "aria-hidden": "true" },
    svg("rect", { width: 64, height: 64, rx: 16, fill: "#3b3fd8" }),
    svg("path", { d: "M14 33 50 16 40 50 31 38 Z", fill: "#fff" }),
    svg("path", { d: "M31 38 50 16 27 35 Z", fill: "#c9cbff" }),
    svg("path", { d: "M31 38 30 47 35 42 Z", fill: "#ff7a59" }),
  );

const fmtMoney = new Intl.NumberFormat(undefined, { style: "currency", currency: "EUR" });
export const money = (v: number | null | undefined) => (v === null || v === undefined ? "–" : fmtMoney.format(v));

export function daysLabel(days: number): string {
  if (days < -1) return `${-days} days overdue`;
  if (days === -1) return "yesterday";
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days < 14) return `in ${days} days`;
  if (days < 60) return `in ${Math.round(days / 7)} weeks`;
  return `in ${Math.round(days / 30)} months`;
}

export function urgency(days: number): "bad" | "warn" | "ok" | "" {
  return days < 0 ? "bad" : days <= 7 ? "bad" : days <= 21 ? "warn" : "";
}

export const TYPE_STYLE: Record<DocType, { icon: string; color: string; bg: string; label: string }> = {
  contract: { icon: "docs", color: "#3b3fd8", bg: "#ecedff", label: "Contract" },
  invoice: { icon: "euro", color: "#b86e00", bg: "#fff3dc", label: "Invoice" },
  receipt: { icon: "check", color: "#18865b", bg: "#e2f5ec", label: "Receipt" },
  payslip: { icon: "trend", color: "#18865b", bg: "#e2f5ec", label: "Payslip" },
  insurance: { icon: "shield", color: "#7a3fd8", bg: "#f2eaff", label: "Insurance" },
  tax: { icon: "alert", color: "#c93c3c", bg: "#fde8e8", label: "Tax" },
  letter: { icon: "letter", color: "#5f6680", bg: "#eef0f5", label: "Letter" },
  other: { icon: "file", color: "#5f6680", bg: "#eef0f5", label: "Other" },
};

export function docIcon(type: DocType): HTMLElement {
  const s = TYPE_STYLE[type] ?? TYPE_STYLE.other;
  return h("span", { class: "doc-icon", style: `color: ${s.color}; background: ${s.bg}`, title: s.label }, icon(s.icon));
}

export function toast(message: string, kind: "ok" | "bad" = "ok"): void {
  const el = h("div", { class: `toast${kind === "bad" ? " bad" : ""}`, role: kind === "bad" ? "alert" : "status" }, message);
  document.getElementById("toasts")!.append(el);
  setTimeout(() => el.remove(), 4200);
}

export function confirmDialog(title: string, body: string, confirmLabel: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    const root = document.getElementById("modal-root")!;
    const close = (v: boolean) => {
      root.replaceChildren();
      document.removeEventListener("keydown", onKey);
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close(false);
    document.addEventListener("keydown", onKey);
    const ok = h("button", { class: `btn ${danger ? "danger" : "primary"}`, type: "button", onclick: () => close(true) }, confirmLabel);
    const backdrop: HTMLElement = h(
      "div",
      { class: "backdrop", onclick: (e: Event): void => void (e.target === backdrop && close(false)) },
      h("div", { class: "card modal", role: "dialog", "aria-modal": "true", "aria-label": title }, h("h2", {}, title), h("p", { class: "muted" }, body), h("div", { class: "actions" }, h("button", { class: "btn", type: "button", onclick: () => close(false) }, "Cancel"), ok)),
    );
    root.replaceChildren(backdrop);
    ok.focus();
  });
}

export function greeting(name: string): string {
  const hr = new Date().getHours();
  const part = hr < 6 ? "Good night" : hr < 12 ? "Good morning" : hr < 18 ? "Good afternoon" : "Good evening";
  return `${part}, ${name.split(" ")[0]}`;
}
