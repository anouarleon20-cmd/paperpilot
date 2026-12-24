// Dense embeddings. Strata ships an offline embedder so it works with no
// model and no network; any OpenAI-compatible /embeddings endpoint (Ollama,
// LM Studio, vLLM, Voyage...) can replace it via STRATA_EMBED_URL.

import { conceptFor, tokenize } from "./text.ts";

export interface Embedder {
  /** Stable id stored with the index; changing embedder forces a re-index. */
  readonly id: string;
  embed(texts: string[]): Promise<Float32Array[]>;
}

/** FNV-1a, 32-bit. */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function normalize(v: Float32Array): Float32Array {
  let sum = 0;
  for (const x of v) sum += x * x;
  const n = Math.sqrt(sum);
  if (n > 0) for (let i = 0; i < v.length; i++) v[i]! /= n;
  return v;
}

export function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) dot += a[i]! * b[i]!;
  return dot; // inputs are unit vectors
}

/**
 * Signed feature hashing of three feature families:
 *   - stemmed words (exact vocabulary),
 *   - concept ids ("login" and "authentication" share `c:auth`),
 *   - character 4-grams (typos, inflections and partial identifiers).
 * It is lexical at heart, so it complements BM25 mostly through the concept
 * and n-gram features. A learned model does better; the eval report shows by how much.
 */
export class HashingEmbedder implements Embedder {
  readonly id: string;
  readonly dims: number;

  constructor(dims = 512) {
    this.dims = dims;
    this.id = `hashing-v1-${dims}`;
  }

  embedOne(text: string): Float32Array {
    const v = new Float32Array(this.dims);
    const add = (feature: string, weight: number) => {
      const h = fnv1a(feature);
      v[h % this.dims]! += h & 0x80000000 ? -weight : weight;
    };
    const counts = new Map<string, number>();
    for (const t of tokenize(text)) counts.set(t, (counts.get(t) ?? 0) + 1);
    for (const [term, tf] of counts) {
      const w = 1 + Math.log(tf);
      add(`w:${term}`, w);
      const concept = conceptFor(term);
      if (concept) add(`c:${concept}`, 0.9 * w);
      if (term.length >= 5) {
        const padded = `^${term}$`;
        for (let i = 0; i + 4 <= padded.length; i++) add(`g:${padded.slice(i, i + 4)}`, 0.25 * w);
      }
    }
    return normalize(v);
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    return texts.map((t) => this.embedOne(t));
  }
}

export class EmbedError extends Error {}

/** Any server speaking the OpenAI embeddings wire format. */
export class RemoteEmbedder implements Embedder {
  readonly id: string;
  private readonly url: string;
  private readonly model: string;
  private readonly key: string | undefined;
  private readonly batch: number;

  constructor(url: string, model: string, key?: string, batch = 64) {
    this.url = url.replace(/\/+$/, "") + (url.endsWith("/embeddings") ? "" : "/embeddings");
    this.model = model;
    this.key = key || undefined;
    this.batch = batch;
    this.id = `remote:${model}`;
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    const out: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += this.batch) {
      const input = texts.slice(i, i + this.batch).map((t) => t.slice(0, 8000));
      const res = await fetch(this.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...(this.key ? { authorization: `Bearer ${this.key}` } : {}) },
        body: JSON.stringify({ model: this.model, input }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) throw new EmbedError(`Embedding request failed: ${res.status} ${await res.text().catch(() => "")}`.trim());
      const json = (await res.json()) as { data?: { index: number; embedding: number[] }[] };
      if (!Array.isArray(json.data) || json.data.length !== input.length) throw new EmbedError("Embedding response did not match the request.");
      for (const row of [...json.data].sort((a, b) => a.index - b.index)) out.push(normalize(Float32Array.from(row.embedding)));
    }
    return out;
  }
}

export function createEmbedder(env: { url?: string; model?: string; key?: string }): Embedder {
  if (env.url && env.model) return new RemoteEmbedder(env.url, env.model, env.key);
  return new HashingEmbedder();
}
