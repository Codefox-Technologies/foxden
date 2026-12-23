import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { recordConsent, type ConsentChange } from "@/lib/audience/consent";
import { writeAudit } from "@/lib/audit/write";
import { isEmail, normalizeEmail, EMAIL_MAX } from "@/lib/audience/email";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { contacts, formSignups, forms, subscriptions, suppressions, topics, users, type SignupBlock, type SignupEvidence, type SuppressionReason } from "@/lib/db/schema";
import { confirmationProblem } from "./switched-off";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { tell } from "@/lib/notifications/service";
import type { FormRow } from "./forms";
import { signupBefore, signupConfirmed, signupLapsed, signupProven, signupRecorded, signupRecordedAgain, signupWaiting } from "./hooks";
import { burstOver, CAPTCHA_FIELD, captchaOn, captchaPublic, FORM_GUARDS, verifyCaptcha } from "./guards";
import { confirmToken, digestOf, honeypotName, readConfirmToken, readStartStamp } from "./tokens";
import { FORM_LIMITS, PUBLIC_FORM_COPY } from "./words";
import { keepNoesOnNewContacts } from "@/lib/audience/erased-noes";
import { askOf } from "./profile";
import { paramFills, postedParams } from "./params";
import { queueSignupPosts } from "./posts";
import { sweepShowings } from "./showing";
import { emitGrowthEvent, type EmitInput, type EventContact } from "@/lib/outgoing-events/emit";

/**
 * THE ANSWER NEVER SAYS WHAT GROWTH KNOWS ABOUT AN ADDRESS: new, subscribed already, pending or on the do-not-mail
 * list, the visitor is answered alike, from the form's settings alone, and the mail goes from the worker, so no
 * branch is slower.
 * Single opt-in subscribes the address at once, but proves nothing about whose the address is. What needs that proof
 * (the answers and tags for a contact that was already here, a remembered browser joined to them, a yes to ads, click
 * ids) waits for the link of an email that names this sign-up (`confirmSignup`); a click in any other email proves
 * nothing. Past the link's week, what waited lapses (`sweepSignups`).
 * Someone who left must confirm to come back, even on a form without confirmation, and confirming lifts that
 * unsubscribe. A bounce, a complaint, a person's entry or Fennec's is never lifted by a form: the sign-up is recorded
 * as not mailable and nothing is mailed.
 */

export type SubmitAnswer =
  /** `signupId`: the sign-up recorded or matched (`recordSignup`), when one was; nothing to do leaves it out. */
  | { kind: "done"; confirm: boolean; email: string; message: string; redirect: string | null; signupId?: string }
  | { kind: "invalid"; errors: Record<string, string> }
  | { kind: "captcha" }
  | { kind: "closed" }
  | { kind: "archived" };

export interface SubmitInput {
  values: FormData;
  ip: string | null;
  userAgent: string | null;
  page: SignupEvidence["page"];
  /** The public door saw `Sec-GPC: 1`; a Pampas response leaves it unset. Read only by the areas' hooks. */
  gpc?: boolean;
  host?: string;
  /**
   * The contact a fresh handle from a link in Growth's own email names (`k`): typed with that contact's own address, a
   * sign-up that changes no topic is kept at once.
   */
  knownContactId?: string | null;
}

/**
 * `wording` is the consent wording the person read, when it is not the form's own. A `quick` submit must confirm by
 * email, and a `held` form's mail waits. `confirmMail: "caller"` queues nothing, because the caller's own email
 * carries the button (`confirmLinkFor`).
 */
export interface RecordInput extends SubmitInput {
  wording?: string;
  externalRef?: string;
  quick?: boolean;
  held?: boolean;
  confirmMail?: "self" | "caller";
  /** The caller made the contact in this same transaction (a guide's request): the sign-up treats it as its own. */
  contactMadeByCaller?: boolean;
  /** The response came from the form's Pampas form (`./pampas.ts`): the person ticked Pampas' agreement box, whatever place it was shown at. */
  viaPampas?: boolean;
}

export async function liveTopicsOf(db: Db | Tx, form: Pick<FormRow, "topicIds">): Promise<Array<{ id: string; name: string; description: string | null }>> {
  if (form.topicIds.length === 0) return [];
  const rows = await db.select({ id: topics.id, name: topics.name, description: topics.description }).from(topics).where(and(inArray(topics.id, form.topicIds), isNull(topics.archivedAt)));
  return form.topicIds.map((id) => rows.find((r) => r.id === id)).filter((r): r is NonNullable<typeof r> => Boolean(r));
}

