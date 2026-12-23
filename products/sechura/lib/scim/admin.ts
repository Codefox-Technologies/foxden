import { requireLocalPeople } from "@/lib/people/service";
import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { requireUiApproval } from "@/lib/access/capabilities";
import { notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, type Tx } from "@/lib/db/tx";
import { setPrincipalActive } from "@/lib/principals/commands";
import { recordScimEvent } from "./audit";

/**
 * Only what SCIM did is undone by SCIM: its call to reactivate someone a hand deactivated was kept, and an
 * admin in the app with a recent sign-in may do it here. Audited beside SCIM's.
 */
export async function reactivateMember(tx: Tx, actor: Actor, principalId: Id): Promise<void> {
  requireUiApproval(actor);
  requireLocalPeople();
  const p = await one<{ kind: string }>(tx, sql`SELECT kind FROM principal WHERE id = ${principalId} AND workspace_id = ${actor.principal.workspaceId}`);
  if (!p || p.kind !== "member") throw notFound("person");
  await setPrincipalActive(tx, actor, { principalId, active: true });
  await recordScimEvent(tx, {
    workspaceId: actor.principal.workspaceId, channel: "ui", actorId: actor.principal.id,
    action: "user.reactivate", outcome: "ok", targetType: "user", targetId: principalId,
  });
}
