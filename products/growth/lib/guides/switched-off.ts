import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { stable } from "@/lib/campaigns/fingerprint";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { guides, users } from "@/lib/db/schema";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { nameOf } from "@/lib/outward/asker";
import type { GuideRow } from "./guides";
import { ASK_NOTE_MAX, GUIDE_CHANGE_REFUSE, publicPartsOf, SEND_BACK_MAX } from "./held-changes";
import { GUIDE_REFUSE } from "./words";

/**
 * A guide hands its file to whoever gives an address, so while the hold is on (`mustAsk`) a guide a tool
 * makes is made switched off, and a tool's `turn_on_guide` is an ask too. A person's own new guide is on
 * at once. Archiving is never held.
 */

export const takesRequests = (guide: Pick<GuideRow, "archivedAt" | "switchedOffAt" | "fileId">): boolean => guide.archivedAt === null && guide.switchedOffAt === null && guide.fileId !== null;

/** Its public parts (its file included) and the ask, as the card drew them. */
export function guideAskFingerprint(guide: GuideRow): string {
  return createHash("sha256")
    .update(stable({ id: guide.id, parts: publicPartsOf(guide), asked: guide.askedAt?.toISOString() ?? null }))
    .digest("base64url")
    .slice(0, 22);
}

const noteOf = (note: unknown): string | null => (typeof note === "string" && note.trim() ? note.trim().slice(0, ASK_NOTE_MAX) : null);

export function askedOff(by: User, note: unknown, now: Date): Pick<GuideRow, "switchedOffAt" | "askedBy" | "askedAt" | "askNote"> {
  return { switchedOffAt: now, askedBy: by.id, askedAt: now, askNote: noteOf(note) };
}

/** In the caller's transaction. */
export async function tellGuideAsked(tx: Tx, by: User, guide: GuideRow, made: boolean): Promise<void> {
  await tellManagers(tx, {
    topic: "asks",
    tone: "warning",
    title: made ? `${await nameOf(tx, by.id)} made the guide ${guide.name} and asks to take requests` : `${await nameOf(tx, by.id)} asks to turn on the guide ${guide.name}`,
    body: "It takes none until you turn it on, or send it back with a reason.",
    href: `/guides/${guide.id}`,
    groupKey: `guide:${guide.id}`,
  });
}

/** Oldest ask first. */
export async function waitingNewGuides(dbx: DbOrTx): Promise<Array<{ guide: GuideRow; askedByName: string | null; askedByAgent: boolean }>> {
  const rows = await dbx.select().from(guides).where(and(isNotNull(guides.askedAt), isNull(guides.archivedAt))).orderBy(asc(guides.askedAt), asc(guides.id));
  const askers = rows.map((r) => r.askedBy).filter((x): x is string => x !== null);
  const who = askers.length ? await dbx.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(inArray(users.id, askers)) : [];
  return rows.map((guide) => {
    const asker = who.find((u) => u.id === guide.askedBy);
    return { guide, askedByName: asker?.name ?? null, askedByAgent: asker?.kind === "agent" };
  });
}

async function lockedOff(tx: Tx, id: string): Promise<Refused | GuideRow> {
  const [guide] = await tx.select().from(guides).where(eq(guides.id, id)).for("update").limit(1);
  if (!guide) return { error: GUIDE_REFUSE.notFound };
  if (guide.archivedAt) return { error: GUIDE_REFUSE.archived };
  if (guide.switchedOffAt === null) return { error: GUIDE_REFUSE.onAlready };
  return guide;
}

/**
 * A person carries the fingerprint the card drew, so what goes public is what they looked at. Through a
 * tool while the hold is on it is an ask instead.
 */
export async function turnOnGuide(db: Db, by: User, id: string, opts: { via: Via; fingerprint?: unknown; note?: unknown }): Promise<Refused | { guide: GuideRow; waiting: boolean }> {
  const asks = await mustAsk(db, by, opts.via);
  return db.transaction(async (tx): Promise<Refused | { guide: GuideRow; waiting: boolean }> => {
    const guide = await lockedOff(tx, id);
    if ("error" in guide) return guide;
    if (asks) {
      if (guide.askedAt) return { error: GUIDE_REFUSE.askedAlready };
      const now = new Date();
      const [row] = await tx.update(guides).set({ askedBy: by.id, askedAt: now, askNote: noteOf(opts.note), updatedAt: now }).where(eq(guides.id, id)).returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "guide.turn_on_asked", targetType: "guide", targetId: id });
      await tellGuideAsked(tx, by, row!, false);
      return { guide: row!, waiting: true };
    }
    // A person on the screen decides what the card drew; a tool with the hold off may say what it read, and
    // is held to it.
    if ((opts.via === "screen" || opts.fingerprint !== undefined) && opts.fingerprint !== guideAskFingerprint(guide)) return { error: GUIDE_CHANGE_REFUSE.changed };
    const now = new Date();
    const [row] = await tx.update(guides).set({ switchedOffAt: null, askedBy: null, askedAt: null, askNote: null, updatedBy: by.id, updatedAt: now }).where(eq(guides.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "guide.turned_on", targetType: "guide", targetId: id, meta: guide.askedBy ? { asked_by: guide.askedBy } : {} });
    if (guide.askedBy) await tellPerson(tx, guide.askedBy, { topic: "answers", tone: "success", title: `${await nameOf(tx, by.id)} turned on your guide ${guide.name}`, body: "It takes requests now.", href: `/guides/${id}`, groupKey: `guide:${id}` }, by.id);
    return { guide: row!, waiting: false };
  });
}

/** The guide stays switched off, for a person to turn on later. */
export async function sendBackNewGuide(db: Db, by: User, id: string, reason: unknown, opts: { fingerprint?: unknown }): Promise<Refused | GuideRow> {
  if (by.kind !== "person") return { error: GUIDE_CHANGE_REFUSE.personOnly };
  const why = typeof reason === "string" ? reason.replace(/\s+/g, " ").trim() : "";
  if (!why) return { error: GUIDE_CHANGE_REFUSE.sayWhy };
  if (why.length > SEND_BACK_MAX) return { error: `Keep the reason under ${SEND_BACK_MAX} characters.` };
  return db.transaction(async (tx): Promise<Refused | GuideRow> => {
    const guide = await lockedOff(tx, id);
    if ("error" in guide) return { error: GUIDE_CHANGE_REFUSE.noLongerWaiting };
    if (guide.askedAt === null) return { error: GUIDE_CHANGE_REFUSE.noLongerWaiting };
    if (opts.fingerprint !== guideAskFingerprint(guide)) return { error: GUIDE_CHANGE_REFUSE.changed };
    const [row] = await tx.update(guides).set({ askedBy: null, askedAt: null, askNote: null, updatedAt: new Date() }).where(eq(guides.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "guide.sent_back", targetType: "guide", targetId: id });
    await tellPerson(tx, guide.askedBy, { topic: "answers", tone: "warning", title: `${await nameOf(tx, by.id)} sent back your guide ${guide.name}`, body: why, href: `/guides/${id}`, groupKey: `guide:${id}` }, by.id);
    return row!;
  });
}
