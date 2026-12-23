/**
 * Where a live session meets the write path. The collab service calls these and never changes
 * `doc_state.state`, or appends to the log, itself.
 * - `open`: before the first client is served, and before an edit to a page whose session went idle.
 * - `appendEdit`: for every run of one connection's updates, acknowledged only on `ok`. "epoch" means a
 * purge rewrote the log, so the edits may carry purged text back. On "epoch", "too-large" and "closed"
 * (the space archived or deleted) nothing was appended.
 * - `save`: after every edit that client sent before asking is committed.
 * - `cut`: when nobody has typed for `SESSION_IDLE_MS`. The page stays live, so a later write merges into
 * the doc on everyone's screen.
 * - `end`: when the last client has left, after `SESSION_GRACE_MS`. Only this and the sweep
 * (collab/sweep.ts) make a page idle: never while a room has it open.
 * `authorIds` is everyone whose edits were committed since the last version it cut.
 */
import { sql, type SQL } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { appendUpdates, withPageLock } from "@/lib/doc/log";

/**
 * Open rooms hold it shared, in every collab process. Taken exclusively (`pg_try_advisory_xact_lock`), it
 * says no process has the page open, which `doc_state.state` does not.
 */
export const roomLockName = (pageId: string) => `library-room:${pageId}`;
export const roomKey = (pageId: string): SQL => sql`hashtextextended(${roomLockName(pageId)}, 0)`;

export interface SessionHooks {
  /** idle -> live; brings the live doc up to the latest version if a write landed while idle. */
  open(pageId: string): Promise<void>;
  /**
   * Under the page lock. Refused while the page is idle, when `epoch` is not the page's (checked under the
   * same lock, so a purge cannot commit in between), when the doc would pass its limit, and as "closed" when
   * the page's space is archived or deleted. Closes a clash an edit resolves.
   */
  appendEdit(input: {
    organisationId: string;
    pageId: string;
    updates: Uint8Array[];
    authorId: string;
    epoch: number;
  }): Promise<{ ok: true; seqs: number[]; resolvedClashIds: string[] } | { ok: false; reason: "idle" | "epoch" | "too-large" | "closed" }>;
  /** An explicit "save a version" from a client, with its note and name when it gave them. Refused while the page is in clash. */
  save(pageId: string, by: { authorIds: string[]; note?: string; name?: string }): Promise<{ ok: true; version: number } | { ok: false; reason: "clash" | "unchanged" }>;
  /** Nobody typed for SESSION_IDLE_MS (10 min), with the page still open: cut a version, base moves, stays live (clash stays clash). */
  cut(pageId: string, by: { authorIds: string[] }): Promise<void>;
  /** Everyone left: cut a version, live -> idle (clash stays clash). */
  end(pageId: string, by: { authorIds: string[] }): Promise<void>;
}

/** Ten minutes without typing ends a session. An open decision: change it here only. */
export const SESSION_IDLE_MS = 10 * 60_000;

/** How long a page waits, once its last client has left, before its session ends. */
export const SESSION_GRACE_MS = 5_000;

export type HookCall =
  | { hook: "open"; pageId: string }
  | { hook: "appendEdit"; pageId: string; authorId: string; updates: number }
  | { hook: "save"; pageId: string; authorIds: string[]; note?: string; name?: string }
  | { hook: "cut"; pageId: string; authorIds: string[] }
  | { hook: "end"; pageId: string; authorIds: string[] };

/**
 * A stand-in for the write path: it appends edits and cuts no versions, and refuses an edit to a page
 * nobody opened as "idle", as the real one does.
 */
function standInSessionHooks(db: Db): SessionHooks {
  const live = new Set<string>();
  return {
    async open(pageId) {
      live.add(pageId);
    },
    async appendEdit(input) {
      if (!live.has(input.pageId)) return { ok: false, reason: "idle" };
      return withPageLock(db, input.pageId, async (tx, state) => {
        if (state.epoch !== input.epoch) return { ok: false, reason: "epoch" } as const;
        return { ok: true, seqs: await appendUpdates(tx, input), resolvedClashIds: [] };
      });
    },
    async save() {
      return { ok: false, reason: "unchanged" };
    },
    async cut() {},
    async end(pageId) {
      live.delete(pageId);
    },
  };
}

/** The stand-in for tests: it records every call, and numbers versions unless `refuseSaves` is set. */
export function recordingSessionHooks(db: Db): SessionHooks & { calls: HookCall[]; refuseSaves: "clash" | "unchanged" | null } {
  const inner = standInSessionHooks(db);
  let version = 0;
  const hooks: SessionHooks & { calls: HookCall[]; refuseSaves: "clash" | "unchanged" | null } = {
    calls: [],
    refuseSaves: null,
    async open(pageId) {
      hooks.calls.push({ hook: "open", pageId });
      await inner.open(pageId);
    },
    async appendEdit(input) {
      hooks.calls.push({ hook: "appendEdit", pageId: input.pageId, authorId: input.authorId, updates: input.updates.length });
      return inner.appendEdit(input);
    },
    async save(pageId, by) {
      hooks.calls.push({ hook: "save", pageId, ...by });
      return hooks.refuseSaves ? { ok: false, reason: hooks.refuseSaves } : { ok: true, version: ++version };
    },
    async cut(pageId, by) {
      hooks.calls.push({ hook: "cut", pageId, ...by });
    },
    async end(pageId, by) {
      hooks.calls.push({ hook: "end", pageId, ...by });
      await inner.end(pageId, by);
    },
  };
  return hooks;
}
