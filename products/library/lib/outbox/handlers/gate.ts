/**
 * The gate (design §11.4) in the delivery lane:
 *
 * - **Its reconciliation on a schedule** (lib/rooms/gate/reconcile.ts's `reconcileDue`), every
 *   `LIBRARY_GATE_RECONCILE_MINUTES`, so a void event that never arrived still locks the room. With no
 *   source set up there is nothing to ask, and the task reads one empty query.
 * - **The mail telling someone an approver let them in** (`library.deliver.email.gate-let-in`): not sent
 *   when the decision has since changed, the invitee was revoked, or the room has closed.
 */
import { and, eq } from "drizzle-orm";
import { gateSettings } from "@/lib/config/env";
import { gateApprovals, invitees, rooms, users } from "@/lib/db/schema";
import { gateLetInMail, sendMail } from "@/lib/outsiders/email";
import { reconcileDue } from "@/lib/rooms/gate/reconcile";
import type { AnyKind } from "@/lib/rooms/gate/steps";
import { organisationName } from "@/lib/rooms/rooms";
import { roomClosed } from "@/lib/rooms/visitor";
import type { DeliveryHandlers, DeliveryJob } from "../jobs";

const str = (v: unknown) => (typeof v === "string" ? v : "");

export function gateHandlers(opts: { apiUrl?: string; kinds?: readonly AnyKind[] } = {}): DeliveryHandlers {
  const letIn: DeliveryJob = async (payload, { db, job }) => {
    const organisationId = str(payload.organisationId);
    const [row] = await db
      .select({ ask: gateApprovals, invitee: invitees, room: rooms, approver: users.name })
      .from(gateApprovals)
      .innerJoin(invitees, and(eq(invitees.organisationId, gateApprovals.organisationId), eq(invitees.id, gateApprovals.inviteeId)))
      .innerJoin(rooms, and(eq(rooms.organisationId, gateApprovals.organisationId), eq(rooms.id, gateApprovals.roomId)))
      .innerJoin(users, and(eq(users.organisationId, gateApprovals.organisationId), eq(users.id, gateApprovals.decidedBy)))
      .where(and(eq(gateApprovals.id, str(payload.approvalId)), eq(gateApprovals.organisationId, organisationId)));
    if (!row || row.ask.decision !== "approved" || row.invitee.revokedAt || row.room.deletedAt || roomClosed(row.room, new Date())) return;
    await sendMail(gateLetInMail({ to: row.invitee.email, approver: row.approver, room: row.room.name, organisation: await organisationName(db, organisationId) }), { apiUrl: opts.apiUrl, idempotencyKey: job.id });
  };

  return {
    jobs: { "library.deliver.email.gate-let-in": letIn },
    periodic: [
      {
        name: "gate-reconcile",
        // Read each pass, so the operator's setting is the schedule.
        get everyMs() {
          return gateSettings().reconcileEveryMs;
        },
        run: async (db) => {
          const { read, failed } = await reconcileDue(db, { kinds: opts.kinds });
          if (failed) console.error(`[deliver] gate-reconcile: ${failed} of ${read} state(s) could not be confirmed by their source`);
        },
      },
    ],
  };
}

const handlers = gateHandlers();
export const jobs: DeliveryHandlers["jobs"] = handlers.jobs;
export const periodic: DeliveryHandlers["periodic"] = handlers.periodic;
