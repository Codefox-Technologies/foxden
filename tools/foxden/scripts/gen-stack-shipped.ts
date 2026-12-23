#!/usr/bin/env bun
/**
 * Build step for doctor's `stack-files` row: the sha256 of every staged stack
 * file as each `foxden-v*` release carried it.
 *
 * `foxden init` stages the files its binary embeds (src/stack/files.ts) and
 * nothing re-stages them, so a box keeps the copies of the release that
 * installed it. Arctic's disk guard from before #896: a daemon-wide
 * `image prune -af` that deletes rollback images: was still in root's crontab
 * on a foxden-installed box after the fix merged. Doctor can only call a copy
 * "older" if the binary knows what older copies looked like; this records them.
 *
 * Releases, not commits: a copy a foxden binary staged came from a release. A
 * copy a deploy workflow shipped from some commit matches no release, and doctor
 * deliberately leaves those alone. The table therefore changes only when a tag
 * is cut (or a product's embedded files change), and stays stable between.
 *
 * Run from tools/foxden: `bun scripts/gen-stack-shipped.ts` after tagging a
 * release. `--check` renders into memory and diffs against the committed file.
 * With no `foxden-v*` tags in the clone: CI's shallow checkout, it says so
 * and exits 0: a table missing the newest release only makes doctor quieter.
 * With the tags but not the history (a shallow clone they were fetched into) it
 * compares nothing and writes nothing: a file is followed to the names it had
 * before through the history, so the oldest copies would be missing.
 *
 * Public releases are recorded apart, in src/stack/shipped.public.data.ts. A
 * public binary is built from the public copy (public-release.yml), which
 * renames the image registry and people's names in the staged files
 * (tools/public-repo/export.py), and from a commit of main that no tag names.
 * After publishing one: `bun scripts/gen-stack-shipped.ts --public <version>
 * <commit>`, with the commit the workflow ran on. It runs that commit's
 * exporter on that commit, as the release did, and appends the copies its
 * binary embedded. A release's copies never change, so `--check` re-renders
 * the records it holds and runs no export.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MANIFEST_IDS, UNTIL_LAUNCH, loadManifest } from "../src/manifest/load.ts";
import { stackFilePaths } from "../src/stack/files.ts";
import { PUBLIC_RELEASES, type PublicRelease } from "../src/stack/shipped.public.data.ts";

const OUTPUT_PATH = new URL("../src/stack/shipped.data.ts", import.meta.url);
const PUBLIC_OUTPUT_PATH = new URL("../src/stack/shipped.public.data.ts", import.meta.url);
const REPO_ROOT = new URL("../../../", import.meta.url).pathname;

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

function git(args: string[]): { ok: boolean; stdout: Uint8Array } {
  const res = Bun.spawnSync(["git", ...args], { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" });
  return { ok: res.exitCode === 0, stdout: res.stdout };
}

function releaseTags(): string[] {
  const res = git(["tag", "--list", "foxden-v*", "--sort=creatordate"]);
  return res.ok ? decode(res.stdout).split("\n").filter(Boolean) : [];
}

/** Every path the file has lived at, current first: Arctic's were under products/recall earlier. */
function pathsOf(repoPath: string): string[] {
  const res = git(["log", "--follow", "--name-only", "--format=", "--", repoPath]);
  const paths = new Set<string>([repoPath]);
  if (res.ok) for (const line of decode(res.stdout).split("\n")) if (line) paths.add(line);
  return [...paths];
}

/** path → blob id for the given paths as one tag holds them: one `ls-tree` per tag, not one call per file. */
function blobsAt(tag: string, paths: readonly string[]): Map<string, string> {
  const res = git(["ls-tree", "-r", tag, "--", ...paths]);
  const blobs = new Map<string, string>();
  if (!res.ok) return blobs;
  for (const line of decode(res.stdout).split("\n")) {
    const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
    if (m) blobs.set(m[2]!, m[1]!);
  }
  return blobs;
}

interface Copy {
  sha256: string;
  release: string;
}

