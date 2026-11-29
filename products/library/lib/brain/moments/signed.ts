/**
 * The signed-document moment (H11): `corsac.document.completed` makes the signed copy a file page in
 * the client's space, noted with the day it was signed.
 *
 * - **Placed by Library's own record, never by a name.** The only link from a Corsac document to a client that exists
 *   is a document a room's gate made (`corsac_documents`): its room is in a space, and that space is a
 *   client's when its type is for one party. Any other document is `no-place`, `not-a-room-document`: Corsac's event
 *   names only the document, and Library's key reads only documents it made itself. The room's space is the page's
 *   space, so every reader of the page reads the space its source belongs to (`everyReaderReads`'s rule).
 * - **The event is a hint.** Corsac is asked again (`GET /documents/{id}`, with the key that made it): only a document
 *   Corsac says is completed now is filed, and only its sealed copy (`/documents/{id}/download`).
 * - **As the brain may.** Written as the brain's agent, on channel `mcp`, under the run's session, only where it may
 *   write a version (`brainFiling`, ./listen/may-file.ts): a file is not a suggestion, so where AI may only suggest it
 *   is `no-place` with what would let it. A space whose managers switched moments off is `skipped`.
 * - **Once.** One run per document (its slot), one page per document in the organisation (`import_key`
 *   `moment:corsac-signed:<id>`), so a replay, a second job and a retry after a crash file nothing twice.
 * - **Only a live room's live document.** The room not deleted, the gate step not removed, the document the step's
 *   current one (`sent`, never superseded): a document whose room or step is gone is no longer followed by the gate's
 *   webhook or reconciliation, so a copy filed from it could never be withdrawn.
 * - **Confidential.** The page is marked confidential (0059), so no room can show it: a signed copy is one invitee's
 *   agreement, never another invitee's reading.
 * - **Withdrawn when the document is.** A void, a decline, an expiry, or the document leaving Corsac, as Library's own
 *   gate learns it (Corsac's webhook, or its reconciliation), trashes the page the brain filed, found by that key,
 *   when only the brain wrote it ({@link withdrawSigned}). A page a person added a version to stays, and the run says
 *   so. A withdrawal that cannot be done yet (no agent to act as, the agent no longer able to edit there, a fault) is
 *   tried again until it is done, and the Brain screen says what would let it.
 * - **Only what is signed while it is on.** A document signed before the moment was switched on in its organisation,
 *   or in its space, is `skipped` (`before-on`): switching the moment on, or off and on again, never files the past.
 * - **Never twice.** A lasting record of each filing (`brain_moment_filings`, 0084) outlives the page, the inbox and the
 *   run log, so a copy a person put in the trash is never filed again, and a withdrawal knows the agent that filed it.
 * - **A lost event is caught.** The hourly sweep files a room's document Library's own gate knows is completed, within
 *   the days an event can still be lost in, and that no event brought ({@link reconcileSigned}), bounded per sweep.
 */
import { formatDate } from "@codefox/shared/format";
import { createHash } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { corsac } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { brainMomentFilings, brainRuns, corsacDocuments, gateSteps, pages, rooms, spaces, spaceTypes, suiteEventInbox, users, versions } from "@/lib/db/schema";
import { CorsacError, downloadSigned, getDocument } from "@/lib/integrations/corsac/client";
import { createDocPage } from "@/lib/mcp/save";
import { KeyTakenError } from "@/lib/pages/keys";
import { trashPage } from "@/lib/pages/write";
import { getPage } from "@/lib/pages/queries";
import { canEditPages, getSpace } from "@/lib/spaces/access";
import { maxFileBytes, uploadFilePage } from "@/lib/files/upload";
import { LIBRARY_FILING_KINDS } from "@codefox/shared/contracts/library-filing.ts";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { markUntrusted } from "@/lib/write/untrusted";
import { brainIdentity, IDENTITY_WORDS, namedIdentity, type IdentityDeps } from "../identity";
import { brainFiling, brainFilingWords } from "../listen/may-file";
import { beginRun, finishRun, nextStep, recordItem, RunStopped, type Run } from "../runs";
import { orgSwitch, whyOff } from "../settings";
import type { InboxRow, MomentResult } from "./dispatch";
import { MomentWaits } from "./registry";
import { MOMENT_JOB, momentOnSince } from "./receive";

