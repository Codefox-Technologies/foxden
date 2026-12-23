#!/usr/bin/env bun
/**
 * Release step: leave out of the binary every product that has not launched (src/manifest/load.ts UNTIL_LAUNCH), the
 * way the public copy leaves it out (tools/public-repo/export.py): its manifest, and every line under src/ that ends in
 * `// until launch: <id>`. A released binary then neither offers such a product in `foxden init` nor names it anywhere.
 *
 * Codefox's own deploy of it is untouched: a deploy runs this CLI from source at the commit it ships
 * (.github/actions/foxden-update runs src/main.ts), not from a release, so it keeps every product.
 *
 * It rewrites the tree it runs in, so it runs only on a release job's own checkout, before the compile:
 * `bun scripts/hold-back.ts` from tools/foxden. `--root <dir>` points it at another copy of tools/foxden (the test's).
 */
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { UNTIL_LAUNCH } from "../src/manifest/load.ts";

export function holdBack(root: string, ids: readonly string[] = UNTIL_LAUNCH): { removed: string[]; rewritten: string[] } {
  const removed: string[] = [];
  const rewritten: string[] = [];
  for (const id of ids) {
    const manifest = path.join(root, "manifests", `${id}.yaml`);
    if (!statSync(manifest, { throwIfNoEntry: false })) continue;
    rmSync(manifest);
    removed.push(path.relative(root, manifest));
  }
  // A line the mark ends is the whole unit (an import, a table row, an array element), as the export reads it.
  const marked = (line: string): boolean => ids.some((id) => new RegExp(`// until launch: ${id}[ \\t]*\\r?\\n?$`).test(line));
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name);
      if (statSync(file).isDirectory()) {
        walk(file);
        continue;
      }
      const lines = readFileSync(file, "utf8").split(/(?<=\n)/);
      const kept = lines.filter((line) => !marked(line));
      if (kept.length === lines.length) continue;
      writeFileSync(file, kept.join(""));
      rewritten.push(path.relative(root, file));
    }
  };
  walk(path.join(root, "src"));
  return { removed, rewritten };
}

if (import.meta.main) {
  const at = process.argv.indexOf("--root");
  const root = at > 0 ? path.resolve(process.argv[at + 1]!) : path.join(import.meta.dir, "..");
  const { removed, rewritten } = holdBack(root);
  console.log(`held back ${UNTIL_LAUNCH.join(", ") || "nothing"}: ${removed.length} manifest(s) left out, ${rewritten.length} file(s) rewritten`);
}