/**
 * Both reads are on `db`: a publish asks inside its transaction, with the page locked, and a read of the pool there
 * could wait for ever on connections that wait on that lock.
 */
export async function confirmationCanGo(db: Db): Promise<boolean> {
  return (await confirmationProblem(db)) === null;
}

export const value = (values: FormData, name: string): string => {
  const v = values.get(name);
  return typeof v === "string" ? v.trim() : "";
};

function readSubmit(form: FormRow, values: FormData, offered: readonly string[]): { email: string; answers: Record<string, string>; topicIds: string[] } | { errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const email = value(values, "email");
  if (!email || email.length > EMAIL_MAX || !isEmail(email)) errors.email = PUBLIC_FORM_COPY.emailError;
  const answers: Record<string, string> = {};
  for (const f of form.fields) {
    const name = f.field === "attribute" ? `attr:${f.key}` : f.field;
    const given = value(values, name).replace(/\s+/g, " ");
    // Required only where it was shown: a page leaves out a field it did not show, so it is not posted.
    const shown = askOf(f) === "always" || values.has(name);
    if (given.length > FORM_LIMITS.answer) errors[name] = PUBLIC_FORM_COPY.tooLong;
    else if (!given && f.required && shown) errors[name] = PUBLIC_FORM_COPY.required;
    else if (given) answers[name] = given;
  }
  const topicIds = form.topicMode === "one" ? offered.slice(0, 1) : [...new Set(values.getAll("topic").map(String))].filter((t) => offered.includes(t));
  if (topicIds.length === 0) errors.topic = PUBLIC_FORM_COPY.topicsError;
  // A form that asks for a tick needs it; on any other, pressing the button under the wording is the yes.
  if (form.askTick && !value(values, "consent")) errors.consent = PUBLIC_FORM_COPY.consentError;
  return Object.keys(errors).length ? { errors } : { email, answers, topicIds };
}

function done(form: FormRow, email: string): SubmitAnswer {
  return {
    kind: "done",
    confirm: form.confirm,
    email,
    // Alike for every address: on a form without confirmation, the line on the email someone may still be sent.
    message: `${form.afterMessage || PUBLIC_FORM_COPY.defaultMessage}${form.confirm ? "" : ` ${PUBLIC_FORM_COPY.mayConfirm}`}`,
    redirect: form.afterKind === "redirect" ? form.afterUrl : null,
  };
}

/**
 * Answers `done` alike for every address; `invalid`, `captcha`, `closed` and `archived` depend on what was typed and
 * on the form, never on what Growth knows.
 */
export async function submitSignup(db: Db, form: FormRow, input: SubmitInput, now: Date = new Date()): Promise<SubmitAnswer> {
  if (form.archivedAt) return { kind: "archived" };
  // Switched off: a tool made it while the hold was on, and no person has turned it on yet (`./switched-off.ts`).
  if (form.switchedOffAt) return { kind: "closed" };
  const offered = (await liveTopicsOf(db, form)).map((t) => t.id);
  if (offered.length === 0) return { kind: "closed" };
  const read = readSubmit(form, input.values, offered);
  if ("errors" in read) return { kind: "invalid", errors: read.errors };

  // A filled honeypot is a machine: it is answered as a sign-up, and nothing is kept or sent.
  const trap = value(input.values, honeypotName(form.id)) !== "";
  const started = readStartStamp(form.id, input.values.get("started"));
  const quick = started === null || now.getTime() - started < FORM_GUARDS.minFillMs;
  const flooding = burstOver(form.id, trap || quick);
  if (flooding && captchaPublic() && !captchaOn(form, now)) {
    await db.update(forms).set({ captchaUntil: new Date(now.getTime() + FORM_GUARDS.captchaForMs) }).where(eq(forms.id, form.id));
  }
  // No captcha keys on this server: a burst holds the form's confirmation emails instead, until it has passed. The
  // visitor is answered as ever and the sign-up is kept; nobody is mailed meanwhile, so a flood of addresses cannot
  // turn the company's domain into a list-bomber. The people who can manage hear once, when it starts.
  if (flooding && !captchaPublic()) await holdMail(db, form, now);
  const held = (form.mailHeldUntil !== null && form.mailHeldUntil.getTime() > now.getTime()) || (flooding && !captchaPublic());
  if (trap) return done(form, read.email);
  if (captchaOn(form, now)) {
    const provider = captchaPublic()!.provider;
    if (!(await verifyCaptcha(value(input.values, CAPTCHA_FIELD[provider])))) return { kind: "captcha" };
  }
  if (form.confirm && !(await confirmationCanGo(db))) return { kind: "closed" };

  return recordSignup(db, form, { ...input, quick, held }, now);
}