export type SignedDeps = IdentityDeps;

/** The page's address in the organisation, whatever a person later calls it or wherever they move it. */
export const signedImportKey = (documentId: string) => `moment:corsac-signed:${documentId}`;
const PREFIX = "moment:corsac-signed:";
/** The filing run's slot, and the withdrawal's: one each per document. */
const fileSlot = (documentId: string) => `corsac-signed:${documentId}`;
const withdrawSlot = (documentId: string) => `corsac-signed:${documentId}:withdraw`;

/** The folder signed copies go under in a space, by its key; titled as the suite's document home titles them. */
export const SIGNED_FOLDER_KEY = "brain/signed";
const FOLDER_TITLE = LIBRARY_FILING_KINDS.corsac.signed;

const NOTE = "Filed by the brain when the document was signed in Corsac.";

const noPlace = (result: string, detail?: Record<string, unknown>): MomentResult => ({ status: "no-place", result, detail });

/**
 * Where a document a room made belongs: the room's space, when it is a client's. Only a live room's current document
 * on a step still in its gate: what the gate still follows, so what is filed from it can be withdrawn.
 */
async function placeOf(db: Db, organisationId: string, documentId: string) {
  const [row] = await db
    .select({ doc: corsacDocuments, roomId: rooms.id, spaceId: spaces.id, forOneParty: spaceTypes.forOneParty })
    .from(corsacDocuments)
    .innerJoin(rooms, and(eq(rooms.id, corsacDocuments.roomId), eq(rooms.organisationId, corsacDocuments.organisationId), isNull(rooms.deletedAt)))
    .innerJoin(gateSteps, and(eq(gateSteps.id, corsacDocuments.stepId), eq(gateSteps.organisationId, corsacDocuments.organisationId), isNull(gateSteps.removedAt)))
    .innerJoin(spaces, and(eq(spaces.id, rooms.spaceId), eq(spaces.organisationId, rooms.organisationId)))
    .leftJoin(spaceTypes, eq(spaceTypes.id, spaces.typeId))
    // The event's organisation, never another's: a document another organisation's room made is not found here.
    .where(and(eq(corsacDocuments.organisationId, organisationId), eq(corsacDocuments.corsacDocumentId, documentId), eq(corsacDocuments.status, "sent")))
    .limit(1);
  return row ?? null;
}

/**
 * Since when the moment has been on for the organisation and, where its managers chose, the space: the later of the
 * two. Null while it is off in either.
 */
export async function signedOnSince(db: Db, organisationId: string, spaceId: string): Promise<Date | null> {
  return momentOnSince(db, organisationId, "corsac-signed", spaceId);
}

/** The lasting record of what the moment filed for a document, or null: never filed. */
async function filingOf(db: Db, organisationId: string, documentId: string) {
  const [row] = await db.select().from(brainMomentFilings).where(and(eq(brainMomentFilings.organisationId, organisationId), eq(brainMomentFilings.moment, "corsac-signed"), eq(brainMomentFilings.documentId, documentId)));
  return row ?? null;
}

async function keyedPage(db: Db, organisationId: string, documentId: string): Promise<{ id: string; trashedAt: Date | null } | null> {
  const [row] = await db.select({ id: pages.id, trashedAt: pages.trashedAt }).from(pages).where(and(eq(pages.organisationId, organisationId), eq(pages.importKey, signedImportKey(documentId))));
  return row ?? null;
}

