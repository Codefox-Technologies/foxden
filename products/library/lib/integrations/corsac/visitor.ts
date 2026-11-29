/**
 * A "sign a document in Corsac" step as a visitor takes it (design §11.4), behind the
 * link's own server actions (app/(outside)/r/[token]/gate/corsac-actions.ts).
 *
 * - **Only the signatory's verified visit is given the link to sign.** The signatory is the invitee the
 *   step names (or each person, for their own); their visit must hold the address a code proved, the one
 *   the document was sent to, before Library asks Corsac for the link (`GET /recipients/{id}/signing-url`).
 *   The link is handed over as a redirect, never drawn on a page or kept. Corsac's own email to the
 *   signatory carries it too.
 * - **Everyone else waits on the signatory by name**, and, where the owner allows it, may name someone
 *   else to sign instead (a nomination): the document is superseded, voided in Corsac, and made again for
 *   the person they named.
 * - **Each person asks for their own document** by pressing a button, so a page fetch, and a link scanner,
 *   makes nothing in Corsac.
 */
import { and, count, eq, isNull, ne } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { corsacDocuments, gateStates, invitees, roomEvents } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { notify } from "@/lib/notifications/notify";
import { checkCodeIn, normaliseAddress, requestCodeIn, type CodeAsked, type CodeChecked } from "@/lib/outsiders/verify";
import { gateView, type StepView } from "@/lib/rooms/gate/engine";
import type { Taken, Taker } from "@/lib/rooms/gate/visit";
import { isBlocked } from "@/lib/rooms/domains";
import { maskAddress } from "@/lib/shares/visit";
import { connection, CorsacError, signingUrl } from "./client";
import type { CorsacSignConfig } from "./config";
import { askForDocument, liveDocument, supersede, type DocumentRow } from "./documents";
import { MAX_NOMINATIONS } from "./words";

const STALE = "This step has changed since the page was opened. Reload it and try again.";

/** What the visitor's step shows: their document, where it stands, and what they may do. */
export interface SigningView {
  mode: "everyone" | "each_person";
  doc: DocumentRow | null;
  /** Corsac's word for the document as the step's state holds it now (pending, voided...), or Library's own (preparing, failed). */
  why: string | null;
  /** This visitor is the one who signs. */
  signs: boolean;
  signatoryName: string | null;
  /** Their visit holds the address the document was sent to, proved by a code. */
  verified: boolean;
  /** The signatory's address, masked, for the code. */
  masked: string;
  /** They may name someone else to sign (the owner's option, everyone's document, not the signatory). */
  mayNominate: boolean;
}

const settingsOf = (step: Pick<StepView, "config">) => (step.config as CorsacSignConfig | null)?.document ?? null;
const targetOf = (step: Pick<StepView, "step">, inviteeId: string) => (step.step.opensFor === "everyone" ? null : inviteeId);

async function nominations(db: DbOrTx, stepId: string, inviteeId: string): Promise<number> {
  const [n] = await db.select({ n: count() }).from(corsacDocuments).where(and(eq(corsacDocuments.stepId, stepId), eq(corsacDocuments.nominatedBy, inviteeId)));
  return n?.n ?? 0;
}

export async function signingView(db: DbOrTx, who: Taker, step: StepView): Promise<SigningView> {
  const inviteeId = targetOf(step, who.invitee.id);
  const doc = await liveDocument(db, step.step.id, inviteeId);
  const [state] = await db
    .select({ why: gateStates.why })
    .from(gateStates)
    .where(and(eq(gateStates.stepId, step.step.id), inviteeId ? eq(gateStates.inviteeId, inviteeId) : isNull(gateStates.inviteeId)));
  const settings = settingsOf(step);
  const signs = step.step.opensFor === "each_person" || (doc ? doc.signatoryInviteeId : settings?.signatoryId) === who.invitee.id;
  const address = doc?.signatoryEmail ?? who.invitee.email.toLowerCase();
  const why = doc?.status === "sent" ? (state?.why ?? "pending") : (doc?.status ?? null);
  return {
    mode: step.step.opensFor,
    doc,
    why,
    signs,
    signatoryName: doc?.signatoryName ?? (step.state.state === "waiting" ? step.state.on : null),
    verified: signs && !!who.visit?.email && who.visit.email === address && address === who.invitee.email.toLowerCase(),
    masked: maskAddress(address),
    mayNominate: !signs && step.step.opensFor === "everyone" && !!settings?.nominate && (await nominations(db, step.step.id, who.invitee.id)) < MAX_NOMINATIONS,
  };
}

/** The step this person is on, by id, while it is a Corsac step not yet done for them. */
async function onStep(db: DbOrTx, who: Taker, stepId: string): Promise<StepView | null> {
  // A preview takes no step (0044).
  if (who.preview) return null;
  const view = await gateView(db, who.room, who.invitee.id);
  const step = view.current;
  if (!step || step.step.id !== stepId || step.step.kind !== "corsac-sign" || step.state.state === "done" || step.state.state === "locked") return null;
  return step;
}

