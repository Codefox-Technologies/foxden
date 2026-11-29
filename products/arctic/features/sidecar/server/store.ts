import "server-only";
import { isSidecarEnabled } from "@/features/sidecar/config";
import { getDb, getMeetingById } from "@/lib/db";
import { createEmptySidecarSession, normalizeSidecarSession, scrubRedactedSidecarText } from "./core";
import type { SidecarSession } from "../types";

/**
 * Persistence boundary for Arctic Sidecar.
 *
 * Sidecar state is intentionally not embedded in Meeting.data. Long-running
 * model jobs update this row without racing meeting title, note, visibility,
 * or status writes. Every query includes org_id even though meeting_id is a
 * foreign key: callers must never accidentally turn an opaque id into a
 * cross-tenant capability.
 */

export interface SidecarRecord {
  meetingId: string;
  orgId: string;
  enabled: boolean;
  inputHash?: string;
  runCount: number;
  lastRunMs?: number;
  lastErrorCode?: string;
  session: SidecarSession;
}

interface StoredRecord extends SidecarRecord {
  createdAt: string;
}

const globalForSidecar = globalThis as unknown as {
  __arcticSidecarSessions?: Map<string, StoredRecord>;
};
const mem =
  globalForSidecar.__arcticSidecarSessions ??=
    new Map<string, StoredRecord>();

function parseState(raw: unknown): SidecarSession {
  try {
    const value = typeof raw === "string" ? JSON.parse(raw) : raw;
    return normalizeSidecarSession(value);
  } catch {
    // A corrupt legacy/manual row must not expose arbitrary JSON or crash every
    // meeting read. Recovery starts from a bounded, known-safe empty state.
    return createEmptySidecarSession();
  }
}

function decodeRow(row: {
  meeting_id: string;
  org_id: string;
  enabled: number;
  input_hash: string | null;
  run_count: number;
  last_run_ms: number | null;
  last_error_code: string | null;
  state: string;
  created_at: string;
}): StoredRecord {
  return {
    meetingId: row.meeting_id,
    orgId: row.org_id,
    enabled: row.enabled === 1,
    ...(row.input_hash ? { inputHash: row.input_hash } : {}),
    runCount: Math.max(0, Number(row.run_count) || 0),
    ...(row.last_run_ms !== null ? { lastRunMs: Math.max(0, Number(row.last_run_ms) || 0) } : {}),
    ...(row.last_error_code ? { lastErrorCode: row.last_error_code } : {}),
    session: parseState(row.state),
    createdAt: row.created_at,
  };
}

export async function getSidecarRecord(
  meetingId: string,
  orgId: string,
): Promise<SidecarRecord | null> {
  if (!isSidecarEnabled()) return null;
  const db = getDb();
  if (!db) {
    const row = mem.get(meetingId);
    if (!row || row.orgId !== orgId) return null;
    const meeting = await getMeetingById(meetingId);
    if (!meeting || meeting.orgId !== orgId) {
      mem.delete(meetingId);
      return null;
    }
    return { ...row, session: normalizeSidecarSession(row.session) };
  }
  const [row] = await db<Parameters<typeof decodeRow>[0][]>`
    select meeting_id, org_id, enabled, input_hash, run_count, last_run_ms,
           last_error_code, state, created_at
      from sidecar_sessions
     where meeting_id = ${meetingId} and org_id = ${orgId}
     limit 1`;
  return row ? decodeRow(row) : null;
}

export async function getSidecarSession(
  meetingId: string,
  orgId: string,
): Promise<SidecarSession | null> {
  return (await getSidecarRecord(meetingId, orgId))?.session ?? null;
}

export interface SidecarMutationMeta {
  enabled?: boolean;
  inputHash?: string | null;
  incrementRunCount?: boolean;
  lastRunMs?: number;
  lastErrorCode?: string | null;
  /** Commit only if this observer generation still owns the row. */
  expectedInputHash?: string | null;
}

/**
 * Atomically read, validate, mutate, and persist one tenant-owned session.
 * Returns null only when a CAS loses or an existing meeting id belongs to a
 * different org. The updater always receives freshly committed state.
 */
