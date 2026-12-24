// Dependency-free PDF text extraction, page by page.
//
// Handles what real-world bills and contracts use: FlateDecode streams,
// compressed object streams (PDF 1.5+), the page tree with inherited
// resources, ToUnicode CMaps (Identity-H fonts from Word/Chrome exports),
// WinAnsi encoding, and text positioning operators for line breaks.
// Scanned PDFs have no text layer; those come back empty and are flagged.

import { inflateSync } from "node:zlib";

type PdfValue = number | string | boolean | null | PdfName | PdfRef | PdfValue[] | PdfDict;
interface PdfName {
  name: string;
}
interface PdfRef {
  ref: number;
}
type PdfDict = { [key: string]: PdfValue };

interface PdfObject {
  value: PdfValue;
  stream: Buffer | null;
}

export class PdfError extends Error {}

const isName = (v: PdfValue | undefined): v is PdfName => typeof v === "object" && v !== null && "name" in v;
const isRef = (v: PdfValue | undefined): v is PdfRef => typeof v === "object" && v !== null && "ref" in v;
const isDict = (v: PdfValue | undefined): v is PdfDict => typeof v === "object" && v !== null && !Array.isArray(v) && !isName(v) && !isRef(v);

// ── object syntax ───────────────────────────────────────────────────────

const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "(": "(", ")": ")", "\\": "\\" };

class Lexer {
  pos: number;
  readonly s: string;

  constructor(s: string, pos = 0) {
    this.s = s;
    this.pos = pos;
  }

  skipWs(): void {
    const s = this.s;
    for (;;) {
      const c = s.charCodeAt(this.pos);
      if (c === 37) {
        while (this.pos < s.length && s[this.pos] !== "\n" && s[this.pos] !== "\r") this.pos++;
      } else if (c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0) this.pos++;
      else return;
    }
  }

  value(): PdfValue {
    this.skipWs();
    const s = this.s;
    const c = s[this.pos];
    if (c === "/") return { name: this.name() };
    if (c === "(") return this.literal();
    if (c === "<" && s[this.pos + 1] === "<") {
      this.pos += 2;
      const dict: PdfDict = {};
      for (;;) {
        this.skipWs();
        if (s.startsWith(">>", this.pos)) {
          this.pos += 2;
          return dict;
        }
        if (s[this.pos] !== "/") throw new PdfError(`Bad dictionary key at ${this.pos}`);
        const key = this.name();
        dict[key] = this.value();
      }
    }
    if (c === "<") return this.hex();
    if (c === "[") {
      this.pos++;
      const arr: PdfValue[] = [];
      for (;;) {
        this.skipWs();
        if (s[this.pos] === "]") {
          this.pos++;
          return arr;
        }
        if (this.pos >= s.length) throw new PdfError("Unterminated array");
        arr.push(this.value());
      }
    }
    const word = /^[^\s/<>[\]()%]+/.exec(s.slice(this.pos, this.pos + 64))?.[0] ?? "";
    if (!word) throw new PdfError(`Unexpected character at ${this.pos}`);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
      const ref = /^(\d+)\s+(\d+)\s+R(?![A-Za-z])/.exec(s.slice(this.pos, this.pos + 32));
      if (ref) {
        this.pos += ref[0].length;
        return { ref: Number(ref[1]) };
      }
      this.pos += word.length;
      return Number(word);
    }
    this.pos += word.length;
    if (word === "true") return true;
    if (word === "false") return false;
    return null;
  }

  private name(): string {
    this.pos++;
    const m = /^[^\s/<>[\]()%]*/.exec(this.s.slice(this.pos, this.pos + 128))![0];
    this.pos += m.length;
    return m.replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  }

  private literal(): string {
    const s = this.s;
    this.pos++;
    let depth = 1;
    let out = "";
    while (this.pos < s.length) {
      const c = s[this.pos++]!;
      if (c === "\\") {
        const n = s[this.pos++] ?? "";
        if (n in ESCAPES) out += ESCAPES[n];
        else if (n >= "0" && n <= "7") {
          let oct = n;
          while (oct.length < 3 && (s[this.pos] ?? "") >= "0" && (s[this.pos] ?? "") <= "7") oct += s[this.pos++];
          out += String.fromCharCode(parseInt(oct, 8) & 0xff);
        } else if (n === "\r") {
          if (s[this.pos] === "\n") this.pos++;
        } else if (n !== "\n") out += n;
      } else if (c === "(") {
        depth++;
        out += c;
      } else if (c === ")") {
        if (--depth === 0) return out;
        out += c;
      } else out += c;
    }
    return out;
  }

  private hex(): string {
    const end = this.s.indexOf(">", this.pos);
    let hex = this.s.slice(this.pos + 1, end < 0 ? undefined : end).replace(/[^0-9a-fA-F]/g, "");
    this.pos = end < 0 ? this.s.length : end + 1;
    if (hex.length % 2) hex += "0";
    let out = "";
    for (let i = 0; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
    return out;
  }
}

