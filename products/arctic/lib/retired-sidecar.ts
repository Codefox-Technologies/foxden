import "server-only";
import { getDb } from "./db";
import { PLAIN_KEY_ID } from "./transcript-crypto";

/**
 * Nothing writes or reads these tables any more, but a box that ran the retired helper still holds them, and
 * two copied transcript lines word for word: removing part of a meeting must reach those copies. Deleting the
 * meeting cascades to them.
 */

interface Cited {
  evidence?: { segmentId?: string }[];
}

export function dropCited(value: unknown, removed: ReadonlySet<string>): { value: unknown; dropped: number } {
  let dropped = 0;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      const kept = v.filter((item) => {
        const evidence = (item as Cited | null)?.evidence;
        const cites = Array.isArray(evidence) && evidence.some((e) => !!e?.segmentId && removed.has(e.segmentId));
        if (cites) dropped += 1;
        return !cites;
      });
      return kept.map(walk);
    }
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return { value: walk(value), dropped };
}

/**
 * Driven by `transcript_redactions`, not one request's ids, so a retry finishes a scrub that failed. Returns
 * how many were changed.
 */
export async function scrubRetiredSidecar(meetingId: string, orgId: string): Promise<number> {
  const db = getDb();
  if (!db) return 0;
  const [have] = await db<{ cards: string | null; sessions: string | null }[]>`
    select to_regclass('sidecar_agent_assist_cards') as cards, to_regclass('sidecar_sessions') as sessions`;
  let changed = 0;
  if (have?.cards) {
    const cards = await db`
      update sidecar_agent_assist_cards set headline = '', evidence = null, key_id = ${PLAIN_KEY_ID}
       where meeting_id = ${meetingId} and org_id = ${orgId} and (headline <> '' or evidence is not null)`;
    changed += cards.count;
  }
  if (have?.sessions) {
    changed += await db.begin(async (tx): Promise<number> => {
      const [row] = await tx<{ state: string }[]>`
        select state from sidecar_sessions where meeting_id = ${meetingId} and org_id = ${orgId} for update`;
      if (!row) return 0;
      const removed = new Set(
        (await tx<{ seg_id: string }[]>`select seg_id from transcript_redactions where meeting_id = ${meetingId}`).map((r) => r.seg_id),
      );
      let state: unknown;
      try {
        state = JSON.parse(row.state);
      } catch {
        state = {};
      }
      const { value, dropped } = dropCited(state, removed);
      if (dropped === 0) return 0;
      // A draft may quote a dropped insight without citing it, so the drafts go with it.
      const next = { ...(value as Record<string, unknown>), artifacts: [] };
      await tx`
        update sidecar_sessions set state = ${JSON.stringify(next)}, input_hash = null
         where meeting_id = ${meetingId} and org_id = ${orgId}`;
      return dropped;
    });
  }
  return changed;
}
