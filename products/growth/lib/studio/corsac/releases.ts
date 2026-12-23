import { and, asc, desc, eq, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { companyName } from "@/lib/company/name";
import type { Db, DbOrTx } from "@/lib/db/client";
import { contacts, studioSettings, testimonialReleases, testimonials, type ReleaseInstantiateBody, type ReleaseState, type SignedAgreement } from "@/lib/db/schema";
import { normalizeEmail } from "@/lib/audience/email";
import { liveSuppressions } from "@/lib/audience/suppressions";
import { getTestimonial, type TestimonialRow } from "@/lib/feedback/testimonials";
import { withdrawUrl } from "@/lib/feedback/tokens";
import { ALPHANUMERIC_ALPHABET, createIdFactory } from "@codefox/shared/ids/index.ts";
import { tellPerson } from "@/lib/notifications/tell";
import { corsacConnection, CorsacError, deleteDraft, getDocument, getTemplate, instantiate, listTemplates, send, voidDocument, type CorsacConnection, type CorsacDocument } from "./client";
import { isPracticeCorsacId, PRACTICE_CORSAC_WORDS } from "./practice";
import { RELEASE_COPY, RELEASE_REFUSE } from "./words";
import { testimonialAgreed } from "@/lib/outgoing-events/feedback";

/**
 * A customer's signed release, with the exact words, the name and the withdraw link locked in the document. A
 * completed one agrees the testimonial only when the signed boxes hold exactly the stored words and name, and the
 * testimonial is still exactly as sent. Nothing here ever changes the words: anything changed since it was sent, or a
 * testimonial withdrawn, voids the document. It emails a person outside the company and cannot be called back, so it
 * is a person's act on the testimonial's page and has no tool.
 */

export type ReleaseRow = typeof testimonialReleases.$inferSelect;

export interface ReleaseSettings {
  templateId: string | null;
  role: string | null;
  wordsField: string | null;
  nameField: string | null;
  withdrawField: string | null;
}

const releaseId = (): string => newReleaseId("trl");
const newReleaseId = createIdFactory<"trl">({ kind: "random", alphabet: ALPHANUMERIC_ALPHABET, length: 16 });

export const RELEASE_POLL_MS = 10 * 60_000;
/** A release still `sending` after this was left by a process that stopped mid-send: the tick settles it. */
export const RELEASE_SENDING_MS = 5 * 60_000;
export const RELEASE_GIVE_UP_MS = 24 * 3_600_000;
const POLL_BATCH = 20;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function releaseSettings(dbx: DbOrTx): Promise<ReleaseSettings> {
  const [row] = await dbx.select().from(studioSettings).where(eq(studioSettings.id, "default")).limit(1);
  return {
    templateId: row?.releaseTemplateId ?? null,
    role: row?.releaseRole ?? null,
    wordsField: row?.releaseWordsField ?? null,
    nameField: row?.releaseNameField ?? null,
    withdrawField: row?.releaseWithdrawField ?? null,
  };
}

type Chosen = ReleaseSettings & { templateId: string; role: string; wordsField: string; nameField: string; withdrawField: string };
export const ready = (s: ReleaseSettings): s is Chosen => !!(s.templateId && s.role && s.wordsField && s.nameField && s.withdrawField);

/**
 * Refused for a practice (test-mode) template, which a customer never receives; for a second role, which would need a
 * person Growth cannot name; and unless the words, the name and the withdraw link are three different text boxes of
 * the one signing role.
 */
export async function checkReleaseTemplate(conn: CorsacConnection, s: ReleaseSettings, fetchImpl?: typeof fetch): Promise<{ ok: true; title: string; template: CorsacDocument } | { ok: false; problem: string }> {
  if (!ready(s)) return { ok: false, problem: RELEASE_REFUSE.notChosen };
  // The words and the name are compared exactly: one box for both would show the customer their name alone.
  if (new Set([s.wordsField, s.nameField, s.withdrawField]).size !== 3) return { ok: false, problem: RELEASE_REFUSE.sameBox };
  let t: CorsacDocument;
  try {
    t = await getTemplate(conn, s.templateId, { fetchImpl });
  } catch (err) {
    if (err instanceof CorsacError && err.status === 404) return { ok: false, problem: RELEASE_REFUSE.noTemplate };
    return { ok: false, problem: RELEASE_REFUSE.corsacDown };
  }
  if (t.testMode) return { ok: false, problem: RELEASE_REFUSE.testMode };
  const role = (t.recipients ?? []).find((r) => r.roleName === s.role);
  if (!role) return { ok: false, problem: RELEASE_REFUSE.noRole(s.role) };
  if (role.role !== "signer") return { ok: false, problem: RELEASE_REFUSE.roleSigns(s.role) };
  if ((t.recipients ?? []).length !== 1) return { ok: false, problem: RELEASE_REFUSE.oneRole };
  const fields = (t.fields ?? []).filter((f) => f.recipientId === role.id);
  const box = (id: string, what: string) => {
    const f = fields.find((x) => x.id === id);
    if (!f) return RELEASE_REFUSE.noBox(what, s.role);
    if (f.type !== "text") return RELEASE_REFUSE.notText(what);
    return null;
  };
  const problem = box(s.wordsField, "words") ?? box(s.nameField, "name") ?? box(s.withdrawField, "withdraw link");
  if (problem) return { ok: false, problem };
  if (!fields.some((f) => f.type === "signature")) return { ok: false, problem: RELEASE_REFUSE.noSignature(s.role) };
  return { ok: true, title: t.title, template: t };
}

export async function setReleaseSettings(
  db: Db,
  by: User,
  input: { templateId?: unknown; role?: unknown; wordsField?: unknown; nameField?: unknown; withdrawField?: unknown },
  fetchImpl?: typeof fetch,
): Promise<Refused | { settings: ReleaseSettings; title: string }> {
  if (by.kind === "agent" || !canManage(by)) return { error: RELEASE_REFUSE.manage };
  const conn = corsacConnection();
  if (!conn) return { error: RELEASE_REFUSE.notConnected };
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null);
  const next: ReleaseSettings = { templateId: text(input.templateId), role: text(input.role), wordsField: text(input.wordsField), nameField: text(input.nameField), withdrawField: text(input.withdrawField) };
  const check = await checkReleaseTemplate(conn, next, fetchImpl);
  if (!check.ok) return { error: check.problem };
  const set = {
    releaseTemplateId: next.templateId,
    releaseRole: next.role,
    releaseWordsField: next.wordsField,
    releaseNameField: next.nameField,
    releaseWithdrawField: next.withdrawField,
    updatedBy: by.id,
    updatedAt: new Date(),
  };
  await db.transaction(async (tx) => {
    await tx.insert(studioSettings).values({ id: "default", ...set }).onConflictDoUpdate({ target: studioSettings.id, set });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "studio.release_template_set", targetType: "settings", meta: { template: next.templateId } });
  });
  return { settings: next, title: check.title };
}

