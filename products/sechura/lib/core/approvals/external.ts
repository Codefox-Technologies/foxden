import { sql } from "drizzle-orm";
import { aiBlankOnClientSurfaces } from "@/lib/ai/client-surfaces";
import { loadTypeDefs } from "@/lib/core/defs";
import { notFound } from "@/lib/core/errors";
import { fieldType, isComputed } from "@/lib/core/fields/registry";
import { loadRecords } from "@/lib/core/records/rows";
import type { Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import type { PortalActor } from "@/lib/portal/contract";
import { castVote, lockApproval, type ApprovalRow, type DecideResult, type Decision, type GenerationSnapshot } from "./approvals";
import { clientApprovalBlock } from "./portal-gate";
import { shownValue, snapshotContext } from "./shown";

/**
 * What an external approver sees: being asked lets them read nothing on the staff path. Only the CURRENT
 * generation's snapshot, narrowed to the title, display id and fields (and files in fields) the board
 * EXPOSES to clients. No computed value, nothing about the policy, its steps, other approvers or votes,
 * and blank where the portal is blank.
 */
export interface ExternalApprovalView {
  approvalId: Id;
  state: string;
  generation: number;
  dueAt: Date;
  displayId: string;
  title: string;
  fields: Array<{ key: string; name: string; display: string }>;
  files: Array<{ name: string; sha256: string }>;
  /** The viewer is asked on the active step of this generation and hasn't decided yet. */
  asked: boolean;
}

/** Only while the board's portal is on. */
async function exposedFields(tx: Tx, defs: ObjectTypeDef, boardId: Id): Promise<Map<string, Id>> {
  const bp = await one<{ enabled: boolean; ids: Id[] }>(tx, sql`
    SELECT enabled, exposed_field_ids AS ids FROM board_portal WHERE board_id = ${boardId}`);
  const out = new Map<string, Id>();
  if (!bp?.enabled) return out;
  const ids = new Set(bp.ids ?? []);
  for (const f of defs.fields) {
    if (ids.has(f.id) && !f.archivedAt && !isComputed(f) && fieldType(f.type).storage !== "none") out.set(f.key, f.id);
  }
  return out;
}

export async function externalView(tx: Tx, a: ApprovalRow, defs: ObjectTypeDef, row: RecordRow, viewer: { principalId: Id | null; email: string | null }): Promise<ExternalApprovalView> {
  const g = (await one<{ snapshot: GenerationSnapshot }>(tx, sql`
    SELECT snapshot FROM approval_generation WHERE approval_id = ${a.id} AND generation = ${a.generation}`))!;
  const exposed = await exposedFields(tx, defs, row.boardId);
  // The same decision the portal asks (lib/ai/client-surfaces.ts). A change to any snapshot value starts a
  // new generation, so the record's marks are the snapshot's marks.
  const keys = Object.keys(g.snapshot.fields).filter((key) => exposed.has(key));
  const blank = await aiBlankOnClientSurfaces(tx, defs.workspaceId, keys.map((key) => ({ recordId: row.id, field: defs.fields.find((x) => x.key === key)! })));
  const isBlank = (key: string) => blank.has(`${row.id}:${exposed.get(key)}`);
  // A blanked field is formatted as empty, so it names nobody either.
  const seen = Object.fromEntries(keys.map((key) => [key, isBlank(key) ? null : g.snapshot.fields[key]]));
  const ctx = await snapshotContext(tx, a.workspace_id, defs, seen, g.snapshot.files, "workspace");
  const fields: ExternalApprovalView["fields"] = [];
  // A jsonb snapshot keeps its keys in its own order.
  for (const f of defs.fields) {
    if (!(f.key in seen)) continue;
    // Files by name, never their ids. A blanked field is the empty mark whatever its kind: a checkbox's null
    // would otherwise read "No".
    fields.push({ key: f.key, name: f.name, display: isBlank(f.key) ? "—" : shownValue(defs, f, seen[f.key], ctx).text || "—" });
  }
  const fileIds = g.snapshot.files.map((f) => f.id).filter(isUuid);
  const fieldIds = [...exposed].filter(([key]) => !isBlank(key)).map(([, id]) => id);
  const shown = fileIds.length && fieldIds.length ? new Set((await rows<{ id: Id }>(tx, sql`
    SELECT id FROM file WHERE id = ANY(${`{${fileIds.join(",")}}`}::uuid[]) AND field_id = ANY(${`{${fieldIds.join(",")}}`}::uuid[])`)).map((x) => x.id)) : new Set<Id>();
  const asked = a.state === "open" && !!(await one(tx, sql`
    SELECT 1 FROM approval_assignment s JOIN approval_step st ON st.approval_id = s.approval_id AND st.generation = s.generation AND st.ordinal = s.ordinal
    WHERE s.approval_id = ${a.id} AND s.generation = ${a.generation} AND st.state = 'active' AND s.requested_at IS NOT NULL
      AND ${viewer.principalId ? sql`s.principal_id = ${viewer.principalId}` : sql`s.email = ${viewer.email}`}
      AND NOT EXISTS (SELECT 1 FROM approval_vote v WHERE v.approval_id = s.approval_id AND v.generation = s.generation AND v.ordinal = s.ordinal
                        AND v.decision <> 'comment' AND ${viewer.principalId ? sql`v.voter_id = ${viewer.principalId}` : sql`v.voter_email = ${viewer.email}`})`));
  const due = await one<{ due_at: unknown }>(tx, sql`SELECT due_at FROM approval WHERE id = ${a.id}`);
  return {
    approvalId: a.id, state: a.state, generation: a.generation, dueAt: toDate(due!.due_at)!,
    displayId: row.displayId, title: g.snapshot.title, fields,
    files: g.snapshot.files.filter((f) => shown.has(f.id)).map((f) => ({ name: f.name, sha256: f.sha256 })),
    asked,
  };
}

/**
 * `not_found` exactly as for a missing id unless the actor is an active contact of the record's account,
 * the account may approve it now, and they were asked. Nothing in the request body names the account.
 */
async function clientsApproval(tx: Tx, actor: PortalActor, approvalId: Id, lock: boolean): Promise<{ a: ApprovalRow; defs: ObjectTypeDef; row: RecordRow }> {
  const missing = () => notFound("approval");
  if (!isUuid(approvalId) || !isUuid(actor.principalId) || !isUuid(actor.clientAccountId)) throw missing();
  const a = lock ? await lockApproval(tx, approvalId) : await one<ApprovalRow>(tx, sql`SELECT * FROM approval WHERE id = ${approvalId}`);
  if (!a || a.workspace_id !== actor.workspaceId) throw missing();
  const p = await one<{ kind: string; workspace_id: Id; client_account_id: Id | null; deactivated_at: unknown }>(tx, sql`
    SELECT kind, workspace_id, client_account_id, deactivated_at FROM principal WHERE id = ${actor.principalId}`);
  if (!p || p.kind !== "client" || p.deactivated_at || p.workspace_id !== actor.workspaceId || p.client_account_id !== actor.clientAccountId) throw missing();
  const defs = await loadTypeDefs(tx, a.object_type_id);
  const [rec] = await loadRecords(tx, defs, [a.record_id]);
  if (!rec || (await clientApprovalBlock(tx, defs, rec.row, actor.clientAccountId))) throw missing();
  if (!(await one(tx, sql`
    SELECT 1 FROM approval_assignment WHERE approval_id = ${a.id} AND principal_id = ${actor.principalId} AND requested_at IS NOT NULL LIMIT 1`))) throw missing();
  return { a, defs, row: rec.row };
}

/** Same results as `decide`; the vote's channel is `portal`. Never grants a read on the staff path. */
export async function decideAsClient(
  tx: Tx, actor: PortalActor, input: { approvalId: Id; generation: number; decision: Decision; comment?: string },
): Promise<DecideResult> {
  const { a } = await clientsApproval(tx, actor, input.approvalId, true);
  return castVote(tx, a, { principalId: actor.principalId, email: null, channel: "portal" }, input);
}

export async function externalAddress(tx: Tx, asg: { principal_id: Id | null; email: string | null }): Promise<string | null> {
  if (asg.email) return asg.email;
  const p = await one<{ email: string | null; kind: string }>(tx, sql`SELECT email, kind FROM principal WHERE id = ${asg.principal_id}`);
  return p?.kind === "client" && p.email ? p.email.toLowerCase() : null;
}
