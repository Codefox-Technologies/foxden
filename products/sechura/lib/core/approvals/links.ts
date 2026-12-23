import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import { formatDateTime } from "@codefox/shared/format/index.ts";
import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { loadSystemPrincipal, type Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { canReadRecord, recordAccessView } from "@/lib/access/decision";
import { loadTypeDefs } from "@/lib/core/defs";
import { DomainError, notFound } from "@/lib/core/errors";
import { loadRecords } from "@/lib/core/records/rows";
import type { Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { env } from "@/lib/config/env";
import { one, toDate, withCommandTx, type Tx } from "@/lib/db/tx";
import { sendMail } from "@/lib/email/transport";
import { isUuid } from "@/lib/ids";
import { castVote, lockApproval, onPrivateBoard, type ApprovalRow, type DecideResult, type GenerationSnapshot } from "./approvals";
import { externalAddress, externalView, type ExternalApprovalView } from "./external";
import { portalOpen } from "@/lib/portal/auth/settings";
import { clientApprovalBlock } from "./portal-gate";

/**
 * A link is for ONE approval, generation, approver and action; only sha256(token) is stored.
 * - Only for EXTERNAL approvers; staff decide in the app.
 * - Minted only by the `approval.external` job, so the token exists only in that email and nobody can vote
 * as someone else.
 * - Viewing is a GET and spends nothing (scanners open links); voting is a POST from the confirm page.
 * - Every reason a link is dead is checked at use, under the approval's row lock, with one answer.
 * - It grants no record access.
 */
const dead = () => new DomainError("not_found", "This link has expired or has already been used.");
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const TOKEN_RE = /^[A-Za-z0-9_-]{20,200}$/;
export const LINK_MAX_TTL_MS = 7 * 86_400_000;
/** Per address, per process. */
export const APPROVE_LINK_LIMITS = { perIp: { max: 60, windowMs: 60_000 } } as const;

interface ExternalAssignment { principal_id: Id | null; email: string | null }

/** The job only. Expires at the approval's due time or after seven days, whichever is first. */
async function mintExternalLinks(tx: Tx, a: ApprovalRow, asg: ExternalAssignment, createdBy: Id): Promise<{ approve: string; reject: string; expiresAt: Date }> {
  const due = toDate((await one<{ due_at: unknown }>(tx, sql`SELECT due_at FROM approval WHERE id = ${a.id}`))!.due_at)!;
  const expiresAt = new Date(Math.min(due.getTime(), Date.now() + LINK_MAX_TTL_MS));
  const out = { approve: "", reject: "", expiresAt };
  for (const action of ["approve", "reject"] as const) {
    const token = randomBytes(32).toString("base64url");
    await tx.execute(sql`
      INSERT INTO approval_link (id, approval_id, generation, principal_id, email, action, expires_at, created_by)
      VALUES (${digest(token)}, ${a.id}, ${a.generation}, ${asg.principal_id}, ${asg.principal_id ? null : asg.email}, ${action},
              ${expiresAt.toISOString()}::timestamptz, ${createdBy})`);
    out[action] = token;
  }
  return out;
}

/**
 * A client contact while active and its account may approve the record; an address while the record is off
 * private boards. Neither while the portal is off.
 */
async function externalMayAct(tx: Tx, defs: ObjectTypeDef, row: RecordRow, asg: ExternalAssignment): Promise<boolean> {
  if (!(await portalOpen(tx, row.workspaceId))) return false;
  if (!asg.principal_id) return !(await onPrivateBoard(tx, row));
  const p = await one<{ kind: string; deactivated_at: unknown; client_account_id: Id | null }>(tx, sql`
    SELECT kind, deactivated_at, client_account_id FROM principal WHERE id = ${asg.principal_id}`);
  if (!p || p.kind !== "client" || p.deactivated_at || !p.client_account_id) return false;
  return !(await clientApprovalBlock(tx, defs, row, p.client_account_id));
}

interface LinkRow { id: string; approval_id: Id; generation: number; principal_id: Id | null; email: string | null; action: "approve" | "reject"; expired: boolean; used_at: unknown; revoked_at: unknown }

/**
 * One answer (`not_found`) for every reason. Lock order: the approval row, then the link row, as
 * everywhere, so a click racing a portal vote can't deadlock.
 */
async function liveLink(tx: Tx, token: string): Promise<{ link: LinkRow; approval: ApprovalRow; defs: ObjectTypeDef; row: RecordRow }> {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) throw dead();
  const peek = await one<{ approval_id: Id }>(tx, sql`SELECT approval_id FROM approval_link WHERE id = ${digest(token)}`);
  if (!peek) throw dead();
  const approval = await lockApproval(tx, peek.approval_id);
  const link = await one<LinkRow>(tx, sql`
    SELECT id, approval_id, generation, principal_id, email, action, expires_at <= now() AS expired, used_at, revoked_at
    FROM approval_link WHERE id = ${digest(token)} FOR UPDATE`);
  if (!link || link.expired || link.used_at || link.revoked_at) throw dead();
  if (!approval || approval.state !== "open" || approval.generation !== link.generation) throw dead();
  const defs = await loadTypeDefs(tx, approval.object_type_id);
  const [rec] = await loadRecords(tx, defs, [approval.record_id]);
  if (!rec || !(await externalMayAct(tx, defs, rec.row, link))) throw dead();
  return { link, approval, defs, row: rec.row };
}

export async function viewApprovalLink(tx: Tx, token: string): Promise<ExternalApprovalView & { action: "approve" | "reject" }> {
  const { link, approval, defs, row } = await liveLink(tx, token);
  return { ...(await externalView(tx, approval, defs, row, { principalId: link.principal_id, email: link.email })), action: link.action };
}

/** If the record changed since, nothing is recorded and the link is dead. The link is spent either way. */
export async function useApprovalLink(tx: Tx, token: string, comment?: string): Promise<DecideResult> {
  const { link, approval } = await liveLink(tx, token);
  await tx.execute(sql`UPDATE approval_link SET used_at = now() WHERE id = ${link.id}`);
  return castVote(tx, approval, { principalId: link.principal_id, email: link.email, channel: "link" },
    { generation: link.generation, decision: link.action, comment });
}

/**
 * Its requester, or an admin, who can read the record (else `not_found`). A revoked approver gets no new
 * link on this generation; a new generation asks them again.
 */
export async function revokeApprovalLinks(tx: Tx, actor: Actor, approvalId: Id): Promise<number> {
  const a = await lockApproval(tx, approvalId);
  if (!a || a.workspace_id !== actor.principal.workspaceId) throw notFound("approval");
  const defs = await loadTypeDefs(tx, a.object_type_id);
  const [rec] = await loadRecords(tx, defs, [a.record_id]);
  if (!rec || !canReadRecord(await loadAccessScope(tx, actor), recordAccessView(defs, rec.row))) throw notFound("approval");
  if (a.requested_by !== actor.principal.id && !a.requester_ids.includes(actor.principal.id) && actor.principal.role !== "admin") throw notFound("approval");
  const r = await tx.execute(sql`UPDATE approval_link SET revoked_at = now() WHERE approval_id = ${a.id} AND revoked_at IS NULL AND used_at IS NULL`);
  return (r as unknown as { count?: number }).count ?? 0;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, " ").trim().slice(0, 200);

/**
 * Re-checked under the approval's lock when the job runs. Links are minted and committed first; the email
 * is sent after, and a failed send retries with new links. The email names the record's title and display
 * id only: no field value, policy or names. Links are built from BASE_URL, never a request's Host header.
 */
export async function runExternalApproverJob(payload: Record<string, unknown>): Promise<void> {
  const approvalId = String(payload.approvalId ?? "");
  const assignmentId = String(payload.assignmentId ?? "");
  const remind = payload.why === "remind";
  if (!isUuid(approvalId) || !isUuid(assignmentId)) return;
  const mail = await withCommandTx(async (tx) => {
    const a = await lockApproval(tx, approvalId);
    if (!a || a.state !== "open") return null;
    const asg = await one<ExternalAssignment & { generation: number; kind: string; requested_at: unknown; step_state: string }>(tx, sql`
      SELECT s.principal_id, s.email, s.generation, s.kind, s.requested_at, st.state AS step_state
      FROM approval_assignment s JOIN approval_step st ON st.approval_id = s.approval_id AND st.generation = s.generation AND st.ordinal = s.ordinal
      WHERE s.id = ${assignmentId} AND s.approval_id = ${a.id}`);
    if (!asg || asg.generation !== a.generation || asg.step_state !== "active" || !asg.requested_at || asg.kind === "comment_only") return null;
    const who = asg.principal_id ? sql`principal_id = ${asg.principal_id}` : sql`email = ${asg.email}`;
    if (await one(tx, sql`
      SELECT 1 FROM approval_vote WHERE approval_id = ${a.id} AND generation = ${a.generation} AND decision <> 'comment'
        AND ${asg.principal_id ? sql`voter_id = ${asg.principal_id}` : sql`voter_email = ${asg.email}`}`)) return null;
    if (await one(tx, sql`SELECT 1 FROM approval_link WHERE approval_id = ${a.id} AND generation = ${a.generation} AND revoked_at IS NOT NULL AND used_at IS NULL AND ${who} LIMIT 1`)) return null;
    const defs = await loadTypeDefs(tx, a.object_type_id);
    const [rec] = await loadRecords(tx, defs, [a.record_id]);
    if (!rec || !(await externalMayAct(tx, defs, rec.row, asg))) return null;
    const to = await externalAddress(tx, asg);
    if (!to) return null;
    const g = (await one<{ snapshot: GenerationSnapshot }>(tx, sql`
      SELECT snapshot FROM approval_generation WHERE approval_id = ${a.id} AND generation = ${a.generation}`))!;
    const links = await mintExternalLinks(tx, a, asg, (await loadSystemPrincipal(tx, a.workspace_id)).id);
    const ws = await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${a.workspace_id}`);
    return { to, subject: `${rec.row.displayId} ${oneLine(g.snapshot.title)}`, links, tz: ws?.timezone ?? "Europe/London" };
  });
  if (!mail) return;
  const e = env();
  const url = (t: string) => `${e.BASE_URL}/approve/${t}`;
  // In the workspace's zone, named, as the app writes a time.
  const until = formatDateTime(mail.links.expiresAt, { timeZone: mail.tz, zone: true });
  const ask = `${e.ORG_NAME} asks for your approval of ${mail.subject}.`;
  const after = `Each link opens a page where you review what you're approving and confirm. It works once and expires on ${until}. If you weren't expecting this, ignore it.`;
  const result = await sendMail({
    to: mail.to, emailType: remind ? "approval_reminder" : "approval_request",
    subject: `${remind ? "Reminder: approval" : "Approval"} requested: ${mail.subject}`,
    text: `${ask}\n\nApprove: ${url(mail.links.approve)}\nReject: ${url(mail.links.reject)}\n\n${after}`,
    html: `<p>${esc(ask)}</p><p><a href="${url(mail.links.approve)}">Approve</a> &middot; <a href="${url(mail.links.reject)}">Reject</a></p><p>${esc(after)}</p>`,
  });
  if (!result.sent) throw new Error(MAIL_OFF_COPY);
}
