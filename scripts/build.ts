// Builds the browser app without a bundler: Node's built-in TypeScript
// stripper turns web/src/**/*.ts and shared/*.ts into ES modules, and imports
// are rewritten to the .js paths the browser loads.

import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "web", "dist");

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));

/** `./x.ts` -> `./x.js`; `../../shared/types.ts` -> `/shared/types.js`. */
function rewriteImports(code: string): string {
  return code.replace(/(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])([^"']+)\.ts\2/g, (_, lead: string, q: string, spec: string) => {
    const shared = /(?:^|\/)shared\/(.+)$/.exec(spec);
    return `${lead}${q}${shared ? `/shared/${shared[1]}` : spec}.js${q}`;
  });
}

function compile(srcDir: string, outDir: string): number {
  const files = walk(srcDir);
  for (const file of files) {
    const out = join(outDir, relative(srcDir, file)).replace(/\.ts$/, ".js");
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, rewriteImports(stripTypeScriptTypes(readFileSync(file, "utf8"), { mode: "strip" })));
  }
  return files.length;
}

const started = performance.now();
process.removeAllListeners("warning"); // stripTypeScriptTypes is still flagged experimental
rmSync(dist, { recursive: true, force: true });
const count = compile(join(root, "web", "src"), join(dist, "app")) + compile(join(root, "shared"), join(dist, "shared"));
cpSync(join(root, "web", "public"), dist, { recursive: true });
console.log(`Built ${count} modules into web/dist in ${(performance.now() - started).toFixed(0)}ms`);