/** The space's folder for signed copies: found by its key, or made. */
async function folderIn(db: Db, run: Run, identity: Extract<Awaited<ReturnType<typeof brainIdentity>>, { ok: true }>, spaceId: string): Promise<string | null> {
  const find = async () => (await db.select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, spaceId), eq(pages.key, SIGNED_FOLDER_KEY), isNull(pages.trashedAt))))[0]?.id ?? null;
  const found = await find();
  if (found) return found;
  await nextStep(db, run);
  const text = "Signed copies of documents sent from this space's rooms, filed by the brain when they were signed in Corsac.";
  try {
    const made = await createDocPage({ actor: identity.actor, viewer: identity.viewer, spaceId, parentId: null, title: FOLDER_TITLE, markdown: text, idempotencyKey: `${run.id}:${spaceId}:folder`, mcpSessionId: run.id, note: NOTE, pageKey: SIGNED_FOLDER_KEY });
    if (!made.ok) return null;
    await recordItem(db, run, { kind: "version", spaceId, pageId: made.pageId, content: text });
    return made.pageId;
  } catch (err) {
    if (err instanceof KeyTakenError) return find();
    throw err;
  }
}

export async function fileSigned(db: Db, row: InboxRow, deps: SignedDeps = {}): Promise<MomentResult> {
  const { organisationId } = row;
  const documentId = row.subject.documentId;
  if (!documentId) return noPlace("not-a-room-document");
  const place = await placeOf(db, organisationId, documentId);
  if (!place) return noPlace("not-a-room-document");
  if (place.doc.testMode) return { status: "skipped", result: "practice" };
  if (!place.forOneParty) return noPlace("not-a-client-space", { roomId: place.roomId, spaceId: place.spaceId });
  // Filed once ever: the lasting record outlives the page a person trashed, and the trash being emptied.
  if ((await filingOf(db, organisationId, documentId)) || (await keyedPage(db, organisationId, documentId))) return { status: "done", result: "filed-before" };

  const conn = corsac();
  if (!conn) return { status: "skipped", result: "corsac-not-connected" };
  // A hint, not the state: Corsac says now whether it is signed.
  let live;
  try {
    live = await getDocument(conn, documentId, { timeoutMs: 30_000 });
  } catch (err) {
    if (err instanceof CorsacError && err.status === 404) return noPlace("gone");
    throw err;
  }
  if (live.status !== "completed" || !live.completedAt) return { status: "skipped", result: "not-completed" };
  // Only what was signed while the moment was on, here and in the space: never the past, never what came while it was off.
  const since = await signedOnSince(db, organisationId, place.spaceId);
  if (!since) return { status: "skipped", result: "switched-off" };
  if (new Date(live.completedAt) <= since) return { status: "skipped", result: "before-on" };

  const identity = await brainIdentity(db, organisationId, deps);
  if (!identity.ok) throw new MomentWaits(identity.words);
  const off = await whyOff(db, organisationId, "moments", place.spaceId);
  if (off) return { status: "skipped", result: off };
  const how = await brainFiling(db, identity.viewer, place.spaceId);
  if (how !== "version") {
    const [space] = await db.select({ name: spaces.name }).from(spaces).where(eq(spaces.id, place.spaceId));
    const words = how === "proposal" ? { why: "AI may only suggest there, and a signed copy is a file, not a suggestion.", fix: "A manager lets agents write in that space type, or a manager adds the brain's agent as a member who can edit." } : brainFilingWords(how, space?.name ?? "the space");
    return noPlace(how === "proposal" ? "suggest-only" : how, { spaceId: place.spaceId, why: words.why, fix: words.fix });
  }

  const part = await orgSwitch(db, organisationId, "moments");
  const run = await beginRun(db, { organisationId, capability: "moments", slot: fileSlot(documentId), actorId: identity.actor.id, spaceId: place.spaceId, cap: part.cap });
  if (!run) return { status: "done", result: "filed-before" };
  try {
    const parentId = await folderIn(db, run, identity, place.spaceId);
    await nextStep(db, run);
    const bytes = await downloadSigned(conn, documentId, { maxBytes: maxFileBytes(), timeoutMs: 60_000 });
    const title = live.title.replace(/\s+/g, " ").trim().slice(0, 200) || "Signed document";
    const signedOn = formatDate(new Date(live.completedAt), { timeZone: "UTC" });
    const made = await uploadFilePage({
      actor: { ...identity.viewer, kind: "agent" },
      spaceId: place.spaceId,
      parentId,
      fileName: `${title} (signed).pdf`,
      title,
      body: (async function* () {
        yield bytes;
      })(),
      channel: "mcp",
      mcpSessionId: run.id,
      note: `Signed in Corsac on ${signedOn}. ${NOTE}`,
      inTransaction: async (tx, done) => {
        // The record of what it filed: how a later void or deletion finds this page, and how a replay knows it is here.
        // Confidential (0059): no room shows it, so one invitee's signed copy is never put before another's eyes.
        await tx.update(pages).set({ importKey: signedImportKey(documentId), confidential: true }).where(eq(pages.id, done.pageId));
        // The lasting record: whose lines are the brain's, and that this document was filed, whatever becomes of the page.
        await tx.insert(brainMomentFilings).values({ organisationId, moment: "corsac-signed", documentId, pageId: done.pageId, spaceId: place.spaceId, filedBy: identity.actor.id });
        // A document someone else wrote: its text is data to an agent (lib/write/untrusted.ts).
        await markUntrusted(tx, { organisationId, pageId: done.pageId, version: done.version }, "document");
      },
    });
    if (!made.ok) {
      await finishRun(db, run, "stopped", made.reason);
      return noPlace(made.reason, { spaceId: place.spaceId });
    }
    await recordItem(db, run, { kind: "version", spaceId: place.spaceId, pageId: made.pageId });
    await finishRun(db, run, "done");
    return { status: "done", result: "filed", detail: { pageId: made.pageId, spaceId: place.spaceId, roomId: place.roomId, signedAt: live.completedAt } };
  } catch (err) {
    if (err instanceof RunStopped) {
      await finishRun(db, run, "stopped", err.reason);
      return { status: "skipped", result: err.reason };
    }
    await finishRun(db, run, "failed", "error");
    throw err;
  }
}

