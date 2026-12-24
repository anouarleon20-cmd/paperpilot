// Turns an uploaded file into pages of text. PDFs go through pdf.ts; DOCX
// is unzipped with a small zip reader; emails are decoded from MIME; images
// are kept for the vision model (see ai/vision in the ingest pipeline).

import { inflateRawSync } from "node:zlib";
import { extractPdfText } from "./pdf.ts";

export interface ParsedFile {
  pages: string[];
  title: string | null;
  kind: "pdf" | "docx" | "email" | "text" | "image";
  /** No text layer: needs OCR or a vision model. */
  needsVision: boolean;
}

export class UnsupportedFile extends Error {}

export const ACCEPTED: Record<string, string> = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".eml": "message/rfc822",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

export function sniffMime(buf: Buffer, filename: string): string {
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return ACCEPTED[".pdf"]!;
  if (buf[0] === 0x89 && buf.subarray(1, 4).toString("latin1") === "PNG") return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
  if (buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  const ext = /\.[a-z0-9]+$/i.exec(filename)?.[0]?.toLowerCase() ?? "";
  if (buf.subarray(0, 2).toString("latin1") === "PK" && ext === ".docx") return ACCEPTED[".docx"]!;
  if (ext === ".eml" || /^(Received|From|Return-Path|MIME-Version|Subject|Date|To):/im.test(buf.subarray(0, 2000).toString("utf8"))) return "message/rfc822";
  if (ext === ".txt" || ext === ".md") return ACCEPTED[ext]!;
  throw new UnsupportedFile(`Unsupported file type${ext ? ` (${ext})` : ""}. Upload PDF, DOCX, EML, TXT or an image.`);
}

export function parseFile(buf: Buffer, mime: string): ParsedFile {
  if (mime === "application/pdf") {
    const pdf = extractPdfText(buf);
    return { pages: pdf.pages, title: pdf.title, kind: "pdf", needsVision: pdf.scanned };
  }
  if (mime.startsWith("image/")) return { pages: [""], title: null, kind: "image", needsVision: true };
  if (mime === ACCEPTED[".docx"]) return { ...parseDocx(buf), kind: "docx", needsVision: false };
  if (mime === "message/rfc822") return { ...parseEmail(buf.toString("utf8")), kind: "email", needsVision: false };
  const text = buf.toString("utf8").replace(/\r\n/g, "\n");
  return { pages: text.split("\f").map((p) => p.trim()), title: null, kind: "text", needsVision: false };
}

// ── zip / docx ──────────────────────────────────────────────────────────

/** Reads one entry from a zip archive via its central directory. */
export function readZipEntry(buf: Buffer, name: string): Buffer | null {
  // End of central directory: the last 0x06054b50 signature.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new UnsupportedFile("Not a valid DOCX (zip) file.");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count && p + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const entry = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    if (entry === name) {
      const lNameLen = buf.readUInt16LE(local + 26);
      const lExtraLen = buf.readUInt16LE(local + 28);
      const start = local + 30 + lNameLen + lExtraLen;
      const data = buf.subarray(start, start + compSize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return inflateRawSync(data);
      throw new UnsupportedFile(`Unsupported zip compression method ${method}.`);
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export const decodeXml = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (XML_ENTITIES[e] ?? m),
  );

export function parseDocx(buf: Buffer): { pages: string[]; title: string | null } {
  const xml = readZipEntry(buf, "word/document.xml")?.toString("utf8");
  if (!xml) throw new UnsupportedFile("This DOCX has no document body.");
  const pages: string[] = [];
  let current: string[] = [];
  for (const para of xml.split(/<\/w:p>/)) {
    const pageBreak = /<w:br [^>]*w:type="page"|<w:lastRenderedPageBreak\/>/.test(para);
    if (pageBreak && current.length) {
      pages.push(current.join("\n"));
      current = [];
    }
    const text = [...para.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>/g)]
      .map((m) => (m[0].startsWith("<w:tab") ? "\t" : m[0].startsWith("<w:br") ? "\n" : decodeXml(m[1]!)))
      .join("");
    if (text.trim()) current.push(text.trim());
  }
  if (current.length || pages.length === 0) pages.push(current.join("\n"));
  const core = readZipEntry(buf, "docProps/core.xml")?.toString("utf8");
  const title = core ? decodeXml(/<dc:title>([^<]*)<\/dc:title>/.exec(core)?.[1] ?? "").trim() : "";
  return { pages, title: title || null };
}

// ── email ───────────────────────────────────────────────────────────────

function decodeQuotedPrintable(s: string, charset: string): string {
  const bytes = Buffer.from(
    s.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))),
    "latin1",
  );
  return decodeCharset(bytes, charset);
}

function decodeCharset(bytes: Buffer, charset: string): string {
  try {
    return new TextDecoder(charset || "utf-8").decode(bytes);
  } catch {
    return bytes.toString("utf8");
  }
}

/** RFC 2047 encoded words in headers: =?utf-8?Q?...?= and =?utf-8?B?...?= */
export function decodeHeader(v: string): string {
  return v.replace(/=\?([^?]+)\?([QqBb])\?([^?]*)\?=/g, (_, cs: string, enc: string, data: string) =>
    enc.toUpperCase() === "B" ? decodeCharset(Buffer.from(data, "base64"), cs) : decodeQuotedPrintable(data.replace(/_/g, " "), cs),
  );
}

interface MimePart {
  headers: Record<string, string>;
  body: string;
}

function splitPart(raw: string): MimePart {
  const idx = raw.search(/\r?\n\r?\n/);
  const head = idx < 0 ? raw : raw.slice(0, idx);
  const body = idx < 0 ? "" : raw.slice(idx).replace(/^\r?\n\r?\n/, "");
  const headers: Record<string, string> = {};
  for (const line of head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return { headers, body };
}

function partText(part: MimePart): string | null {
  const type = part.headers["content-type"] ?? "text/plain";
  const charset = /charset="?([^";]+)"?/i.exec(type)?.[1] ?? "utf-8";
  const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
  if (/^multipart\//i.test(type) && boundary) {
    const parts = part.body.split(`--${boundary}`).slice(1).filter((p) => !p.startsWith("--")).map((p) => splitPart(p.replace(/^\r?\n/, "")));
    // Prefer plain text; fall back to HTML.
    const texts = parts.map((p) => ({ p, t: partText(p) })).filter((x) => x.t !== null);
    const plain = texts.find((x) => /text\/plain/i.test(x.p.headers["content-type"] ?? "text/plain"));
    return (plain ?? texts[0])?.t ?? null;
  }
  if (!/^text\//i.test(type)) return null;
  const enc = (part.headers["content-transfer-encoding"] ?? "").toLowerCase();
  let text = enc === "base64" ? decodeCharset(Buffer.from(part.body.replace(/\s+/g, ""), "base64"), charset) : enc === "quoted-printable" ? decodeQuotedPrintable(part.body, charset) : part.body;
  if (/text\/html/i.test(type)) text = htmlToText(text);
  return text.replace(/\r\n/g, "\n").trim();
}

export function htmlToText(html: string): string {
  return decodeXml(
    html
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " "),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

export function parseEmail(raw: string): { pages: string[]; title: string | null } {
  const msg = splitPart(raw);
  const subject = decodeHeader(msg.headers.subject ?? "").trim();
  const header = [`From: ${decodeHeader(msg.headers.from ?? "")}`, `Date: ${msg.headers.date ?? ""}`, `Subject: ${subject}`].join("\n");
  return { pages: [`${header}\n\n${partText(msg) ?? ""}`.trim()], title: subject || null };
}