export async function releasesOf(dbx: DbOrTx, testimonialId: string): Promise<ReleaseRow[]> {
  return dbx.select().from(testimonialReleases).where(eq(testimonialReleases.testimonialId, testimonialId)).orderBy(desc(testimonialReleases.sentAt));
}

export async function newestReleaseStates(dbx: DbOrTx, testimonialIds: readonly string[]): Promise<Record<string, ReleaseState>> {
  if (!testimonialIds.length || !corsacConnection()) return {};
  const rows = await dbx
    .selectDistinctOn([testimonialReleases.testimonialId], { id: testimonialReleases.testimonialId, state: testimonialReleases.state })
    .from(testimonialReleases)
    .where(inArray(testimonialReleases.testimonialId, [...testimonialIds]))
    .orderBy(testimonialReleases.testimonialId, desc(testimonialReleases.sentAt));
  return Object.fromEntries(rows.map((r) => [r.id, r.state]));
}

/** None when the customer is quoted without a name (as `attributionOf`). */
export const shownDetailOf = (t: Pick<TestimonialRow, "nameAs" | "authorDetail">): string => (t.nameAs === "none" ? "" : t.authorDetail);

export const attributionKeyOf = (t: Pick<TestimonialRow, "authorName" | "nameAs" | "authorDetail">): string => JSON.stringify([t.authorName, t.nameAs, t.authorDetail]);

export const nameBoxOf = (shownAs: string, detail: string): string => [shownAs || RELEASE_COPY.notNamed, detail].filter(Boolean).join(", ");

export function sentWith(release: ReleaseRow, t: TestimonialRow): boolean {
  return release.text !== null && release.text === t.text && release.attributionKey === attributionKeyOf(t) && release.shownAs === t.shownAs && release.detail === shownDetailOf(t);
}

async function knownAddress(dbx: DbOrTx, t: TestimonialRow): Promise<string | null> {
  if (t.contactId) {
    const [c] = await dbx.select({ email: contacts.email }).from(contacts).where(eq(contacts.id, t.contactId)).limit(1);
    if (c?.email) return c.email.trim().toLowerCase();
  }
  return t.speakerEmail ? t.speakerEmail.trim().toLowerCase() : null;
}

