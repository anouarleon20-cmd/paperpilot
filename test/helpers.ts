import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plannerEngine } from "../server/agent/planner.ts";
import { AgentRunner } from "../server/agent/runner.ts";
import { createApp } from "../server/app.ts";
import { Auth } from "../server/auth.ts";
import { loadConfig } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { HashingEmbedder } from "../server/search/embed.ts";
import { Store } from "../server/store.ts";

/** Boots the full app on a random port with an in-memory database. */
export async function startApp() {
  const db = openDb(":memory:");
  const store = new Store(db);
  const embedder = new HashingEmbedder();
  const runner = new AgentRunner(store, embedder, { planner: plannerEngine() });
  const config = { ...loadConfig({}), filesDir: mkdtempSync(join(tmpdir(), "pp-files-")) };
  const server = createApp({ config, store, auth: new Auth(db), embedder, ai: null, runner });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { server, base, store, runner, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** A tiny cookie-keeping client, like a browser tab. */
export function client(base: string) {
  let cookie = "";
  return async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const isBuffer = body instanceof Uint8Array;
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined && !isBuffer ? { "content-type": "application/json" } : {}),
        ...(method !== "GET" ? { "x-paperpilot": "1" } : {}),
        ...(cookie ? { cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : isBuffer ? (body as unknown as BodyInit) : JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    const type = res.headers.get("content-type") ?? "";
    return { status: res.status, headers: res.headers, data: type.includes("json") ? ((await res.json()) as any) : type.startsWith("text/") ? await res.text() : (Buffer.from(await res.arrayBuffer()) as any) };
  };
}
