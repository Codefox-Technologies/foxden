/**
 * The documents a "sign a document in Corsac" step makes (design §11.4), and their life on
 * Library's side: asked for (a `corsac_documents` row, `preparing`, and a delivery), made and sent by the
 * delivery lane with the service identity's key, superseded (and voided in Corsac) when what the document
 * is changes, and sent again when the owner asks.
 *
 * - **Whose document.** For everyone: one, made when the step is saved, for the invitee the step names.
 *   For each person: one per invitee, asked for by the invitee when they reach the step (a page fetch
 *   makes nothing, so a link scanner never sends a document).
 * - **What it says** is worked out once, when it is asked for (`request`): every role bound, the field
 *   map filled from the room, its client and the signatory. A retry sends the same body under the same
 *   Idempotency-Key, so Corsac makes one document however often the lane tries.
 * - **A done document stands.** A change to the step sends a new document only to whoever has not signed.
 */
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { visitSettings } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { corsacDocuments, gateStates, gateSteps, invitees, spaces, spaceTypes, type CorsacRequest, type OpensFor } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { applyFact } from "@/lib/rooms/gate/events";
import type { StepRow } from "@/lib/rooms/gate/steps/step";
import { organisationName, recordRoom, requireRoomManager, RoomRefusal, type RoomRow } from "@/lib/rooms/rooms";
import type { Viewer } from "@/lib/spaces/access";
import { connection, CorsacError, getDocument, instantiate, send, voidDocument } from "./client";
import { corsacSignSchema, definingOf, type DocumentSettings } from "./config";
import { CLOSED } from "./words";

export type DocumentRow = typeof corsacDocuments.$inferSelect;

/** How long one of the lane's calls to Corsac may take before it is tried again later: a hang guard, not a policy. */
const LANE_TIMEOUT_MS = 30_000;

/** Who signs a document: an invitee, or a person an invitee named. */
export interface Signatory {
  inviteeId: string | null;
  name: string;
  email: string;
  company: string | null;
  role: string | null;
}

const sameTarget = (inviteeId: string | null) => (inviteeId ? eq(corsacDocuments.inviteeId, inviteeId) : isNull(corsacDocuments.inviteeId));

/** The live document (not superseded) for a step and invitee (everyone's under null), or null. */
export async function liveDocument(db: DbOrTx, stepId: string, inviteeId: string | null): Promise<DocumentRow | null> {
  const [row] = await db.select().from(corsacDocuments).where(and(eq(corsacDocuments.stepId, stepId), sameTarget(inviteeId), ne(corsacDocuments.status, "superseded")));
  return row ?? null;
}

/** Every live document of these steps, with the state Corsac last gave each (as of the last confirmation). */
export async function liveDocuments(db: DbOrTx, stepIds: string[]) {
  if (!stepIds.length) return [];
  return db
    .select({ doc: corsacDocuments, done: gateStates.done, why: gateStates.why, at: gateStates.sourceAt })
    .from(corsacDocuments)
    .leftJoin(gateStates, and(eq(gateStates.stepId, corsacDocuments.stepId), sql`${gateStates.inviteeId} IS NOT DISTINCT FROM ${corsacDocuments.inviteeId}`))
    .where(and(inArray(corsacDocuments.stepId, stepIds), ne(corsacDocuments.status, "superseded")));
}

async function stateDone(db: DbOrTx, stepId: string, inviteeId: string | null): Promise<boolean> {
  const [s] = await db
    .select({ done: gateStates.done })
    .from(gateStates)
    .where(and(eq(gateStates.stepId, stepId), inviteeId ? eq(gateStates.inviteeId, inviteeId) : isNull(gateStates.inviteeId)));
  return !!s?.done;
}

/** An invitee as a signatory. */
export async function inviteeSignatory(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">, inviteeId: string): Promise<Signatory | null> {
  const [i] = await db
    .select()
    .from(invitees)
    .where(and(eq(invitees.organisationId, room.organisationId), eq(invitees.roomId, room.id), eq(invitees.id, inviteeId), isNull(invitees.revokedAt)));
  return i ? { inviteeId: i.id, name: i.name, email: i.email.toLowerCase(), company: i.company, role: i.role } : null;
}

const longDate = (at: Date) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: visitSettings().timeZone }).format(at);

