// Composes the HTTP app: middleware (security headers, CSRF, sessions) and
// one route module per area.

import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Ai } from "./ai.ts";
import type { AgentRunner } from "./agent/runner.ts";
import { Auth, parseCookies, RateLimiter, SESSION_COOKIE } from "./auth.ts";
import type { Config } from "./config.ts";
import { checkCsrf, HttpError, Router, SECURITY_HEADERS, sendJson, serveStatic } from "./http.ts";
import type { Embedder } from "./search/embed.ts";
import type { Store } from "./store.ts";
import { authRoutes } from "./routes/auth.ts";
import { accountRoutes } from "./routes/account.ts";
import { agentRoutes } from "./routes/agent.ts";
import { documentRoutes } from "./routes/documents.ts";
import { planningRoutes } from "./routes/planning.ts";

export interface AppDeps {
  config: Config;
  store: Store;
  auth: Auth;
  embedder: Embedder;
  ai: Ai | null;
  runner: AgentRunner;
  webRoot?: string;
}

/** Marker for handlers that wrote their own response (streams, downloads). */
export const RAW = Symbol("raw");

export interface RouteDeps extends AppDeps {
  loginLimiter: RateLimiter;
}

export function createApp(deps: AppDeps): Server {
  const webRoot = deps.webRoot ?? join(fileURLToPath(new URL("..", import.meta.url)), "web", "dist");
  const router = new Router();
  const routeDeps: RouteDeps = { ...deps, loginLimiter: new RateLimiter(10, 15 * 60_000) };
  for (const register of [authRoutes, accountRoutes, documentRoutes, agentRoutes, planningRoutes]) register(router, routeDeps);

  return createServer(async (req, res) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (!url.pathname.startsWith("/api/")) {
        if (req.method === "GET" && (await serveStatic(webRoot, url.pathname, res))) return;
        throw new HttpError(404, "Not found");
      }
      checkCsrf(req);
      const match = router.match(req.method ?? "GET", url.pathname);
      if (!match) throw new HttpError(404, "Not found");
      if ("allowed" in match) {
        res.setHeader("allow", match.allowed.join(", "));
        throw new HttpError(405, "Method not allowed");
      }
      const user = deps.auth.userForToken(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
      if (!match.route.public && !user) throw new HttpError(401, "Please sign in.");
      const ip = req.socket.remoteAddress ?? "unknown";
      const result = await match.route.handler({ req, res, url, params: match.params, user, ip });
      if (result !== RAW && !res.headersSent) sendJson(res, 200, result ?? { ok: true });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error(err);
      if (!res.headersSent) sendJson(res, status, { error: status === 500 ? "Something went wrong on our side." : (err as Error).message });
      else res.end();
    }
  });
}