/** Each person, themselves: their own document asked for, made and sent to them by the lane. */
export async function askForMyDocument(db: Db, who: Taker, stepId: string, now = new Date()): Promise<Taken> {
  const step = await onStep(db, who, stepId);
  const settings = step && settingsOf(step);
  if (!step || !settings || step.step.opensFor !== "each_person") return { ok: false, message: STALE };
  if (await liveDocument(db, stepId, who.invitee.id)) return { ok: true };
  const i = who.invitee;
  await db.transaction(async (tx) => {
    await askForDocument(tx, { room: who.room, step: step.step, settings, inviteeId: i.id, signatory: { inviteeId: i.id, name: i.name, email: i.email.toLowerCase(), company: i.company, role: i.role }, now });
    await tx.insert(roomEvents).values({ id: newId("rev"), organisationId: who.room.organisationId, roomId: who.room.id, inviteeId: i.id, kind: "gate.document-asked", data: { stepId }, at: now });
  });
  return { ok: true };
}

const scope = (who: Taker) => ({ kind: "room" as const, roomId: who.room.id, inviteeId: who.invitee.id, organisationId: who.room.organisationId });

/** The signatory's code, to their own address, before the link to sign is theirs. */
export async function requestSigningCode(db: Db, who: Taker, stepId: string): Promise<CodeAsked> {
  const step = await onStep(db, who, stepId);
  if (!step || !(await signingView(db, who, step)).signs) return { ok: false, reason: "invalid", message: STALE };
  return db.transaction((tx) => requestCodeIn(tx, scope(who), who.invitee.email));
}

/** The code they were sent; a right one is what the action records on their visit. */
export async function checkSigningCode(db: Db, who: Taker, stepId: string, code: string): Promise<CodeChecked> {
  const step = await onStep(db, who, stepId);
  if (!step || !(await signingView(db, who, step)).signs) return { ok: false, reason: "spent", message: STALE };
  return checkCodeIn(db, scope(who), who.invitee.email, code);
}

export type Link = { ok: true; url: string } | { ok: false; message: string };

/** The link to sign, from Corsac, for the signatory's verified visit only. Nobody else's visit asks Corsac for it. */
export async function signingLink(db: DbOrTx, who: Taker, stepId: string): Promise<Link> {
  const step = await onStep(db, who, stepId);
  if (!step) return { ok: false, message: STALE };
  const view = await signingView(db, who, step);
  if (!view.signs) return { ok: false, message: "Only the person signing this document can open it." };
  if (!view.verified) return { ok: false, message: "Check it is you first: we send a code to your email." };
  const conn = connection();
  if (!conn || !view.doc || view.doc.status !== "sent" || !view.doc.corsacRecipientId) return { ok: false, message: "The document is not ready to sign yet. Try again in a moment." };
  try {
    return { ok: true, url: await signingUrl(conn, view.doc.corsacRecipientId) };
  } catch (err) {
    if (err instanceof CorsacError && (err.status === 409 || err.status === 404)) return { ok: false, message: "This document is not waiting for your signature any more. Reload the page to see where it stands." };
    return { ok: false, message: "Corsac did not answer just now. Try again in a moment, or use the link in the email Corsac sent you." };
  }
}

/** Someone else to sign for everyone, named by an invitee who is not the signatory, where the owner allows it. */
export async function nominateSignatory(db: Db, who: Taker, stepId: string, input: { name: string; email: string }, now = new Date()): Promise<Taken> {
  const step = await onStep(db, who, stepId);
  const settings = step && settingsOf(step);
  if (!step || !settings) return { ok: false, message: STALE };
  const view = await signingView(db, who, step);
  if (!view.mayNominate) return { ok: false, message: "This room does not take another signatory from you." };
  const name = input.name.replace(/\s+/g, " ").trim();
  const email = normaliseAddress(input.email);
  if (!name || name.length > 200) return { ok: false, message: "Type the name of the person who signs." };
  if (!email) return { ok: false, message: "Type their email address." };
  if (isBlocked(who.room, email)) return { ok: false, message: "This room does not take that address. Ask the person who sent you the link." };
  if (view.doc && view.doc.signatoryEmail === email) return { ok: false, message: `${view.doc.signatoryName} is already the one who signs.` };
  const [invited] = await db
    .select()
    .from(invitees)
    .where(and(eq(invitees.organisationId, who.room.organisationId), eq(invitees.roomId, who.room.id), eq(invitees.email, email), isNull(invitees.revokedAt), ne(invitees.id, who.invitee.id)));
  await db.transaction(async (tx) => {
    const live = await liveDocument(tx, stepId, null);
    if (live) await supersede(tx, live, now);
    await askForDocument(tx, {
      room: who.room,
      step: step.step,
      settings,
      inviteeId: null,
      signatory: invited ? { inviteeId: invited.id, name: invited.name, email, company: invited.company, role: invited.role } : { inviteeId: null, name, email, company: who.invitee.company, role: null },
      nominatedBy: who.invitee.id,
      now,
    });
    await tx.insert(roomEvents).values({ id: newId("rev"), organisationId: who.room.organisationId, roomId: who.room.id, inviteeId: who.invitee.id, kind: "gate.nominated", data: { stepId, name, email }, at: now });
    await notify(tx, [
      {
        organisationId: who.room.organisationId,
        userId: who.room.ownerId,
        kind: "gate.nominated",
        title: `${who.invitee.name} named ${name} to sign for ${who.room.name}`,
        body: `${settings.templateTitle} is sent to ${name} (${email}) in Corsac instead.`,
        href: `/rooms/${who.room.id}/gate`,
        actorName: who.invitee.name,
        roomId: who.room.id,
        at: now,
      },
    ]);
  });
  return { ok: true };
}
