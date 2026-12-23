import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

/**
 * Next puts a page's title in the answer even when the page redirects to sign-in, so the title must not be
 * read for a stranger (`recordTitle`).
 */
it("no page names a record in its title without asking who is there", () => {
  const app = join(import.meta.dirname, "../app/(crm)");
  const pages = readdirSync(app, { recursive: true, encoding: "utf8" }).filter((f) => /\[[^\]]+\].*page\.tsx$/.test(f));
  const titled = pages.map((f) => ({ f, metadata: /function generateMetadata[\s\S]*?\n}\n/.exec(readFileSync(join(app, f), "utf8"))?.[0] })).filter((p) => p.metadata);
  expect(titled.length).toBeGreaterThan(0);
  expect(titled.filter((p) => !p.metadata!.includes("recordTitle(")).map((p) => p.f)).toEqual([]);
});