function render(): string | null {
  const tags = releaseTags();
  if (tags.length === 0) return null;

  const plan = MANIFEST_IDS.map((id) => {
    const productPath = loadManifest(id).productPath;
    const files = fingerprinted(id).map((rel) => ({ rel, candidates: pathsOf(`${productPath}/${rel}`) }));
    return { id, files };
  });
  const allPaths = [...new Set(plan.flatMap((p) => p.files.flatMap((f) => f.candidates)))];
  const trees = tags.map((tag) => [tag, blobsAt(tag, allPaths)] as const);

  const hashes = new Map<string, string>();
  const hashOf = (blob: string): string => {
    let sha = hashes.get(blob);
    if (sha === undefined) {
      sha = createHash("sha256").update(git(["cat-file", "blob", blob]).stdout).digest("hex");
      hashes.set(blob, sha);
    }
    return sha;
  };

  const lines = [
    "// GENERATED by scripts/gen-stack-shipped.ts — do not hand-edit. Regenerate after",
    "// tagging a foxden release: `bun scripts/gen-stack-shipped.ts`.",
    "",
    "/** One copy of a staged file, named by the newest release that still carried it. */",
    "export interface ShippedCopy {",
    "  readonly sha256: string;",
    "  readonly release: string;",
    "}",
    "",
    "/** product id → staged path → every copy a `foxden-v*` release carried, oldest first. */",
    "export const SHIPPED: Readonly<Record<string, Readonly<Record<string, readonly ShippedCopy[]>>>> = {",
  ];
  for (const product of plan) {
    const files: Array<[string, Copy[]]> = [];
    for (const file of product.files) {
      const copies: Copy[] = [];
      for (const [tag, tree] of trees) {
        const blob = file.candidates.map((candidate) => tree.get(candidate)).find((b) => b !== undefined);
        if (blob === undefined) continue;
        const sha256 = hashOf(blob);
        // The newest release still carrying a copy is the name an operator can act on: Arctic's
        // pre-#896 guard shipped unchanged from rc.2 to rc.22, and "rc.2" read as a year-old box.
        const known = copies.find((c) => c.sha256 === sha256);
        if (known) known.release = tag;
        else copies.push({ sha256, release: tag });
      }
      if (copies.length > 0) files.push([file.rel, copies]);
    }
    if (files.length === 0) continue;
    // A product held back until its launch has each of its lines marked, so the public copy's export leaves its rows
    // out (manifest/load.ts UNTIL_LAUNCH).
    const mark = UNTIL_LAUNCH.includes(product.id) ? ` // until launch: ${product.id}` : "";
    lines.push(`  ${JSON.stringify(product.id)}: {${mark}`);
    for (const [rel, copies] of files) {
      lines.push(`    ${JSON.stringify(rel)}: [${mark}`);
      for (const c of copies) lines.push(`      { sha256: ${JSON.stringify(c.sha256)}, release: ${JSON.stringify(c.release)} },${mark}`);
      lines.push(`    ],${mark}`);
    }
    lines.push(`  },${mark}`);
  }
  lines.push("};", "");
  return lines.join("\n");
}

/** The staged files a manifest fingerprints: the env example is reference text, never run, and doctor does not compare it. */
function fingerprinted(id: string): string[] {
  return stackFilePaths(id).filter((rel) => !rel.includes(".env")).sort();
}

/** product id → staged path → sha256, as the public copy of `commit` holds the files, exported by that commit's exporter. */
function publicCopies(commit: string): Record<string, Record<string, string>> {
  const scratch = mkdtempSync(join(tmpdir(), "foxden-public-copy-"));
  const tree = join(scratch, "tree");
  const out = join(scratch, "out");
  try {
    if (!git(["worktree", "add", "--quiet", "--detach", tree, commit]).ok) throw new Error(`git worktree add ${commit} failed`);
    const exporter = join(tree, "tools/public-repo/export.py");
    if (!existsSync(exporter)) throw new Error(`${commit} has no tools/public-repo/export.py: this runs in Codefox's private repository only`);
    const res = Bun.spawnSync(["python3", exporter, "--source", REPO_ROOT, "--ref", commit, "--dest", out], {
      cwd: dirname(exporter),
      stdout: "pipe",
      stderr: "pipe",
    });
    if (res.exitCode !== 0) throw new Error(`the export of ${commit} failed:\n${decode(res.stderr).slice(-2000)}`);
    const files: Record<string, Record<string, string>> = {};
    for (const id of MANIFEST_IDS) {
      const productPath = loadManifest(id).productPath;
      for (const rel of fingerprinted(id)) {
        const file = join(out, productPath, rel);
        // A private product is not in the public copy, and a file staged since that commit is not in it yet.
        if (!existsSync(file)) continue;
        (files[id] ??= {})[rel] = createHash("sha256").update(readFileSync(file)).digest("hex");
      }
    }
    return files;
  } finally {
    git(["worktree", "remove", "--force", tree]);
    rmSync(scratch, { recursive: true, force: true });
  }
}