export const WITHDRAW_JOB = "library.deliver.brain.moment-withdraw" as const;

/**
 * The gate learnt a document is no longer signed (voided, declined, expired, gone): withdraw what the brain filed of it.
 * `retry` keys the job by the hour (the sweep's), so a withdrawal whose earlier job gave up is queued again.
 */
export async function signedUndone(db: Db, organisationId: string, documentId: string, why: string, opts: { retry?: Date } = {}): Promise<boolean> {
  if (!(await keyedPage(db, organisationId, documentId))) return false;
  const key = opts.retry ? `${WITHDRAW_JOB}:${organisationId}:${documentId}:sweep:${opts.retry.toISOString().slice(0, 13)}` : `${WITHDRAW_JOB}:${organisationId}:${documentId}:${why}`;
  return !!(await enqueueDelivery(db, WITHDRAW_JOB, { organisationId, documentId, why }, { idempotencyKey: key, ...(opts.retry ? { maxAttempts: 1 } : {}) }));
}

/** Why a withdrawal waits, in words an admin reads on the Brain screen, with what would let it. */
export const WITHDRAW_WORDS: Record<string, string> = {
  "no-agent": `A signed copy whose document was voided or deleted in Corsac is still in its space: the brain has no agent to take it out. ${IDENTITY_WORDS.none}`,
  "no-right": "A signed copy whose document was voided or deleted in Corsac is still in its space: the brain's agent can no longer edit there. A manager adds the agent back as a member who can edit, or moves the page to the trash.",
  error: "A signed copy whose document was voided or deleted in Corsac is still in its space: taking it out failed on this Vulpes, which tries again within the hour.",
};