/**
 * The one path every sign-up takes, whatever its door. Answers alike for every address. Given a transaction, it
 * records inside it (a savepoint), so a caller's own rows and the sign-up commit together.
 */
export async function recordSignup(db: DbOrTx, form: FormRow, input: RecordInput, now: Date = new Date()): Promise<SubmitAnswer> {
  if (form.archivedAt) return { kind: "archived" };
  // Switched off: a tool made it while the hold was on, and no person has turned it on yet (`./switched-off.ts`).
  if (form.switchedOffAt) return { kind: "closed" };
  const offered = (await liveTopicsOf(db, form)).map((t) => t.id);
  if (offered.length === 0) return { kind: "closed" };
  const read = readSubmit(form, input.values, offered);
  if ("errors" in read) return { kind: "invalid", errors: read.errors };
  const signupId = await db.transaction((tx) => record(tx, form, read, { ...input, quick: input.quick ?? false, held: input.held ?? false }, now));
  const answer = done(form, read.email);
  return signupId && answer.kind === "done" ? { ...answer, signupId } : answer;
}

/** Hold a form's confirmation emails for the burst's window, from now; the first hold of a burst tells the managers. */
async function holdMail(db: Db, form: FormRow, now: Date): Promise<void> {
  const until = new Date(now.getTime() + FORM_GUARDS.burst.windowMs);
  await db.transaction(async (tx) => {
    const [started] = await tx
      .update(forms)
      .set({ mailHeldUntil: until })
      .where(and(eq(forms.id, form.id), sql`(${forms.mailHeldUntil} IS NULL OR ${forms.mailHeldUntil} <= ${now.toISOString()}::timestamptz)`))
      .returning({ id: forms.id });
    if (!started) {
      await tx.update(forms).set({ mailHeldUntil: until }).where(eq(forms.id, form.id));
      return;
    }
    const managers = await tx.select({ id: users.id }).from(users).where(and(eq(users.role, "admin"), eq(users.kind, "person")));
    await tell(tx, managers.map((m) => m.id), "forms.mail_held", { id: form.id, name: form.name, href: `/forms/${form.id}` });
  });
}

const WEEK_MS = FORM_LIMITS.confirmDays * 24 * 60 * 60 * 1000;

/** Never the answers. */
const signedUp = (id: string, form: FormRow, topicIds: readonly string[], state: "confirmed" | "pending", contact: EventContact, now: Date): EmitInput<"growth.form.signed_up"> => ({
  ref: `fsu:${id}`,
  contact,
  subject: { signup_id: id, form_id: form.id, topic_ids: [...topicIds] },
  data: { form_name: form.name, state },
  now,
});

