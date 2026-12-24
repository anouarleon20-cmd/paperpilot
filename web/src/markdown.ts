// A deliberately small Markdown renderer for agent answers: paragraphs,
// lists, inline code, bold/italic and [doc N p.P] citation chips. Input is
// escaped first, so the only markup in the output is what this file adds.

import { escapeHtml } from "./dom.ts";

export interface CiteState {
  /** "doc:page" -> whether the server verified the citation. */
  verified: Map<string, boolean>;
  /** Document id -> title, for readable chips. */
  titles: Map<number, string>;
}

function inline(text: string, cites: CiteState): string {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    .replace(/\[doc (\d+) p\.(\d+)\]/g, (_, doc: string, page: string) => {
      const ok = cites.verified.get(`${doc}:${page}`);
      const title = cites.titles.get(Number(doc)) ?? `Document ${doc}`;
      const label = escapeHtml(title.length > 28 ? `${title.slice(0, 26)}…` : title);
      const hint = ok === false ? "This citation could not be verified against the documents the agent read" : `Open ${escapeHtml(title)}, page ${page}`;
      return `<a class="cite${ok === false ? " bad" : ""}" href="/documents/${doc}?page=${page}" data-link title="${hint}">${label} · p.${page}</a>`;
    });
}

export function renderMarkdown(text: string, cites: CiteState = { verified: new Map(), titles: new Map() }): string {
  const out: string[] = [];
  let list: "ul" | "ol" | null = null;
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) out.push(`<p>${inline(para.join(" "), cites)}</p>`);
    para = [];
  };
  const closeList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    const heading = /^#{1,4}\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flushPara();
      const kind = bullet ? "ul" : "ol";
      if (list !== kind) {
        closeList();
        out.push(`<${kind}>`);
        list = kind;
      }
      out.push(`<li>${inline((bullet ?? numbered)![1]!, cites)}</li>`);
    } else if (heading) {
      flushPara();
      closeList();
      out.push(`<p><strong>${inline(heading[1]!, cites)}</strong></p>`);
    } else if (!line.trim()) {
      flushPara();
      closeList();
    } else {
      closeList();
      para.push(line.trim());
    }
  }
  flushPara();
  closeList();
  return out.join("");
}