/**
 * Trashes the page the brain filed for a document, found by its own record (the page's import key), when nothing but
 * the brain wrote it, whatever the switches say: a withdrawal is never switched off.
 *
 * - **The brain's own lines are the filing agent's**, as the lasting record of the filing names it
 *   (`brain_moment_filings`), whoever is named now and however long ago the run left the log. A version by anyone else,
 *   another agent included, makes the page a person's (`person-kept`), and that is final; so does a page the record does
 *   not name.
 * - **Tried again until it is done.** No agent to act as, an agent that can no longer edit there, or a fault finishes
 *   the run `failed` (the next attempt takes it over; the Brain screen counts it) and throws, so the lane retries; the
 *   hourly sweep queues it again after that. Only the access check is read as a refusal: anything else is a fault.
 * - **Gone already is done.** A page a person put in the trash, or one gone for good, ends a withdrawal that waited.
 */
export async function withdrawSigned(db: Db, organisationId: string, documentId: string, _why: string): Promise<"trashed" | "person-kept" | "none"> {
  const page = await keyedPage(db, organisationId, documentId);
  if (!page || page.trashedAt) {
    await db
      .update(brainRuns)
      .set({ status: "done", reason: "already-gone", finishedAt: new Date() })
      .where(and(eq(brainRuns.organisationId, organisationId), eq(brainRuns.capability, "moments"), eq(brainRuns.slot, withdrawSlot(documentId)), eq(brainRuns.status, "failed")));
    return "none";
  }
  const filed = await filingOf(db, organisationId, documentId);
  const named = await namedIdentity(db, organisationId);
  const [filer] = filed ? await db.select({ id: users.id, deactivatedAt: users.deactivatedAt }).from(users).where(and(eq(users.id, filed.filedBy), eq(users.organisationId, organisationId))) : [];
  const actorId = (named?.active ? named.userId : null) ?? filed?.filedBy ?? named?.userId;
  if (!actorId) return "person-kept";
  const run = await beginRun(db, { organisationId, capability: "moments", slot: withdrawSlot(documentId), actorId, cap: 10 });
  // Done before, or kept by a person (final), or another attempt holds it now.
  if (!run) return "none";
  const all = await db.select({ authorIds: versions.authorIds }).from(versions).where(eq(versions.pageId, page.id));
  if (!filed || filed.pageId !== page.id || !all.every((v) => v.authorIds.every((a) => a === filed.filedBy))) {
    await finishRun(db, run, "stopped", "person-edited");
    return "person-kept";
  }
  const waits = async (reason: "no-agent" | "no-right") => {
    await finishRun(db, run, "failed", reason);
    throw new MomentWaits(WITHDRAW_WORDS[reason]!);
  };
  // The named agent if it is active, else the one that filed it while it is: an agent, never a person, takes it out.
  const by = named?.active ? named.userId : filer && !filer.deactivatedAt ? filer.id : null;
  if (!by) return waits("no-agent");
  const agent = { id: by, organisationId, role: "member" as const, kind: "agent" as const };
  const seen = await getPage(db, agent, page.id);
  const space = seen ? await getSpace(db, agent, { id: seen.spaceId }) : null;
  if (!seen || !space || !canEditPages(space)) return waits("no-right");
  try {
    await trashPage(db, agent, page.id);
    await recordItem(db, run, { kind: "trash", pageId: page.id });
  } catch (err) {
    await finishRun(db, run, "failed", "error");
    throw err;
  }
  await finishRun(db, run, "done");
  return "trashed";
}

/** Withdrawals that wait, by reason, for the Brain screen: each a failed run the next attempt takes over. */
export async function waitingWithdrawals(db: Db, organisationId: string): Promise<Array<{ reason: string; count: number }>> {
  const rows = await db
    .select({ reason: brainRuns.reason, count: sql<number>`count(*)::int` })
    .from(brainRuns)
    .where(and(eq(brainRuns.organisationId, organisationId), eq(brainRuns.capability, "moments"), eq(brainRuns.status, "failed"), sql`${brainRuns.slot} LIKE 'corsac-signed:%:withdraw'`))
    .groupBy(brainRuns.reason);
  return rows.map((r) => ({ reason: r.reason ?? "error", count: Number(r.count) }));
}