const corsacWhy = (err: unknown): string => (err instanceof CorsacError ? (err.detail ?? err.title) : "no answer");
/** Corsac answered, and said no: anything else (no answer, a timeout) leaves what it did unknown. */
const definite = (err: unknown): boolean => err instanceof CorsacError && err.status !== 0;

/**
 * Null when either is missing or not alone. A completed release is read back by these ids, so another box holding the
 * same words, or two boxes swapped, count for nothing.
 */
function boxesOf(doc: CorsacDocument, sent: { text: string; nameBox: string }): { words: string; name: string } | null {
  const locked = (doc.fields ?? []).filter((f) => f.type === "text" && f.readOnly);
  const words = locked.filter((f) => f.value === sent.text);
  const name = locked.filter((f) => f.value === sent.nameBox);
  return words.length === 1 && name.length === 1 ? { words: words[0]!.id, name: name[0]!.id } : null;
}

/**
 * No document is ever out untracked:
 * - made: its id and its two boxes are recorded before it is sent;
 * - not made, with Corsac's answer lost: the row stays `sending`, and the tick asks again under the same key;
 * - sent, with Corsac's answer lost: Corsac is asked how the document stands. Out for signature, it is tracked as
 * sent; still a draft, the draft goes and the row failed; no answer, the row stays `sending`.
 */
async function makeAndSend(
  db: Db,
  conn: CorsacConnection,
  release: { id: string; templateId: string; text: string; nameBox: string },
  body: ReleaseInstantiateBody,
  fetchImpl?: typeof fetch,
): Promise<Refused | { doc: CorsacDocument }> {
  let doc: CorsacDocument;
  try {
    doc = await instantiate(conn, release.templateId, body, { idempotencyKey: `growth-release-${release.id}`, fetchImpl });
  } catch (err) {
    if (!definite(err)) return { error: RELEASE_REFUSE.unsure };
    await failSending(db, release.id);
    return { error: RELEASE_REFUSE.notMade(corsacWhy(err)) };
  }
  const boxes = boxesOf(doc, release);
  if (!boxes) {
    await deleteDraft(conn, doc.id, { fetchImpl }).catch(() => undefined);
    await failSending(db, release.id);
    return { error: RELEASE_REFUSE.notMade(RELEASE_REFUSE.boxesUnread) };
  }
  await db.update(testimonialReleases).set({ corsacDocumentId: doc.id, wordsBox: boxes.words, nameBox: boxes.name }).where(eq(testimonialReleases.id, release.id));
  try {
    await send(conn, doc.id, { idempotencyKey: `growth-release-send-${release.id}`, fetchImpl });
  } catch (err) {
    // A send whose answer was lost is tracked as sent, never left out untracked.
    let now: CorsacDocument;
    try {
      now = await getDocument(conn, doc.id, { fetchImpl });
    } catch {
      return { error: RELEASE_REFUSE.unsure };
    }
    if (now.status !== "draft") return { doc: now };
    await deleteDraft(conn, doc.id, { fetchImpl }).catch(() => undefined);
    await failSending(db, release.id);
    return { error: RELEASE_REFUSE.notSent(corsacWhy(err)) };
  }
  return { doc };
}

/**
 * A release is mail from the company, not a transactional message: never to an address on the do-not-mail list (any
 * reason) nor an archived contact's. Read again before a release left `sending` is asked of Corsac again.
 */
async function addressStopped(dbx: DbOrTx, email: string, contactId: string | null): Promise<string | null> {
  const address = normalizeEmail(email);
  const stopped = (await liveSuppressions(dbx, [address])).get(address);
  if (stopped) return RELEASE_REFUSE.doNotMail(email, stopped);
  const [archived] = await dbx
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(sql`${contacts.archivedAt} IS NOT NULL`, or(eq(contacts.normalizedEmail, address), contactId ? eq(contacts.id, contactId) : sql`false`)))
    .limit(1);
  return archived ? RELEASE_REFUSE.archived(email) : null;
}

/** Nothing was sent, so the testimonial is free for another. */
async function failSending(db: Db, id: string, now: Date = new Date()): Promise<void> {
  await db.update(testimonialReleases).set({ state: "failed", finishedAt: now }).where(and(eq(testimonialReleases.id, id), eq(testimonialReleases.state, "sending")));
}

/**
 * A person's act, never an agent's: it emails someone outside the company. It goes only to the address the studio
 * knows for the customer; only when it knows none does it take the one the person typed, recorded as theirs in the
 * evidence. The release row is written before Corsac makes the document, and the document's id before it is sent, so
 * none is out untracked.
 */
