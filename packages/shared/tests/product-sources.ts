import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The products' own source, for the parity tests that find what they police by convention rather than by a list
 * (Library phase 4: a Wave 2 stream adds a route or a decider and is held to the contract without editing a
 * shared test). No dependencies, no build output, no symlinked copies of this package, no tests.
 */

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/**
 * Whether a path's product is in this tree. Pulse and the company website stay out of the public export
 * (tools/public-repo/policy.json), so a rule that names one of their files holds where they are and drops out where
 * they are not. Only the whole product is let off: a missing file of a product that IS here still fails its rule.
 */
export const productInTree = (path: string): boolean =>
  !path.startsWith("products/") || existsSync(join(REPO, path.split("/").slice(0, 2).join("/")));

const SKIP = new Set(["node_modules", ".next", "dist", "shared-dist", "packages", ".turbo", "coverage", "e2e", "test-results"]);

let cached: string[] | null = null;

/** Every product source file, repo-relative. Empty in a checkout of this package alone. */
export function productSources(): string[] {
  if (cached) return cached;
  const out: string[] = [];
  const walk = (dir: string) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (SKIP.has(name) || name.startsWith(".")) continue;
      const path = join(dir, name);
      const st = statSync(path, { throwIfNoEntry: false });
      if (!st) continue;
      if (st.isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name)) out.push(relative(REPO, path));
    }
  };
  walk(join(REPO, "products"));
  cached = out.filter((f) => !/\.(test|spec|int\.test|drill\.test)\.tsx?$/.test(f) && !/\/tests?\//.test(f));
  return cached;
}

const contents = new Map<string, string>();
export const readSource = (file: string): string => {
  let text = contents.get(file);
  if (text === undefined) contents.set(file, (text = readFileSync(join(REPO, file), "utf8")));
  return text;
};

/** A schema declared in the file itself, rather than imported. */
export const LOCAL_SCHEMA = /\bz\s*\.\s*object\s*\(/;