/**
 * The hourly sweep's catch: a filed document whose gate state Library's own reconciliation has since found not done
 * (Corsac answered 404 for it, or a void the webhook never brought), queued for withdrawal, bounded: those never
 * tried first, oldest first, and those still waiting after, so a stuck one never crowds out a new one. Driven from the
 * gate's states (few) to the page by its import key (the unique index), never a scan of pages; a document whose
 * withdrawal finished (done, or a person kept the page) is not looked at again.
 */
export async function sweepSigned(db: Db, now = new Date(), limit = 50): Promise<number> {
  await closeGoneWithdrawals(db, now, limit);
  const rows = (await db.execute(sql`
    SELECT d.organisation_id, d.corsac_document_id, g.why
      FROM gate_states g
      JOIN corsac_documents d ON d.organisation_id = g.organisation_id AND d.step_id = g.step_id
                             AND d.invitee_id IS NOT DISTINCT FROM g.invitee_id AND d.corsac_document_id = g.source_ref
      JOIN pages p ON p.organisation_id = d.organisation_id AND p.import_key = ${PREFIX}::text || d.corsac_document_id AND p.trashed_at IS NULL
      JOIN brain_moment_filings f ON f.organisation_id = d.organisation_id AND f.moment = 'corsac-signed' AND f.document_id = d.corsac_document_id
      LEFT JOIN brain_runs w ON w.organisation_id = d.organisation_id AND w.capability = 'moments'
                            AND w.slot = 'corsac-signed:' || d.corsac_document_id || ':withdraw'
     WHERE NOT g.done AND g.why IN ('gone','voided','declined','expired')
       AND (w.status IS NULL OR w.status NOT IN ('done','stopped'))
     -- Never tried first, a withdrawal that waits last: stuck ones never crowd out a new one.
     ORDER BY (w.status IS NOT NULL) ASC, g.source_at ASC NULLS LAST, g.id
     LIMIT ${limit}`)) as unknown as Array<{ organisation_id: string; corsac_document_id: string; why: string }>;
  let queued = 0;
  for (const r of rows) if (await signedUndone(db, r.organisation_id, r.corsac_document_id, r.why, { retry: now })) queued++;
  return queued;
}

/**
 * The hourly sweep's other catch (H11 review): a room's document Library's own gate knows was completed in Corsac
 * within the last {@link RECONCILE_DAYS} days and after the moment went on (in the organisation, and in the space where
 * its managers chose), never filed (the lasting record), with no filing run and no event kept for it, is handed to the
 * moment as if its event had come, oldest first, bounded. A delivery lost (Admin dead-lettered it during a secret
 * rotation, say) is filed within the hour; nothing from before the switch, or from while it was off, ever is. Each
 * document is reconciled once: what it becomes is its inbox row's.
 */
/**
 * The sweep's tidy-up (H11 third review): a withdrawal still waiting (`failed`) whose page a person has since trashed,
 * or that is gone for good, has nothing left to take out, and no job will come for it (the queue needs a live page), so
 * it is closed as done here, bounded, and the Brain screen stops counting it. Answers how many.
 */
export async function closeGoneWithdrawals(db: Db, now = new Date(), limit = 50): Promise<number> {
  const rows = (await db.execute(sql`
    UPDATE brain_runs SET status = 'done', reason = 'already-gone', finished_at = ${now.toISOString()}::timestamptz
     WHERE id IN (
       SELECT r.id FROM brain_runs r
        WHERE r.capability = 'moments' AND r.status = 'failed' AND r.slot LIKE 'corsac-signed:%:withdraw'
          AND NOT EXISTS (SELECT 1 FROM pages p WHERE p.organisation_id = r.organisation_id AND p.trashed_at IS NULL
                             AND p.import_key = ${PREFIX}::text || regexp_replace(r.slot, '^corsac-signed:(.*):withdraw$', '\\1'))
        ORDER BY r.started_at, r.id
        LIMIT ${limit})
    RETURNING id`)) as unknown as Array<{ id: string }>;
  return rows.length;
}

