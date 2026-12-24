// Per-user hybrid search over document passages: BM25 with bilingual
// concept expansion plus dense vectors, fused with Reciprocal Rank Fusion.

import type { Passage } from "../../shared/types.ts";
import type { NewChunk, Store } from "../store.ts";
import { cosine, type Embedder } from "./embed.ts";
import { expandQuery, termFrequencies, tokenize } from "./text.ts";

const CHUNK_CHARS = 700;
const OVERLAP = 120;
const RRF_K = 60;

/** Splits each page into overlapping passages on paragraph or sentence boundaries. */
export function chunkPages(pages: { page: number; text: string }[]): { page: number; text: string }[] {
  const out: { page: number; text: string }[] = [];
  for (const { page, text } of pages) {
    const clean = text.trim();
    if (!clean) continue;
    if (clean.length <= CHUNK_CHARS) {
      out.push({ page, text: clean });
      continue;
    }
    let start = 0;
    while (start < clean.length) {
      let end = Math.min(clean.length, start + CHUNK_CHARS);
      if (end < clean.length) {
        const para = clean.lastIndexOf("\n", end);
        const sentence = clean.lastIndexOf(". ", end);
        const cut = Math.max(para, sentence + 1);
        if (cut > start + CHUNK_CHARS / 2) end = cut;
      }
      out.push({ page, text: clean.slice(start, end).trim() });
      if (end >= clean.length) break;
      start = Math.max(end - OVERLAP, start + 1);
    }
  }
  return out;
}

export async function indexDocument(store: Store, embedder: Embedder, userId: number, documentId: number, title: string, pages: { page: number; text: string }[]): Promise<number> {
  const passages = chunkPages(pages);
  // The title is prepended so "my energy contract" finds every passage of it.
  const vectors = await embedder.embed(passages.map((p) => `${title}\n${p.text}`));
  const chunks: NewChunk[] = passages.map((p, i) => {
    const tokens = tokenize(`${title} ${p.text}`);
    return { page: p.page, text: p.text, terms: termFrequencies(tokens), length: tokens.length, vector: vectors[i]! };
  });
  store.replaceChunks(userId, documentId, chunks);
  return chunks.length;
}

function bm25(store: Store, userId: number, weights: Map<string, number>): Map<number, number> {
  const { docs, avgLength } = store.corpusStats(userId);
  const scores = new Map<number, number>();
  if (!docs) return scores;
  for (const [term, w] of weights) {
    const postings = store.postings(userId, term);
    if (!postings.length) continue;
    const idf = Math.log(1 + (docs - postings.length + 0.5) / (postings.length + 0.5));
    for (const p of postings) {
      const norm = p.tf + 1.2 * (0.25 + (0.75 * p.length) / (avgLength || 1));
      scores.set(p.chunkId, (scores.get(p.chunkId) ?? 0) + w * idf * ((p.tf * 2.2) / norm));
    }
  }
  return scores;
}

export interface SearchOptions {
  k?: number;
  documentIds?: number[];
  /** At most this many passages from one document. */
  perDocument?: number;
}

export async function searchPassages(store: Store, embedder: Embedder, userId: number, query: string, opts: SearchOptions = {}): Promise<Passage[]> {
  const k = opts.k ?? 8;
  const perDoc = opts.perDocument ?? 3;
  const rank = (m: Map<number, number>) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 50);

  const lexical = rank(bm25(store, userId, expandQuery(tokenize(query))));
  const [qv] = await embedder.embed([query]);
  const dense = new Map<number, number>();
  for (const { id, vector } of store.vectors(userId, opts.documentIds)) {
    const s = cosine(qv!, vector);
    if (s > 0) dense.set(id, s);
  }
  const denseRanked = rank(dense);

  const fused = new Map<number, number>();
  lexical.forEach(([id], i) => fused.set(id, (fused.get(id) ?? 0) + 1 / (RRF_K + i + 1)));
  denseRanked.forEach(([id], i) => fused.set(id, (fused.get(id) ?? 0) + 1 / (RRF_K + i + 1)));
  const ordered = [...fused].sort((a, b) => b[1] - a[1]);

  const allowed = opts.documentIds ? new Set(opts.documentIds) : null;
  const chunks = new Map(store.chunks(userId, ordered.slice(0, 80).map(([id]) => id)).map((c) => [c.id, c]));
  const perDocCount = new Map<number, number>();
  const out: Passage[] = [];
  for (const [id, score] of ordered) {
    const c = chunks.get(id);
    if (!c || (allowed && !allowed.has(c.documentId))) continue;
    const n = perDocCount.get(c.documentId) ?? 0;
    if (n >= perDoc) continue;
    perDocCount.set(c.documentId, n + 1);
    out.push({ chunkId: id, documentId: c.documentId, documentTitle: c.documentTitle, page: c.page, text: c.text, score });
    if (out.length >= k) break;
  }
  return out;
}
