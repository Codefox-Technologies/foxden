/**
 * What the mirror's tests share: a repository to push to (a bare one in a temp directory, with a
 * working clone that commits and pushes), a place for the mirror's clones, and a mirrored space set
 * up the way an admin sets one up. Every directory is removed by `removeTemp`.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { mirrors } from "@/lib/db/schema";
import { freshStore, tempDir } from "@/lib/import/test-fixtures";
import type { Viewer } from "@/lib/spaces/access";
import { createSpace } from "@/lib/spaces/write";
import { mirrorBox, setMirror } from "./config";
import { runMirror, type RunResult } from "./run";

export { removeTemp } from "@/lib/import/test-fixtures";

export interface Who {
  name: string;
  email: string;
}

/** A bare repository (what the mirror follows) and a working clone that pushes to it. */
export class Upstream {
  readonly bare: string;
  readonly work: string;
  constructor() {
    const root = tempDir();
    this.bare = path.join(root, "upstream.git");
    this.work = path.join(root, "work");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", this.bare]);
    execFileSync("git", ["init", "-q", "-b", "main", this.work]);
    this.git("remote", "add", "origin", this.bare);
  }
  git(...args: string[]): string {
    return execFileSync("git", ["-C", this.work, ...args], { encoding: "utf8" });
  }
  write(rel: string, data: string | Buffer): void {
    mkdirSync(path.dirname(path.join(this.work, rel)), { recursive: true });
    writeFileSync(path.join(this.work, rel), data);
  }
  move(from: string, to: string): void {
    mkdirSync(path.dirname(path.join(this.work, to)), { recursive: true });
    this.git("mv", from, to);
  }
  remove(rel: string): void {
    rmSync(path.join(this.work, rel));
  }
  /** Commits everything as `who` at `at`, pushes it to `branch`, and answers the commit. */
  push(message: string, who: Who, at: string, branch = "main"): string {
    this.git("add", "-A");
    execFileSync("git", ["-C", this.work, "-c", "commit.gpgsign=false", "commit", "-q", "-m", message], {
      env: { ...process.env, GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.email, GIT_COMMITTER_NAME: who.name, GIT_COMMITTER_EMAIL: who.email, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
    });
    const sha = this.git("rev-parse", "HEAD").trim();
    this.git("push", "-q", "origin", `HEAD:refs/heads/${branch}`);
    return sha;
  }
}

/** A mirror's clones and its file store, each in a temp directory. */
export function mirrorDeps() {
  return { dir: tempDir(), store: freshStore() };
}

/** A mirrored space an admin made and set up to follow `paths` of `repository`; nothing has run yet. */
export async function mirroredSpace(admin: Viewer, repository: string, paths: string[], opts: { visibility?: "org" | "admins" | "private"; name?: string } = {}) {
  const space = await createSpace(getDb(), admin, { name: opts.name ?? `Mirror ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, kind: "mirrored", visibility: opts.visibility ?? "private" });
  await setMirror(getDb(), admin, space.id, { repository, branch: "main", paths, readersChosen: true });
  return space;
}

/** The webhook secret GitHub would be given for the mirror. */
export async function webhookSecret(spaceId: string): Promise<string> {
  const [m] = await getDb().select({ s: mirrors.webhookSecret }).from(mirrors).where(eq(mirrors.spaceId, spaceId));
  return mirrorBox.decryptSecret(m!.s);
}

/** Runs the mirror and fails the test on anything but a run that wrote or found nothing new. */
export async function mirrorNow(spaceId: string, deps: ReturnType<typeof mirrorDeps>): Promise<Extract<RunResult, { ok: true }>> {
  const r = await runMirror(spaceId, deps);
  if (!r.ok) throw new Error(`mirror ${spaceId}: ${r.reason}: ${r.message}`);
  return r;
}