// ── document structure ──────────────────────────────────────────────────

class PdfDocument {
  readonly objects = new Map<number, PdfObject>();
  private readonly buf: Buffer;
  private readonly src: string;

  constructor(buf: Buffer) {
    this.buf = buf;
    this.src = buf.toString("latin1");
    this.scanObjects();
    this.expandObjectStreams();
  }

  /** Finds "n g obj ... endobj" directly instead of trusting xref offsets, which are often wrong. */
  private scanObjects(): void {
    const re = /(\d+)\s+(\d+)\s+obj\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(this.src))) {
      const num = Number(m[1]);
      try {
        const lex = new Lexer(this.src, m.index + m[0].length);
        const value = lex.value();
        lex.skipWs();
        let stream: Buffer | null = null;
        if (this.src.startsWith("stream", lex.pos)) {
          let start = lex.pos + 6;
          if (this.src[start] === "\r") start++;
          if (this.src[start] === "\n") start++;
          const len = isDict(value) && typeof value.Length === "number" ? value.Length : -1;
          const declaredOk = len >= 0 && this.src.startsWith("endstream", this.skipWs(start + len));
          let end = declaredOk ? start + len : this.src.indexOf("endstream", start);
          if (end < 0) end = this.src.length;
          stream = this.buf.subarray(start, end);
          re.lastIndex = end;
        }
        this.objects.set(num, { value, stream });
      } catch {
        // Unparseable object: skip it; extraction degrades gracefully.
      }
    }
  }

  private skipWs(pos: number): number {
    while (pos < this.src.length && /\s/.test(this.src[pos]!)) pos++;
    return pos;
  }

  private expandObjectStreams(): void {
    for (const obj of [...this.objects.values()]) {
      const d = obj.value;
      if (!isDict(d) || !isName(d.Type) || d.Type.name !== "ObjStm" || !obj.stream) continue;
      const data = this.decode(obj).toString("latin1");
      const first = Number(d.First);
      const header = data.slice(0, first).trim().split(/\s+/).map(Number);
      for (let i = 0; i + 1 < header.length; i += 2) {
        const num = header[i]!;
        if (this.objects.has(num)) continue;
        try {
          this.objects.set(num, { value: new Lexer(data, first + header[i + 1]!).value(), stream: null });
        } catch {
          /* ignore */
        }
      }
    }
  }

  resolve(v: PdfValue | undefined, depth = 0): PdfValue | undefined {
    if (isRef(v) && depth < 32) return this.resolve(this.objects.get(v.ref)?.value, depth + 1);
    return v;
  }

  dict(v: PdfValue | undefined): PdfDict | undefined {
    const r = this.resolve(v);
    return isDict(r) ? r : undefined;
  }

  decode(obj: PdfObject): Buffer {
    if (!obj.stream) return Buffer.alloc(0);
    const d = isDict(obj.value) ? obj.value : {};
    const filter = this.resolve(d.Filter);
    const filters = (Array.isArray(filter) ? filter : filter ? [filter] : []).map((f) => (isName(f) ? f.name : ""));
    let data: Buffer = obj.stream;
    for (const f of filters) {
      if (f === "FlateDecode" || f === "Fl") {
        try {
          data = inflateSync(data);
        } catch {
          try {
            // Truncated streams are common; keep what can be inflated.
            data = inflateSync(data, { finishFlush: 2 });
          } catch {
            return Buffer.alloc(0);
          }
        }
      } else if (f === "ASCIIHexDecode" || f === "AHx") {
        data = Buffer.from(data.toString("latin1").replace(/[^0-9a-fA-F]/g, ""), "hex");
      } else {
        return Buffer.alloc(0); // image codecs: no text in them
      }
    }
    return data;
  }

  streamOf(v: PdfValue | undefined): Buffer {
    if (!isRef(v)) return Buffer.alloc(0);
    const obj = this.objects.get(v.ref);
    return obj ? this.decode(obj) : Buffer.alloc(0);
  }

  /** Pages in document order, with inherited /Resources copied onto each page. */
  pages(): PdfDict[] {
    const catalog = [...this.objects.values()].map((o) => o.value).find((v) => isDict(v) && isName(v.Type) && v.Type.name === "Catalog") as PdfDict | undefined;
    const out: PdfDict[] = [];
    const seen = new Set<PdfDict>();
    const walk = (node: PdfDict | undefined, inherited: PdfDict) => {
      if (!node || seen.has(node)) return;
      seen.add(node);
      const res: PdfDict = node.Resources !== undefined ? { Resources: node.Resources } : inherited;
      const kids = this.resolve(node.Kids);
      if (Array.isArray(kids)) for (const k of kids) walk(this.dict(k), res);
      else out.push({ ...res, ...node });
    };
    if (catalog) walk(this.dict(catalog.Pages), {});
    if (out.length === 0) {
      for (const o of this.objects.values()) if (isDict(o.value) && isName(o.value.Type) && o.value.Type.name === "Page") out.push(o.value);
    }
    return out;
  }
}

