import { rmSync } from "node:fs";
import { join } from "node:path";
import type { RouteDeps } from "../app.ts";
import { RAW } from "../app.ts";
import { AuthError, clearedCookie } from "../auth.ts";
import { HttpError, readJson, type Router } from "../http.ts";

export function accountRoutes(router: Router, deps: RouteDeps): void {
  const { store, auth, config } = deps;

  router
    .post("/api/me/password", async ({ req, user, res }) => {
      const body = await readJson(req);
      try {
        await auth.changePassword(user!.id, body.current, body.next);
      } catch (err) {
        if (err instanceof AuthError) throw new HttpError(400, err.message);
        throw err;
      }
      // Every session was revoked, this one included: sign in again.
      res.setHeader("set-cookie", clearedCookie(config.secureCookies));
      store.log(user!.id, "user", "password", "Changed the password");
      return { ok: true };
    })

    // Everything Paperpilot holds about the user, as one JSON file (GDPR right of access).
    .get("/api/me/export", ({ user, res }) => {
      const id = user!.id;
      const data = {
        exportedAt: new Date().toISOString(),
        user,
        documents: store.listDocuments(id).map((d) => store.getDocument(id, d.id)),
        deadlines: store.deadlines(id, { status: "all" }),
        reminders: store.reminders(id),
        letters: store.letters(id),
        suggestions: store.suggestions(id, "all"),
        agentRuns: store.runs(id, 1000).map((r) => store.getRun(id, r.id)),
        activity: store.activity(id, 10_000),
      };
      const body = JSON.stringify(data, null, 2);
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="paperpilot-export-${new Date().toISOString().slice(0, 10)}.json"`,
        "cache-control": "private, no-store",
      });
      res.end(body);
      return RAW;
    })

    // Deletes the account, every row (cascades) and every stored file.
    .delete("/api/me", async ({ req, user, res }) => {
      const body = await readJson(req);
      try {
        await auth.login(user!.email, body.password);
      } catch {
        throw new HttpError(400, "Enter your password to delete your account.");
      }
      auth.deleteUser(user!.id);
      rmSync(join(config.filesDir, String(user!.id)), { recursive: true, force: true });
      res.setHeader("set-cookie", clearedCookie(config.secureCookies));
      return { ok: true };
    });
}
