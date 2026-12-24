import type { RouteDeps } from "../app.ts";
import { RAW } from "../app.ts";
import type { RunEvent } from "../agent/runner.ts";
import { HttpError, int, openSse, readJson, type Router } from "../http.ts";

export function agentRoutes(router: Router, deps: RouteDeps): void {
  const { store, runner } = deps;

  router
    .get("/api/agent/runs", ({ user }) => store.runs(user!.id, 30))

    .post("/api/agent/runs", async ({ req, user }) => {
      const body = await readJson(req);
      const goal = typeof body.goal === "string" ? body.goal.trim() : "";
      if (!goal) throw new HttpError(400, "Tell me what you need.");
      if (goal.length > 1000) throw new HttpError(400, "Please keep requests under 1000 characters.");
      const inFlight = store.runs(user!.id, 10).filter((r) => r.status === "running").length;
      if (inFlight >= 3) throw new HttpError(429, "A few requests are still running; wait for them to finish.");
      const engine = body.engine === "planner" || body.engine === "claude" ? body.engine : undefined;
      const id = runner.start(user!, goal, engine);
      return store.getRun(user!.id, id);
    })

    .get("/api/agent/runs/:id", ({ user, params }) => {
      const run = store.getRun(user!.id, int(params.id));
      if (!run) throw new HttpError(404, "Run not found");
      return run;
    })

    // Live trace: replays the steps so far, then streams new ones until the run stops.
    .get("/api/agent/runs/:id/events", ({ user, params, res }) => {
      const id = int(params.id);
      const run = store.getRun(user!.id, id);
      if (!run) throw new HttpError(404, "Run not found");
      const sse = openSse(res);
      for (const step of run.steps) sse.send("step", step);
      // Answer before status: clients close the stream once the status is final.
      if (run.status === "done") sse.send("answer", { answer: run.answer, citations: run.citations });
      sse.send("status", { status: run.status });
      const terminal = (s: string) => s === "done" || s === "failed" || s === "cancelled";
      if (terminal(run.status)) {
        sse.end();
        return RAW;
      }
      const listener = (e: RunEvent) => {
        if (e.type === "step") {
          // Approval decisions re-send an existing step with its new state.
          sse.send("step", e.step);
        } else if (e.type === "status") {
          sse.send("status", { status: e.status });
          if (terminal(e.status)) {
            runner.events.off(`run:${id}`, listener);
            sse.end();
          }
        } else sse.send("answer", { answer: e.answer, citations: e.citations });
      };
      runner.events.on(`run:${id}`, listener);
      res.on("close", () => runner.events.off(`run:${id}`, listener));
      return RAW;
    })

    .post("/api/agent/runs/:id/steps/:step/decision", async ({ req, user, params }) => {
      const body = await readJson(req);
      if (body.decision !== "approved" && body.decision !== "denied") throw new HttpError(400, "decision must be approved or denied");
      const ok = await runner.decide(user!, int(params.id), int(params.step, "step"), body.decision);
      if (!ok) throw new HttpError(409, "This step is not waiting for a decision.");
      return store.getRun(user!.id, int(params.id));
    })

    .post("/api/agent/runs/:id/cancel", ({ user, params }) => {
      if (!runner.cancel(user!, int(params.id))) throw new HttpError(409, "This run has already finished.");
      return store.getRun(user!.id, int(params.id));
    });
}