/** Records one sign-up; answers its id (the new one, or the one already waiting), or null when there was nothing to do. */
async function record(tx: Tx, form: FormRow, read: { email: string; answers: Record<string, string>; topicIds: string[] }, input: RecordInput & { quick: boolean; held: boolean }, now: Date): Promise<string | null> {
  const ownMail = input.confirmMail !== "caller";
  const normalized = normalizeEmail(read.email);
  const fresh = newId("con");
  // The address alone: what the visitor typed (names, answers) is applied by fillContact once the sign-up is confirmed,
  // or at once on a form without confirmation, so an unconfirmed submit writes nothing anyone reads on a contact.
  await tx.insert(contacts).values({ id: fresh, email: read.email, normalizedEmail: normalized, source: "form", sourceDetail: form.id }).onConflictDoNothing();
  const [contact] = await tx.select().from(contacts).where(eq(contacts.normalizedEmail, normalized)).for("update").limit(1);
  if (!contact) return null;
  const made = contact.id === fresh || input.contactMadeByCaller === true;
  // An erased person's noes, kept at the address, come back with a contact made again for it.
  if (contact.id === fresh) await keepNoesOnNewContacts(tx, [{ id: contact.id, email: normalized }]);
  const person = { id: contact.id, email: normalized, fennecId: contact.fennecContactId };
  if (contact.id === fresh) await emitGrowthEvent(tx, "growth.contact.created", { ref: `con:${contact.id}`, contact: person, subject: {}, data: { via: "signup" }, now });
  const [sup] = await tx.select({ reason: suppressions.reason }).from(suppressions).where(and(eq(suppressions.normalizedEmail, normalized), isNull(suppressions.removedAt))).limit(1);
  const subs = new Map(
    (await tx.select().from(subscriptions).where(and(eq(subscriptions.contactId, contact.id), inArray(subscriptions.topicId, read.topicIds)))).map((s) => [s.topicId, s]),
  );
  const reason: SuppressionReason | null = sup?.reason ?? null;
  const block: SignupBlock | null = reason && reason !== "unsubscribed" ? reason : null;
  const needs = read.topicIds.filter((t) => !(subs.get(t)?.state === "subscribed" && subs.get(t)?.basis === "consent"));
  const wants = await signupBefore(tx, { form, contactId: contact.id, made, values: input.values, gpc: input.gpc === true, now });
  // A person a fresh link in Growth's own email named, typing that very address, already on every topic the form names
  // and on no do-not-mail list: the link proved the address, so what they typed is kept at once (filling only what is
  // empty), with no confirmation email.
  const byLink = input.knownContactId === contact.id && needs.length === 0 && !reason && !contact.archivedAt && !input.quick && !wants.confirmBecause;
  // On every topic already, nothing on the do-not-mail list or archived, and nothing an area records: there is nothing
  // to do, and nothing is sent.
  if (needs.length === 0 && !reason && !contact.archivedAt && !wants.record && !byLink) return null;

  const because = reason === "unsubscribed" ? "unsubscribed" : needs.some((t) => subs.get(t)?.state === "unsubscribed") ? "left_topic" : (wants.confirmBecause ?? (input.quick ? "quick" : null));
  const mustConfirm = form.confirm || because !== null;
  const wording = input.wording ?? form.consentWording;
  // It fills only empty fields.
  const params = postedParams(form.addressFields, input.values);
  const fromAddress = paramFills(params);
  const evidence: SignupEvidence = {
    form_id: form.id,
    form_name: form.name,
    wording,
    at: now.toISOString(),
    page: input.page,
    ...(input.host ? { host: input.host } : {}),
    ...(input.externalRef ? { external_ref: input.externalRef } : {}),
    ip: input.ip ? input.ip.slice(0, 64) : null,
    user_agent: input.userAgent ? input.userAgent.slice(0, 400) : null,
    confirmation: mustConfirm ? "email" : "off",
    // A Pampas form has its own agreement box; a form of Growth's is ticked only where it asks for a tick.
    agreed_by: form.askTick || input.page === "pampas" || input.viaPampas ? "tick" : "button",
    ...(mustConfirm && !form.confirm && because ? { confirm_because: because } : {}),
    ...(Object.keys(params).length ? { params } : {}),
  };
  const consentEvidence = { form_id: form.id, wording, via: "form" };
  const recorded = async (signupId: string) => {
    await signupRecorded(tx, { form, signupId, contactId: contact.id, made, values: input.values, page: input.page, externalRef: input.externalRef ?? null, gpc: input.gpc === true, now });
    await queueSignupPosts(tx, form, now);
  };
  // Pending only on a contact this submit made: an unconfirmed sign-up never changes the standing of a contact that was
  // already here (a stranger could otherwise take a known address off a topic that reaches everyone who never left).
  // Their own click on the link is what changes it. Someone who left stays unsubscribed until they confirm.
  const pendingOn = made ? needs.filter((t) => !subs.get(t)) : [];

  if (byLink) {
    const id = newId("fsu");
    await tx.insert(formSignups).values({
      id,
      formId: form.id,
      contactId: contact.id,
      state: "confirmed",
      topicIds: read.topicIds,
      answers: read.answers,
      evidence: { ...evidence, confirmation: "email_link", confirmed_at: now.toISOString(), proven_at: now.toISOString() },
      createdAt: now,
      confirmedAt: now,
      provenAt: now,
    });
    await fillContact(tx, contact.id, read.answers, form.tags, fromAddress);
    await recorded(id);
    await signupConfirmed(tx, { signupId: id, now, proven: true, made: false });
    return id;
  }

  if (!mustConfirm) {
    // The same address on the same form while an earlier sign-up's proof waits: its email is sent again within the limits
    // and nothing new waits, so a stranger posting a known address again and again neither mails it once per post nor
    // drains the confirmations' allowance. The post's own topics are still subscribed at once, and a yes to ads it ticked
    // waits for the same link.
    const [proofOpen] = await tx
      .select()
      .from(formSignups)
      .where(
        and(
          eq(formSignups.formId, form.id),
          eq(formSignups.contactId, contact.id),
          eq(formSignups.state, "confirmed"),
          isNull(formSignups.provenAt),
          isNotNull(formSignups.tokenDigest),
          sql`${formSignups.proofUntil} > ${now.toISOString()}::timestamptz`,
        ),
      )
      .for("update")
      .limit(1);
    if (proofOpen) {
      const again = !input.held && !proofOpen.notMailable && !block && proofOpen.mailsSent < FORM_LIMITS.mails && (!proofOpen.lastMailedAt || now.getTime() - proofOpen.lastMailedAt.getTime() >= FORM_LIMITS.resendMinutes * 60_000);
      await recordConsent(tx, needs.map<ConsentChange>((topicId) => ({ contactId: contact.id, topicId, kind: "subscribed", basis: "consent", source: "form", evidence: { ...consentEvidence, signup_id: proofOpen.id, confirmation: "off", at: now.toISOString() } })));
      await signupRecordedAgain(tx, { form, signupId: proofOpen.id, contactId: contact.id, made, values: input.values, page: input.page, externalRef: input.externalRef ?? null, gpc: input.gpc === true, now });
      if (again) {
        await tx.update(formSignups).set({ mailsSent: proofOpen.mailsSent + 1, lastMailedAt: now }).where(eq(formSignups.id, proofOpen.id));
        await enqueueJob(tx, "forms.confirm_mail", { signupId: proofOpen.id }, { idempotencyKey: `forms.confirm_mail:${proofOpen.id}:${proofOpen.mailsSent + 1}` });
      }
      return proofOpen.id;
    }
    const id = newId("fsu");
    // Single opt-in subscribes the address; it proves nothing. A contact this submit made takes what was typed at once
    // (nothing of anyone else's is on it); one that was already here keeps what it has until the address's owner presses
    // the link of the email that names this sign-up, as a confirming click would have shown.
    const fills = !made && (Object.keys(read.answers).length > 0 || form.tags.length > 0 || Object.keys(fromAddress).length > 0);
    await tx.insert(formSignups).values({
      id,
      formId: form.id,
      contactId: contact.id,
      state: "confirmed",
      topicIds: read.topicIds,
      answers: read.answers,
      evidence,
      notMailable: block,
      createdAt: now,
      confirmedAt: now,
      proofUntil: new Date(now.getTime() + WEEK_MS),
      fillWaits: fills,
    });
    await emitGrowthEvent(tx, "growth.form.signed_up", signedUp(id, form, read.topicIds, "confirmed", person, now));
    await recordConsent(tx, needs.map<ConsentChange>((topicId) => ({ contactId: contact.id, topicId, kind: "subscribed", basis: "consent", source: "form", evidence: { ...consentEvidence, signup_id: id, confirmation: "off" } })));
    if (made) await fillContact(tx, contact.id, read.answers, form.tags, fromAddress);
    await recorded(id);
    await signupConfirmed(tx, { signupId: id, now, proven: false, made });
    // What waits for proof gets one email whose link names this sign-up; nothing waiting, nothing is sent.
    const proofUntil = new Date(now.getTime() + WEEK_MS);
    if (fills || (await signupWaiting(tx, id))) {
      const mailed = !block && !input.held;
      await tx
        .update(formSignups)
        .set({ tokenDigest: block ? null : digestOf(confirmToken(id, proofUntil.getTime())), expiresAt: proofUntil, mailsSent: mailed ? 1 : 0, lastMailedAt: mailed ? now : null })
        .where(eq(formSignups.id, id));
      if (mailed) await enqueueJob(tx, "forms.confirm_mail", { signupId: id }, { idempotencyKey: `forms.confirm_mail:${id}:1` });
    } else {
      await tx.update(formSignups).set({ proofUntil: null }).where(eq(formSignups.id, id));
    }
    return id;
  }

  const [open] = await tx.select().from(formSignups).where(and(eq(formSignups.formId, form.id), eq(formSignups.contactId, contact.id), eq(formSignups.state, "pending"))).for("update").limit(1);
  if (open && open.expiresAt && open.expiresAt.getTime() > now.getTime()) {
    // The same address while its sign-up waits: its email is sent again within the limits, and nothing else changes.
    // The sign-up keeps its own topics and answers, so whoever else knows the address cannot add a topic or change what
    // the person will confirm.
    const again = !input.held && !open.notMailable && !block && open.mailsSent < FORM_LIMITS.mails && (!open.lastMailedAt || now.getTime() - open.lastMailedAt.getTime() >= FORM_LIMITS.resendMinutes * 60_000);
    await tx
      .update(formSignups)
      .set({ notMailable: block ?? open.notMailable, ...(again ? { mailsSent: open.mailsSent + 1, lastMailedAt: now } : {}) })
      .where(eq(formSignups.id, open.id));
    if (again && ownMail) await enqueueJob(tx, "forms.confirm_mail", { signupId: open.id }, { idempotencyKey: `forms.confirm_mail:${open.id}:${open.mailsSent + 1}` });
    return open.id;
  }
  if (open) await expire(tx, [open.id], now);

  const id = newId("fsu");
  const expiresAt = new Date(now.getTime() + WEEK_MS);
  await tx.insert(formSignups).values({
    id,
    formId: form.id,
    contactId: contact.id,
    state: "pending",
    topicIds: read.topicIds,
    answers: read.answers,
    evidence,
    notMailable: block,
    tokenDigest: block ? null : digestOf(confirmToken(id, expiresAt.getTime())),
    // Held (a burst, no captcha): kept, not mailed; the address's next submit after the burst sends it.
    mailsSent: block || input.held ? 0 : 1,
    lastMailedAt: block || input.held ? null : now,
    expiresAt,
    createdAt: now,
  });
  await emitGrowthEvent(tx, "growth.form.signed_up", signedUp(id, form, read.topicIds, "pending", person, now));
  await recordConsent(tx, pendingOn.map<ConsentChange>((topicId) => ({ contactId: contact.id, topicId, kind: "pending", basis: "consent", source: "form", evidence: { ...consentEvidence, signup_id: id } })));
  if (!block && !input.held && ownMail) await enqueueJob(tx, "forms.confirm_mail", { signupId: id }, { idempotencyKey: `forms.confirm_mail:${id}:1` });
  await recorded(id);
  return id;
}

