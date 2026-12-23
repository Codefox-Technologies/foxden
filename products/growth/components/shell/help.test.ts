import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { aboutFor, docsFor } from "./help";

const ROOT = join(__dirname, "../..");
/** An id each family's address starts with, where Help tells the kinds apart by it. */
const IDS: Record<string, string> = { "/ads/[id]": "/ads/adn_1", "/ads/conversions/[id]": "/ads/conversions/acv_1" };

/** Every signed-in page's address, with an id where its folder takes one. */
const pages = readdirSync(join(ROOT, "app/(app)"), { recursive: true, encoding: "utf8" })
  .filter((f) => /(^|\/)page\.tsx$/.test(f) && !f.startsWith("@"))
  .map((f) => `/${f.replace(/\/?page\.tsx$/, "")}`)
  .map((p) => IDS[p] ?? p.replace(/\[[^\]]+\]/g, "x1"));

describe("Help", () => {
  it.each(pages.filter((p) => p !== "/"))("says what %s is for, not Home's words", (page) => {
    expect(aboutFor(page)).not.toBe(aboutFor("/"));
  });

  it.each(pages)("links %s to a page the docs have", (page) => {
    const name = new URL(docsFor(page)).pathname.replace("/apps/swift/", "") || "index";
    expect(existsSync(join(ROOT, "../../docs/portal/apps/swift", `${name}.md`))).toBe(true);
  });
});
