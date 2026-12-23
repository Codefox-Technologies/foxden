import { and, count, eq, gte, inArray, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { studioAiCalls } from "@/lib/db/schema";
import { CAP_REFUSE, STUDIO_CAPS } from "./words";

/**
 * Counted from what is stored, so the app, the worker and every replica count the same calls. The count and the new
 * row are one transaction under a lock on the person and the kind, so two presses at once cannot both pass the last
 * place. An ask sent again with its request id counts once.
 */
export type CapKind = keyof typeof STUDIO_CAPS;

/** The place an ask took under its cap: the stored row, or null when the same ask (its request id) already counted. */
export interface Place {
  place: number | null;
}

export async function takeCall(db: Db, personId: string, kind: CapKind, requestId: string | null, now: Date = new Date()): Promise<{ error: string } | Place> {
  return db.transaction(async (tx) => {
    // One lock for the kinds that share a cap, so a draft and a translation pressed at once cannot both take its last
    // place.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`studio.cap:${personId}:${(SHARED_CAPS[kind] ?? [kind]).join("+")}`}))`);
    if (requestId) {
      const [seen] = await tx
        .select({ id: studioAiCalls.id })
        .from(studioAiCalls)
        .where(and(eq(studioAiCalls.personId, personId), eq(studioAiCalls.kind, kind), eq(studioAiCalls.requestId, requestId)))
        .limit(1);
      if (seen) return { place: null };
    }
    const full = await capReached(tx, personId, kind, now);
    if (full) return full;
    const [row] = await tx.insert(studioAiCalls).values({ personId, kind, requestId, at: now }).returning({ id: studioAiCalls.id });
    return { place: row!.id };
  });
}

const SHARED_CAPS: Partial<Record<CapKind, readonly CapKind[]>> = { draft: ["draft", "translate"], translate: ["draft", "translate"] };

async function capReached(dbx: DbOrTx, personId: string, kind: CapKind, now: Date): Promise<{ error: string } | null> {
  const caps = STUDIO_CAPS[kind];
  const counted = SHARED_CAPS[kind] ?? [kind];
  for (const [window, ms, max] of [
    ["hour", 3_600_000, "perHour" in caps ? caps.perHour : null],
    ["day", 86_400_000, caps.perDay],
  ] as const) {
    if (max === null) continue;
    const [row] = await dbx
      .select({ n: count() })
      .from(studioAiCalls)
      .where(and(eq(studioAiCalls.personId, personId), inArray(studioAiCalls.kind, [...counted]), gte(studioAiCalls.at, new Date(now.getTime() - ms))));
    if ((row?.n ?? 0) >= max) return { error: CAP_REFUSE[kind](window, max) };
  }
  return null;
}

/** Read without taking a place; the ask itself still takes one with {@link takeCall}. */
export async function underCap(dbx: DbOrTx, personId: string, kind: CapKind, now: Date = new Date()): Promise<boolean> {
  return (await capReached(dbx, personId, kind, now)) === null;
}

/**
 * For an ask refused before any model call. One that reached the model keeps its place, failed or not: it may have
 * been billed.
 */
export async function giveBack(db: Db, taken: Place): Promise<void> {
  if (taken.place !== null) await db.delete(studioAiCalls).where(eq(studioAiCalls.id, taken.place));
}
