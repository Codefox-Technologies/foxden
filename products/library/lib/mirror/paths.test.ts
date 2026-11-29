import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { branchError, globError, isLocal, overSsh, pathMatcher, pathspecOf, repositoryError } from "./paths";
import { githubLinks, githubRepo, mirroredRefusal, repoLabel } from "./source";

const FILES = [
  "AGENTS.md",
  "README.md",
  "docs/a.md",
  "docs/deep/er/b.md",
  "products/crm/README.md",
  "products/crm/docs/mcp-server.md",
  "products/crm/src/README.md",
  "products/x/y/README.md",
  "sales/strategy/plan.md",
  "sales/marketing/LinkedIn/2026/post.png",
  "sales/marketing/other.md",
  "notes/README.md",
  "a.b/c?d.md",
];
const GLOBS = ["AGENTS.md", "docs/**", "products/*/README.md", "products/*/docs/**", "sales/marketing/LinkedIn/**", "**/README.md", "a.b/c?d.md"];

describe("which paths a mirror follows", () => {
  it("matches each glob as git's :(glob) pathspec does, file for file", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "library-globs-"));
    try {
      execFileSync("git", ["init", "-q", dir]);
      for (const f of FILES) {
        mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
        writeFileSync(path.join(dir, f), f);
      }
      execFileSync("git", ["-C", dir, "add", "-A"]);
      for (const glob of GLOBS) {
        const byGit = execFileSync("git", ["-C", dir, "ls-files", "--", ...pathspecOf([glob])], { encoding: "utf8" }).split("\n").filter(Boolean).sort();
        expect(FILES.filter(pathMatcher([glob])).sort(), glob).toEqual(byGit);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps * in one folder and lets ** cross them", () => {
    const m = pathMatcher(["products/*/README.md", "docs/**"]);
    expect(m("products/crm/README.md")).toBe(true);
    expect(m("products/x/y/README.md")).toBe(false);
    expect(m("docs/deep/er/b.md")).toBe(true);
    expect(m("docs")).toBe(false);
    expect(m("other/docs/a.md")).toBe(false);
  });

  it("refuses globs git would read otherwise, or that leave the repository", () => {
    for (const ok of ["docs/**", "products/*/README.md", "**/README.md", "sales/discovery structure/a.md", "a/**/b.md"]) expect(globError(ok), ok).toBeNull();
    for (const bad of ["", "/etc/passwd", ":(exclude)docs", "!docs", "docs/../x", "./docs", "docs//a", "a**/b", "[ab].md", "a\\b", "x\u0000y"]) expect(globError(bad), bad).not.toBeNull();
  });

  it("takes a repository git can fetch without a shell, a prompt or a password in its address", () => {
    for (const ok of ["https://github.com/Codefox-Technologies/foxden.git", "git@github.com:Codefox-Technologies/foxden.git", "ssh://git@github.com/o/r.git", "ssh://host:2222/o/r", "file:///srv/git/r.git", "/srv/git/r.git"]) {
      expect(repositoryError(ok), ok).toBeNull();
    }
    for (const bad of ["https://user:token@github.com/o/r.git", "http://github.com/o/r.git", "-uhack", "ext::sh -c touch", "git@github.com:-o", "relative/path", "https://github.com/o/r .git", "x".repeat(501)]) {
      expect(repositoryError(bad), bad).not.toBeNull();
    }
    expect(overSsh("git@github.com:o/r.git")).toBe(true);
    expect(overSsh("ssh://host/r")).toBe(true);
    expect(overSsh("https://github.com/o/r")).toBe(false);
    expect(isLocal("/srv/r.git") && isLocal("file:///srv/r.git") && !isLocal("https://x/y")).toBe(true);
  });

  it("takes a branch by name", () => {
    for (const ok of ["main", "release/2026-10", "v1.2"]) expect(branchError(ok), ok).toBeNull();
    for (const bad of ["", "-main", "a..b", "a/", "x.lock", "a b", "a//b"]) expect(branchError(bad), bad).not.toBeNull();
  });
});

describe("where a mirrored page lives", () => {
  it("names a repository without its scheme, user or .git", () => {
    expect(repoLabel("git@github.com:Codefox-Technologies/foxden.git")).toBe("github.com/Codefox-Technologies/foxden");
    expect(repoLabel("https://github.com/o/r.git")).toBe("github.com/o/r");
    expect(repoLabel("ssh://git@host:2222/o/r.git")).toBe("host:2222/o/r");
    expect(repoLabel("/srv/git/handbook.git")).toBe("/srv/git/handbook");
  });

  it("links into GitHub, in every form git takes, and nowhere else", () => {
    for (const r of ["git@github.com:Codefox-Technologies/foxden.git", "https://github.com/Codefox-Technologies/foxden", "ssh://git@github.com/Codefox-Technologies/foxden.git"]) {
      expect(githubRepo(r), r).toBe("Codefox-Technologies/foxden");
    }
    expect(githubLinks("git@github.com:o/r.git", "main", "docs/a b.md", "abc")).toEqual({ file: "https://github.com/o/r/blob/main/docs/a%20b.md", commit: "https://github.com/o/r/commit/abc" });
    expect(githubLinks("https://gitlab.com/o/r.git", "main", "a.md", "abc")).toEqual({ file: null, commit: null });
    expect(githubLinks("/srv/r.git", "main", "a.md", null)).toEqual({ file: null, commit: null });
  });

  it("refuses a write with where the page lives", () => {
    expect(mirroredRefusal({ repository: "git@github.com:o/r.git", branch: "main", path: "docs/a.md" })).toBe(
      "This page is mirrored from git: it is docs/a.md in github.com/o/r (main). Edit it there; each push shows up here.",
    );
    expect(mirroredRefusal({ repository: "git@github.com:o/r.git", branch: "main", path: null })).toMatch(/^This space mirrors github.com\/o\/r \(main\)/);
    expect(mirroredRefusal({ repository: null, branch: null, path: null })).toMatch(/edited there, never in Vulpes/);
  });
});
