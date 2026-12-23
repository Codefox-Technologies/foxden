import { and, inArray, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { enrolments, enrolmentSteps } from "@/lib/db/schema";
import type { FennecMirrorChange, FennecMirrorHooks } from "@/lib/fennec/hooks";
import { capeAfterStop } from "./engine/cape";
import { stopFor } from "./engine/stop";

/**
 * In the page's transaction. Unsubscribed in Fennec: every enrolment stops as their own no. Archived or gone: every
 * enrolment stops. Marked not to call: only their call steps go, and email goes on. A second read of the same picture
 * changes nothing.
 */

export function outreachOutcome(change: FennecMirrorChange): "opted_out" | "fennec_gone" | "do_not_call" | null {
  if (change.gone || change.archived) return "fennec_gone";
  const unsubscribed = Boolean(change.after?.unsubscribedAt) && !change.before?.unsubscribedAt;
  if (unsubscribed) return "opted_out";
  if (change.after?.doNotCall === true && change.before?.doNotCall !== true) return "do_not_call";
  return null;
}

export async function withdrawCallSteps(tx: Tx, contactId: string, at: Date): Promise<number> {
  const withdrawn = await tx
    .update(enrolmentSteps)
    .set({ state: "withdrawn", skipReason: "do_not_call" })
    .where(
      and(
        sql`${enrolmentSteps.kind} = 'call'`,
        inArray(enrolmentSteps.state, ["due", "open"]),
        inArray(
          enrolmentSteps.enrolmentId,
          tx.select({ id: enrolments.id }).from(enrolments).where(and(sql`${enrolments.contactId} = ${contactId}`, inArray(enrolments.state, ["waiting", "active", "paused"]))),
        ),
      ),
    )
    .returning({ id: enrolmentSteps.id, enrolmentId: enrolmentSteps.enrolmentId, kind: enrolmentSteps.kind });
  if (withdrawn.length > 0) await capeAfterStop(tx, { reason: "rule", at, by: { userId: null, via: "system" }, stopped: [], withdrawn });
  return withdrawn.length;
}

export const outboundFennecHooks: FennecMirrorHooks = {
  async changed(tx, changes, now) {
    for (const change of changes) {
      const outcome = outreachOutcome(change);
      if (outcome === "do_not_call") await withdrawCallSteps(tx, change.contactId, now);
      else if (outcome) await stopFor(tx, { contactId: change.contactId }, outcome, { userId: null, via: "system" }, { at: now });
    }
  },
};