// ── fonts and encodings ─────────────────────────────────────────────────

/** WinAnsi differs from Latin-1 only in 0x80-0x9F. */
const WIN_ANSI: Record<number, string> = {
  0x80: "€", 0x82: "‚", 0x83: "ƒ", 0x84: "„", 0x85: "…", 0x86: "†", 0x87: "‡", 0x88: "ˆ", 0x89: "‰", 0x8a: "Š", 0x8b: "‹", 0x8c: "Œ", 0x8e: "Ž",
  0x91: "‘", 0x92: "’", 0x93: "“", 0x94: "”", 0x95: "•", 0x96: "–", 0x97: "—", 0x98: "˜", 0x99: "™", 0x9a: "š", 0x9b: "›", 0x9c: "œ", 0x9e: "ž", 0x9f: "Ÿ",
};

export interface Font {
  /** Bytes per character code: 2 for Identity-H CID fonts. */
  bytes: 1 | 2;
  map: Map<number, string> | null;
}

export function parseToUnicode(cmap: string): Map<number, string> {
  const map = new Map<number, string>();
  const hexToStr = (hex: string) => {
    let s = "";
    for (let i = 0; i + 4 <= hex.length; i += 4) s += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    if (hex.length % 4 === 2) s += String.fromCharCode(parseInt(hex.slice(-2), 16));
    return s;
  };
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(parseInt(m[1]!, 16), hexToStr(m[2]!));
  }
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
      const lo = parseInt(m[1]!, 16);
      const hi = parseInt(m[2]!, 16);
      if (hi < lo || hi - lo > 0xffff) continue;
      if (m[3]!.startsWith("[")) {
        [...m[3]!.matchAll(/<([0-9a-fA-F]*)>/g)].forEach((x, i) => map.set(lo + i, hexToStr(x[1]!)));
      } else {
        const base = m[3]!.slice(1, -1);
        const start = parseInt(base.slice(-4) || "0", 16);
        const prefix = hexToStr(base.slice(0, -4));
        for (let c = lo; c <= hi; c++) map.set(c, prefix + String.fromCharCode(start + (c - lo)));
      }
    }
  }
  return map;
}

function loadFonts(doc: PdfDocument, page: PdfDict): Map<string, Font> {
  const fonts = new Map<string, Font>();
  const fontDict = doc.dict(doc.dict(page.Resources)?.Font);
  if (!fontDict) return fonts;
  for (const [name, ref] of Object.entries(fontDict)) {
    const f = doc.dict(ref);
    if (!f) continue;
    const subtype = isName(f.Subtype) ? f.Subtype.name : "";
    const enc = doc.resolve(f.Encoding);
    const twoByte = subtype === "Type0" || (isName(enc) && /^Identity-[HV]$/.test(enc.name));
    const tu = f.ToUnicode !== undefined ? doc.streamOf(f.ToUnicode).toString("latin1") : "";
    fonts.set(name, { bytes: twoByte ? 2 : 1, map: tu ? parseToUnicode(tu) : null });
  }
  return fonts;
}

function decodeText(raw: string, font: Font | undefined): string {
  let out = "";
  if (font?.bytes === 2) {
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const code = (raw.charCodeAt(i) << 8) | raw.charCodeAt(i + 1);
      out += font.map?.get(code) ?? String.fromCharCode(code);
    }
    return out;
  }
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    out += font?.map?.get(code) ?? WIN_ANSI[code] ?? String.fromCharCode(code);
  }
  return out;
}

// ── content streams ─────────────────────────────────────────────────────

