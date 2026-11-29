/**
 * Where a live session meets the write path (design §6.3, §6.6). The collab service calls these;
 * the write path (`lib/write/session.ts`) implements them, moving the page between idle, live and
 * clash under its lock, cutting versions and closing clashes. The collab service never changes
 * `doc_state.state`, and never appends to the log, itself.
 *
 * When the service calls each:
 * - `open` before it serves the first client of a page, and again before it appends an edit to a
 *   page whose session it ended for idleness (or that `appendEdit` answered "idle");
 * - `appendEdit` for every batch of client edits, one call per run of one connection's updates, and
 *   acknowledges them only once it answers `ok`. It passes the epoch its doc was loaded under: an
 *   answer of "epoch" means a purge rewrote the log after the room last looked, so the edits may
 *   carry purged text back; the room appends nothing and resets the page's clients. An answer of
 *   "too-large" means the edits would take the doc past its limit (§15.4): nothing was appended, and
 *   the room tells that connection, which keeps them until its person changes something. An answer
 *   of "closed" means the page's space was archived or deleted: nothing was appended, and the room
 *   closes that connection as unauthorised and decides access again for the others;
 * - `save` when a client asks to save a version, after every edit that client sent before asking
 *   is committed; a refusal is relayed to that client;
 * - `cut` when nobody has typed for `SESSION_IDLE_MS` while the page is still open: the session's
 *   version is cut and the page stays live, so a write that lands later merges into the doc on
 *   everyone's screen instead of past it (§6.6);
 * - `end` when the last client has left (after `SESSION_GRACE_MS`, so a reload does not cut a
 *   version). Only this, and the sweep of a dead process's sessions (collab/sweep.ts), make a page
 *   idle: a page is never idle while a room has it open.
 *
 * `authorIds` is everyone whose edits the service committed since the last version it cut.
 */
import { sql, type SQL } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { appendUpdates, withPageLock } from "@/lib/doc/log";

/**
 * The advisory key a page's open rooms hold shared, in every collab process (collab/sweep.ts). Taken
 * exclusively (`pg_try_advisory_xact_lock`), it says no process has the page open: how the sweep and
 * a move know, since `doc_state.state` is the session's, not the screen's.
 */
export const roomLockName = (pageId: string) => `library-room:${pageId}`;
export const roomKey = (pageId: string): SQL => sql`hashtextextended(${roomLockName(pageId)}, 0)`;

export interface SessionHooks {
  /** idle -> live; brings the live doc up to the latest version if a write landed while idle. */
  open(pageId: string): Promise<void>;
  /**
   * Appends a client's edits to the live doc's log (`appendUpdates` under the page lock). Refused
   * while the page is idle, when `epoch` is not the page's (checked under the same lock, so a purge
   * cannot commit between the check and the append), and when the edits would take the doc past its
   * limit; closes a clash an edit resolves. Refused as "closed" when the page's space is archived or deleted: nothing
   * was appended, and the room closes that connection as one whose edit right has gone.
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
  /** Nobody typed for SESSION_IDLE_MS (10 min, §6.3), with the page still open: cut a version, base moves, stays live (clash stays clash). */
  cut(pageId: string, by: { authorIds: string[] }): Promise<void>;
  /** Everyone left (§6.3): cut a version, live -> idle (clash stays clash). */
  end(pageId: string, by: { authorIds: string[] }): Promise<void>;
}

/** Ten minutes without typing ends a session (§6.3). An open decision (§20.2): change it here only. */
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
 * A stand-in for the write path that appends edits and cuts no versions, keeping idle and live as
 * the real one does (an edit to a page nobody opened is refused "idle"). The collab service runs on
 * it until the write path's hooks are wired in.
 */
export function standInSessionHooks(db: Db): SessionHooks {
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
