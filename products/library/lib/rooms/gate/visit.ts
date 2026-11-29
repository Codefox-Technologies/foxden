/**
 * A visitor taking a room's gate (design §11.4, §11.9), behind the link's own server actions
 * (app/(outside)/r/[token]/gate/actions.ts). Each step is taken in the gate's order: only the person's
 * current step, and only while it is theirs to take, so a stale form or a skipped step is refused. What
 * they do is recorded as the step's kind keeps it; the state that follows is derived from that record.
 */
import { and, desc, eq } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { gateAcceptances, gateAnswers, gateApprovals, gateVerifications, roomEvents, type GivenAnswer } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { notify } from "@/lib/notifications/notify";
import type { Visit } from "@/lib/outsiders/session";
import { checkCodeIn, normaliseAddress, requestCodeIn, type CodeAsked, type CodeChecked } from "@/lib/outsiders/verify";
import type { InviteeRow } from "@/lib/rooms/invitees";
import type { RoomRow } from "@/lib/rooms/rooms";
import { gateView, type GateView, type StepView } from "./engine";
import { termsFor, type AcceptTermsConfig } from "./steps/accept-terms";
import { ANSWER_MAX, answered, type AnswerQuestionsConfig } from "./steps/answer-questions";
import { approverOf, type OwnerApprovalConfig } from "./steps/owner-approval";
import { asksForAddress, mayVerify, type VerifyEmailConfig } from "./steps/verify-email";

/** Who is taking the gate: the room, the invitee behind the link, and their visit (with any address a code proved). */
export interface Taker {
  room: RoomRow;
  invitee: InviteeRow;
  visit: Visit | null;
  /** A manager's preview of this invitee (0044; an open visit's own `preview`): it takes no step, so nothing is recorded and nobody is asked. */
  preview?: { expiresAt: Date } | boolean | null;
}

/** What a preview says when a step is tried on it. */
export const PREVIEW_TAKES_NOTHING = "This is a preview: nothing here is accepted, sent or recorded.";

export type Taken = { ok: true } | { ok: false; message: string };

export const STALE = "This step has changed since the page was opened. Reload it and try again.";

/** The step this person may take now: the gate's current step, by id, while it is theirs to take. */
export async function takeable(db: DbOrTx, who: Taker, stepId: string, kind: string): Promise<{ view: GateView; step: StepView } | null> {
  if (who.preview) return null;
  const view = await gateView(db, who.room, who.invitee.id);
  const step = view.current;
  if (!step || step.step.id !== stepId || step.step.kind !== kind || step.state.state !== "todo") return null;
  return { view, step };
}

/**
 * The address this person last proved with a code in this room: their visit's, a gate's, or the one they invited
 * themselves at through an allowed domain's link, which was checked with a code. An address given at an open link
 * (0090, `invitees.unverified`) proves nothing: it is only what someone typed.
 */
export async function provedAddress(db: DbOrTx, who: Taker): Promise<string | null> {
  if (who.visit?.email) return who.visit.email;
  const [v] = await db.select({ email: gateVerifications.email }).from(gateVerifications).where(and(eq(gateVerifications.roomId, who.room.id), eq(gateVerifications.inviteeId, who.invitee.id))).orderBy(desc(gateVerifications.verifiedAt)).limit(1);
  if (v) return v.email;
  return who.invitee.selfInvited && !who.invitee.unverified ? who.invitee.email : null;
}

/** Accept terms: the name they typed, and that they ticked what they agree to. */
export async function acceptTermsAs(db: Db, who: Taker, stepId: string, input: { name: string; agreed: boolean }, now = new Date()): Promise<Taken> {
  const at = await takeable(db, who, stepId, "accept-terms");
  if (!at) return { ok: false, message: STALE };
  const config = at.step.config as AcceptTermsConfig;
  const name = input.name.replace(/\s+/g, " ").trim();
  if (!name) return { ok: false, message: "Type your full name." };
  if (name.length > 120) return { ok: false, message: "A name is at most 120 characters." };
  if (!input.agreed) return { ok: false, message: `Tick "${config.statement}" to accept.` };
  const terms = await termsFor(db, who.room, config);
  if (!terms.ok) return { ok: false, message: "These terms cannot be shown right now. Ask the person who sent you the link." };
  const proved = await provedAddress(db, who);
  await db.transaction(async (tx) => {
    await tx.insert(gateAcceptances).values({
      id: newId("gac"),
      organisationId: who.room.organisationId,
      roomId: who.room.id,
      stepId,
      inviteeId: who.invitee.id,
      pageId: config.pageId,
      versionId: config.versionId,
      version: terms.number,
      textSha256: terms.sha256,
      statement: config.statement,
      name,
      email: proved ?? who.invitee.email,
      emailVerified: proved !== null,
      acceptedAt: now,
    });
    await tx.insert(roomEvents).values({ id: newId("rev"), organisationId: who.room.organisationId, roomId: who.room.id, inviteeId: who.invitee.id, kind: "gate.accepted", data: { stepId, version: terms.number }, at: now });
  });
  return { ok: true };
}

const codeScope = (who: Taker) => ({ kind: "room" as const, roomId: who.room.id, inviteeId: who.invitee.id, organisationId: who.room.organisationId });

