import { createAi } from "./ai.ts";
import { claudeEngine } from "./agent/claude.ts";
import { plannerEngine } from "./agent/planner.ts";
import { AgentRunner } from "./agent/runner.ts";
import { createApp } from "./app.ts";
import { Auth } from "./auth.ts";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { HashingEmbedder } from "./search/embed.ts";
import { Store } from "./store.ts";

const config = loadConfig();
const db = openDb(config.dbPath);
const store = new Store(db);
const embedder = new HashingEmbedder();
const ai = await createAi(config.anthropicKey, config.model);
const runner = new AgentRunner(store, embedder, { planner: plannerEngine(), claude: ai ? claudeEngine(ai.client, ai.model) : null });

// Runs left mid-flight by a restart are marked failed; approvals survive.
db.prepare("UPDATE agent_runs SET status = 'failed' WHERE status = 'running'").run();

const server = createApp({ config, store, auth: new Auth(db), embedder, ai, runner });
server.listen(config.port, config.host, () => {
  console.log(`Paperpilot on http://${config.host === "0.0.0.0" ? "localhost" : config.host}:${config.port}`);
  console.log(`  agent: ${ai ? `Claude (${ai.model})` : "built-in planner"} · reading: ${ai ? "Claude + rules" : "rules"}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close();
    db.close();
    process.exit(0);
  });
}
