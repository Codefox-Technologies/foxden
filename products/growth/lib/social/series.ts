import { asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { writeAudit } from "@/lib/audit/write";
import { posts, postSeries } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

export const SERIES_DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
export type SeriesDay = (typeof SERIES_DAYS)[number];
export const SERIES_LIMITS = { name: 80, about: 600 } as const;
export const SERIES_REFUSE = {
  long: `A series' name is at most ${SERIES_LIMITS.name} characters.`,
  about: `Keep what the series is about under ${SERIES_LIMITS.about} characters.`,
  notFound: "No series has that id: list_post_series names them.",
  day: "Give the series' day as monday to sunday, or none.",
  dayWithout: "A day belongs to a series: give the series too.",
} as const;
export const SERIES_DAY_WORDS = ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"] as const;

export interface SeriesRow {
  id: string;
  name: string;
  /** Monday 1 to Sunday 7, or null. */
  weekday: number | null;
  about: string;
}

/** Undefined: not given; an empty string clears it. */
export function readSeriesName(raw: unknown): Refused | string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!name) return null;
  if (name.length > SERIES_LIMITS.name) return { error: SERIES_REFUSE.long };
  return name;
}

/** "none", "" or null: none. */
export function readSeriesDay(raw: unknown): Refused | number | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || raw === "" || (typeof raw === "string" && raw.trim().toLowerCase() === "none")) return null;
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= 7) return raw;
  const at = typeof raw === "string" ? SERIES_DAYS.indexOf(raw.trim().toLowerCase() as SeriesDay) : -1;
  return at >= 0 ? at + 1 : { error: SERIES_REFUSE.day };
}

/** Whatever its case, made if there is none; its day set when `day` is given (null clears it). */
export async function seriesFor(tx: DbOrTx, by: User, name: string, day: number | null | undefined, now: Date = new Date()): Promise<string> {
  const [have] = await tx.select().from(postSeries).where(sql`lower(${postSeries.name}) = lower(${name})`).limit(1);
  if (have) {
    if (day !== undefined && day !== have.weekday) await tx.update(postSeries).set({ weekday: day, updatedAt: now }).where(eq(postSeries.id, have.id));
    return have.id;
  }
  const [made] = await tx
    .insert(postSeries)
    .values({ id: newId("psr"), name, weekday: day ?? null, createdBy: by.id, createdAt: now, updatedAt: now })
    .onConflictDoNothing()
    .returning({ id: postSeries.id });
  if (made) return made.id;
  // Made by someone else a moment ago, under the same name.
  const [again] = await tx.select({ id: postSeries.id }).from(postSeries).where(sql`lower(${postSeries.name}) = lower(${name})`).limit(1);
  return again!.id;
}

export async function listSeries(dbx: DbOrTx): Promise<SeriesRow[]> {
  return dbx.select({ id: postSeries.id, name: postSeries.name, weekday: postSeries.weekday, about: postSeries.about }).from(postSeries).orderBy(asc(postSeries.name));
}

/** The activity entry names the field, never its words. Unchanged writes nothing. */
export async function setSeriesAbout(db: Db, by: User, seriesId: string, about: unknown): Promise<Refused | SeriesRow> {
  if (typeof about !== "string") return { error: SERIES_REFUSE.about };
  const line = about.replace(/\s+/g, " ").trim();
  if (line.length > SERIES_LIMITS.about) return { error: SERIES_REFUSE.about };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(postSeries).where(eq(postSeries.id, seriesId)).for("update").limit(1);
    if (!row) return { error: SERIES_REFUSE.notFound };
    if (row.about !== line) {
      await tx.update(postSeries).set({ about: line, updatedAt: new Date() }).where(eq(postSeries.id, seriesId));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.series_changed", targetType: "post_series", targetId: seriesId, meta: { fields: "about" } });
    }
    return { id: row.id, name: row.name, weekday: row.weekday, about: line };
  });
}

const timeOf = (p: { state: string; publishAt: Date | null; askedFor: Date | null; askedAt: Date | null; finishedAt: Date | null; releasedAt: Date | null }): Date | null =>
  p.state === "waiting" ? (p.askedFor ?? p.publishAt ?? p.askedAt) : p.state === "draft" || p.state === "scheduled" ? p.publishAt : (p.finishedAt ?? p.publishAt ?? p.releasedAt);

export interface SeriesWeeks extends SeriesRow {
  dated: string[];
  weekOf: Record<string, number>;
}

export async function seriesWeeks(dbx: DbOrTx, seriesIds: readonly string[]): Promise<SeriesWeeks[]> {
  const ids = [...new Set(seriesIds)];
  if (!ids.length) return [];
  const [rows, members] = await Promise.all([
    dbx.select({ id: postSeries.id, name: postSeries.name, weekday: postSeries.weekday, about: postSeries.about }).from(postSeries).where(inArray(postSeries.id, ids)),
    dbx
      .select({ id: posts.id, seriesId: posts.seriesId, state: posts.state, publishAt: posts.publishAt, askedFor: posts.askedFor, askedAt: posts.askedAt, finishedAt: posts.finishedAt, releasedAt: posts.releasedAt })
      .from(posts)
      .where(sql`${inArray(posts.seriesId, ids)} AND ${isNotNull(posts.seriesId)}`),
  ]);
  return rows.map((s) => {
    const dated = members
      .filter((m) => m.seriesId === s.id)
      .map((m) => ({ id: m.id, at: timeOf(m) }))
      .filter((m): m is { id: string; at: Date } => m.at !== null)
      .sort((a, b) => a.at.getTime() - b.at.getTime() || (a.id < b.id ? -1 : 1));
    return { ...s, dated: dated.map((m) => m.at.toISOString()), weekOf: Object.fromEntries(dated.map((m, i) => [m.id, i + 1])) };
  });
}
