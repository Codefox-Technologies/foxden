import "server-only";
import { getDb } from "./db";
import type { GlossaryEntry } from "./glossary";

/**
 * A save replaces the whole list in one transaction, so a reader never sees half an edit. Without DATABASE_URL
 * a process Map stands in.
 */

export interface StoredGlossary {
  entries: GlossaryEntry[];
  updatedAt: string | null;
  updatedBy: string | null;
}

const globalForMem = globalThis as unknown as { __arcticGlossary?: Map<string, StoredGlossary> };
const mem: Map<string, StoredGlossary> =
  globalForMem.__arcticGlossary ?? (globalForMem.__arcticGlossary = new Map());

interface Row {
  term: string;
  sounds_like: unknown;
  note: string | null;
  updated_at: string;
  updated_by: string | null;
}

function variants(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

export async function getGlossary(orgId: string): Promise<StoredGlossary> {
  const db = getDb();
  if (!db) return mem.get(orgId) ?? { entries: [], updatedAt: null, updatedBy: null };
  const rows = await db<Row[]>`
    select term, sounds_like, note, updated_at, updated_by
      from org_glossary_terms where org_id = ${orgId}
     order by position, term`;
  return {
    entries: rows.map((r) => ({ term: r.term, soundsLike: variants(r.sounds_like), note: r.note })),
    updatedAt: rows[0]?.updated_at ?? null,
    updatedBy: rows[0]?.updated_by ?? null,
  };
}

/** For the enhance job: a failed read is no glossary, never a failed job. */
export async function glossaryEntries(orgId: string | null | undefined): Promise<GlossaryEntry[]> {
  if (!orgId) return [];
  try {
    return (await getGlossary(orgId)).entries;
  } catch {
    console.warn(`[glossary] read failed for org ${orgId}`);
    return [];
  }
}

/** `entries` are already validated. */
export async function setGlossary(
  orgId: string,
  entries: GlossaryEntry[],
  updatedBy: string,
): Promise<StoredGlossary> {
  const updatedAt = new Date().toISOString();
  const next: StoredGlossary = { entries, updatedAt: entries.length ? updatedAt : null, updatedBy };
  const db = getDb();
  if (!db) {
    mem.set(orgId, next);
    return next;
  }
  await db.begin(async (tx) => {
    await tx`delete from org_glossary_terms where org_id = ${orgId}`;
    if (entries.length) {
      await tx`
        insert into org_glossary_terms ${tx(
          entries.map((e, position) => ({
            org_id: orgId,
            term: e.term,
            sounds_like: tx.json(e.soundsLike),
            note: e.note,
            position,
            updated_at: updatedAt,
            updated_by: updatedBy,
          })),
        )}`;
    }
  });
  return next;
}
