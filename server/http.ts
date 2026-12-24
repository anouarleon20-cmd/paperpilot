// HTTP toolkit: router with :params, JSON and raw bodies, server-sent
// events, static files, and the security headers every response carries.

import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import type { User } from "../shared/types.ts";

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
  /** Set by the auth middleware for routes that need a signed-in user. */
  user: User | null;
  ip: string;
}

export type Handler = (ctx: Ctx) => unknown | Promise<unknown>;

interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  handler: Handler;
  public: boolean;
}

export class Router {
  private readonly routes: Route[] = [];

  private add(method: string, path: string, handler: Handler, isPublic: boolean): this {
    const keys: string[] = [];
    const source = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/:(\w+)/g, (_, k: string) => {
      keys.push(k);
      return "([^/]+)";
    });
    this.routes.push({ method, pattern: new RegExp(`^${source}/?$`), keys, handler, public: isPublic });
    return this;
  }

  get(path: string, h: Handler) {
    return this.add("GET", path, h, false);
  }
  post(path: string, h: Handler) {
    return this.add("POST", path, h, false);
  }
  patch(path: string, h: Handler) {
    return this.add("PATCH", path, h, false);
  }
  delete(path: string, h: Handler) {
    return this.add("DELETE", path, h, false);
  }
  /** Routes reachable without a session (sign-in, health). */
  public(method: "GET" | "POST", path: string, h: Handler) {
    return this.add(method, path, h, true);
  }

  match(method: string, pathname: string): { route: Route; params: Record<string, string> } | { allowed: string[] } | null {
    const allowed: string[] = [];
    for (const r of this.routes) {
      const m = r.pattern.exec(pathname);
      if (!m) continue;
      if (r.method !== method) {
        allowed.push(r.method);
        continue;
      }
      return { route: r, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1]!)])) };
    }
    return allowed.length ? { allowed } : null;
  }
}

export const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy": "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-opener-policy": "same-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

export function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
  res.end(body);
}

export async function readRaw(req: IncomingMessage, limit: number): Promise<Buffer> {
  if (Number(req.headers["content-length"] ?? 0) > limit) throw new HttpError(413, `Files are limited to ${Math.round(limit / 1048576)} MB.`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, `Files are limited to ${Math.round(limit / 1048576)} MB.`);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

export async function readJson(req: IncomingMessage, limit = 64_000): Promise<Record<string, unknown>> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) throw new HttpError(415, "Expected application/json");
  const raw = await readRaw(req, limit);
  if (raw.length === 0) return {};
  try {
    const v: unknown = JSON.parse(raw.toString("utf8"));
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Malformed JSON body");
  }
}

export function openSse(res: ServerResponse) {
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no" });
  res.write(": connected\n\n");
  let closed = false;
  const heartbeat = setInterval(() => !closed && res.write(": ping\n\n"), 15_000);
  res.on("close", () => {
    closed = true;
    clearInterval(heartbeat);
  });
  return {
    send(event: string, data: unknown) {
      if (!closed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    end() {
      clearInterval(heartbeat);
      if (!closed) res.end();
    },
    get closed() {
      return closed;
    },
  };
}

/**
 * CSRF defence for cookie sessions: state-changing requests must come from
 * our own origin and carry a custom header, which cross-site forms cannot set.
 */
export function checkCsrf(req: IncomingMessage): void {
  if (req.method === "GET" || req.method === "HEAD") return;
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin && host && new URL(origin).host !== host) throw new HttpError(403, "Cross-origin request blocked");
  if (req.headers["x-paperpilot"] !== "1") throw new HttpError(403, "Missing X-Paperpilot header");
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

export async function serveStatic(root: string, pathname: string, res: ServerResponse): Promise<boolean> {
  let rel: string;
  try {
    rel = normalize(decodeURIComponent(pathname)).replace(/^[/\\]+/, "");
  } catch {
    return false;
  }
  let file = join(root, rel);
  if (file !== root && !file.startsWith(root + sep)) return false;
  let info = await stat(file).catch(() => null);
  if (info?.isDirectory()) {
    file = join(file, "index.html");
    info = await stat(file).catch(() => null);
  }
  if (!info && !extname(rel)) {
    file = join(root, "index.html");
    info = await stat(file).catch(() => null);
  }
  if (!info?.isFile()) return false;
  const ext = extname(file);
  res.writeHead(200, { "content-type": TYPES[ext] ?? "application/octet-stream", "content-length": info.size, "cache-control": ext === ".html" ? "no-store" : "no-cache" });
  res.end(await readFile(file));
  return true;
}

export const int = (v: string | undefined, name = "id"): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, `Invalid ${name}`);
  return n;
};
