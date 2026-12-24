// Upload pipeline: store the file, extract its text, understand it, index
// it, derive deadlines and let the autopilot propose actions.

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DocumentDetail } from "../shared/types.ts";
import type { Ai } from "./ai.ts";
import { runAutopilot } from "./autopilot.ts";
import { parseFile, sniffMime } from "./docs/parse.ts";
import { classify, deriveDeadlines, extractFields, findIssuer, issuedOn, monthlyCost, summarize, type Page } from "./extract/fields.ts";
import { detectLanguage } from "./extract/parsers.ts";
import type { Embedder } from "./search/embed.ts";
import { indexDocument } from "./search/index.ts";
import type { Store } from "./store.ts";

export const MAX_UPLOAD = 20 * 1024 * 1024;

export interface IngestDeps {
  store: Store;
  embedder: Embedder;
  ai: Ai | null;
  filesDir: string;
}

export class DuplicateDocument extends Error {
  readonly documentId: number;
  constructor(id: number) {
    super("You already uploaded this file.");
    this.documentId = id;
  }
}

const safeName = (s: string) => s.replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "document";
const titleFrom = (filename: string) =>
  filename
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^./, (c) => c.toUpperCase()) || "Untitled document";

/** Stores the upload and creates the document row; processing happens in `processDocument`. */
export function saveUpload(deps: IngestDeps, userId: number, filename: string, data: Buffer): number {
  const mime = sniffMime(data, filename); // throws UnsupportedFile
  const sha = createHash("sha256").update(data).digest("hex");
  const existing = deps.store.findBySha(userId, sha);
  if (existing) throw new DuplicateDocument(existing);
  const dir = join(deps.filesDir, String(userId));
  mkdirSync(dir, { recursive: true });
  const storage = join(dir, `${sha}${/\.[a-z0-9]+$/i.exec(filename)?.[0]?.toLowerCase() ?? ""}`);
  writeFileSync(storage, data, { mode: 0o600 });
  const id = deps.store.createDocument(userId, { title: titleFrom(safeName(filename)), filename: safeName(filename), mime, size: data.length, sha256: sha, storage });
  deps.store.log(userId, "user", "upload", `Uploaded ${safeName(filename)}`);
  return id;
}

export async function processDocument(deps: IngestDeps, userId: number, id: number, data: Buffer): Promise<DocumentDetail> {
  const { store, ai } = deps;
  const doc = store.getDocument(userId, id)!;
  try {
    const parsed = parseFile(data, doc.mime);
    let pages: Page[] = parsed.pages.map((text, i) => ({ page: i + 1, text }));
    if (parsed.needsVision && ai) pages = await ai.transcribe(data, doc.mime, pages.length);

    const text = pages.map((p) => p.text).join("\n");
    let fields = extractFields(pages);
    let docType = classify(text);
    let issuer = findIssuer(pages, parsed.title);
    if (ai && text.trim()) {
      // The model reads the document; the rules' answer is kept if it fails.
      const better = await ai.extract(pages).catch((err: Error) => {
        store.log(userId, "system", "ai_error", `Claude extraction failed for ${doc.title}: ${err.message}`);
        return null;
      });
      if (better) ({ fields, docType, issuer } = { fields: better.fields, docType: better.docType, issuer: better.issuer ?? issuer });
    }
    const title = parsed.title && parsed.title.length < 80 && !/^(document|untitled|microsoft word)/i.test(parsed.title) ? parsed.title : doc.title;
    store.updateDocument(userId, id, {
      title,
      docType,
      issuer,
      issuedOn: issuedOn(fields),
      language: detectLanguage(text),
      pages,
      fields,
      summary: summarize(docType, fields, issuer, pages),
      monthlyCost: monthlyCost(fields, docType),
      // Stays "processing" until the index and deadlines exist too.
      status: "processing",
      error: parsed.needsVision && !ai ? "No text layer (scanned). Enable Claude to read scans." : null,
    });
    await indexDocument(store, deps.embedder, userId, id, title, pages);
    store.replaceDeadlines(userId, id, deriveDeadlines(docType, fields, issuer));
    store.updateDocument(userId, id, { status: "ready" });
    const ready = store.getDocument(userId, id)!;
    const suggested = runAutopilot(store, userId, ready);
    store.log(userId, "system", "processed", `Read ${title}: ${ready.summary}${suggested ? ` (${suggested} suggestion${suggested > 1 ? "s" : ""})` : ""}`);
    return ready;
  } catch (err) {
    store.updateDocument(userId, id, { status: "failed", error: (err as Error).message.slice(0, 300) });
    store.log(userId, "system", "failed", `Could not read ${doc.title}: ${(err as Error).message}`);
    return store.getDocument(userId, id)!;
  }
}

export async function ingest(deps: IngestDeps, userId: number, filename: string, data: Buffer): Promise<DocumentDetail> {
  const id = saveUpload(deps, userId, filename, data);
  return processDocument(deps, userId, id, data);
}
