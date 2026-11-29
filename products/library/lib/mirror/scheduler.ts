/**
 * When mirrors run, inside the extractor (§5.7, §15.1): a run asked for by a webhook's job or by
 * the poll, one at a time per mirror in this process. A run asked for while one is going is folded
 * into one more after it, so a push that lands mid-run shows up as soon as that run ends, and twenty
 * pushes in a minute cost two runs, not twenty. Across processes the run's advisory lock decides.
 *
 * **The poll** is the fallback for a repository that sends no webhooks: every `MIRROR_POLL_MS`
 * (30 s), `git ls-remote` for each mirror's branch, and a run for any whose head is not its last
 * mirrored commit. A mirror whose remote cannot be reached says why on its settings.
 */
import path from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { mirrors, spaces } from "@/lib/db/schema";
import { mirrorBox } from "./config";
import { remoteHead } from "./remote";
import { mirrorDir, runMirror, type RunDeps, type RunResult } from "./run";

export const MIRROR_POLL_MS = 30_000;

export interface MirrorScheduler {
  /** Runs the mirror now, or once more after the run already going; resolves when it has run. */
  request(spaceId: string): Promise<void>;
  /** One poll of every mirror's remote. Overlapping calls share the one in progress. */
  poll(): Promise<void>;
  /** Waits for every run going in this process. */
  drain(): Promise<void>;
}

export function createMirrorScheduler(db: Db, deps: RunDeps & { onRun?: (spaceId: string, r: RunResult) => void } = {}): MirrorScheduler {
  const going = new Map<string, { again: boolean; done: Promise<void> }>();
  let polling: Promise<void> | null = null;

  function request(spaceId: string): Promise<void> {
    const now = going.get(spaceId);
    if (now) {
      now.again = true;
      return now.done;
    }
    const entry = { again: false, done: Promise.resolve() };
    entry.done = (async () => {
      try {
        do {
          entry.again = false;
          const result = await runMirror(spaceId, { db, ...deps });
          deps.onRun?.(spaceId, result);
        } while (entry.again);
      } finally {
        going.delete(spaceId);
      }
    })();
    going.set(spaceId, entry);
    return entry.done;
  }

  async function pollOnce(): Promise<void> {
    const all = await db.select({ spaceId: mirrors.spaceId, repository: mirrors.repository, branch: mirrors.branch, credential: mirrors.credential, lastCommit: mirrors.lastCommit })
      .from(mirrors)
      // An archived or deleted space's mirror stops following git (0094), and picks up where it was on restore.
      .innerJoin(spaces, and(eq(spaces.id, mirrors.spaceId), isNull(spaces.archivedAt), isNull(spaces.deletedAt)));
    const knownHosts = path.join(deps.dir ?? mirrorDir(), "known_hosts");
    for (const m of all) {
      if (going.has(m.spaceId)) continue;
      try {
        const head = await remoteHead({ repository: m.repository, credential: m.credential ? mirrorBox.decryptSecret(m.credential) : null }, m.branch, knownHosts);
        if (!head) throw new Error(`The repository has no branch ${m.branch}.`);
        if (head !== m.lastCommit) void request(m.spaceId);
      } catch (e) {
        await db.update(mirrors).set({ lastRunAt: new Date(), lastError: (e instanceof Error ? e.message : String(e)).slice(0, 1000) }).where(eq(mirrors.spaceId, m.spaceId));
      }
    }
  }

  return {
    request,
    poll: () => (polling ??= pollOnce().finally(() => (polling = null))),
    drain: async () => {
      await Promise.all([...going.values()].map((g) => g.done));
    },
  };
}
