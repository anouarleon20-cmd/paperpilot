// Builds the web app, then starts the server: `npm start` in one process,
// for environments that launch a single command.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const build = spawnSync(process.execPath, ["scripts/build.ts"], { cwd: root, stdio: "inherit" });
if (build.status !== 0) process.exit(build.status ?? 1);
process.chdir(root);
try {
  process.loadEnvFile(".env");
} catch {
  // no .env: defaults apply
}
await import("../server/main.ts");