/**
 * The answers fill only what is empty (a visitor never overwrites what the company holds), and an archived contact is
 * back, since they asked. A contact mirrored from Fennec keeps its name, company and archive as Fennec has them.
 */
async function fillContact(tx: Tx, contactId: string, answers: Record<string, string>, tags: readonly string[], fromAddress: Record<string, string> = {}): Promise<void> {
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, contactId)).for("update").limit(1);
  if (!c) return;
  // What the page's address carried fills only an empty field, under what the person typed.
  const attributes = { ...fromAddress, ...Object.fromEntries(Object.entries(answers).filter(([k]) => k.startsWith("attr:")).map(([k, v]) => [k.slice(5), v])), ...c.attributes };
  const own = c.managedBy !== "fennec";
  await tx
    .update(contacts)
    .set({
      ...(own
        ? {
            firstName: c.firstName?.trim() ? c.firstName : (answers.first_name ?? c.firstName),
            lastName: c.lastName?.trim() ? c.lastName : (answers.last_name ?? c.lastName),
            company: c.company?.trim() ? c.company : (answers.company ?? c.company),
            archivedAt: null,
          }
        : {}),
      attributes,
      tags: [...new Set([...c.tags, ...tags])].sort((a, b) => a.localeCompare(b)),
      updatedAt: new Date(),
    })
    .where(eq(contacts.id, contactId));
}

