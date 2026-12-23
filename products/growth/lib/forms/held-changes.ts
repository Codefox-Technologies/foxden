import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { stable } from "@/lib/campaigns/fingerprint";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { formChanges, forms, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { placeShowsForms } from "./ask-pampas";
import type { FormInput, FormRow } from "./forms";
import { FORM_RECORD_COPY, FORM_REFUSE } from "./words";

/**
 * While the hold is on (`mustAsk`), a tool's change to a live form's public parts waits here for a person, bound to
 * what they saw. The parts only Growth's people see (its name, its tags) change at once, and a person's own change on
 * the screen is never held.
 */

export const PUBLIC_FORM_PARTS = ["title", "intro", "buttonLabel", "topicMode", "topicIds", "fields", "consentWording", "confirm", "afterKind", "afterMessage", "afterUrl", "allowedOrigins", "asksAds", "askTick", "newAtOnce"] as const;
export type PublicFormPart = (typeof PUBLIC_FORM_PARTS)[number];

/**
 * The parts Pampas holds once a form is made there; `topicIds` only while people choose among them. `updateForm`
 * refuses a change to one.
 */
export const PAMPAS_HELD_PARTS = ["title", "intro", "buttonLabel", "topicMode", "topicIds", "fields", "consentWording", "afterKind", "afterMessage", "afterUrl", "askTick", "newAtOnce"] as const satisfies readonly PublicFormPart[];
export type PampasHeldPart = (typeof PAMPAS_HELD_PARTS)[number];

export const PART_WORDS: Record<PublicFormPart, string> = {
  title: "Heading",
  intro: "Words under the heading",
  buttonLabel: "Button",
  topicMode: "How people choose topics",
  topicIds: "Topics",
  fields: "Fields",
  consentWording: "Consent wording",
  confirm: "Confirmation by email",
  afterKind: "After signing up",
  afterMessage: "Message after signing up",
  afterUrl: "Page people go to after signing up",
  allowedOrigins: "Sites that may embed it",
  asksAds: "Ask about ads",
  askTick: "Ask for a tick",
  newAtOnce: "New questions at a time",
};

export const FORM_CHANGE_REFUSE = {
  waitsAlready: "A change to this form already waits for a person: it is released or sent back on the form's page first.",
  changed: "The form, or the change asked for, moved after you looked: look at it again, then decide.",
  noLongerWaiting: "That change no longer waits: it was released, sent back, or the form was archived.",
  personOnly: "Only a person releases a change to a form, or sends it back, on the form's page.",
  sayWhy: "Say why you are sending it back: the asker reads it.",
} as const;

export const SEND_BACK_MAX = 300;
export const ASK_NOTE_MAX = 500;

/** A form a visitor can reach: not a Pampas form (its public parts are Pampas's), not archived, not switched off. */
export const formIsLive = (form: Pick<FormRow, "kind" | "archivedAt" | "switchedOffAt">): boolean => form.kind === "growth" && form.archivedAt === null && form.switchedOffAt === null;

export const publicPartsOf = (form: FormRow): Record<PublicFormPart, unknown> => Object.fromEntries(PUBLIC_FORM_PARTS.map((k) => [k, form[k]])) as Record<PublicFormPart, unknown>;

export type FormChangeRow = typeof formChanges.$inferSelect;

/** What a person looked at before they released a held change; it is taken again under the form's lock. */
export function formChangeFingerprint(change: Pick<FormChangeRow, "id" | "change">, form: FormRow): string {
  return createHash("sha256").update(stable({ id: change.id, change: change.change, now: publicPartsOf(form) })).digest("base64url").slice(0, 22);
}

async function nameOf(dbx: DbOrTx, userId: string | null): Promise<string> {
  if (!userId) return "Someone";
  const [row] = await dbx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  return row?.name || row?.email || "Someone";
}

const columnOf = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** Refused while one already waits. `change` holds only the public parts, already checked against the form. */
export async function holdFormChange(tx: Tx, by: User, form: FormRow, change: Partial<Record<PublicFormPart, unknown>>, note?: unknown): Promise<Refused | FormChangeRow> {
  const [open] = await tx.select({ id: formChanges.id }).from(formChanges).where(and(eq(formChanges.formId, form.id), isNull(formChanges.answeredAt))).limit(1);
  if (open) return { error: FORM_CHANGE_REFUSE.waitsAlready };
  const fields = Object.keys(change).sort();
  const askNote = typeof note === "string" && note.trim() ? note.trim().slice(0, ASK_NOTE_MAX) : null;
  const [row] = await tx.insert(formChanges).values({ id: newId("fch"), formId: form.id, change, fields, askedBy: by.id, askNote }).returning();
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "form.change_asked", targetType: "form", targetId: form.id, meta: { fields: fields.map(columnOf).join(",") } });
  await tellManagers(tx, {
    topic: "asks",
    tone: "warning",
    title: `${await nameOf(tx, by.id)} asks to change the form ${form.name}`,
    body: "What visitors read waits for you: release the change, or send it back with a reason.",
    href: `/forms/${form.id}`,
    groupKey: `form:${form.id}`,
  });
  return row!;
}

