import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { stable } from "@/lib/campaigns/fingerprint";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { guideChanges, guides, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { nameOf } from "@/lib/outward/asker";
import type { GuideFileRow } from "./files";
import type { GuideInput, GuideRow } from "./guides";
import { fileWords, GUIDE_COPY, GUIDE_REFUSE } from "./words";

/**
 * While the hold is on (`mustAsk`), a tool's change to a live guide's public parts (its file included)
 * waits here; a person's own change is never held. The guide's name, which only Growth's people see,
 * changes at once. A new file a tool sets is stored and numbered at once, but is not current until the
 * change is released.
 */

/** As `GuideInput` and the guide's columns both name them. */
export const PUBLIC_GUIDE_PARTS = ["title", "description", "cover", "fields", "buttonLabel", "afterMessage", "emailLine", "formId", "newsletterAsk", "delivery", "fileId"] as const;
export type PublicGuidePart = (typeof PUBLIC_GUIDE_PARTS)[number];

export const PART_WORDS: Record<PublicGuidePart, string> = {
  title: "Title",
  description: "Words under the title",
  cover: "Cover",
  fields: "Fields",
  buttonLabel: "Button",
  afterMessage: "Words after asking",
  emailLine: "The email's line",
  formId: "Newsletter",
  newsletterAsk: "How the newsletter is offered",
  delivery: "Delivery",
  fileId: "File",
};

export const GUIDE_CHANGE_REFUSE = {
  waitsAlready: GUIDE_REFUSE.waitsAlready,
  changed: "The guide, or the change asked for, moved after you looked: look at it again, then decide.",
  noLongerWaiting: "That change no longer waits: it was released, sent back, or the guide was archived.",
  personOnly: "Only a person releases a change to a guide, or sends it back, on the guide's page.",
  sayWhy: "Say why you are sending it back: the asker reads it.",
} as const;

export const SEND_BACK_MAX = 300;
export const ASK_NOTE_MAX = 500;

/** Reachable once it has a file: not archived, not switched off. */
export const guideIsLive = (guide: Pick<GuideRow, "archivedAt" | "switchedOffAt">): boolean => guide.archivedAt === null && guide.switchedOffAt === null;

export const publicPartsOf = (guide: GuideRow): Record<PublicGuidePart, unknown> => Object.fromEntries(PUBLIC_GUIDE_PARTS.map((k) => [k, guide[k]])) as Record<PublicGuidePart, unknown>;

export type GuideChangeRow = typeof guideChanges.$inferSelect;

/**
 * The change and the guide's public parts as they stood when the card was drawn; taken again under the
 * guide's lock at the release.
 */
export function guideChangeFingerprint(change: Pick<GuideChangeRow, "id" | "change">, guide: GuideRow): string {
  return createHash("sha256").update(stable({ id: change.id, change: change.change, now: publicPartsOf(guide) })).digest("base64url").slice(0, 22);
}

/** The activity log uses it too: `buttonLabel` is `button_label`. */
export const columnOf = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** The change that waits on a guide, or null. */
export async function openGuideChange(dbx: DbOrTx, guideId: string): Promise<GuideChangeRow | null> {
  const [row] = await dbx.select().from(guideChanges).where(and(eq(guideChanges.guideId, guideId), isNull(guideChanges.answeredAt))).limit(1);
  return row ?? null;
}

/**
 * Inside the caller's transaction; refused while one already waits. `change` holds only the public
 * parts, already checked against the guide.
 */
export async function holdGuideChange(tx: Tx, by: User, guide: GuideRow, change: Partial<Record<PublicGuidePart, unknown>>, note?: unknown, meta: Record<string, unknown> = {}): Promise<Refused | GuideChangeRow> {
  if (await openGuideChange(tx, guide.id)) return { error: GUIDE_CHANGE_REFUSE.waitsAlready };
  const fields = Object.keys(change).sort();
  const askNote = typeof note === "string" && note.trim() ? note.trim().slice(0, ASK_NOTE_MAX) : null;
  const [row] = await tx.insert(guideChanges).values({ id: newId("gch"), guideId: guide.id, change, fields, askedBy: by.id, askNote }).returning();
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "guide.change_asked", targetType: "guide", targetId: guide.id, meta: { fields: fields.map(columnOf).join(","), ...meta } });
  await tellManagers(tx, {
    topic: "asks",
    tone: "warning",
    title: `${await nameOf(tx, by.id)} asks to change the guide ${guide.name}`,
    body: "What visitors read and get waits for you: release the change, or send it back with a reason.",
    href: `/guides/${guide.id}`,
    groupKey: `guide:${guide.id}`,
  });
  return row!;
}

/** Oldest first. */
export async function waitingGuideChanges(dbx: DbOrTx): Promise<Array<{ change: GuideChangeRow; guide: GuideRow; askedByName: string | null; askedByAgent: boolean }>> {
  const rows = await dbx.select({ change: guideChanges, guide: guides }).from(guideChanges).innerJoin(guides, eq(guides.id, guideChanges.guideId)).where(isNull(guideChanges.answeredAt)).orderBy(asc(guideChanges.askedAt));
  const askers = rows.map((r) => r.change.askedBy).filter((x): x is string => x !== null);
  const who = askers.length ? await dbx.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(inArray(users.id, askers)) : [];
  return rows.map((r) => {
    const asker = who.find((u) => u.id === r.change.askedBy);
    return { ...r, askedByName: asker?.name ?? null, askedByAgent: asker?.kind === "agent" };
  });
}