export async function requestRelease(db: Db, by: User, testimonialId: string, input: { name?: unknown; email?: unknown }, fetchImpl?: typeof fetch): Promise<Refused | ReleaseRow> {
  if (by.kind === "agent") return { error: RELEASE_REFUSE.person };
  const conn = corsacConnection();
  if (!conn) return { error: RELEASE_REFUSE.notConnected };
  const t = await getTestimonial(db, testimonialId);
  if (!t) return { error: RELEASE_REFUSE.gone };
  if (t.state !== "waiting") return { error: t.state === "agreed" ? RELEASE_REFUSE.agreed : RELEASE_REFUSE.withdrawn };
  const name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim().slice(0, 120) : "";
  if (!name) return { error: RELEASE_REFUSE.name };
  const known = await knownAddress(db, t);
  const email = known ?? (typeof input.email === "string" ? input.email.trim().toLowerCase().slice(0, 320) : "");
  if (!EMAIL.test(email)) return { error: RELEASE_REFUSE.email };
  const stopped = await addressStopped(db, email, t.contactId);
  if (stopped) return { error: stopped };
  const [open] = await db.select({ id: testimonialReleases.id }).from(testimonialReleases).where(and(eq(testimonialReleases.testimonialId, t.id), inArray(testimonialReleases.state, ["sending", "sent"]))).limit(1);
  if (open) return { error: RELEASE_REFUSE.open };
  const s = await releaseSettings(db);
  const check = await checkReleaseTemplate(conn, s, fetchImpl);
  if (!check.ok) return { error: check.problem };
  const chosen = s as Chosen;

  // What the document locks, stored first: the release agrees to exactly this or to nothing.
  const id = releaseId();
  const sentAs = { text: t.text, shownAs: t.shownAs, detail: shownDetailOf(t), attributionKey: attributionKeyOf(t) };
  // Kept with the row before it is asked: the tick asks again with exactly this, under the same key, when an answer was
  // lost.
  const body: ReleaseInstantiateBody = {
    title: RELEASE_COPY.title(await companyName(db)),
    bindings: [{ roleName: chosen.role, name, email }],
    prefill: {
      [chosen.wordsField]: { value: sentAs.text, readOnly: true },
      [chosen.nameField]: { value: nameBoxOf(sentAs.shownAs, sentAs.detail), readOnly: true },
      // A link that only withdraws: the document is seen by others than the customer.
      [chosen.withdrawField]: { value: RELEASE_COPY.withdrawLine(withdrawUrl(t.id)), readOnly: true },
    },
    source: { app: "growth", kind: "testimonial", id: t.id },
  };
  try {
    // Reserved with the testimonial locked and still waiting: a click agreeing on its page locks the same row and refuses
    // while a release is out (`saveTestimonial`), so neither passes the other.
    const reserved = await db.transaction(async (tx) => {
      const [now] = await tx.select().from(testimonials).where(eq(testimonials.id, t.id)).for("update").limit(1);
      if (!now || now.state !== "waiting") return now?.state === "agreed" ? RELEASE_REFUSE.agreed : RELEASE_REFUSE.withdrawn;
      if (now.text !== sentAs.text || attributionKeyOf(now) !== sentAs.attributionKey) return RELEASE_REFUSE.changed;
      await tx.insert(testimonialReleases).values({
        id,
        testimonialId: t.id,
        templateId: chosen.templateId,
        signerName: name,
        signerEmail: email,
        signerTypedBy: known ? null : by.id,
        wordsKey: t.wordsKey,
        ...sentAs,
        // The JSON as it will be sent: Corsac holds the key to the request's exact bytes.
        instantiateBody: JSON.stringify(body),
        state: "sending",
        askedBy: by.id,
      });
      return null;
    });
    if (reserved) return { error: reserved };
  } catch (err) {
    if (isUniqueViolation(err)) return { error: RELEASE_REFUSE.open };
    throw err;
  }
  const made = await makeAndSend(db, conn, { id, templateId: chosen.templateId, text: sentAs.text, nameBox: nameBoxOf(sentAs.shownAs, sentAs.detail) }, body, fetchImpl);
  if ("error" in made) return made;
  const doc = made.doc;
  return db.transaction(async (tx) => {
    const now = new Date();
    const [row] = await tx.update(testimonialReleases).set({ state: "sent", sentAt: now, checkedAt: now }).where(eq(testimonialReleases.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "studio.release_sent", targetType: "testimonial", targetId: t.id, meta: { document: doc.id } });
    return row!;
  });
}

