// A small PDF writer: Helvetica text, word wrapping, multiple pages,
// compressed content streams. Used to download letters as PDF and to
// generate the demo documents, which also exercises the reader end to end.

import { deflateSync } from "node:zlib";

export interface PdfLine {
  text: string;
  size?: number;
  bold?: boolean;
  /** Extra space above, in points. */
  gap?: number;
  align?: "left" | "right";
}

const PAGE_W = 595; // A4
const PAGE_H = 842;
const MARGIN = 56;

/** Unicode -> WinAnsi byte, for the characters bills actually contain. */
const TO_WIN_ANSI: Record<string, number> = { "€": 0x80, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "…": 0x85, "™": 0x99 };

function encode(text: string): string {
  let out = "";
  for (const ch of text) {
    let code = TO_WIN_ANSI[ch] ?? ch.charCodeAt(0);
    if (code > 255) code = 63; // '?'
    if (ch === "(" || ch === ")" || ch === "\\") out += "\\" + ch;
    else if (code < 32 || code > 126) out += "\\" + code.toString(8).padStart(3, "0");
    else out += ch;
  }
  return out;
}

// Average Helvetica glyph width as a fraction of the font size; good enough for wrapping.
const approxWidth = (text: string, size: number, bold: boolean) => text.length * size * (bold ? 0.56 : 0.52);

function wrap(line: PdfLine, maxWidth: number): PdfLine[] {
  const size = line.size ?? 10.5;
  if (approxWidth(line.text, size, !!line.bold) <= maxWidth) return [line];
  const out: PdfLine[] = [];
  let current = "";
  for (const word of line.text.split(" ")) {
    const next = current ? `${current} ${word}` : word;
    if (approxWidth(next, size, !!line.bold) > maxWidth && current) {
      out.push({ ...line, text: current, gap: out.length ? 0 : line.gap });
      current = word;
    } else current = next;
  }
  if (current) out.push({ ...line, text: current, gap: out.length ? 0 : line.gap });
  return out;
}

export function writePdf(lines: PdfLine[], options: { title?: string; compress?: boolean } = {}): Buffer {
  const compress = options.compress ?? true;
  const pages: string[] = [];
  let ops: string[] = [];
  let y = PAGE_H - MARGIN;
  const flush = () => {
    pages.push(ops.join("\n"));
    ops = [];
    y = PAGE_H - MARGIN;
  };
  for (const raw of lines) {
    if (raw.text === "\f") {
      flush();
      continue;
    }
    for (const l of wrap(raw, PAGE_W - 2 * MARGIN)) {
      const size = l.size ?? 10.5;
      y -= (l.gap ?? 0) + size * 1.45;
      if (y < MARGIN) {
        flush();
        y -= size * 1.45;
      }
      const x = l.align === "right" ? PAGE_W - MARGIN - approxWidth(l.text, size, !!l.bold) : MARGIN;
      ops.push(`BT /${l.bold ? "F2" : "F1"} ${size} Tf 1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} Tm (${encode(l.text)}) Tj ET`);
    }
  }
  if (ops.length || pages.length === 0) flush();

  // Objects: 1 catalog, 2 pages, 3 F1, 4 F2, 5 info, then (page, content) pairs.
  const objects: (string | Buffer)[] = [];
  const kids = pages.map((_, i) => `${6 + i * 2} 0 R`).join(" ");
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  objects.push(`<< /Title (${encode(options.title ?? "Document")}) /Producer (Paperpilot) >>`);
  pages.forEach((content, i) => {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${7 + i * 2} 0 R >>`);
    const data = Buffer.from(content, "latin1");
    const body = compress ? deflateSync(data) : data;
    objects.push(Buffer.concat([Buffer.from(`<< /Length ${body.length}${compress ? " /Filter /FlateDecode" : ""} >>\nstream\n`, "latin1"), body, Buffer.from("\nendstream", "latin1")]));
  });

  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  const offsets: number[] = [];
  let length = parts[0]!.length;
  objects.forEach((obj, i) => {
    offsets.push(length);
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), typeof obj === "string" ? Buffer.from(obj, "latin1") : obj, Buffer.from("\nendobj\n", "latin1")]);
    parts.push(chunk);
    length += chunk.length;
  });
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)].join("");
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${length}\n%%EOF\n`, "latin1"));
  return Buffer.concat(parts);
}

/** Plain text (blank line = paragraph gap, "\f" = page break) to a PDF. */
export function textToPdf(text: string, title: string): Buffer {
  const lines: PdfLine[] = [];
  let gap = 0;
  for (const raw of text.split("\n")) {
    if (raw === "\f") lines.push({ text: "\f" });
    else if (!raw.trim()) gap = 8;
    else {
      lines.push({ text: raw, gap });
      gap = 0;
    }
  }
  return writePdf(lines, { title });
}
