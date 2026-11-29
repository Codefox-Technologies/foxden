import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { GUIDE_APPS, guideFiles, guideFolder, guideHasPages, guidePage, guideSource, refreshGuideRepository } from "./guide";

describe("guidePage", () => {
  it("drops the front matter, keeps a container's words and a link's words", () => {
    const page = [
      "---",
      "title: Send a document",
      "type: task",
      "---",
      "",
      "# Send a document",
      "",
      "Read [Sign a document](/apps/corsac/sign-a-document) or [the site](https://example.com).",
      "",
      "::: warning Email comes first",
      "Corsac sends nothing until email is set up.",
      ":::",
      "",
      "```md",
      "[kept](/as/written)",
      "```",
    ].join("\n");
    expect(guidePage(page)).toBe(
      [
        "# Send a document",
        "",
        "Read Sign a document or [the site](https://example.com).",
        "",
        "**Email comes first**",
        "Corsac sends nothing until email is set up.",
        "",
        "```md",
        "[kept](/as/written)",
        "```",
      ].join("\n"),
    );
  });
});

describe("the guide the image carries", () => {
  const source = guideSource();
  const repo = mkdtempSync(path.join(tmpdir(), "suite-guide-"));
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it("has every product's pages and agent tools, read from the docs portal", async () => {
    expect(guideHasPages(source, GUIDE_APPS)).toBe(true);
    for (const id of GUIDE_APPS) {
      const files = await guideFiles(source, id);
      expect(files, id).toContain("agent-tools.md");
      expect(files, id).toContain(path.join("pages", "index.md"));
    }
  });

  it("writes one folder per product and commits only a change", async () => {
    const products = ["library", "fennec"] as const;
    const first = await refreshGuideRepository({ source, repo, products });
    expect(first).toMatch(/^[0-9a-f]{40}$/);
    expect(readdirSync(repo).filter((f) => f !== ".git").sort()).toEqual(products.map(guideFolder).sort());
    const index = readFileSync(path.join(repo, "Fennec", "index.md"), "utf8");
    expect(index.startsWith("# ")).toBe(true);
    expect(index).not.toMatch(/^---$/m);
    expect(existsSync(path.join(repo, "Fennec", "agent-tools.md"))).toBe(true);
    expect(await refreshGuideRepository({ source, repo, products })).toBeNull();
    expect(execFileSync("git", ["-C", repo, "rev-list", "--count", "HEAD"], { encoding: "utf8" }).trim()).toBe("1");
  });
});
