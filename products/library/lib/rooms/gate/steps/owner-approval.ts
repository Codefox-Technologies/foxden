/**
 * Owner approval (design §11.4): the room's owner, or a person they name, lets the person in. The visitor
 * asks (with a note, if they like); whoever is named is told through `notify` (lib/notifications) and
 * decides on the room's Gate tab, as can anyone who manages the room. A decision can be changed; the
 * latest stands. One person's: an approval admits only the person it names.
 */
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod/v3";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { roomFor, RoomRefusal, type RoomRow } from "@/lib/rooms/rooms";
import { newest, type GateStepKind } from "./step";
import { wordingFrom, wordingShape } from "./wording";

const schema = z.object({
  ...wordingShape,
  /** Who decides; null is the room's owner, whoever that is at the time. */
  approverId: z.string().min(1).nullable(),
});

export type OwnerApprovalConfig = z.infer<typeof schema>;
export type PreparedApprover = { id: string; name: string };

/** The person who decides now: the one named, or the room's owner. */
export async function approverOf(db: DbOrTx, room: Pick<RoomRow, "organisationId" | "ownerId">, config: OwnerApprovalConfig): Promise<PreparedApprover> {
  const id = config.approverId ?? room.ownerId;
  const [row] = await db.select({ name: users.name }).from(users).where(and(eq(users.organisationId, room.organisationId), eq(users.id, id)));
  return { id, name: row?.name ?? "the room's owner" };
}

/** A person who may decide for this room: active, a person, and able to see the room. */
export async function mayApprove(db: DbOrTx, room: RoomRow, userId: string): Promise<boolean> {
  const [u] = await db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(and(eq(users.organisationId, room.organisationId), eq(users.id, userId), eq(users.kind, "person"), isNull(users.deactivatedAt)));
  return !!u && !!(await roomFor(db, { id: u.id, organisationId: room.organisationId, role: u.role }, room.id));
}

export const ownerApproval: GateStepKind<OwnerApprovalConfig, PreparedApprover> = {
  kind: "owner-approval",
  label: "Owner approval",
  describe: "They ask to be let in, and you (or a person you name) decide. Whoever decides is told when someone asks.",
  title: "Ask to be let in",
  opensFor: { default: "each_person", choices: ["each_person"] },
  connected: () => true,
  source: null,
  schema,
  async configure(raw, { db, room }) {
    const chosen = (raw.approverId ?? "").trim();
    const approverId = !chosen || chosen === room.ownerId ? null : chosen;
    if (approverId && !(await mayApprove(db, room, approverId))) throw new RoomRefusal("Choose someone who can see this room: its owner, or a person who may edit pages in its space.");
    return { ...wordingFrom(raw), approverId };
  },
  prepare: (db, room, _step, config) => approverOf(db, room, config),
  evaluate({ step, prepared, invitee, records }) {
    const last = newest(records.approvals.filter((a) => a.stepId === step.id && a.inviteeId === invitee.id), (a) => a.askedAt);
    if (!last) return { state: "todo" };
    if (last.decision === "approved") return { state: "done", at: last.decidedAt };
    if (last.decision === "declined") return { state: "refused" };
    return { state: "waiting", on: prepared.name };
  },
};
