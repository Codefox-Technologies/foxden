import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The portal is a screen a client's partner sees, so it never shows the product's fox: an empty state there draws a
 * neutral icon instead (soft-launch test). `EmptyState` draws a fox by default, and a `fox` or `moment`
 * wins over an `icon`, so every one in the portal passes an `icon` and neither of the other two.
 */
const ROOT = path.dirname(new URL(import.meta.url).pathname);
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith(".tsx") ? [path.join(dir, e.name)] : []));

describe("the portal's empty states", () => {
  it("each draws an icon, never the fox", () => {
    const tags = files(ROOT).flatMap((f) => [...readFileSync(f, "utf8").matchAll(/<EmptyState\b[^>]*?\/?>/gs)].map((m) => ({ f: path.relative(ROOT, f), tag: m[0] })));
    expect(tags.length).toBeGreaterThan(4);
    for (const { f, tag } of tags) {
      expect(tag, f).toMatch(/\bicon=\{/);
      expect(tag, f).not.toMatch(/\b(fox|moment)=/);
    }
  });
});