/** Interprets the text operators of a content stream and returns its lines in order. */
export function contentToText(content: string, fonts: Map<string, Font> = new Map()): string {
  const lex = new Lexer(content);
  const operands: PdfValue[] = [];
  let font: Font | undefined;
  let tfSize = 12;
  let scale = 1;
  let leading = 0;
  // Start of the current text line, and the pen position after the last glyphs.
  let lineX = 0;
  let lineY = 0;
  let penX = 0;
  let lastY: number | null = null;
  const lines: string[] = [];
  let line = "";
  const size = () => tfSize * scale;

  const breakLine = () => {
    const t = line.replace(/\s+/g, " ").trim();
    if (t) lines.push(t);
    line = "";
  };
  const moveTo = (x: number, y: number) => {
    if (lastY !== null && Math.abs(y - lastY) > size() * 0.4) breakLine();
    else if (line && x - penX > size() * 0.2 && !line.endsWith(" ")) line += " ";
    lineX = x;
    lineY = y;
    penX = x;
    lastY = y;
  };
  const show = (s: string) => {
    const text = decodeText(s, font);
    line += text;
    penX += text.length * size() * 0.5;
  };

  while (lex.pos < content.length) {
    lex.skipWs();
    if (lex.pos >= content.length) break;
    const c = content[lex.pos]!;
    if (c === "/" || c === "(" || c === "<" || c === "[" || (c >= "0" && c <= "9") || c === "." || c === "-" || c === "+") {
      try {
        operands.push(lex.value());
      } catch {
        lex.pos++;
      }
      continue;
    }
    const op = /^[A-Za-z'"*]+/.exec(content.slice(lex.pos, lex.pos + 8))?.[0];
    if (!op) {
      lex.pos++;
      continue;
    }
    lex.pos += op.length;
    if (op === "BI") {
      // Inline image data is binary: skip to its end marker.
      const end = content.indexOf("EI", lex.pos);
      lex.pos = end < 0 ? content.length : end + 2;
      operands.length = 0;
      continue;
    }
    const num = (i: number) => (typeof operands[i] === "number" ? (operands[i] as number) : 0);
    switch (op) {
      case "BT":
        lineX = lineY = penX = 0;
        scale = 1;
        break;
      case "Tf":
        font = isName(operands[0]) ? fonts.get(operands[0].name) : undefined;
        tfSize = Math.abs(num(1)) || tfSize;
        break;
      case "TL":
        leading = num(0);
        break;
      case "Td":
        moveTo(lineX + num(0) * scale, lineY + num(1) * scale);
        break;
      case "TD":
        leading = -num(1);
        moveTo(lineX + num(0) * scale, lineY + num(1) * scale);
        break;
      case "Tm":
        scale = Math.hypot(num(2), num(3)) || 1;
        moveTo(num(4), num(5));
        break;
      case "T*":
        moveTo(lineX, lineY - (leading * scale || size() * 1.2));
        break;
      case "Tj":
        if (typeof operands[0] === "string") show(operands[0]);
        break;
      case "'":
      case '"':
        moveTo(lineX, lineY - (leading * scale || size() * 1.2));
        if (typeof operands.at(-1) === "string") show(operands.at(-1) as string);
        break;
      case "TJ": {
        const arr = operands[0];
        if (Array.isArray(arr)) {
          for (const part of arr) {
            if (typeof part === "string") show(part);
            // Big negative kerning is how many generators write a space.
            else if (typeof part === "number" && part < -180 && !line.endsWith(" ")) line += " ";
          }
        }
        break;
      }
    }
    operands.length = 0;
  }
  breakLine();
  return lines.join("\n");
}

export interface PdfText {
  pages: string[];
  /** Pages exist but carry (almost) no text: a scan. */
  scanned: boolean;
  title: string | null;
}

export function extractPdfText(buf: Buffer): PdfText {
  if (!buf.subarray(0, 1024).toString("latin1").includes("%PDF")) throw new PdfError("Not a PDF file");
  const doc = new PdfDocument(buf);
  const pages = doc.pages().map((page) => {
    const fonts = loadFonts(doc, page);
    const contents = doc.resolve(page.Contents);
    const refs = Array.isArray(contents) ? contents : page.Contents !== undefined ? [page.Contents] : [];
    const stream = refs.map((r) => doc.streamOf(r).toString("latin1")).join("\n");
    try {
      return contentToText(stream, fonts);
    } catch {
      return "";
    }
  });
  const chars = pages.join("").replace(/\s/g, "").length;
  const info = [...doc.objects.values()].map((o) => o.value).find((v) => isDict(v) && typeof v.Title === "string" && (v.Producer !== undefined || v.Creator !== undefined)) as
    | PdfDict
    | undefined;
  const title = info && typeof info.Title === "string" ? info.Title.trim() : "";
  return { pages, scanned: pages.length > 0 && chars < 20 * pages.length, title: title || null };
}