/**
 * How far back the catch-up looks: Admin keeps an event seven days and retries it about a day, so an event older than
 * this was not lost in delivery. Filing older signed documents is a person's explicit act, not this sweep's.
 */
export const RECONCILE_DAYS = 8;

export async function reconcileSigned(db: Db, limit = 20, now = new Date()): Promise<number> {
  const rows = (await db.execute(sql`
    SELECT d.organisation_id, d.corsac_document_id, g.source_at
      FROM gate_states g
      JOIN corsac_documents d ON d.organisation_id = g.organisation_id AND d.step_id = g.step_id
                             AND d.invitee_id IS NOT DISTINCT FROM g.invitee_id AND d.corsac_document_id = g.source_ref
                             AND d.status = 'sent' AND NOT d.test_mode
      JOIN rooms rm ON rm.organisation_id = d.organisation_id AND rm.id = d.room_id AND rm.deleted_at IS NULL
      JOIN gate_steps st ON st.organisation_id = d.organisation_id AND st.id = d.step_id AND st.removed_at IS NULL
      -- On since before it was signed, in the organisation and (where its managers chose) the space.
      JOIN brain_moment_on mo ON mo.organisation_id = d.organisation_id AND mo.moment = 'corsac-signed' AND g.source_at > mo.on_since
      LEFT JOIN brain_space_settings ss ON ss.space_id = rm.space_id AND ss.capability = 'moments'
     WHERE g.done AND g.why = 'completed'
       AND g.source_at > ${new Date(now.getTime() - RECONCILE_DAYS * 86_400_000).toISOString()}::timestamptz
       AND (ss.space_id IS NULL OR (ss.enabled AND g.source_at > ss.updated_at))
       AND NOT EXISTS (SELECT 1 FROM brain_moment_filings f WHERE f.organisation_id = d.organisation_id AND f.moment = 'corsac-signed' AND f.document_id = d.corsac_document_id)
       AND NOT EXISTS (SELECT 1 FROM pages p WHERE p.organisation_id = d.organisation_id AND p.import_key = ${PREFIX}::text || d.corsac_document_id)
       AND NOT EXISTS (SELECT 1 FROM brain_runs r WHERE r.organisation_id = d.organisation_id AND r.capability = 'moments' AND r.slot = 'corsac-signed:' || d.corsac_document_id)
       AND NOT EXISTS (SELECT 1 FROM suite_event_inbox i WHERE i.organisation_id = d.organisation_id AND i.moment = 'corsac-signed' AND i.subject->>'documentId' = d.corsac_document_id)
     ORDER BY g.source_at NULLS FIRST, g.id
     LIMIT ${limit}`)) as unknown as Array<{ organisation_id: string; corsac_document_id: string; source_at: Date | string | null }>;
  let queued = 0;
  for (const r of rows) {
    // Library's own id for a reconciled document, in the producer's id shape: never one Corsac's ids collide with.
    const eventId = `lib_rcn_${createHash("sha256").update(`${r.organisation_id}:${r.corsac_document_id}`).digest("hex").slice(0, 40)}`;
    await db.transaction(async (tx) => {
      const kept = await tx
        .insert(suiteEventInbox)
        .values({ product: "corsac", eventId, organisationId: r.organisation_id, moment: "corsac-signed", type: "corsac.document.completed", occurredAt: r.source_at ? new Date(r.source_at) : new Date(), subject: { documentId: r.corsac_document_id }, data: { reconciled: true } })
        .onConflictDoNothing()
        .returning({ eventId: suiteEventInbox.eventId });
      if (!kept.length) return;
      await enqueueDelivery(tx, MOMENT_JOB, { product: "corsac", eventId }, { idempotencyKey: `${MOMENT_JOB}:corsac:${eventId}` });
      queued++;
    });
  }
  return queued;
}