async function expire(tx: Tx, ids: readonly string[], now: Date): Promise<void> {
  if (ids.length === 0) return;
  await tx.execute(sql`
    UPDATE form_signups SET state = 'expired', expired_at = ${now.toISOString()}, token_digest = NULL, evidence = evidence - 'ip' - 'user_agent'
    WHERE id IN ${[...ids]} AND state = 'pending'`);
}

export type ConfirmView =
  | { state: "invalid" }
  | { state: "expired"; formKey: string | null }
  | { state: "ready" | "done"; email: string; topics: string[]; formKey: string };

/** What `/confirm/<token>` shows. Reading it changes nothing (a link scanner opens links too). */
export async function readConfirm(db: Db, token: string, now: Date = new Date()): Promise<ConfirmView> {
  const parts = readConfirmToken(token);
  if (!parts) return { state: "invalid" };
  const [row] = await db
    .select({ s: formSignups, email: contacts.email, key: forms.publicKey })
    .from(formSignups)
    .innerJoin(contacts, eq(contacts.id, formSignups.contactId))
    .innerJoin(forms, eq(forms.id, formSignups.formId))
    .where(eq(formSignups.id, parts.signupId))
    .limit(1);
  if (!row) return { state: "invalid" };
  const names = (await db.select({ id: topics.id, name: topics.name }).from(topics).where(inArray(topics.id, row.s.topicIds))).map((t) => t.name);
  // A single opt-in sign-up waiting for proof: its link names it, and pressing it proves what waits.
  const proof = row.s.state === "confirmed" && !row.s.provenAt && row.s.tokenDigest !== null;
  if (row.s.state === "confirmed" && !proof) return { state: "done", email: row.email, topics: names, formKey: row.key };
  if (row.s.state === "expired" || parts.expiresMs <= now.getTime() || !row.s.expiresAt || row.s.expiresAt.getTime() <= now.getTime()) return { state: "expired", formKey: row.key };
  if (row.s.tokenDigest !== digestOf(token)) return { state: "invalid" };
  return { state: "ready", email: row.email, topics: names, formKey: row.key };
}

