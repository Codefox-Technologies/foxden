/**
 * An attempt is counted against a digest of what it is limited by, never the address itself and never an
 * IP address.
 */
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { outsiderAttempts, type AttemptKind } from "@/lib/db/schema";

const HOUR_MS = 3_600_000;
const subjectOf = (kind: AttemptKind, key: string) => sha256Hex(`${kind}:${key}`);

export async function overLimit(db: DbOrTx, kind: AttemptKind, key: string, limit: number, now = new Date()): Promise<boolean> {
  return (await attemptsInHour(db, kind, key, now)) >= limit;
}

export async function attemptsInHour(db: DbOrTx, kind: AttemptKind, key: string, now = new Date()): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(outsiderAttempts)
    .where(and(eq(outsiderAttempts.kind, kind), eq(outsiderAttempts.subject, subjectOf(kind, key)), gt(outsiderAttempts.at, new Date(now.getTime() - HOUR_MS))));
  return row?.n ?? 0;
}

export async function recordAttempt(db: DbOrTx, kind: AttemptKind, key: string, now = new Date()): Promise<void> {
  await db.insert(outsiderAttempts).values({ kind, subject: subjectOf(kind, key), at: now });
}

/** Attempts a day old count against nothing. */
export async function sweepAttempts(db: DbOrTx, now = new Date()): Promise<number> {
  const gone = await db.delete(outsiderAttempts).where(lt(outsiderAttempts.at, new Date(now.getTime() - 24 * HOUR_MS))).returning({ at: outsiderAttempts.at });
  return gone.length;
}
