// Layout test: every committed `packages/brand` symlink has a `packages/shared`
// symlink beside it, pointing at the real packages/shared.
//
// react/PhoneSign.tsx imports `../../shared/src/signature/index` — relative, for
// the reason BugReportDialog gives. A consumer compiles brand through its
// symlink, so that path resolves against the symlink's parent, not against this
// repo's packages/ directory. Admin's nested app (apps/auth/packages/brand) had
// no sibling, and every Admin build failed with "Cannot find module" from a
// file Admin never renders.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  cwd: here,
  encoding: "utf8",
}).trim();

// Mode 120000 is a symlink in the index; `-z` keeps odd paths intact.
const symlinks = new Set(
  // The index listing passed Node's 1 MB default buffer as the repo grew; 64 MB leaves room for years.
  execFileSync("git", ["ls-files", "-s", "-z"], { cwd: repo, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter((row) => row.startsWith("120000 "))
    .map((row) => row.slice(row.indexOf("\t") + 1)),
);

const brandLinks = [...symlinks].filter((p) => p.endsWith("/packages/brand"));

test("the repo still commits brand symlinks (guards the test itself)", () => {
  assert.ok(brandLinks.length > 0, "no packages/brand symlinks found");
});

test("every packages/brand symlink has a packages/shared sibling", () => {
  const shared = realpathSync(join(repo, "packages/shared"));
  for (const brand of brandLinks) {
    const sibling = brand.replace(/brand$/, "shared");
    assert.ok(
      symlinks.has(sibling),
      `${brand} has no sibling symlink ${sibling} — brand/react's ../../shared imports cannot resolve there`,
    );
    assert.equal(
      realpathSync(join(repo, sibling)),
      shared,
      `${sibling} does not point at packages/shared`,
    );
  }
});
