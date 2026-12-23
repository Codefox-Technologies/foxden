import { createHmac, getRandomValues } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { utcDay } from "@/lib/pages/visits";
import type { CodeState } from "./visits-estimate";

/**
 * HMAC-SHA256 under the day's salt over the counting surface, the address and the browser string: it tells visitors
 * apart within one UTC day on one surface and nothing else. The salt is kept for that day only. The address and the
 * browser string go no further, and the code is written nowhere: a visit's row keeps only its day number, which means
 * nothing once the salt is gone.
 * In memory it is on `globalThis`, because the proxy and the app are bundled apart.
 */

export const CODE_BYTES = 16;

export interface SaltHeld {
  day: string;
  bytes: Buffer;
}

export interface VisitorsState {
  salt: SaltHeld | null;
  loading: Map<string, Promise<Buffer>>;
  /** A later day drops them all. */
  day: string | null;
  surfaces: Map<string, Map<string, CodeState>>;
  size: number;
  /** No code is made for a shed event. */
  made: number;
  pepper: Buffer;
}

export const VISITORS: VisitorsState = ((globalThis as { __growthVisitors?: VisitorsState }).__growthVisitors ??= {
  salt: null,
  loading: new Map(),
  day: null,
  surfaces: new Map(),
  size: 0,
  made: 0,
  pepper: Buffer.from(getRandomValues(new Uint8Array(32))),
});

/** A digest under this process's own random key, so the buffer never holds the address itself. */
export const addressBucket = (key: string): string => createHmac("sha256", VISITORS.pepper).update(key).digest("base64url").slice(0, 22);

export function visitorCode(salt: Uint8Array, surface: string, address: string, browser: string): string {
  VISITORS.made += 1;
  return createHmac("sha256", salt).update(`${surface}\n${address}\n${browser}`).digest().subarray(0, CODE_BYTES).toString("base64url");
}

/** Its first 31 bits: meaningless on any other day. */
export function dayNumberOf(code: string): number {
  return Buffer.from(code, "base64url").readUInt32BE(0) & 0x7fffffff;
}

/** The salt held now for `day`, or null (a request then waits for `daySalt`). */
export const saltHeld = (day: string): Buffer | null => (VISITORS.salt?.day === day ? VISITORS.salt.bytes : null);

/** The day's row is made now when there is none, so two processes agree on it. */
export async function daySalt(now = new Date(), dbx: DbOrTx = getDb()): Promise<Buffer> {
  const day = utcDay(now);
  const held = saltHeld(day);
  if (held) return held;
  let loading = VISITORS.loading.get(day);
  if (!loading) {
    loading = readSalt(dbx, day).finally(() => VISITORS.loading.delete(day));
    VISITORS.loading.set(day, loading);
  }
  return loading;
}

async function readSalt(dbx: DbOrTx, day: string): Promise<Buffer> {
  const made = Buffer.from(getRandomValues(new Uint8Array(32)));
  const [row] = await dbx.execute<{ salt: Buffer }>(sql`
    WITH made AS (INSERT INTO analytics_day_salts (day, salt) VALUES (${day}::date, ${made}) ON CONFLICT (day) DO NOTHING RETURNING salt)
    SELECT salt FROM made UNION ALL SELECT salt FROM analytics_day_salts WHERE day = ${day}::date LIMIT 1`);
  // Another process made it while this statement waited on its row: the statement's snapshot cannot see that row, a
  // statement of its own can.
  const [again] = row ? [row] : await dbx.execute<{ salt: Buffer }>(sql`SELECT salt FROM analytics_day_salts WHERE day = ${day}::date`);
  if (!again) throw new Error("analytics: the day's salt was neither made nor found");
  // Yesterday's salt goes, and with it the open visits Growth's own pages and the blog kept for the day.
  await dbx.execute(sql`DELETE FROM analytics_day_salts WHERE day < ${day}::date`);
  await dbx.execute(sql`DELETE FROM analytics_day_visits WHERE day < ${day}::date`);
  const bytes = Buffer.from(again.salt);
  if (!VISITORS.salt || VISITORS.salt.day <= day) VISITORS.salt = { day, bytes };
  return bytes;
}

export async function deleteOldSalts(dbx: DbOrTx, now = new Date()): Promise<number> {
  const gone = await dbx.execute<{ day: string }>(sql`DELETE FROM analytics_day_salts WHERE day < ${utcDay(now)}::date RETURNING day::text AS day`);
  return [...gone].length;
}

export function forgetVisitors(): void {
  VISITORS.salt = null;
  VISITORS.loading.clear();
  VISITORS.day = null;
  VISITORS.surfaces.clear();
  VISITORS.size = 0;
}
