import "server-only";
import { randomUUID } from "node:crypto";
import { getDb } from "./db";
import type { CorrectionSource, ExpandedCorrection } from "./corrections-engine";

/**
 * The stored half of the transcript-corrections layer (`transcript_corrections`
 * in lib/schema.pg.sql, ARC-162). One row per distinct (segment, original,
 * replacement): the unique key makes a re-run a no-op (`on conflict do
 * nothing`), and an undone correction stays undone, because undo is the
 * user's word and a later pass never resurrects it. Raw postgres.js, like
 * lib/glossary-store.ts; with no DATABASE_URL a process Map stands in.
 *
 * The transcript itself is untouched: these rows are the correction view,
 * applied at read time (lib/corrections-engine.ts `applyCorrections`), undone
 * by flipping `status`.
 */

export interface StoredCorrection {
  id: string;
  meetingId: string;
  segId: string;
  original: string;
  replacement: string;
  term: string;
  source: CorrectionSource;
  reason: string | null;
  status: "applied" | "undone";
  createdAt: string;
  undoneAt: string | null;
}

export type NewCorrection = Omit<ExpandedCorrection, "source"> & { source?: CorrectionSource };

interface Row {
  id: string;
  meeting_id: string;
  seg_id: string;
  original: string;
  replacement: string;
  term: string;
  source: string;
  reason: string | null;
  status: string;
  created_at: string;
  undone_at: string | null;
}

function toStored(r: Row): StoredCorrection {
  return {
    id: r.id,
    meetingId: r.meeting_id,
    segId: r.seg_id,
    original: r.original,
    replacement: r.replacement,
    term: r.term,
    source: r.source === "glossary" ? "glossary" : "llm",
    reason: r.reason,
    status: r.status === "undone" ? "undone" : "applied",
    createdAt: r.created_at,
    undoneAt: r.undone_at,
  };
}

// globalThis so dev hot-reload and route-bundle duplication share one store
// (same pattern as lib/glossary-store.ts's mem map).
const globalForMem = globalThis as unknown as { __arcticCorrections?: Map<string, StoredCorrection[]> };
const mem: Map<string, StoredCorrection[]> =
  globalForMem.__arcticCorrections ?? (globalForMem.__arcticCorrections = new Map());

function memUpsert(meetingId: string, rows: NewCorrection[]): number {
  const list = mem.get(meetingId) ?? [];
  const key = (c: { segId: string; original: string; replacement: string }) =>
    `${c.segId}\u0000${c.original}\u0000${c.replacement}`;
  const existing = new Set(list.map(key));
  let inserted = 0;
  const now = new Date().toISOString();
  for (const row of rows) {
    if (existing.has(key(row))) continue; // already proposed once, in any status
    const stored: StoredCorrection = {
      id: `crr_${randomUUID()}`,
      meetingId,
      segId: row.segId,
      original: row.original,
      replacement: row.replacement,
      term: row.term,
      source: row.source ?? "llm",
      reason: row.reason ?? null,
      status: "applied",
      createdAt: now,
      undoneAt: null,
    };
    list.push(stored);
    existing.add(key(stored));
    inserted += 1;
  }
  mem.set(meetingId, list);
  return inserted;
}

/**
 * Persist accepted corrections. Rows already present in any status are
 * skipped (the unique key + `on conflict do nothing`), so a re-run neither
 * duplicates a correction nor resurrects an undone one. Returns how many were
 * written.
 */
export async function recordCorrections(meetingId: string, rows: NewCorrection[]): Promise<number> {
  if (rows.length === 0) return 0;
  const db = getDb();
  if (!db) return memUpsert(meetingId, rows);
  const values = rows.map((row) => ({
    id: `crr_${randomUUID()}`,
    meeting_id: meetingId,
    seg_id: row.segId,
    original: row.original,
    replacement: row.replacement,
    term: row.term,
    source: row.source ?? "llm",
    reason: row.reason ?? null,
  }));
  const inserted = await db`
    insert into transcript_corrections ${db(values)}
    on conflict (meeting_id, seg_id, original, replacement) do nothing
    returning id`;
  return inserted.length;
}

/** Every correction a meeting carries, applied and undone, oldest first. */
export async function listCorrections(meetingId: string): Promise<StoredCorrection[]> {
  const db = getDb();
  if (!db) return [...(mem.get(meetingId) ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const rows = await db<Row[]>`
    select id, meeting_id, seg_id, original, replacement, term, source, reason, status, created_at, undone_at
      from transcript_corrections
     where meeting_id = ${meetingId}
     order by created_at, id`;
  return rows.map(toStored);
}

/** Only the live ones, for the view-time pass. */
export async function appliedCorrections(meetingId: string): Promise<StoredCorrection[]> {
  const all = await listCorrections(meetingId);
  return all.filter((c) => c.status === "applied");
}

/**
 * Undo one correction: `applied` becomes `undone`, with a timestamp. Returns
 * the row as it now stands, or null when the id is unknown to the meeting or
 * already undone (an undo is idempotent at the caller's convenience).
 */
export async function undoCorrection(meetingId: string, correctionId: string): Promise<StoredCorrection | null> {
  const db = getDb();
  if (!db) {
    const list = mem.get(meetingId);
    const found = list?.find((c) => c.id === correctionId);
    if (!found || found.status !== "applied") return null;
    found.status = "undone";
    found.undoneAt = new Date().toISOString();
    return found;
  }
  const rows = await db<Row[]>`
    update transcript_corrections
       set status = 'undone', undone_at = arctic_now()
     where meeting_id = ${meetingId} and id = ${correctionId} and status = 'applied'
    returning id, meeting_id, seg_id, original, replacement, term, source, reason, status, created_at, undone_at`;
  return rows[0] ? toStored(rows[0]) : null;
}
