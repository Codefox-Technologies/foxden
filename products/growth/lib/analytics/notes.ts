import { and, asc, eq, gte, isNull, lte, or } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { resultsNotes, trackedSites } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { calendarBetween } from "@/lib/social/calendar";
import type { Range } from "./period";
import { ANALYTICS_REFUSE } from "./words";

/** A note is removed by its writer or a person who can manage Growth. */

export const NOTE_LIMITS = { text: 140 } as const;
export type NoteRow = typeof resultsNotes.$inferSelect;

export interface Mark {
  day: string;
  label: string;
  kind: "note" | "send";
  noteId?: string;
  by?: string | null;
  href?: string;
}

const DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

export async function addResultsNote(db: Db, by: User, input: { day?: unknown; text?: unknown; site_id?: unknown }): Promise<Refused | NoteRow> {
  const at = typeof input.day === "string" && DAY_SHAPE.test(input.day) ? new Date(`${input.day}T00:00:00Z`) : null;
  // A day that is not one (2026-13-01) is refused, never rolled over.
  const day = at && !Number.isNaN(at.getTime()) && at.toISOString().startsWith(input.day as string) ? (input.day as string) : null;
  if (!day) return { error: ANALYTICS_REFUSE.noteDay };
  const text = typeof input.text === "string" ? input.text.trim().replace(/\s+/g, " ") : "";
  if (!text || text.length > NOTE_LIMITS.text) return { error: ANALYTICS_REFUSE.noteText };
  let siteId: string | null = null;
  if (input.site_id !== undefined && input.site_id !== null && input.site_id !== "") {
    const [site] = await db.select({ id: trackedSites.id }).from(trackedSites).where(eq(trackedSites.id, String(input.site_id))).limit(1);
    if (!site) return { error: ANALYTICS_REFUSE.noSite(String(input.site_id)) };
    siteId = site.id;
  }
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(resultsNotes).values({ id: newId("rnt"), day, siteId, text, createdBy: by.id }).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "results_note.added", targetType: "results_note", targetId: row!.id });
    return row!;
  });
}

/** Kept, never drawn again. */
export async function removeResultsNote(db: Db, by: User, id: string): Promise<Refused | NoteRow> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(resultsNotes).where(eq(resultsNotes.id, id)).for("update").limit(1);
    if (!row || row.removedAt) return { error: ANALYTICS_REFUSE.noNote(id) };
    if (row.createdBy !== by.id && !canManage(by)) return { error: ANALYTICS_REFUSE.noteNotYours };
    const [saved] = await tx.update(resultsNotes).set({ removedAt: new Date(), removedBy: by.id }).where(eq(resultsNotes.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "results_note.removed", targetType: "results_note", targetId: id });
    return saved!;
  });
}

export async function notesBetween(dbx: DbOrTx, range: Range, siteId: string | null): Promise<NoteRow[]> {
  return dbx
    .select()
    .from(resultsNotes)
    .where(and(isNull(resultsNotes.removedAt), gte(resultsNotes.day, range.from), lte(resultsNotes.day, range.to), siteId ? or(isNull(resultsNotes.siteId), eq(resultsNotes.siteId, siteId)) : undefined))
    .orderBy(asc(resultsNotes.day), asc(resultsNotes.createdAt));
}

export async function marksBetween(dbx: DbOrTx, range: Range, siteId: string | null, viewer: User): Promise<Mark[]> {
  const notes = await notesBetween(dbx, range, siteId);
  const { items } = await calendarBetween(dbx, new Date(`${range.from}T00:00:00Z`), new Date(`${range.to}T23:59:59.999Z`), viewer, { states: ["out"] });
  return [
    ...notes.map((n) => ({ day: n.day, label: n.text, kind: "note" as const, noteId: n.id, by: n.createdBy })),
    ...items.map((i) => ({ day: i.at.toISOString().slice(0, 10), label: i.title, kind: "send" as const, href: i.href })),
  ].sort((a, b) => a.day.localeCompare(b.day) || a.label.localeCompare(b.label));
}