function renderPublic(releases: readonly PublicRelease[]): string {
  const lines = [
    "// GENERATED by scripts/gen-stack-shipped.ts: do not hand-edit. After publishing a public release, append it:",
    "// `bun scripts/gen-stack-shipped.ts --public <version> <commit>`, with the commit public-release.yml ran on.",
    "",
    "/** One public release: what it published, the commit its public copy was exported from, and the copies it staged. */",
    "export interface PublicRelease {",
    "  readonly release: string;",
    "  readonly commit: string;",
    "  /** product id → staged path → sha256 of the copy the release's binary embedded (the public copy's bytes). */",
    "  readonly files: Readonly<Record<string, Readonly<Record<string, string>>>>;",
    "}",
    "",
    "/** Every public release's binary, oldest first: a release published twice is recorded once per build. */",
    "export const PUBLIC_RELEASES: readonly PublicRelease[] = [",
  ];
  for (const r of releases) {
    lines.push(`  {`, `    release: ${JSON.stringify(r.release)},`, `    commit: ${JSON.stringify(r.commit)},`, `    files: {`);
    for (const id of MANIFEST_IDS) {
      const files = r.files[id];
      if (files === undefined) continue;
      lines.push(`      ${JSON.stringify(id)}: {`);
      for (const rel of Object.keys(files).sort()) lines.push(`        ${JSON.stringify(rel)}: ${JSON.stringify(files[rel])},`);
      lines.push("      },");
    }
    lines.push("    },", "  },");
  }
  lines.push("];", "");
  return lines.join("\n");
}

const publicAt = Bun.argv.indexOf("--public");
if (publicAt !== -1) {
  const [version, ref] = Bun.argv.slice(publicAt + 1, publicAt + 3);
  if (!version || !ref) {
    console.error("usage: bun scripts/gen-stack-shipped.ts --public <version> <commit>");
    process.exit(2);
  }
  const release = version.startsWith("foxden-v") ? version : `foxden-v${version}`;
  const resolved = git(["rev-parse", "--verify", `${ref}^{commit}`]);
  if (!resolved.ok) {
    console.error(`gen-stack-shipped: ${ref} is not a commit in this clone (a shallow one: \`git fetch --unshallow\`)`);
    process.exit(2);
  }
  const commit = decode(resolved.stdout).trim();
  if (PUBLIC_RELEASES.some((r) => r.release === release && r.commit === commit)) {
    console.log(`gen-stack-shipped: ${release} from ${commit.slice(0, 9)} is already recorded`);
    process.exit(0);
  }
  const files = publicCopies(commit);
  await Bun.write(PUBLIC_OUTPUT_PATH, renderPublic([...PUBLIC_RELEASES, { release, commit, files }]));
  const count = Object.values(files).reduce((n, f) => n + Object.keys(f).length, 0);
  console.log(`gen-stack-shipped: recorded ${release} from ${commit.slice(0, 9)} (${count} files) in ${PUBLIC_OUTPUT_PATH.pathname}`);
  process.exit(0);
}

if (Bun.argv.includes("--check")) {
  const committed = await Bun.file(PUBLIC_OUTPUT_PATH).text().catch(() => "");
  if (committed !== renderPublic(PUBLIC_RELEASES)) {
    console.error("gen-stack-shipped: src/stack/shipped.public.data.ts was edited by hand; record a release with --public");
    process.exit(1);
  }
}

// Fetched into a shallow clone, the tags alone made the committed table read as stale, and regenerating it there, as
// that message asks, drops the oldest copies: `foxden update` then takes an old server's own files for edited ones and
// leaves them as they are.
if (releaseTags().length > 0 && decode(git(["rev-parse", "--is-shallow-repository"]).stdout).trim() === "true") {
  const why = "gen-stack-shipped: this clone is shallow, so a file cannot be followed to the names it had before";
  if (Bun.argv.includes("--check")) {
    console.log(`${why}: nothing compared, skipped (\`git fetch --unshallow\` first to compare)`);
    process.exit(0);
  }
  console.error(`${why}, and the table written here would lose the oldest copies; nothing was written.\n  → git fetch --unshallow   then run this again`);
  process.exit(1);
}

const rendered = render();
if (rendered === null) {
  console.log("gen-stack-shipped: no foxden-v* tags in this clone — nothing to fingerprint, skipped");
  process.exit(0);
}
if (Bun.argv.includes("--check")) {
  const committed = await Bun.file(OUTPUT_PATH).text().catch(() => "");
  if (committed !== rendered) {
    console.error("gen-stack-shipped: src/stack/shipped.data.ts is stale — run `bun scripts/gen-stack-shipped.ts` and commit it");
    process.exit(1);
  }
  console.log("gen-stack-shipped: fingerprints match the release tags");
} else {
  await Bun.write(OUTPUT_PATH, rendered);
  console.log(`gen-stack-shipped: wrote ${OUTPUT_PATH.pathname}`);
}