/** The change that waits on a form, or null. */
export async function openFormChange(dbx: DbOrTx, formId: string): Promise<FormChangeRow | null> {
  const [row] = await dbx.select().from(formChanges).where(and(eq(formChanges.formId, formId), isNull(formChanges.answeredAt))).limit(1);
  return row ?? null;
}

export async function waitingFormChanges(dbx: DbOrTx): Promise<Array<{ change: FormChangeRow; form: FormRow; askedByName: string | null; askedByAgent: boolean }>> {
  const rows = await dbx.select({ change: formChanges, form: forms }).from(formChanges).innerJoin(forms, eq(forms.id, formChanges.formId)).where(isNull(formChanges.answeredAt)).orderBy(asc(formChanges.askedAt));
  const askers = rows.map((r) => r.change.askedBy).filter((x): x is string => x !== null);
  const who = askers.length ? await dbx.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(inArray(users.id, askers)) : [];
  return rows.map((r) => {
    const asker = who.find((u) => u.id === r.change.askedBy);
    return { ...r, askedByName: asker?.name ?? null, askedByAgent: asker?.kind === "agent" };
  });
}

async function lockedChange(tx: Tx, changeId: string): Promise<Refused | { change: FormChangeRow; form: FormRow }> {
  const [change] = await tx.select().from(formChanges).where(eq(formChanges.id, changeId)).for("update").limit(1);
  if (!change || change.answeredAt) return { error: FORM_CHANGE_REFUSE.noLongerWaiting };
  const [form] = await tx.select().from(forms).where(eq(forms.id, change.formId)).for("update").limit(1);
  if (!form || form.archivedAt) return { error: FORM_CHANGE_REFUSE.noLongerWaiting };
  return { change, form };
}