/** What the document asks of Corsac: its title, every role's person, and the field map's values (a blank one is left for the signer). */
export async function documentRequest(db: DbOrTx, room: RoomRow, d: DocumentSettings, who: Signatory, opensFor: OpensFor, now = new Date()): Promise<CorsacRequest> {
  const [space] = await db
    .select({ name: spaces.name, forOneParty: spaceTypes.forOneParty })
    .from(spaces)
    .leftJoin(spaceTypes, eq(spaceTypes.id, spaces.typeId))
    .where(and(eq(spaces.organisationId, room.organisationId), eq(spaces.id, room.spaceId)));
  // A space whose type is one party's (Clients by default) is named as that party is: who the document is for.
  const client = space?.forOneParty ? space.name : (room.preparedFor ?? "");
  const organisation = d.fields.some((f) => f.from === "organisation.name") ? await organisationName(db, room.organisationId) : "";
  const value = (f: DocumentSettings["fields"][number]): string => {
    switch (f.from) {
      case "client.name":
        return client;
      case "room.name":
        return room.name;
      case "room.preparedFor":
        return room.preparedFor ?? "";
      case "room.contact":
        return room.contactEmail ?? "";
      case "signatory.name":
        return who.name;
      case "signatory.email":
        return who.email;
      case "signatory.company":
        return who.company ?? room.preparedFor ?? "";
      case "signatory.role":
        return who.role ?? "";
      case "organisation.name":
        return organisation;
      case "date.today":
        return longDate(now);
      case "text":
        return f.text ?? "";
    }
  };
  const prefill: CorsacRequest["prefill"] = {};
  for (const f of d.fields) {
    const v = value(f).trim();
    if (v) prefill[f.fieldId] = { value: v.slice(0, 500), readOnly: true };
  }
  const about = [client || room.name, opensFor === "each_person" ? who.name : null].filter(Boolean).join(" - ");
  return {
    title: `${d.templateTitle} - ${about}`.slice(0, 300),
    bindings: [{ roleName: d.signatoryRole, name: who.name, email: who.email }, ...d.others.map((o) => ({ roleName: o.roleName, name: o.name, email: o.email }))],
    prefill,
    signersMayDelegate: d.delegate,
  };
}

