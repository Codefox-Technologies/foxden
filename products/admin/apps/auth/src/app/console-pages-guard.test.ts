import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Next can skip the console layout's guard on a request for a page's own payload (a forged `Next-Router-State-Tree`
 * header), so the layout's `requireAdmin()` protects nothing. Every page under `(console)` must guard itself.
 */
const ROOT = join(__dirname, "(console)");

/** Pages that are public on purpose, each with its reason. There should be none. */
const EXEMPT: Record<string, string> = {};

function pages(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return pages(path);
    return entry.name === "page.tsx" ? [path] : [];
  });
}

describe("every console page guards itself", () => {
  const found = pages(ROOT);

  it("finds the pages", () => expect(found.length).toBeGreaterThan(10));

  for (const path of found) {
    const rel = path.slice(ROOT.length + 1);
    it(rel, () => {
      if (EXEMPT[rel]) return;
      expect(readFileSync(path, "utf8")).toMatch(/\brequire(Admin|Owner)\(/);
    });
  }
});
