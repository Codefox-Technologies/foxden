import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { normalizeEmail } from "@/lib/audience/email";
import type { DbOrTx } from "@/lib/db/client";
import { contacts, enrolments, enrolmentSteps, type EnrolmentStepKind, type EnrolmentStopReason, type OutreachVia } from "@/lib/db/schema";
import { capeAfterStop } from "./cape";
import { eventsAfterStop } from "../events";
import { timelineAfterStop } from "../fennec";

/**
 * The one way an enrolment stops, in the transaction that recorded the cause. A second call changes nothing. Stopping
 * is never held, and no setting turns it off. A step already claimed or in doubt is in a provider's hands: the engine
 * settles it, and never sends it again for an enrolment that stopped.
 */

export type StopTarget = { contactId: string } | { address: string } | { enrolmentId: string };

export interface StopBy {
  userId: string | null;
  via: OutreachVia;
}

export interface StoppedEnrolment {
  id: string;
  sequenceId: string;
  contactId: string | null;
  mailboxId: string | null;
  address: string | null;
}

export interface WithdrawnStep {
  id: string;
  enrolmentId: string;
  kind: EnrolmentStepKind;
}

export interface StopResult {
  reason: EnrolmentStopReason;
  at: Date;
  by: StopBy;
  stopped: StoppedEnrolment[];
  withdrawn: WithdrawnStep[];
}

const LIVE = ["waiting", "active", "paused"] as const;
const NOT_HANDED_OVER = ["due", "open"] as const;

function named(target: StopTarget) {
  if ("enrolmentId" in target) return eq(enrolments.id, target.enrolmentId);
  if ("contactId" in target) return eq(enrolments.contactId, target.contactId);
  const address = normalizeEmail(target.address);
  return or(eq(enrolments.address, address), inArray(enrolments.contactId, sql`(SELECT ${contacts.id} FROM ${contacts} WHERE ${contacts.normalizedEmail} = ${address})`));
}

export async function stopFor(tx: DbOrTx, target: StopTarget, reason: EnrolmentStopReason, by: StopBy, opts: { at?: Date } = {}): Promise<StopResult> {
  const at = opts.at ?? new Date();
  const result: StopResult = { reason, at, by, stopped: [], withdrawn: [] };
  // Locked in id order, so two stops of overlapping people never wait on each other in a circle.
  const live = await tx
    .select({ id: enrolments.id })
    .from(enrolments)
    .where(and(named(target), inArray(enrolments.state, [...LIVE])))
    .orderBy(asc(enrolments.id))
    .for("update");
  if (live.length === 0) return result;
  const ids = live.map((e) => e.id);
  result.stopped = await tx
    .update(enrolments)
    .set({ state: "stopped", stopReason: reason, stoppedAt: at, stoppedBy: by.userId, stoppedVia: by.via, heldBy: null, nextAt: null, pausedUntil: null })
    .where(and(inArray(enrolments.id, ids), inArray(enrolments.state, [...LIVE])))
    .returning({ id: enrolments.id, sequenceId: enrolments.sequenceId, contactId: enrolments.contactId, mailboxId: enrolments.mailboxId, address: enrolments.address });
  result.withdrawn = await tx
    .update(enrolmentSteps)
    .set({ state: "withdrawn", skipReason: reason })
    .where(and(inArray(enrolmentSteps.enrolmentId, ids), inArray(enrolmentSteps.state, [...NOT_HANDED_OVER])))
    .returning({ id: enrolmentSteps.id, enrolmentId: enrolmentSteps.enrolmentId, kind: enrolmentSteps.kind });
  await capeAfterStop(tx, result);
  await timelineAfterStop(tx, result);
  await eventsAfterStop(tx, result);
  return result;
}