function outcomeOf(status: CorsacDocument["status"]): ReleaseState | null {
  return status === "completed" ? "signed" : status === "declined" ? "declined" : status === "voided" ? "voided" : status === "expired" ? "expired" : null;
}

/** Corsac not answering changes nothing but when it was last asked. */
export async function refreshRelease(db: Db, release: ReleaseRow, now: Date = new Date(), fetchImpl?: typeof fetch): Promise<ReleaseRow> {
  if (release.state !== "sent" || !release.corsacDocumentId) return release;
  const conn = corsacConnection();
  if (!conn) return release;
  const t = await getTestimonial(db, release.testimonialId);
  let doc: CorsacDocument;
  try {
    doc = await getDocument(conn, release.corsacDocumentId, { fetchImpl });
  } catch (err) {
    if (err instanceof CorsacError && err.status === 404) return finish(db, release, "voided", now);
    const [row] = await db.update(testimonialReleases).set({ checkedAt: now }).where(eq(testimonialReleases.id, release.id)).returning();
    return row ?? release;
  }
  const outcome = outcomeOf(doc.status);
  const moved = !t ? "withdrawn" : t.state === "withdrawn" ? "withdrawn" : !sentWith(release, t) ? "stale" : null;
  if (!outcome) {
    if (moved) {
      try {
        await voidDocument(conn, doc.id, RELEASE_COPY.voidReason, { fetchImpl });
      } catch {
        // Corsac did not void it: the customer could still sign it, so it stays out and is voided at the next poll. It would
        // agree to nothing meanwhile: `sentWith` no longer holds.
        const [row] = await db.update(testimonialReleases).set({ checkedAt: now }).where(eq(testimonialReleases.id, release.id)).returning();
        return row ?? release;
      }
      return finish(db, release, moved, now);
    }
    const [row] = await db.update(testimonialReleases).set({ checkedAt: now }).where(eq(testimonialReleases.id, release.id)).returning();
    return row ?? release;
  }
  if (outcome !== "signed" || moved || !t) return finish(db, release, moved ?? outcome, now, t);
  return agree(db, release, doc, now);
}

async function finish(db: Db, release: ReleaseRow, state: ReleaseState, now: Date, t?: TestimonialRow | null): Promise<ReleaseRow> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(testimonialReleases)
      .set({ state, checkedAt: now, finishedAt: now })
      .where(and(eq(testimonialReleases.id, release.id), eq(testimonialReleases.state, "sent")))
      .returning();
    if (!row) return release;
    await writeAudit(tx, { actor: { type: "system" }, action: "studio.release_closed", targetType: "testimonial", targetId: release.testimonialId, meta: { state } });
    const who = t ? t.shownAs || t.authorName : release.signerName;
    if (state === "declined" || state === "voided" || state === "expired" || state === "practice") {
      await tellPerson(tx, release.askedBy, { topic: "drafts", tone: "warning", title: RELEASE_COPY.closedTitle(who, state), body: RELEASE_COPY.closedBody(state), href: `/reviews/testimonials/${release.testimonialId}` });
    }
    return row;
  });
}

/**
 * Only to what it was sent with, read back from the signed document itself: a practice (test-mode) document never
 * counts, and the testimonial, locked, must still be exactly as sent. The evidence keeps the stored words, never what
 * the testimonial says by then.
 */