export async function mutateSidecarSession(
  meetingId: string,
  orgId: string,
  updater: (current: SidecarSession) => SidecarSession | null,
  meta: SidecarMutationMeta = {},
): Promise<SidecarSession | null> {
  if (!isSidecarEnabled()) return null;
  const db = getDb();
  const now = new Date().toISOString();

  if (!db) {
    const existing = mem.get(meetingId);
    if (existing && existing.orgId !== orgId) return null;
    const meeting = await getMeetingById(meetingId);
    if (!meeting || meeting.orgId !== orgId) return null;
    if (
      Object.prototype.hasOwnProperty.call(meta, "expectedInputHash") &&
      (existing?.inputHash ?? null) !== (meta.expectedInputHash ?? null)
    ) {
      return null;
    }
    const current = existing?.session ?? createEmptySidecarSession(now);
    const updated = updater(current);
    if (!updated) return null;
    const candidate = normalizeSidecarSession(updated, now);
    const next: SidecarSession = {
      ...candidate,
      revision: Math.max(current.revision + 1, candidate.revision),
      updatedAt: now,
    };
    const stored: StoredRecord = {
      meetingId,
      orgId,
      enabled: meta.enabled ?? existing?.enabled ?? false,
      ...(meta.inputHash !== undefined
        ? meta.inputHash
          ? { inputHash: meta.inputHash }
          : {}
        : existing?.inputHash
          ? { inputHash: existing.inputHash }
          : {}),
      runCount: (existing?.runCount ?? 0) + (meta.incrementRunCount ? 1 : 0),
      ...(meta.lastRunMs !== undefined
        ? { lastRunMs: Math.max(0, Math.round(meta.lastRunMs)) }
        : existing?.lastRunMs !== undefined
          ? { lastRunMs: existing.lastRunMs }
          : {}),
      ...(meta.lastErrorCode !== undefined
        ? meta.lastErrorCode
          ? { lastErrorCode: meta.lastErrorCode }
          : {}
        : existing?.lastErrorCode
          ? { lastErrorCode: existing.lastErrorCode }
          : {}),
      session: next,
      createdAt: existing?.createdAt ?? now,
    };
    mem.set(meetingId, stored);
    return next;
  }

  return db.begin(async (tx): Promise<SidecarSession | null> => {
    // `for update` holds the row until commit, so a concurrent mutation reads
    // this one's result (or loses its CAS) instead of the same stale state.
    const [row] = await tx<Parameters<typeof decodeRow>[0][]>`
      select meeting_id, org_id, enabled, input_hash, run_count, last_run_ms,
             last_error_code, state, created_at
        from sidecar_sessions where meeting_id = ${meetingId} and org_id = ${orgId} limit 1
         for update`;
    const existing = row ? decodeRow(row) : null;
    if (
      Object.prototype.hasOwnProperty.call(meta, "expectedInputHash") &&
      (existing?.inputHash ?? null) !== (meta.expectedInputHash ?? null)
    ) {
      return null;
    }

    const current = existing?.session ?? createEmptySidecarSession(now);
    const updated = updater(current);
    if (!updated) return null;
    const candidate = normalizeSidecarSession(updated, now);
    const next: SidecarSession = {
      ...candidate,
      revision: Math.max(current.revision + 1, candidate.revision),
      updatedAt: now,
    };
    const enabled = meta.enabled ?? existing?.enabled ?? false;
    const inputHash = meta.inputHash !== undefined ? meta.inputHash : existing?.inputHash ?? null;
    const runCount = (existing?.runCount ?? 0) + (meta.incrementRunCount ? 1 : 0);
    const lastRunMs =
      meta.lastRunMs !== undefined
        ? Math.max(0, Math.round(meta.lastRunMs))
        : existing?.lastRunMs ?? null;
    const lastErrorCode =
      meta.lastErrorCode !== undefined ? meta.lastErrorCode : existing?.lastErrorCode ?? null;

    if (existing) {
      const result = await tx`
        update sidecar_sessions
           set enabled = ${enabled ? 1 : 0}, status = ${next.status},
               last_analyzed_seq = ${next.lastAnalyzedSeq ?? 0}, input_hash = ${inputHash},
               run_count = ${runCount}, last_run_ms = ${lastRunMs},
               last_error_code = ${lastErrorCode}, state = ${JSON.stringify(next)},
               updated_at = ${now}
         where meeting_id = ${meetingId} and org_id = ${orgId}`;
      if (result.count !== 1) return null;
    } else {
      // Only through a same-org meeting. A concurrent first write that won the
      // insert makes this one a lost CAS (nothing inserted), never an error.
      const result = await tx`
        insert into sidecar_sessions
          (meeting_id, org_id, enabled, status, last_analyzed_seq, input_hash,
           run_count, last_run_ms, last_error_code, state, created_at, updated_at)
        select id, ${orgId}, ${enabled ? 1 : 0}, ${next.status}, ${next.lastAnalyzedSeq ?? 0},
               ${inputHash}, ${runCount}, ${lastRunMs}, ${lastErrorCode},
               ${JSON.stringify(next)}, ${now}, ${now}
          from meetings where id = ${meetingId} and org_id = ${orgId}
        on conflict (meeting_id) do nothing`;
      if (result.count !== 1) return null;
    }
    return next;
  });
}