/** The change's row and its guide, both locked; or the refusal for one that no longer waits. */
async function lockedChange(tx: Tx, changeId: string): Promise<Refused | { change: GuideChangeRow; guide: GuideRow }> {
  const [change] = await tx.select().from(guideChanges).where(eq(guideChanges.id, changeId)).for("update").limit(1);
  if (!change || change.answeredAt) return { error: GUIDE_CHANGE_REFUSE.noLongerWaiting };
  const [guide] = await tx.select().from(guides).where(eq(guides.id, change.guideId)).for("update").limit(1);
  if (!guide || guide.archivedAt) return { error: GUIDE_CHANGE_REFUSE.noLongerWaiting };
  return { change, guide };
}

/**
 * A person's act, carrying the fingerprint the card drew. Checked again against the guide as it stands
 * (`readChange`: the newsletter box's form must still be live, a file must be the guide's own), then
 * applied.
 */
export async function releaseGuideChange(
  db: Db,
  by: User,
  changeId: string,
  opts: { fingerprint?: unknown },
  readChange: (dbx: DbOrTx, base: GuideRow, input: GuideInput & { fileId?: unknown }) => Promise<Refused | Partial<typeof guides.$inferInsert>>,
): Promise<Refused | { guide: GuideRow; change: GuideChangeRow }> {
  if (by.kind !== "person") return { error: GUIDE_CHANGE_REFUSE.personOnly };
  return db.transaction(async (tx): Promise<Refused | { guide: GuideRow; change: GuideChangeRow }> => {
    const found = await lockedChange(tx, changeId);
    if ("error" in found) return found;
    const { change, guide } = found;
    if (opts.fingerprint !== guideChangeFingerprint(change, guide)) return { error: GUIDE_CHANGE_REFUSE.changed };
    const set = await readChange(tx, guide, change.change as GuideInput & { fileId?: unknown });
    if ("error" in set) return set;
    const now = new Date();
    const [row] = await tx.update(guides).set({ ...set, updatedBy: by.id, updatedAt: now }).where(eq(guides.id, guide.id)).returning();
    const [answered] = await tx.update(guideChanges).set({ answer: "released", answeredBy: by.id, answeredAt: now }).where(eq(guideChanges.id, changeId)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "guide.change_released", targetType: "guide", targetId: guide.id, meta: { fields: change.fields.map(columnOf).join(","), asked_by: change.askedBy } });
    await tellPerson(tx, change.askedBy, { topic: "answers", tone: "success", title: `${await nameOf(tx, by.id)} released your change to ${guide.name}`, body: "Visitors read and get it now.", href: `/guides/${guide.id}`, groupKey: `guide:${guide.id}` }, by.id);
    return { guide: row!, change: answered! };
  });
}

/** A person's act. */
export async function sendBackGuideChange(db: Db, by: User, changeId: string, reason: unknown): Promise<Refused | { guide: GuideRow; change: GuideChangeRow }> {
  if (by.kind !== "person") return { error: GUIDE_CHANGE_REFUSE.personOnly };
  const why = typeof reason === "string" ? reason.replace(/\s+/g, " ").trim() : "";
  if (!why) return { error: GUIDE_CHANGE_REFUSE.sayWhy };
  if (why.length > SEND_BACK_MAX) return { error: `Keep the reason under ${SEND_BACK_MAX} characters.` };
  return db.transaction(async (tx): Promise<Refused | { guide: GuideRow; change: GuideChangeRow }> => {
    const found = await lockedChange(tx, changeId);
    if ("error" in found) return found;
    const { change, guide } = found;
    const [answered] = await tx.update(guideChanges).set({ answer: "sent_back", answeredBy: by.id, answeredAt: new Date(), answerNote: why }).where(eq(guideChanges.id, changeId)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "guide.change_sent_back", targetType: "guide", targetId: guide.id });
    await tellPerson(tx, change.askedBy, { topic: "answers", tone: "warning", title: `${await nameOf(tx, by.id)} sent back your change to ${guide.name}`, body: why, href: `/guides/${guide.id}`, groupKey: `guide:${guide.id}` }, by.id);
    return { guide, change: answered! };
  });
}

export async function closeGuideChange(tx: Tx, by: User, guideId: string): Promise<void> {
  await tx.update(guideChanges).set({ answer: "closed", answeredBy: by.id, answeredAt: new Date() }).where(and(eq(guideChanges.guideId, guideId), isNull(guideChanges.answeredAt)));
}

export function partText(part: PublicGuidePart, value: unknown, names: { forms: ReadonlyMap<string, string>; files: ReadonlyMap<string, Pick<GuideFileRow, "name" | "type" | "bytes" | "number">> }): string {
  if (value === null || value === undefined || value === "") return "(none)";
  if (part === "delivery") return value === "both" ? GUIDE_COPY.delivery.both.label : GUIDE_COPY.delivery.email.label;
  if (part === "newsletterAsk") return value === "box" ? GUIDE_COPY.newsletterAsk.box.label : GUIDE_COPY.newsletterAsk.with.label;
  if (part === "formId") return names.forms.get(String(value)) ?? "A form that is no longer live";
  if (part === "fileId") {
    const file = names.files.get(String(value));
    return file ? `${file.name} (${fileWords(file.type, file.bytes)}, file ${file.number})` : "(none)";
  }
  if (part === "cover") return String(value).split("/").pop() ?? String(value);
  if (part === "fields" && Array.isArray(value)) return value.map((f) => `${(f as { label?: string }).label ?? ""}${(f as { required?: boolean }).required ? " (required)" : ""}`).join(", ") || "Only the email address";
  return String(value);
}
