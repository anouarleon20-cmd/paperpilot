import type { RouteDeps } from "../app.ts";
import { AuthError, clearedCookie, parseCookies, SESSION_COOKIE, sessionCookie } from "../auth.ts";
import { HttpError, readJson, type Ctx, type Router } from "../http.ts";

export function authRoutes(router: Router, deps: RouteDeps): void {
  const { auth, config, loginLimiter, ai, runner } = deps;

  const signIn = (ctx: Ctx, userId: number) => {
    const { token, expires } = auth.createSession(userId);
    ctx.res.setHeader("set-cookie", sessionCookie(token, expires, config.secureCookies));
  };
  const limited = (ctx: Ctx, email: unknown) => {
    const wait = Math.max(loginLimiter.check(`ip:${ctx.ip}`), loginLimiter.check(`email:${String(email).toLowerCase()}`));
    if (wait) throw new HttpError(429, `Too many attempts. Try again in ${Math.ceil(wait / 60)} minutes.`);
  };
  const authError = (err: unknown) => {
    if (err instanceof AuthError) throw new HttpError(400, err.message);
    throw err;
  };

  router
    .public("GET", "/api/health", () => ({ ok: true, agent: runner.defaultEngine, model: ai?.model ?? null }))

    .public("POST", "/api/auth/register", async (ctx) => {
      const body = await readJson(ctx.req);
      limited(ctx, body.email);
      const user = await auth.register(body.email, body.password, body.name).catch(authError);
      signIn(ctx, user!.id);
      deps.store.log(user!.id, "user", "register", "Created the account");
      return { user };
    })

    .public("POST", "/api/auth/login", async (ctx) => {
      const body = await readJson(ctx.req);
      limited(ctx, body.email);
      const user = await auth.login(body.email, body.password).catch(authError);
      signIn(ctx, user!.id);
      return { user };
    })

    .public("POST", "/api/auth/logout", (ctx) => {
      auth.destroySession(parseCookies(ctx.req.headers.cookie)[SESSION_COOKIE]);
      ctx.res.setHeader("set-cookie", clearedCookie(config.secureCookies));
      return { ok: true };
    })

    .public("GET", "/api/me", (ctx) => ({ user: ctx.user, agent: runner.defaultEngine, model: ai?.model ?? null }));
}