async function agree(db: Db, release: ReleaseRow, doc: CorsacDocument, now: Date): Promise<ReleaseRow> {
  if (doc.testMode) return finish(db, release, "practice", now);
  const box = (id: string | null) => (id ? (doc.fields ?? []).find((f) => f.id === id && f.type === "text" && f.readOnly) : undefined);
  const signedAsSent = release.text !== null && box(release.wordsBox)?.value === release.text && box(release.nameBox)?.value === nameBoxOf(release.shownAs ?? "", release.detail ?? "");
  if (!signedAsSent) return finish(db, release, "stale", now);
  const at = doc.completedAt ?? now.toISOString();
  const entry: SignedAgreement = {
    kind: "signed",
    via: "corsac",
    document_id: doc.id,
    template_id: release.templateId,
    wording: doc.title,
    signer_name: release.signerName,
    signer_email: release.signerEmail,
    text: release.text!,
    shown_as: release.shownAs ?? "",
    detail: release.detail ?? "",
    at,
    ...(release.signerTypedBy ? { typed_by: release.signerTypedBy } : {}),
  };
  const done = await db.transaction(async (tx) => {
    const [t] = await tx.select().from(testimonials).where(eq(testimonials.id, release.testimonialId)).for("update").limit(1);
    if (!t || t.state === "withdrawn" || !sentWith(release, t)) return { moved: (!t || t.state === "withdrawn" ? "withdrawn" : "stale") as ReleaseState, t };
    const [row] = await tx
      .update(testimonialReleases)
      .set({ state: "signed", checkedAt: now, finishedAt: now })
      .where(and(eq(testimonialReleases.id, release.id), eq(testimonialReleases.state, "sent")))
      .returning();
    if (!row) return { row: release };
    // Appended in one statement: nothing before it is read back.
    await tx
      .update(testimonials)
      .set({ state: sql`CASE WHEN ${testimonials.state} = 'waiting' THEN 'agreed' ELSE ${testimonials.state} END`, agreedAt: sql`COALESCE(${testimonials.agreedAt}, ${at}::timestamptz)`, evidence: sql`${testimonials.evidence} || ${JSON.stringify([entry])}::jsonb`, updatedAt: now })
      .where(eq(testimonials.id, t.id));
    await writeAudit(tx, { actor: { type: "system" }, action: "testimonial.agreed", targetType: "testimonial", targetId: t.id, meta: { via: "corsac" } });
    await testimonialAgreed(tx, t.id, "corsac", now);
    await tellPerson(tx, release.askedBy, { topic: "drafts", tone: "success", title: RELEASE_COPY.signedTitle(release.shownAs || t.authorName), body: RELEASE_COPY.signedBody, href: `/reviews/testimonials/${t.id}` });
    return { row };
  });
  if (done.moved) return finish(db, release, done.moved, now, done.t ?? null);
  return done.row ?? release;
}

/**
 * With no document recorded, Corsac is asked again with exactly the body and Idempotency-Key of the first ask, so it
 * answers the document that ask made. A draft (never sent) is deleted and the release failed; one out for signature
 * is tracked as sent, or voided when its two boxes cannot be read back. Corsac not answering leaves it for the next
 * tick.
 */
async function settleSending(db: Db, conn: CorsacConnection, release: ReleaseRow, now: Date, fetchImpl?: typeof fetch): Promise<void> {
  const sent = { text: release.text ?? "", nameBox: nameBoxOf(release.shownAs ?? "", release.detail ?? "") };
  let docId = release.corsacDocumentId;
  let boxes = release.wordsBox && release.nameBox ? { words: release.wordsBox, name: release.nameBox } : null;
  // An address put on the do-not-mail list, or a contact archived, since the first ask: it is never sent. Corsac is
  // asked again only to find its draft, which is deleted; after a day with no answer it is given up.
  const t = await getTestimonial(db, release.testimonialId);
  const stopped = await addressStopped(db, release.signerEmail, t?.contactId ?? null);
  const stop = async (note: string | null = null) => {
    await failSending(db, release.id, now);
    await tellPerson(db, release.askedBy, { topic: "drafts", tone: "warning", title: RELEASE_COPY.notSentTitle(release.signerName), body: note ? `${stopped} ${note}` : stopped!, href: `/reviews/testimonials/${release.testimonialId}` });
  };
  const givenUp = now.getTime() - release.sentAt.getTime() > RELEASE_GIVE_UP_MS;
  if (!docId) {
    if (!release.instantiateBody) return stopped ? stop() : failSending(db, release.id, now);
    let made: CorsacDocument;
    try {
      // Parsed from the JSON as sent, so it is sent again byte for byte (its keys in the same order).
      made = await instantiate(conn, release.templateId, JSON.parse(release.instantiateBody) as ReleaseInstantiateBody, { idempotencyKey: `growth-release-${release.id}`, fetchImpl });
    } catch (err) {
      if (definite(err)) return stopped ? stop() : failSending(db, release.id, now);
      if (stopped && givenUp) return stop(RELEASE_COPY.draftMayRemain);
      return;
    }
    docId = made.id;
    boxes = boxesOf(made, sent);
    await db.update(testimonialReleases).set({ corsacDocumentId: docId, wordsBox: boxes?.words ?? null, nameBox: boxes?.name ?? null }).where(eq(testimonialReleases.id, release.id));
  }
  let doc: CorsacDocument;
  try {
    doc = await getDocument(conn, docId, { fetchImpl });
  } catch (err) {
    if (err instanceof CorsacError && err.status === 404) await failSending(db, release.id, now);
    return;
  }
  if (doc.status === "draft" && stopped) {
    try {
      await deleteDraft(conn, doc.id, { fetchImpl });
    } catch {
      if (givenUp) return stop(RELEASE_COPY.draftMayRemain);
      return;
    }
    return stop();
  }
  if (doc.status === "draft") {
    await deleteDraft(conn, doc.id, { fetchImpl }).catch(() => undefined);
    return failSending(db, release.id, now);
  }
  if (!boxes && doc.status === "pending") {
    // What it locks cannot be read back: it could never agree, so it is voided.
    await voidDocument(conn, doc.id, RELEASE_COPY.voidReason, { fetchImpl }).catch(() => undefined);
    await db.update(testimonialReleases).set({ state: "voided", checkedAt: now, finishedAt: now }).where(and(eq(testimonialReleases.id, release.id), eq(testimonialReleases.state, "sending")));
    return;
  }
  await db.update(testimonialReleases).set({ state: "sent", checkedAt: null }).where(and(eq(testimonialReleases.id, release.id), eq(testimonialReleases.state, "sending")));
}

