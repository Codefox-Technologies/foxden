import type { Actor } from "@/lib/access/actor";
import { applyProposal, approveProposal, proposeChanges } from "@/lib/changesets/proposals";
import { rows, withReadSnapshot } from "@/lib/db/tx";
import { fieldKey } from "@/lib/ui/keys";
import { sql } from "drizzle-orm";

const KEYED = { calendar: "business_calendar", sla_policy: "sla_policy", role_bundle: "role_bundle", email_template: "email_template", endpoint: "inbound_endpoint" } as const;
/** The key typed for a new thing, or, left blank, one made from its name that nothing here has, archived or not. */
export async function keyFor(actor: Actor, kind: keyof typeof KEYED, typed: string, name: string): Promise<string> {
  if (typed) return typed;
  const taken = await withReadSnapshot((tx) => rows<{ key: string }>(tx, sql`SELECT key FROM ${sql.identifier(KEYED[kind])} WHERE workspace_id = ${actor.principal.workspaceId}`));
  return fieldKey(name, taken.map((r) => r.key));
}

/**
 * Approved at once by the person saving it when they hold an authority it needs, and applied when that covers
 * every authority; otherwise it waits on Settings, Changes, and says for whom.
 */
export async function saveOps(actor: Actor, operations: unknown[], summary?: string): Promise<{ notice: string; applied?: boolean }> {
  const p = await proposeChanges(actor, { summary, operations });
  const approved = p.youCan.approve ? await approveProposal(actor, { proposalId: p.id, version: p.version, hash: p.hash }) : p;
  if (approved.youCan.apply) {
    await applyProposal(actor, { proposalId: p.id, version: p.version });
    return { notice: "Saved.", applied: true };
  }
  const missing = approved.authorities.filter((a) => !a.satisfied).map((a) => a.label.toLowerCase()).join(" and ");
  return { notice: `Sent for approval: it takes effect once ${missing} approves it in Settings, Changes.` };
}