/** Asks for a document for a step and invitee (everyone's under null), in the caller's transaction: a row, and the lane makes it. Answers the live one if there is one already. */
export async function askForDocument(
  tx: DbOrTx,
  input: { room: RoomRow; step: Pick<StepRow, "id" | "opensFor">; settings: DocumentSettings; inviteeId: string | null; signatory: Signatory; nominatedBy?: string | null; createdBy?: string | null; now?: Date },
): Promise<DocumentRow> {
  const now = input.now ?? new Date();
  const request = await documentRequest(tx, input.room, input.settings, input.signatory, input.step.opensFor, now);
  const id = newId("csd");
  const [row] = await tx
    .insert(corsacDocuments)
    .values({
      id,
      organisationId: input.room.organisationId,
      roomId: input.room.id,
      stepId: input.step.id,
      inviteeId: input.inviteeId,
      signatoryInviteeId: input.signatory.inviteeId,
      signatoryName: input.signatory.name.slice(0, 200),
      signatoryEmail: input.signatory.email,
      nominatedBy: input.nominatedBy ?? null,
      templateId: input.settings.templateId,
      request,
      testMode: input.settings.testMode,
      createdBy: input.createdBy ?? null,
      createdAt: now,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) return (await liveDocument(tx, input.step.id, input.inviteeId))!;
  await enqueueDelivery(tx, "library.deliver.corsac.document", { organisationId: row.organisationId, documentId: row.id }, { idempotencyKey: `corsac-document:${row.id}` });
  return row;
}

/** A document no longer the step's: superseded here, and voided in Corsac by the lane once it was made there. */
export async function supersede(tx: DbOrTx, doc: DocumentRow, now = new Date()): Promise<void> {
  const [gone] = await tx
    .update(corsacDocuments)
    .set({ status: "superseded", supersededAt: now })
    .where(and(eq(corsacDocuments.id, doc.id), ne(corsacDocuments.status, "superseded")))
    .returning({ corsacDocumentId: corsacDocuments.corsacDocumentId });
  if (gone?.corsacDocumentId)
    await enqueueDelivery(tx, "library.deliver.corsac.void", { organisationId: doc.organisationId, documentId: doc.id }, { idempotencyKey: `corsac-void:${doc.id}` });
}

/**
 * After a step is added or changed (its kind's `saved`, in the owner's transaction): when what the
 * document is has changed, every document not yet signed is superseded, and for everyone a new one is
 * asked for, for the signatory the step names now. A change to the wording alone changes nothing.
 */
export async function documentsSaved(tx: DbOrTx, input: { viewer: Viewer; room: RoomRow; step: StepRow; before: Pick<StepRow, "config" | "opensFor"> | null }): Promise<void> {
  const after = definingOf(input.step.config, input.step.opensFor);
  const before = input.before ? definingOf(input.before.config, input.before.opensFor) : null;
  if (!after || after === before) return;
  const now = new Date();
  for (const { doc } of await liveDocuments(tx, [input.step.id])) if (!(await stateDone(tx, doc.stepId, doc.inviteeId))) await supersede(tx, doc, now);
  await askForEveryone(tx, input.room, input.step, input.viewer.id, now);
}

/** For a step that opens for everyone: the document for its signatory, unless there is a live one or it is done. */
async function askForEveryone(tx: DbOrTx, room: RoomRow, step: StepRow, by: string, now: Date): Promise<boolean> {
  const config = corsacSignSchema.safeParse(step.config);
  const d = config.success ? config.data.document : undefined;
  if (step.opensFor !== "everyone" || !d?.signatoryId) return false;
  if ((await liveDocument(tx, step.id, null)) || (await stateDone(tx, step.id, null))) return false;
  const signatory = await inviteeSignatory(tx, room, d.signatoryId);
  if (!signatory) throw new RoomRefusal("The signatory is no longer invited to this room. Choose someone else.");
  await askForDocument(tx, { room, step, settings: d, inviteeId: null, signatory, createdBy: by, now });
  return true;
}

/** After a step is taken out of the gate: nobody signs its documents any more. */
export async function documentsRemoved(tx: DbOrTx, input: { step: StepRow }): Promise<void> {
  const now = new Date();
  for (const { doc } of await liveDocuments(tx, [input.step.id])) if (!(await stateDone(tx, doc.stepId, doc.inviteeId))) await supersede(tx, doc, now);
}

/**
 * The owner's "send a new document": every document of the step that will not be signed (voided,
 * declined, expired, gone from Corsac, or never made) is superseded and asked for again, for the same
 * signatory; for everyone, one is asked for if there is none. Answers how many were asked for.
 */
export async function sendNewDocuments(db: Db, viewer: Viewer, stepId: string): Promise<number> {
  const [step] = await db.select().from(gateSteps).where(and(eq(gateSteps.id, stepId), eq(gateSteps.organisationId, viewer.organisationId), isNull(gateSteps.removedAt)));
  if (!step || step.kind !== "corsac-sign") throw new RoomRefusal("That step is not in the gate any more.");
  const { room } = await requireRoomManager(db, viewer, step.roomId);
  const config = corsacSignSchema.safeParse(step.config);
  const d = config.success ? config.data.document : undefined;
  if (!d) throw new RoomRefusal("Choose the step's template first: edit it.");
  if (!connection()) throw new RoomRefusal("Corsac is not connected.");
  const now = new Date();
  return db.transaction(async (tx) => {
    let asked = 0;
    for (const { doc, done, why } of await liveDocuments(tx, [step.id])) {
      if (done || !(doc.status === "failed" || (doc.status === "sent" && why && CLOSED.has(why)))) continue;
      await supersede(tx, doc, now);
      const signatory: Signatory = (doc.signatoryInviteeId && (await inviteeSignatory(tx, room, doc.signatoryInviteeId))) || { inviteeId: null, name: doc.signatoryName, email: doc.signatoryEmail, company: null, role: null };
      await askForDocument(tx, { room, step, settings: d, inviteeId: doc.inviteeId, signatory, nominatedBy: doc.nominatedBy, createdBy: viewer.id, now });
      asked++;
    }
    if (await askForEveryone(tx, room, step, viewer.id, now)) asked++;
    if (!asked) throw new RoomRefusal("Every document of this step is signed or still out for signature: there is nothing to send again.");
    await recordRoom(tx, viewer, "room.gate_documents_sent_again", room.id, { stepId: step.id, documents: asked });
    return asked;
  });
}

async function fail(db: DbOrTx, doc: DocumentRow, error: string): Promise<void> {
  await db.update(corsacDocuments).set({ status: "failed", lastError: error.slice(0, 500) }).where(and(eq(corsacDocuments.id, doc.id), eq(corsacDocuments.status, "preparing")));
  await applyFact(db, { step: { id: doc.stepId, organisationId: doc.organisationId, roomId: doc.roomId }, inviteeId: doc.inviteeId }, { done: false, why: "failed", ref: doc.corsacDocumentId, at: new Date() });
}

const words = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * The lane's `library.deliver.corsac.document`: makes the document from its template and sends it, with
 * the service identity's key, each under an Idempotency-Key of its own, then records it sent and the
 * step's state pending. Corsac refusing it (the template unshared, a role gone) fails it with Corsac's
 * words, for the owner to read and send again; Corsac not answering is tried again later.
 */
export async function deliverDocument(db: Db, payload: { organisationId: string; documentId: string }, opts: { lastAttempt: boolean }): Promise<void> {
  const [doc] = await db.select().from(corsacDocuments).where(and(eq(corsacDocuments.id, payload.documentId), eq(corsacDocuments.organisationId, payload.organisationId)));
  if (!doc || doc.status !== "preparing") return;
  const conn = connection();
  if (!conn) return fail(db, doc, "Corsac is not connected to Vulpes. In Foxden Admin, open Server, Products and choose Connect the products, then send it again.");
  const [step] = await db.select().from(gateSteps).where(eq(gateSteps.id, doc.stepId));
  const config = step ? corsacSignSchema.safeParse(step.config) : null;
  const signatoryRole = config?.success ? config.data.document?.signatoryRole : undefined;
  if (!step || step.removedAt || !signatoryRole) {
    await db.update(corsacDocuments).set({ status: "superseded", supersededAt: new Date() }).where(and(eq(corsacDocuments.id, doc.id), eq(corsacDocuments.status, "preparing")));
    return;
  }
  const ask = { timeoutMs: LANE_TIMEOUT_MS };
  try {
    let corsacId = doc.corsacDocumentId;
    let recipientId = doc.corsacRecipientId;
    if (!corsacId) {
      const made = await instantiate(conn, doc.templateId, { title: doc.request.title, bindings: doc.request.bindings, prefill: doc.request.prefill }, { ...ask, idempotencyKey: `library-${doc.id}-make` });
      corsacId = made.id;
      // A made document's recipients carry no role name (Corsac keeps those on the template), so the signatory is the
      // signer at the address bound to its role. ponytail: one person bound to two signer roles gets the first.
      const bound = doc.request.bindings.find((b) => b.roleName === signatoryRole)?.email.trim().toLowerCase();
      recipientId = made.recipients?.find((r) => r.role === "signer" && r.email.trim().toLowerCase() === bound)?.id ?? null;
      // Kept at once: whatever happens next, the document can be found, sent and voided.
      await db.update(corsacDocuments).set({ corsacDocumentId: corsacId, corsacRecipientId: recipientId }).where(eq(corsacDocuments.id, doc.id));
    }
    if (!recipientId) return fail(db, { ...doc, corsacDocumentId: corsacId }, `Corsac made the document without a "${signatoryRole}" to sign it.`);
    let out;
    try {
      out = await send(conn, corsacId, { signersMayDelegate: doc.request.signersMayDelegate }, { ...ask, idempotencyKey: `library-${doc.id}-send` });
    } catch (err) {
      // Sent already (an earlier try whose answer was lost): what Corsac holds says so.
      if (!(err instanceof CorsacError && err.status === 409)) throw err;
      out = await getDocument(conn, corsacId, ask);
      if (out.status !== "pending") throw err;
    }
    // Corsac's own time, so its later events (completed, voided) are measured on the same clock.
    const sentAt = out.sentAt ? new Date(out.sentAt) : new Date();
    const [sent] = await db
      .update(corsacDocuments)
      .set({ status: "sent", sentAt })
      .where(and(eq(corsacDocuments.id, doc.id), eq(corsacDocuments.status, "preparing")))
      .returning({ id: corsacDocuments.id });
    if (!sent) {
      // Superseded while it was being made: it must not be signed.
      await voidDocument(conn, corsacId, "Replaced by a newer document from the room", ask).catch(() => {});
      return;
    }
    await applyFact(db, { step: { id: doc.stepId, organisationId: doc.organisationId, roomId: doc.roomId }, inviteeId: doc.inviteeId }, { done: false, why: "pending", ref: corsacId, at: sentAt });
  } catch (err) {
    const final = err instanceof CorsacError && [400, 404, 422].includes(err.status);
    if (final || opts.lastAttempt) return fail(db, doc, `Corsac: ${words(err)}`);
    throw err;
  }
}

/** The lane's `library.deliver.corsac.void`: a superseded document voided in Corsac. One already signed, voided or gone needs nothing. */
export async function voidSuperseded(db: Db, payload: { organisationId: string; documentId: string }): Promise<void> {
  const [doc] = await db.select().from(corsacDocuments).where(and(eq(corsacDocuments.id, payload.documentId), eq(corsacDocuments.organisationId, payload.organisationId)));
  const conn = connection();
  if (!doc || doc.status !== "superseded" || !doc.corsacDocumentId || !conn) return;
  try {
    await voidDocument(conn, doc.corsacDocumentId, "Replaced by a newer document from the room", { timeoutMs: LANE_TIMEOUT_MS });
  } catch (err) {
    if (err instanceof CorsacError && (err.status === 404 || err.status === 409)) return;
    throw err;
  }
}