/** Checked again against the form as it stands, then applied. */
export async function releaseFormChange(
  db: Db,
  by: User,
  changeId: string,
  opts: { fingerprint?: unknown },
  readChange: (dbx: DbOrTx, base: FormRow, input: FormInput) => Promise<Refused | Partial<typeof forms.$inferInsert>>,
): Promise<Refused | { form: FormRow; change: FormChangeRow }> {
  if (by.kind !== "person") return { error: FORM_CHANGE_REFUSE.personOnly };
  return db.transaction(async (tx): Promise<Refused | { form: FormRow; change: FormChangeRow }> => {
    const found = await lockedChange(tx, changeId);
    if ("error" in found) return found;
    const { change, form } = found;
    if (opts.fingerprint !== formChangeFingerprint(change, form)) return { error: FORM_CHANGE_REFUSE.changed };
    const input = change.change as FormInput;
    if (input.confirm === false && form.confirm && !canManage(by)) return { error: FORM_REFUSE.confirmOff };
    // A change asked before the form was made on Pampas, to what Pampas holds now: it can only be sent back.
    const theirs = form.kind === "growth" && form.pampasForm ? (change.fields as PublicFormPart[]).filter((k) => (PAMPAS_HELD_PARTS as readonly string[]).includes(k) && (k !== "topicIds" || form.topicMode === "choose")) : [];
    if (theirs.length > 0) return { error: `${FORM_RECORD_COPY.pampasHolds(theirs.map((k) => PART_WORDS[k]), null)} Send this change back.` };
    const set = await readChange(tx, form, input);
    if ("error" in set) return set;
    const now = new Date();
    const [row] = await tx.update(forms).set({ ...set, updatedBy: by.id, updatedAt: now }).where(eq(forms.id, form.id)).returning();
    if ("allowedOrigins" in set) await placeShowsForms(tx, form.id);
    const [answered] = await tx.update(formChanges).set({ answer: "released", answeredBy: by.id, answeredAt: now }).where(eq(formChanges.id, changeId)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "form.change_released", targetType: "form", targetId: form.id, meta: { fields: change.fields.map(columnOf).join(","), asked_by: change.askedBy } });
    await tellPerson(tx, change.askedBy, { topic: "answers", tone: "success", title: `${await nameOf(tx, by.id)} released your change to ${form.name}`, body: "Visitors read it now.", href: `/forms/${form.id}`, groupKey: `form:${form.id}` }, by.id);
    return { form: row!, change: answered! };
  });
}

export async function sendBackFormChange(db: Db, by: User, changeId: string, reason: unknown): Promise<Refused | { form: FormRow; change: FormChangeRow }> {
  if (by.kind !== "person") return { error: FORM_CHANGE_REFUSE.personOnly };
  const why = typeof reason === "string" ? reason.replace(/\s+/g, " ").trim() : "";
  if (!why) return { error: FORM_CHANGE_REFUSE.sayWhy };
  if (why.length > SEND_BACK_MAX) return { error: `Keep the reason under ${SEND_BACK_MAX} characters.` };
  return db.transaction(async (tx): Promise<Refused | { form: FormRow; change: FormChangeRow }> => {
    const found = await lockedChange(tx, changeId);
    if ("error" in found) return found;
    const { change, form } = found;
    const [answered] = await tx.update(formChanges).set({ answer: "sent_back", answeredBy: by.id, answeredAt: new Date(), answerNote: why }).where(eq(formChanges.id, changeId)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "form.change_sent_back", targetType: "form", targetId: form.id });
    await tellPerson(tx, change.askedBy, { topic: "answers", tone: "warning", title: `${await nameOf(tx, by.id)} sent back your change to ${form.name}`, body: why, href: `/forms/${form.id}`, groupKey: `form:${form.id}` }, by.id);
    return { form, change: answered! };
  });
}

export async function closeFormChange(tx: Tx, by: User, formId: string): Promise<void> {
  await tx.update(formChanges).set({ answer: "closed", answeredBy: by.id, answeredAt: new Date() }).where(and(eq(formChanges.formId, formId), isNull(formChanges.answeredAt)));
}

export function partText(part: PublicFormPart, value: unknown, topicNames: ReadonlyMap<string, string>): string {
  if (part === "asksAds") return value ? "Asks about ads, a tick never ticked for anyone" : "Does not ask about ads";
  if (part === "askTick") return value ? "A box to tick beside the consent wording" : "Pressing the button is the yes";
  if (value === null || value === undefined || value === "") return "(none)";
  if (part === "confirm") return value ? "Confirmed by email first" : "Subscribed at once, no email";
  if (part === "topicMode") return value === "choose" ? "They tick the topics they want" : "Everyone joins the one topic";
  if (part === "afterKind") return value === "redirect" ? "Sent to another page" : "A message on the page";
  if (part === "topicIds" && Array.isArray(value)) return value.map((id) => topicNames.get(String(id)) ?? String(id)).join(", ") || "(none)";
  if (part === "fields" && Array.isArray(value)) return value.map((f) => `${(f as { label?: string }).label ?? ""}${(f as { required?: boolean }).required ? " (required)" : ""}`).join(", ") || "(none)";
  if (Array.isArray(value)) return value.map(String).join(", ") || "(none)";
  return String(value);
}
