import type { DeadlineStatus } from "../../shared/types.ts";
import type { RouteDeps } from "../app.ts";
import { RAW } from "../app.ts";
import { runTool, toolContext, ToolError } from "../agent/tools.ts";
import { textToPdf } from "../docs/pdfwrite.ts";
import { HttpError, int, readJson, type Router } from "../http.ts";
import { toIcs } from "../ics.ts";

const isoDate = (v: unknown, name = "date"): string => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw new HttpError(400, `${name} must be YYYY-MM-DD`);
  return v;
};
const text = (v: unknown, name: string, max: number): string => {
  if (typeof v !== "string" || !v.trim()) throw new HttpError(400, `${name} is required`);
  return v.trim().slice(0, max);
};

export function planningRoutes(router: Router, deps: RouteDeps): void {
  const { store, embedder } = deps;

  router
    // ── deadlines ──
    .get("/api/deadlines", ({ user, url }) => {
      const status = (url.searchParams.get("status") ?? "all") as DeadlineStatus | "all";
      return store.deadlines(user!.id, { status });
    })
    .patch("/api/deadlines/:id", async ({ req, user, params }) => {
      const body = await readJson(req);
      if (!["open", "done", "dismissed"].includes(String(body.status))) throw new HttpError(400, "status must be open, done or dismissed");
      if (!store.setDeadlineStatus(user!.id, int(params.id), body.status as DeadlineStatus)) throw new HttpError(404, "Deadline not found");
      store.log(user!.id, "user", "deadline", `Marked deadline ${String(body.status)}`);
      return { ok: true };
    })

    // ── reminders ──
    .get("/api/reminders", ({ user }) => store.reminders(user!.id))
    .post("/api/reminders", async ({ req, user }) => {
      const body = await readJson(req);
      const documentId = body.documentId === null || body.documentId === undefined ? null : int(String(body.documentId), "documentId");
      if (documentId && !store.getDocument(user!.id, documentId)) throw new HttpError(404, "Document not found");
      return store.createReminder(user!.id, { title: text(body.title, "title", 140), date: isoDate(body.date), note: typeof body.note === "string" ? body.note.slice(0, 500) : "", documentId, createdBy: "user" });
    })
    .patch("/api/reminders/:id", async ({ req, user, params }) => {
      const body = await readJson(req);
      const ok = store.updateReminder(user!.id, int(params.id), {
        done: typeof body.done === "boolean" ? body.done : undefined,
        title: body.title === undefined ? undefined : text(body.title, "title", 140),
        date: body.date === undefined ? undefined : isoDate(body.date),
      });
      if (!ok) throw new HttpError(404, "Reminder not found");
      return { ok: true };
    })
    .delete("/api/reminders/:id", ({ user, params }) => {
      if (!store.deleteReminder(user!.id, int(params.id))) throw new HttpError(404, "Reminder not found");
      return { ok: true };
    })

    // ── letters ──
    .get("/api/letters", ({ user }) => store.letters(user!.id))
    .get("/api/letters/:id", ({ user, params }) => store.getLetter(user!.id, int(params.id)) ?? Promise.reject(new HttpError(404, "Letter not found")))
    .patch("/api/letters/:id", async ({ req, user, params }) => {
      const body = await readJson(req, 64_000);
      const letter = store.updateLetter(user!.id, int(params.id), {
        title: body.title === undefined ? undefined : text(body.title, "title", 200),
        body: body.body === undefined ? undefined : text(body.body, "body", 20_000),
        recipient: body.recipient === undefined ? undefined : String(body.recipient).slice(0, 200),
        status: body.status === "sent" || body.status === "draft" ? body.status : undefined,
      });
      if (!letter) throw new HttpError(404, "Letter not found");
      if (body.status === "sent") store.log(user!.id, "user", "letter", `Marked "${letter.title}" as sent`);
      return letter;
    })
    .delete("/api/letters/:id", ({ user, params }) => {
      if (!store.deleteLetter(user!.id, int(params.id))) throw new HttpError(404, "Letter not found");
      return { ok: true };
    })
    .get("/api/letters/:id/pdf", ({ user, params, res }) => {
      const letter = store.getLetter(user!.id, int(params.id));
      if (!letter) throw new HttpError(404, "Letter not found");
      const pdf = textToPdf(letter.body, letter.title);
      res.writeHead(200, {
        "content-type": "application/pdf",
        "content-length": pdf.length,
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(letter.title.replace(/[^\p{L}\p{N} -]+/gu, "").trim() || "letter")}.pdf`,
        "cache-control": "private, no-store",
      });
      res.end(pdf);
      return RAW;
    })

    // ── autopilot suggestions: one click is the approval ──
    .get("/api/suggestions", ({ user }) => store.suggestions(user!.id))
    .post("/api/suggestions/:id/accept", async ({ user, params }) => {
      const suggestion = store.suggestions(user!.id).find((s) => s.id === int(params.id));
      if (!suggestion) throw new HttpError(404, "Suggestion not found or already handled");
      let result = null;
      if (suggestion.tool !== "none") {
        try {
          result = await runTool(suggestion.tool, suggestion.input, toolContext(store, embedder, user!));
        } catch (err) {
          if (err instanceof ToolError) throw new HttpError(400, err.message);
          throw err;
        }
      }
      store.setSuggestionStatus(user!.id, suggestion.id, "accepted");
      store.log(user!.id, "user", "accept", `Accepted: ${suggestion.title}`);
      return { suggestion: { ...suggestion, status: "accepted" }, result: result?.data ?? null };
    })
    .post("/api/suggestions/:id/dismiss", ({ user, params }) => {
      if (!store.setSuggestionStatus(user!.id, int(params.id), "dismissed")) throw new HttpError(404, "Suggestion not found or already handled");
      return { ok: true };
    })

    // ── calendar ──
    .get("/api/calendar.ics", ({ user, res, req }) => {
      const ics = toIcs(store.deadlines(user!.id, { status: "open" }), store.reminders(user!.id), { host: req.headers.host ?? "paperpilot" });
      res.writeHead(200, { "content-type": "text/calendar; charset=utf-8", "content-disposition": 'attachment; filename="paperpilot.ics"', "cache-control": "private, no-store" });
      res.end(ics);
      return RAW;
    });
}