/** Verify an email: a code to the address (theirs, or one the step's lists cover). */
export async function requestGateCode(db: Db, who: Taker, stepId: string, typed: string | null): Promise<CodeAsked> {
  const at = await takeable(db, who, stepId, "verify-email");
  if (!at) return { ok: false, reason: "invalid", message: STALE };
  const config = at.step.config as VerifyEmailConfig;
  const address = asksForAddress(config) ? normaliseAddress(typed ?? "") : who.invitee.email;
  if (!address) return { ok: false, reason: "invalid", message: "Enter your email address." };
  if (!mayVerify(who.room, config, who.invitee, address)) return { ok: false, reason: "invalid", message: "This room does not take that address here. Use the address you were asked for, or ask the person who sent you the link." };
  return db.transaction((tx) => requestCodeIn(tx, codeScope(who), address));
}

/** Verify an email: the code they were sent. A right one records the address the step proved. */
export async function checkGateCode(db: Db, who: Taker, stepId: string, typed: string | null, code: string, now = new Date()): Promise<CodeChecked> {
  const at = await takeable(db, who, stepId, "verify-email");
  if (!at) return { ok: false, reason: "spent", message: STALE };
  const config = at.step.config as VerifyEmailConfig;
  const address = asksForAddress(config) ? (typed ?? "") : who.invitee.email;
  const checked = await checkCodeIn(db, codeScope(who), address, code, now);
  if (!checked.ok) return checked;
  if (!mayVerify(who.room, config, who.invitee, checked.email)) return { ok: false, reason: "spent", message: STALE };
  await db.transaction(async (tx) => {
    await tx.insert(gateVerifications).values({ id: newId("gvf"), organisationId: who.room.organisationId, roomId: who.room.id, stepId, inviteeId: who.invitee.id, email: checked.email, verifiedAt: now });
    await tx.insert(roomEvents).values({ id: newId("rev"), organisationId: who.room.organisationId, roomId: who.room.id, inviteeId: who.invitee.id, kind: "gate.verified", data: { stepId }, at: now });
  });
  return checked;
}

/**
 * The deal's own document (steps/deal-document.ts): Fennec hands its signing link only to an address a code proved
 * in this room, so the signatory proves theirs right on the step, as a Corsac signing step asks, and the visit then
 * holds it (the action's `passStepIn`). Only the person whose step it is to take, at the address they were invited at.
 */
export async function requestDealDocumentCode(db: Db, who: Taker, stepId: string): Promise<CodeAsked> {
  if (!(await takeable(db, who, stepId, "deal-document"))) return { ok: false, reason: "invalid", message: STALE };
  return db.transaction((tx) => requestCodeIn(tx, codeScope(who), who.invitee.email));
}

/** The deal's own document: the code they were sent; a right one is what the action records on their visit. */
export async function checkDealDocumentCode(db: Db, who: Taker, stepId: string, code: string, now = new Date()): Promise<CodeChecked> {
  if (!(await takeable(db, who, stepId, "deal-document"))) return { ok: false, reason: "spent", message: STALE };
  return checkCodeIn(db, codeScope(who), who.invitee.email, code, now);
}

/** Answer questions: every question as it is asked now, with what they gave (`values` by question id). */
export async function answerAs(db: Db, who: Taker, stepId: string, values: Map<string, string>, now = new Date()): Promise<Taken> {
  const at = await takeable(db, who, stepId, "answer-questions");
  if (!at) return { ok: false, message: STALE };
  const config = at.step.config as AnswerQuestionsConfig;
  const answers: GivenAnswer[] = [];
  for (const q of config.questions) {
    const raw = (values.get(q.id) ?? "").trim();
    const value = q.type === "long" ? raw : raw.replace(/\s+/g, " ");
    if (value.length > ANSWER_MAX[q.type]) return { ok: false, message: `"${q.label}" takes at most ${ANSWER_MAX[q.type]} characters.` };
    if (value && q.type === "choice" && !q.options.includes(value)) return { ok: false, message: `Choose one of the answers to "${q.label}".` };
    if (q.required && !answered(q, value)) return { ok: false, message: `Answer "${q.label}".` };
    answers.push({ id: q.id, label: q.label, value });
  }
  await db.transaction(async (tx) => {
    await tx.insert(gateAnswers).values({ id: newId("gan"), organisationId: who.room.organisationId, roomId: who.room.id, stepId, inviteeId: who.invitee.id, answers, answeredAt: now });
    await tx.insert(roomEvents).values({ id: newId("rev"), organisationId: who.room.organisationId, roomId: who.room.id, inviteeId: who.invitee.id, kind: "gate.answered", data: { stepId }, at: now });
  });
  return { ok: true };
}

/** Owner approval: asks whoever the step names, who is told through `notify` in the same transaction. */
export async function askToBeLetIn(db: Db, who: Taker, stepId: string, note: string, now = new Date()): Promise<Taken> {
  const at = await takeable(db, who, stepId, "owner-approval");
  if (!at) return { ok: false, message: STALE };
  const text = note.trim();
  if (text.length > 600) return { ok: false, message: "A note is at most 600 characters." };
  const approver = await approverOf(db, who.room, at.step.config as OwnerApprovalConfig);
  await db.transaction(async (tx) => {
    await tx.insert(gateApprovals).values({ id: newId("gap"), organisationId: who.room.organisationId, roomId: who.room.id, stepId, inviteeId: who.invitee.id, approverId: approver.id, note: text || null, askedAt: now });
    await tx.insert(roomEvents).values({ id: newId("rev"), organisationId: who.room.organisationId, roomId: who.room.id, inviteeId: who.invitee.id, kind: "gate.asked", data: { stepId, approverId: approver.id }, at: now });
    await notify(tx, [{ organisationId: who.room.organisationId, userId: approver.id, kind: "gate.approval", title: `${who.invitee.name} asks to be let into ${who.room.name}`, href: `/rooms/${who.room.id}/gate` }]);
  });
  return { ok: true };
}