/** Twice is once. An expired, altered or used link changes nothing. */
export async function confirmSignup(db: Db, token: string, now: Date = new Date(), opts: { via?: string } = {}): Promise<"done" | "invalid" | "expired"> {
  const parts = readConfirmToken(token);
  if (!parts) return "invalid";
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(formSignups).where(eq(formSignups.id, parts.signupId)).for("update").limit(1);
    if (!s) return "invalid";
    if (s.state === "confirmed") {
      // A single opt-in sign-up's proof: only its own link, while its week runs, proves what waited.
      if (s.provenAt || s.tokenDigest === null) return "done";
      if (parts.expiresMs <= now.getTime() || !s.proofUntil || s.proofUntil.getTime() <= now.getTime()) return "expired";
      if (s.notMailable || s.tokenDigest !== digestOf(token)) return "invalid";
      await proveSignup(tx, s, now);
      return "done";
    }
    if (s.state === "expired" || parts.expiresMs <= now.getTime() || !s.expiresAt || s.expiresAt.getTime() <= now.getTime()) return "expired";
    if (s.notMailable || s.tokenDigest !== digestOf(token)) return "invalid";
    const [form] = await tx.select({ tags: forms.tags, wording: forms.consentWording }).from(forms).where(eq(forms.id, s.formId)).limit(1);
    const live = await tx.select({ id: topics.id }).from(topics).where(and(inArray(topics.id, s.topicIds), isNull(topics.archivedAt)));
    await recordConsent(
      tx,
      live.map<ConsentChange>((t) => ({
        contactId: s.contactId,
        topicId: t.id,
        kind: "confirmed",
        basis: "consent",
        source: "form",
        evidence: { form_id: s.formId, signup_id: s.id, wording: s.evidence.wording ?? form?.wording ?? "", via: opts.via ?? "confirm_link" },
      })),
    );
    // Their own choice, confirmed: an unsubscribe on the do-not-mail list comes off; nothing else does.
    await tx.execute(sql`
      UPDATE suppressions SET removed_at = ${now.toISOString()}, removed_by = NULL
      WHERE reason = 'unsubscribed' AND removed_at IS NULL
        AND normalized_email = (SELECT normalized_email FROM contacts WHERE id = ${s.contactId})`);
    await fillContact(tx, s.contactId, s.answers, form?.tags ?? [], paramFills(s.evidence.params));
    await tx
      .update(formSignups)
      .set({ state: "confirmed", confirmedAt: now, provenAt: now, tokenDigest: null, evidence: { ...s.evidence, confirmed_at: now.toISOString() } })
      .where(eq(formSignups.id, s.id));
    await signupConfirmed(tx, { signupId: s.id, now, proven: true, made: false });
    return "done";
  });
}

async function proveSignup(tx: Tx, s: typeof formSignups.$inferSelect, now: Date): Promise<void> {
  await tx
    .update(formSignups)
    .set({ provenAt: now, proofUntil: null, fillWaits: false, tokenDigest: null, evidence: { ...s.evidence, proven_at: now.toISOString(), proven_by: "confirm_link" } })
    .where(eq(formSignups.id, s.id));
  if (s.fillWaits) {
    const [form] = await tx.select({ tags: forms.tags }).from(forms).where(eq(forms.id, s.formId)).limit(1);
    await fillContact(tx, s.contactId, s.answers, form?.tags ?? [], paramFills(s.evidence.params));
  }
  await signupProven(tx, { signupId: s.id, now });
}