/**
 * Transcript redaction: strip every verbatim copy of the meeting's redacted
 * lines from its Sidecar state (see scrubRedactedSidecarText). Returns how
 * many items were removed; the caller then reclaims the deleted space.
 *
 * Driven by the meeting's `transcript_redactions` tombstones rather than by
 * the ids of one request, so it is idempotent, completes a scrub that failed
 * after an earlier delete, and also cleans lines redacted before it existed.
 * Clears `input_hash` in the same write: an observer that read the transcript
 * before the delete then loses its CAS instead of merging the words back.
 *
 * Deliberately NOT flag-gated (like scrubAssistCardText): state written while
 * the feature was on must still be scrubbed after it is switched off. A no-op
 * when the table was never created.
 */
export async function scrubSidecarRedactedText(meetingId: string, orgId: string): Promise<number> {
  const db = getDb();
  const now = new Date().toISOString();
  if (!db) {
    const existing = mem.get(meetingId);
    if (!existing || existing.orgId !== orgId) return 0;
    const meeting = await getMeetingById(meetingId);
    if (!meeting || meeting.orgId !== orgId) return 0;
    // Memory mode keeps no tombstones: a cited segment that is gone was removed.
    const present = new Set(meeting.transcript.map((s) => s.id));
    const { now: current, objections, scope } = existing.session;
    const cited = [current, objections, scope.decisions, scope.assumptions, scope.gaps, scope.contradictions]
      .flat()
      .flatMap((insight) => insight.evidence.map((e) => e.segmentId));
    const gone = new Set(cited.filter((id) => !present.has(id)));
    const { session, removed } = scrubRedactedSidecarText(existing.session, gone);
    if (removed === 0) return 0;
    const next = normalizeSidecarSession(session, now);
    mem.set(meetingId, {
      ...existing,
      inputHash: undefined,
      session: { ...next, revision: existing.session.revision + 1, updatedAt: now },
    });
    return removed;
  }
  const [table] = await db<{ t: string | null }[]>`select to_regclass('sidecar_sessions') as t`;
  if (!table?.t) return 0;
  return db.begin(async (tx): Promise<number> => {
    const [row] = await tx<{ state: string }[]>`
      select state from sidecar_sessions where meeting_id = ${meetingId} and org_id = ${orgId}
       limit 1 for update`;
    if (!row) return 0;
    const redacted = new Set(
      (
        await tx<{ seg_id: string }[]>`
          select seg_id from transcript_redactions where meeting_id = ${meetingId}`
      ).map((r) => r.seg_id),
    );
    if (redacted.size === 0) return 0;
    const current = parseState(row.state);
    const { session, removed } = scrubRedactedSidecarText(current, redacted);
    if (removed === 0) return 0;
    const next: SidecarSession = {
      ...normalizeSidecarSession(session, now),
      revision: current.revision + 1,
      updatedAt: now,
    };
    await tx`
      update sidecar_sessions set state = ${JSON.stringify(next)}, input_hash = null, updated_at = ${now}
       where meeting_id = ${meetingId} and org_id = ${orgId}`;
    return removed;
  });
}

/** Durable queue recovery input. Never includes state/content in logs. */
export async function listRecoverableSidecarRecords(): Promise<SidecarRecord[]> {
  if (!isSidecarEnabled()) return [];
  const db = getDb();
  if (!db) {
    const records: SidecarRecord[] = [];
    for (const row of mem.values()) {
      if (!row.enabled) continue;
      const meeting = await getMeetingById(row.meetingId);
      if (!meeting || meeting.orgId !== row.orgId) {
        mem.delete(row.meetingId);
        continue;
      }
      records.push({ ...row, session: normalizeSidecarSession(row.session) });
    }
    return records;
  }
  const rows = await db<Parameters<typeof decodeRow>[0][]>`
    select meeting_id, org_id, enabled, input_hash, run_count, last_run_ms,
           last_error_code, state, created_at
      from sidecar_sessions
     where enabled = 1`;
  // Every enabled row is a recovery candidate: even a ready session may have
  // received a transcript callback during the in-memory debounce window just
  // before a deploy. The queue performs a cheap high-water/delta check.
  return rows.map(decodeRow);
}
