// Loads the demo account with a year of fictional paperwork.
//   npm run demo                 (re)create demo@paperpilot.app / paperpilot-demo
//   npm run demo -- --files out  also write the demo documents to a folder

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createAi } from "../server/ai.ts";
import { Auth } from "../server/auth.ts";
import { loadConfig } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { ingest } from "../server/ingest.ts";
import { HashingEmbedder } from "../server/search/embed.ts";
import { Store } from "../server/store.ts";
import { DEMO_ACCOUNT, demoFiles } from "./demo-data.ts";

const args = process.argv.slice(2);
const filesFlag = args.indexOf("--files");
const files = demoFiles();

if (filesFlag >= 0) {
  const out = args[filesFlag + 1] ?? "examples";
  mkdirSync(out, { recursive: true });
  for (const f of files) writeFileSync(join(out, f.filename), f.data);
  console.log(`Wrote ${files.length} demo documents to ${out}/`);
}

const config = loadConfig();
const db = openDb(config.dbPath);
const store = new Store(db);
const auth = new Auth(db);
const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(DEMO_ACCOUNT.email) as { id: number } | undefined;
if (existing) auth.deleteUser(existing.id);
const user = await auth.register(DEMO_ACCOUNT.email, DEMO_ACCOUNT.password, DEMO_ACCOUNT.name);

const deps = { store, embedder: new HashingEmbedder(), ai: await createAi(config.anthropicKey, config.model), filesDir: config.filesDir };
const started = performance.now();
for (const f of files) {
  const doc = await ingest(deps, user.id, f.filename, f.data);
  console.log(`  ${doc.status === "ready" ? "✓" : "✗"} ${doc.title.padEnd(34)} ${doc.summary || doc.error || ""}`);
}
const deadlines = store.deadlines(user.id);
console.log(
  `\nDemo ready in ${((performance.now() - started) / 1000).toFixed(1)}s: ${files.length} documents, ${deadlines.length} deadlines, ${store.suggestions(user.id).length} suggestions.` +
    `\nSign in at http://localhost:${config.port} with ${DEMO_ACCOUNT.email} / ${DEMO_ACCOUNT.password}`,
);
