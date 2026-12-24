import { h } from "../dom.ts";
import type { Page } from "../main.ts";
import { greeting } from "../ui.ts";

export const homePage: Page = ({ root, me }) => {
  root.append(h("div", { class: "page-head" }, h("div", {}, h("h1", {}, greeting(me.user.name || me.user.email)), h("p", {}, "Your dashboard is coming together."))));
};