/**
 * Pending sign-ups whose link ran out are never mailed again, and their request's address and browser string are
 * cleared (there is no consent for them to prove). A single opt-in sign-up whose week ran out unproven stays
 * subscribed, and whatever waited for its proof goes (`lapsed`).
 */
export async function sweepSignups(db: Db, now: Date = new Date()): Promise<number> {
  await sweepShowings(db, now);
  const rows = (await db.execute(sql`
    UPDATE form_signups SET state = 'expired', expired_at = ${now.toISOString()}, token_digest = NULL, evidence = evidence - 'ip' - 'user_agent'
    WHERE state = 'pending' AND expires_at <= ${now.toISOString()}
    RETURNING id, contact_id`)) as unknown as Array<{ id: string; contact_id: string }>;
  if (rows.length) await removeUnconfirmed(db, [...new Set(rows.map((r) => r.contact_id))]);
  await restoreLeftPending(db);
  await db.transaction(async (tx) => {
    const lapsed = await tx
      .update(formSignups)
      .set({ proofUntil: null, fillWaits: false, tokenDigest: null })
      .where(and(isNull(formSignups.provenAt), sql`${formSignups.proofUntil} <= ${now.toISOString()}::timestamptz`))
      .returning({ id: formSignups.id });
    for (const s of lapsed) await signupLapsed(tx, { signupId: s.id, now });
  });
  return rows.length;
}

/**
 * Repairs old data: a submit of a known address once marked an existing contact pending on topics it had no state on,
 * and the expiry left it never mailable again. Each is put back to no state on that topic; the pending event stays in
 * the consent history. A contact the sign-up itself made keeps its pending state (`removeUnconfirmed`).
 */
export async function restoreLeftPending(db: Db): Promise<number> {
  const rows = (await db.execute(sql`
    DELETE FROM subscriptions s
    USING consent_events e, form_signups f, contacts c
    WHERE s.event_id = e.id AND s.state = 'pending' AND e.kind = 'pending' AND e.source = 'form'
      AND f.id = e.evidence->>'signup_id' AND f.state = 'expired'
      AND c.id = s.contact_id AND c.created_at < e.at
    RETURNING s.contact_id`)) as unknown as unknown[];
  return rows.length;
}

/**
 * Removes only a contact that a sign-up never confirmed made and nothing else holds: unchanged since, no other
 * consent, no sign-up open or confirmed, never in a campaign or a frozen segment, not Fennec's, holding no
 * testimonial, in no outreach sequence ever (an enrolment left with no contact would escape the contact's erase), and
 * owed no referral reward. Anyone with any of those is kept, pending.
 */
export async function removeUnconfirmed(db: Db, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  return db.transaction(async (tx) => {
    const gone = (await tx.execute(sql`
      DELETE FROM contacts c
      WHERE c.id IN ${ids}
        AND c.source = 'form' AND c.managed_by = 'growth' AND c.fennec_contact_id IS NULL AND c.archived_at IS NULL
        AND cardinality(c.tags) = 0 AND c.updated_at = c.created_at
        AND NOT EXISTS (SELECT 1 FROM form_signups s WHERE s.contact_id = c.id AND s.state <> 'expired')
        AND NOT EXISTS (SELECT 1 FROM consent_events e WHERE e.contact_id = c.id AND NOT (e.kind = 'pending' AND e.source = 'form'))
        AND NOT EXISTS (SELECT 1 FROM subscriptions su WHERE su.contact_id = c.id AND su.state <> 'pending')
        AND NOT EXISTS (SELECT 1 FROM campaign_recipients r WHERE r.contact_id = c.id)
        AND NOT EXISTS (SELECT 1 FROM segment_members m WHERE m.contact_id = c.id)
        AND NOT EXISTS (SELECT 1 FROM testimonials t WHERE t.contact_id = c.id)
        AND NOT EXISTS (SELECT 1 FROM enrolments en WHERE en.contact_id = c.id)
        AND NOT EXISTS (SELECT 1 FROM referrals rf WHERE (rf.referrer_id = c.id AND rf.reward = 'owed') OR (rf.friend_id = c.id AND rf.friend_reward = 'owed'))
      RETURNING c.id`)) as unknown as Array<{ id: string }>;
    if (gone.length) {
      await writeAudit(tx, {
        actor: { type: "system" },
        action: "contact.unconfirmed_removed",
        targetType: "contact",
        targetId: gone.length === 1 ? gone[0]!.id : undefined,
        meta: { count: gone.length },
      });
    }
    return gone.length;
  });
}
