import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { stable } from "@/lib/campaigns/fingerprint";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { forms, users } from "@/lib/db/schema";
import { deliveryAvailable } from "@/lib/delivery/router";
import { defaultSender } from "@/lib/mail/senders";
import { FORM_MAIL_COPY } from "./words";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { nameOf } from "@/lib/outward/asker";
import type { FormRow } from "./forms";
import { requestPampasSync } from "./ask-pampas";
import { ASK_NOTE_MAX, FORM_CHANGE_REFUSE, publicPartsOf, SEND_BACK_MAX } from "./held-changes";

/**
 * A form is public the moment it exists, so while the hold is on a form a tool makes is made switched off until a
 * person turns it on, bound to the form as the card drew it. Turning one off again is archiving it.
 */

export const FORM_ASK_COPY = {
  waits: "The form is made, switched off: it takes no sign-ups until a person turns it on, on its page.",
  asks: "Take sign-ups",
  off: "Switched off: it takes no sign-ups until a person turns it on.",
} as const;

/** Confirmations always need both delivery and a default sender, including on release. */
export async function confirmationProblem(db: DbOrTx) {
  const sender = await defaultSender(db);
  if (!(await deliveryAvailable(db, sender?.email))) return FORM_MAIL_COPY.mailOff;
  return sender ? null : FORM_MAIL_COPY.noSender;
}

export const takesSignups = (form: Pick<FormRow, "kind" | "archivedAt" | "switchedOffAt">): boolean => form.kind === "growth" && form.archivedAt === null && form.switchedOffAt === null;

/** What a person looked at before turning a form on: its public parts and the ask, as the card drew them. */
export function formAskFingerprint(form: FormRow): string {
  return createHash("sha256")
    .update(stable({ id: form.id, parts: publicPartsOf(form), asked: form.askedAt?.toISOString() ?? null }))
    .digest("base64url")
    .slice(0, 22);
}

export function askedOff(by: User, note: unknown, now: Date): Pick<FormRow, "switchedOffAt" | "askedBy" | "askedAt" | "askNote"> {
  const askNote = typeof note === "string" && note.trim() ? note.trim().slice(0, ASK_NOTE_MAX) : null;
  return { switchedOffAt: now, askedBy: by.id, askedAt: now, askNote };
}

export async function tellFormAsked(tx: Tx, by: User, form: FormRow): Promise<void> {
  await tellManagers(tx, {
    topic: "asks",
    tone: "warning",
    title: `${await nameOf(tx, by.id)} made the form ${form.name} and asks to take sign-ups`,
    body: "It takes none until you turn it on, or send it back with a reason.",
    href: `/forms/${form.id}`,
    groupKey: `form:${form.id}`,
  });
}

export async function waitingNewForms(dbx: DbOrTx): Promise<Array<{ form: FormRow; askedByName: string | null; askedByAgent: boolean }>> {
  const rows = await dbx.select().from(forms).where(and(isNotNull(forms.askedAt), isNull(forms.archivedAt))).orderBy(asc(forms.askedAt), asc(forms.id));
  const askers = rows.map((r) => r.askedBy).filter((x): x is string => x !== null);
  const who = askers.length ? await dbx.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(inArray(users.id, askers)) : [];
  return rows.map((form) => {
    const asker = who.find((u) => u.id === form.askedBy);
    return { form, askedByName: asker?.name ?? null, askedByAgent: asker?.kind === "agent" };
  });
}

async function lockedOff(tx: Tx, id: string): Promise<Refused | FormRow> {
  const [form] = await tx.select().from(forms).where(eq(forms.id, id)).for("update").limit(1);
  if (!form || form.archivedAt || form.switchedOffAt === null) return { error: FORM_CHANGE_REFUSE.noLongerWaiting };
  return form;
}

/** It carries the fingerprint the card drew, so what goes public is what they looked at. */
export async function turnOnForm(db: Db, by: User, id: string, opts: { fingerprint?: unknown }): Promise<Refused | FormRow> {
  if (by.kind !== "person") return { error: FORM_CHANGE_REFUSE.personOnly };
  return db.transaction(async (tx): Promise<Refused | FormRow> => {
    const form = await lockedOff(tx, id);
    if ("error" in form) return form;
    if (opts.fingerprint !== formAskFingerprint(form)) return { error: FORM_CHANGE_REFUSE.changed };
    const problem = form.confirm && await confirmationProblem(tx);
    if (problem) return { error: problem };
    const now = new Date();
    const [row] = await tx.update(forms).set({ switchedOffAt: null, askedBy: null, askedAt: null, askNote: null, updatedBy: by.id, updatedAt: now }).where(eq(forms.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "form.turned_on", targetType: "form", targetId: id, meta: form.askedBy ? { asked_by: form.askedBy } : {} });
    // The hold is why a form waits unmade on Pampas: it is made now that a person turned it on.
    await requestPampasSync(tx, id);
    if (form.askedBy) await tellPerson(tx, form.askedBy, { topic: "answers", tone: "success", title: `${await nameOf(tx, by.id)} turned on your form ${form.name}`, body: "It takes sign-ups now.", href: `/forms/${id}`, groupKey: `form:${id}` }, by.id);
    return row!;
  });
}

export async function sendBackNewForm(db: Db, by: User, id: string, reason: unknown, opts: { fingerprint?: unknown }): Promise<Refused | FormRow> {
  if (by.kind !== "person") return { error: FORM_CHANGE_REFUSE.personOnly };
  const why = typeof reason === "string" ? reason.replace(/\s+/g, " ").trim() : "";
  if (!why) return { error: FORM_CHANGE_REFUSE.sayWhy };
  if (why.length > SEND_BACK_MAX) return { error: `Keep the reason under ${SEND_BACK_MAX} characters.` };
  return db.transaction(async (tx): Promise<Refused | FormRow> => {
    const form = await lockedOff(tx, id);
    if ("error" in form) return form;
    if (form.askedAt === null) return { error: FORM_CHANGE_REFUSE.noLongerWaiting };
    if (opts.fingerprint !== formAskFingerprint(form)) return { error: FORM_CHANGE_REFUSE.changed };
    const [row] = await tx.update(forms).set({ askedBy: null, askedAt: null, askNote: null, updatedAt: new Date() }).where(eq(forms.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "form.ask_sent_back", targetType: "form", targetId: id });
    await tellPerson(tx, form.askedBy, { topic: "answers", tone: "warning", title: `${await nameOf(tx, by.id)} sent back your form ${form.name}`, body: why, href: `/forms/${id}`, groupKey: `form:${id}` }, by.id);
    return row!;
  });
}