export async function pollReleases(db: Db, now: Date = new Date(), fetchImpl?: typeof fetch): Promise<number> {
  const conn = corsacConnection();
  if (!conn) return 0;
  const stuck = await db
    .select()
    .from(testimonialReleases)
    .where(and(eq(testimonialReleases.state, "sending"), lt(testimonialReleases.sentAt, new Date(now.getTime() - RELEASE_SENDING_MS))))
    .limit(POLL_BATCH);
  for (const r of stuck) await settleSending(db, conn, r, now, fetchImpl);
  const due = await db
    .select()
    .from(testimonialReleases)
    .where(and(eq(testimonialReleases.state, "sent"), or(isNull(testimonialReleases.checkedAt), lt(testimonialReleases.checkedAt, new Date(now.getTime() - RELEASE_POLL_MS)))))
    .orderBy(asc(testimonialReleases.checkedAt))
    .limit(POLL_BATCH);
  for (const r of due) await refreshRelease(db, r, now, fetchImpl);
  return stuck.length + due.length;
}

export async function checkRelease(db: Db, testimonialId: string, fetchImpl?: typeof fetch): Promise<Refused | ReleaseRow> {
  if (!corsacConnection()) return { error: RELEASE_REFUSE.notConnected };
  const [latest] = await releasesOf(db, testimonialId);
  if (!latest) return { error: RELEASE_REFUSE.none };
  return refreshRelease(db, latest, new Date(), fetchImpl);
}

/**
 * In the erase's transaction, before the person's testimonials go: their releases keep nothing of them (no name,
 * address, words or request to send again), only what Growth needs to void them. Answers them, for `voidErased` after
 * the erase commits.
 */
export async function forgetReleases(tx: DbOrTx, contact: { id: string; normalizedEmail: string }): Promise<Array<{ id: string; documentId: string | null }>> {
  const rows = (await tx.execute(sql`
    UPDATE testimonial_releases r
    SET signer_name = '', signer_email = '', signer_typed_by = NULL, words_key = '', text = NULL, shown_as = NULL, detail = NULL,
      attribution_key = NULL, instantiate_body = NULL
    FROM testimonials t
    WHERE t.id = r.testimonial_id AND r.state IN ('sending', 'sent')
      AND (t.contact_id = ${contact.id} OR (t.contact_id IS NULL AND lower(t.speaker_email) = ${contact.normalizedEmail}))
    RETURNING r.id, r.corsac_document_id`)) as unknown as Array<{ id: string; corsac_document_id: string | null }>;
  return rows.map((r) => ({ id: r.id, documentId: r.corsac_document_id }));
}

/**
 * In the erase's transaction: every release of the quotes named, and every one signed by the person's mailbox, in any
 * state, keeps nothing of them. Answers those still out, for `voidErased` after the erase commits.
 */
export async function forgetReleasesOf(tx: DbOrTx, opts: { quoteIds: readonly string[]; signer: SQL }): Promise<Array<{ id: string; documentId: string | null }>> {
  const quotes = opts.quoteIds.length
    ? sql`r.testimonial_id IN (${sql.join(
        opts.quoteIds.map((id) => sql`${id}`),
        sql`, `,
      )})`
    : sql`false`;
  const rows = (await tx.execute(sql`
    UPDATE testimonial_releases r
    SET signer_name = '', signer_email = '', signer_typed_by = NULL, words_key = '', text = NULL, shown_as = NULL, detail = NULL,
      attribution_key = NULL, instantiate_body = NULL
    WHERE ${quotes} OR (r.signer_email <> '' AND ${opts.signer})
    RETURNING r.id, r.corsac_document_id, r.state`)) as unknown as Array<{ id: string; corsac_document_id: string | null; state: string }>;
  return rows.filter((r) => r.state === "sending" || r.state === "sent").map((r) => ({ id: r.id, documentId: r.corsac_document_id }));
}

/**
 * After the erase commits. Where Corsac does not answer, the row (which keeps nothing of them) stays out and the poll
 * voids it later.
 */
export async function voidErased(db: Db, releases: ReadonlyArray<{ id: string; documentId: string | null }>, fetchImpl?: typeof fetch): Promise<number> {
  const conn = corsacConnection();
  if (!conn) return 0;
  let voided = 0;
  for (const r of releases) {
    if (!r.documentId) continue;
    try {
      await voidDocument(conn, r.documentId, RELEASE_COPY.voidReason, { fetchImpl });
    } catch {
      continue;
    }
    await db.update(testimonialReleases).set({ state: "voided", checkedAt: new Date(), finishedAt: new Date() }).where(and(eq(testimonialReleases.id, r.id), inArray(testimonialReleases.state, ["sending", "sent"])));
    voided++;
  }
  return voided;
}

/**
 * Only once settled: one still being sent or out for signature is kept until the poll voids it in Corsac, so no
 * document is ever out untracked.
 */
export async function sweepReleases(dbx: DbOrTx): Promise<number> {
  const gone = await dbx.execute(sql`
    DELETE FROM testimonial_releases r
    WHERE r.state NOT IN ('sending', 'sent') AND NOT EXISTS (SELECT 1 FROM testimonials t WHERE t.id = r.testimonial_id)
    RETURNING r.id`);
  return (gone as unknown as unknown[]).length;
}

export async function releaseView(
  dbx: DbOrTx,
  t: TestimonialRow,
): Promise<null | { releases: Array<{ id: string; state: ReleaseState; signerName: string; signerEmail: string; sentAt: string }>; canSend: boolean; why: string | null; knownEmail: string | null; practice: string | null }> {
  const conn = corsacConnection();
  if (!conn) return null;
  const rows = await releasesOf(dbx, t.id);
  if (t.state !== "waiting" && !rows.length) return null;
  const chosen = ready(await releaseSettings(dbx));
  const free = t.state === "waiting" && !rows.some((r) => r.state === "sent" || r.state === "sending");
  return {
    releases: rows.map((r) => ({ id: r.id, state: r.state, signerName: r.signerName, signerEmail: r.signerEmail, sentAt: r.sentAt.toISOString() })),
    canSend: free && chosen,
    why: free && !chosen ? RELEASE_REFUSE.notChosen : null,
    // The release goes only here when the studio knows it: no field to type another.
    knownEmail: await knownAddress(dbx, t),
    practice: conn.practice ? PRACTICE_CORSAC_WORDS.linked : rows.some((r) => r.state === "sent" && isPracticeCorsacId(r.corsacDocumentId)) ? PRACTICE_CORSAC_WORDS.crossOff : null,
  };
}

export interface ReleaseTemplateChoice {
  id: string;
  title: string;
  roles: string[];
  textBoxes: Array<{ id: string; label: string; role: string }>;
}

/** Null while Corsac is not connected; `templates` null when it did not answer. */
export async function releaseSettingsView(dbx: DbOrTx, fetchImpl?: typeof fetch): Promise<null | { settings: ReleaseSettings; templates: ReleaseTemplateChoice[] | null; check: { ok: true; title: string } | { ok: false; problem: string } | null; practice: string | null }> {
  const conn = corsacConnection();
  if (!conn) return null;
  const settings = await releaseSettings(dbx);
  let templates: ReleaseTemplateChoice[] | null = null;
  try {
    const listed = await listTemplates(conn, { fetchImpl });
    const full = await Promise.all(listed.filter((t) => !t.testMode).slice(0, 25).map((t) => getTemplate(conn, t.id, { fetchImpl }).catch(() => null)));
    templates = full.flatMap((t) => {
      if (!t) return [];
      const signers = (t.recipients ?? []).filter((r) => r.role === "signer" && r.roleName);
      return [{ id: t.id, title: t.title, roles: signers.map((r) => r.roleName!), textBoxes: (t.fields ?? []).filter((f) => f.type === "text").flatMap((f) => { const r = signers.find((x) => x.id === f.recipientId); return r ? [{ id: f.id, label: f.label ?? "A text box", role: r.roleName! }] : []; }) }];
    });
  } catch {
    templates = null;
  }
  const check = ready(settings) ? await checkReleaseTemplate(conn, settings, fetchImpl) : null;
  return { settings, templates, check: check ? (check.ok ? { ok: true, title: check.title } : check) : null, practice: conn.practice ? PRACTICE_CORSAC_WORDS.linked : null };
}
