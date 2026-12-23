import { unsubscribeHeaders } from "@codefox/shared/email/envelope.ts";
import { sql } from "drizzle-orm";
import type { MailMessage } from "@codefox/shared/email/transport.ts";
import { registerWriteHook, type RecordChange } from "@/lib/core/records/hooks";
import type { Id } from "@/lib/core/types";
import { one, rows, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { sendMail } from "@/lib/email/transport";
import { isUuid } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { recheckPortalHost } from "./auth/hosts";
import { canonicalPortalOrigin } from "./auth/request";
import { portalFirmName, portalSettings } from "./auth/settings";
import { withPortalRead, type PortalActor } from "./contract";
import { plainValue, stageOf, type PortalFieldMeta } from "./format";
import { reproject } from "./projection";
import { portalInSentence, portalShort, type PortalWordsSetting } from "./words";

/**
 * Email is the client's channel. The approval request's own email is that notice; nothing is sent twice.
 * Status changes (an EXPOSED status field only) and new staff messages reach followers where the board's
 * client actions include "follow"; a staff reply reaches the client who wrote the comment.
 * The write hook only enqueues. The job re-checks everything per recipient at send time and reads what the
 * email says THROUGH THE PORTAL'S OWN READ as them, so nothing is sent about what they can no longer see.
 * Following grants nothing.
 * Links are built from the portal's canonical origin, re-checked first, never from a request.
 */

export interface PortalNotifyPayload {
  kind: "status" | "reply" | "message";
  workspaceId: Id;
  recordId: Id;
  eventId: number;
  /** Status: the exposed status fields the event changed. */
  fieldIds?: Id[];
  /** The reply, or the new staff message. */
  commentId?: Id;
  /** When the event has several to tell. */
  to?: Id;
}

export async function portalNotifyHook(tx: Tx, change: RecordChange): Promise<void> {
  if (change.kind === "commented") {
    const c = await one<{ id: Id; author: Id; author_kind: string; parent_author: Id | null; parent_kind: string | null }>(tx, sql`
      SELECT c.id, c.author_id AS author, a.kind AS author_kind, p.author_id AS parent_author, pa.kind AS parent_kind
      FROM comment c JOIN principal a ON a.id = c.author_id
      LEFT JOIN comment p ON p.id = c.parent_id LEFT JOIN principal pa ON pa.id = p.author_id
      WHERE c.event_id = ${change.eventId} AND c.visibility = 'client'`);
    if (!c) return;
    // An agent never sends to outsiders, so its comment tells no client. The command refuses an agent's
    // client-visible comment; this stays for any row written another way.
    if (c.author_kind === "agent") return;
    const base = { workspaceId: change.record.workspaceId, recordId: change.record.id, eventId: change.eventId, commentId: c.id };
    if (c.parent_kind === "client" && c.parent_author !== c.author) await enqueue(tx, { kind: "reply", ...base });
    // Where the board lets clients follow.
    if (c.author_kind !== "client" && (await followed(tx, change.record.id))) await enqueue(tx, { kind: "message", ...base });
    return;
  }
  if (!change.touchedFieldIds.length || (change.kind !== "updated" && change.kind !== "stage_changed")) return;
  // As the projection now holds it.
  const r = await one<{ fields: Id[] }>(tx, sql`
    SELECT ARRAY(SELECT pf.field_id FROM portal_field pf WHERE pf.board_id = pr.board_id AND pf.type = 'status'
                   AND pf.field_id = ANY(${`{${change.touchedFieldIds.join(",")}}`}::uuid[])) AS fields
    FROM portal_record pr JOIN portal_generation g ON g.board_id = pr.board_id AND g.target = pr.generation
    JOIN portal_board pb ON pb.board_id = pr.board_id
    WHERE pr.record_id = ${change.record.id} AND NOT pr.reference AND cardinality(pr.followers) > 0 AND 'follow' = ANY(pb.client_actions)`);
  if (!r?.fields?.length) return;
  await enqueue(tx, { kind: "status", workspaceId: change.record.workspaceId, recordId: change.record.id, eventId: change.eventId, fieldIds: r.fields });
}

async function followed(tx: Tx, recordId: Id): Promise<boolean> {
  return !!(await one(tx, sql`
    SELECT 1 FROM portal_record pr JOIN portal_generation g ON g.board_id = pr.board_id AND g.target = pr.generation
    JOIN portal_board pb ON pb.board_id = pr.board_id
    WHERE pr.record_id = ${recordId} AND NOT pr.reference AND cardinality(pr.followers) > 0 AND 'follow' = ANY(pb.client_actions)`));
}

async function enqueue(tx: Tx, p: PortalNotifyPayload): Promise<void> {
  await enqueueJob(tx, "portal.notify", { ...p }, { idempotencyKey: `portal.notify:${p.kind}:${p.eventId}${p.to ? `:${p.to}` : ""}` });
}

interface Recipient { actor: PortalActor }

/** Active contacts of a live account, with the portal on. */
async function recipients(tx: Tx, workspaceId: Id, ids: Id[]): Promise<Recipient[]> {
  if (!ids.length) return [];
  if (!(await portalSettings(tx, workspaceId)).enabled) return [];
  const r = await rows<{ id: Id; client_account_id: Id; name: string; email: string }>(tx, sql`
    SELECT p.id, p.client_account_id, p.name, p.email FROM principal p JOIN client_account a ON a.id = p.client_account_id
    WHERE p.id = ANY(${`{${ids.join(",")}}`}::uuid[]) AND p.workspace_id = ${workspaceId} AND p.kind = 'client'
      AND p.deactivated_at IS NULL AND a.archived_at IS NULL AND p.email IS NOT NULL ORDER BY p.id`);
  return r.map((p) => ({ actor: { kind: "portal", workspaceId, principalId: p.id, clientAccountId: p.client_account_id, name: p.name, email: p.email, sessionId: null } }));
}

/** Read as them through the portal's own read; null: nothing. */
async function messageFor(p: PortalNotifyPayload, who: PortalActor, ctx: { firm: string; origin: string; words: PortalWordsSetting }): Promise<MailMessage | null> {
  return withPortalRead(who, async (tx) => {
    const ex = async <T>(s: ReturnType<typeof sql>) => [...((await tx.execute(s)) as unknown as T[])];
    const [rec] = await ex<{ display_id: string; title: string; board_id: Id; followers: Id[]; actions: string[] }>(sql`
      SELECT pr.display_id, pr.title, pr.board_id, pr.followers, pb.client_actions AS actions
      FROM portal_record pr JOIN portal_board pb ON pb.board_id = pr.board_id WHERE pr.record_id = ${p.recordId} AND NOT pr.reference`);
    if (!rec) return null;
    const url = `${ctx.origin}/portal/r/${p.recordId}`;
    const subjectOf = (s: string) => `${rec.display_id} ${oneLine(rec.title)}: ${s}`;
    // Only while they follow, on a board that lets clients follow.
    const following = (rec.followers ?? []).includes(who.principalId) && (rec.actions ?? []).includes("follow");
    if (p.kind === "message") {
      if (!following) return null;
      const [m] = await ex<{ author_name: string; body: string }>(sql`
        SELECT author_name, body FROM portal_comment
        WHERE comment_id = ${p.commentId} AND record_id = ${p.recordId} AND deleted_at IS NULL AND NOT author_is_client`);
      if (!m) return null;
      const excerpt = m.body.length > 600 ? `${m.body.slice(0, 600)}…` : m.body;
      return message(who.email, subjectOf("new message"),
        [`${oneLine(m.author_name)} of ${ctx.firm} wrote on ${rec.display_id} ${oneLine(rec.title)}:`, excerpt], url, ctx, "portal_message");
    }
    if (p.kind === "status") {
      if (!following) return null;
      const changes = await ex<{ field_id: Id; before: unknown; after: unknown; name: string; key: string; type: string; display: PortalFieldMeta["display"]; position: number }>(sql`
        SELECT e.field_id, e.before, e.after, pf.name, pf.key, pf.type, pf.display, pf.position
        FROM portal_event_field e JOIN portal_field pf ON pf.board_id = e.board_id AND pf.field_id = e.field_id AND pf.type = 'status'
        WHERE e.record_id = ${p.recordId} AND e.event_id = ${p.eventId}`);
      if (!changes.length) return null;
      const lines = changes.map((c) => {
        const f: PortalFieldMeta = { id: c.field_id, key: c.key, name: c.name, type: c.type, display: c.display ?? {}, position: c.position };
        return { name: c.name, from: c.before === null ? null : stageOf(f, c.before) ? plainValue(f, c.before) : null, to: plainValue(f, c.after) };
      });
      const first = lines[0]!;
      const say = lines.map((l) => (l.from ? `${l.name} moved from ${l.from} to ${l.to}.` : `${l.name} is now ${l.to}.`));
      return message(who.email, subjectOf(`${first.to}`), [`${ctx.firm} updated ${rec.display_id} ${oneLine(rec.title)}.`, ...say], url, ctx, "portal_status");
    }
    const [c] = await ex<{ author_name: string; author_is_client: boolean; body: string; parent_id: Id | null }>(sql`
      SELECT author_name, author_is_client, body, parent_id FROM portal_comment WHERE comment_id = ${p.commentId} AND record_id = ${p.recordId} AND deleted_at IS NULL`);
    if (!c?.parent_id) return null;
    const excerpt = c.body.length > 600 ? `${c.body.slice(0, 600)}…` : c.body;
    // Another contact of the account replies as themselves.
    const writer = c.author_is_client ? oneLine(c.author_name) : `${oneLine(c.author_name)} of ${ctx.firm}`;
    return message(who.email, subjectOf(`${oneLine(c.author_name)} replied`),
      [`${writer} replied to your comment on ${rec.display_id} ${oneLine(rec.title)}:`, excerpt], url, ctx, "portal_reply");
  });
}

/**
 * At least once: a failed send retries the job. Several contacts get a job each, so nobody who has the
 * email gets it a second time.
 */
export async function runPortalNotifyJob(payload: Record<string, unknown>): Promise<number> {
  const p = payload as unknown as PortalNotifyPayload;
  if (!isUuid(p.workspaceId) || !isUuid(p.recordId) || !Number.isInteger(Number(p.eventId))) return 0;
  if (p.kind !== "status" && !isUuid(p.commentId ?? "")) return 0;
  const who = await withReadSnapshot(async (tx) => {
    // They hear it as a reply, never twice.
    const replyTo = p.kind === "status" ? null : (await one<{ author_id: Id }>(tx, sql`
      SELECT parent.author_id FROM comment c JOIN comment parent ON parent.id = c.parent_id JOIN principal pa ON pa.id = parent.author_id
      WHERE c.id = ${p.commentId} AND c.record_id = ${p.recordId} AND pa.kind = 'client' AND parent.author_id <> c.author_id`))?.author_id ?? null;
    if (p.kind === "reply") return replyTo ? recipients(tx, p.workspaceId, [replyTo]) : [];
    const f = await rows<{ principal_id: Id }>(tx, sql`SELECT principal_id FROM follower WHERE record_id = ${p.recordId}`);
    return recipients(tx, p.workspaceId, f.map((x) => x.principal_id).filter((id) => id !== replyTo && (!p.to || id === p.to)));
  });
  if (!who.length) return 0;
  if (who.length > 1) {
    await withCommandTx(async (tx) => { for (const r of who) await enqueue(tx, { ...p, to: r.actor.principalId }); });
    return 0;
  }
  // The canonical portal host, re-checked first, else BASE_URL.
  for (;;) {
    const o = await withReadSnapshot((tx) => canonicalPortalOrigin(tx, p.workspaceId));
    if (!o.hostId || (await recheckPortalHost(o.hostId))) break;
  }
  const ctx = await withReadSnapshot(async (tx) => {
    const settings = await portalSettings(tx, p.workspaceId);
    return { firm: await portalFirmName(tx, p.workspaceId, settings), origin: (await canonicalPortalOrigin(tx, p.workspaceId)).origin, words: settings.words };
  });
  const told: Array<{ actor: PortalActor; mail: MailMessage }> = [];
  for (const r of who) {
    const m = await messageFor(p, r.actor, ctx);
    if (m) told.push({ actor: r.actor, mail: m });
  }
  // The portal reads a notice only on its own copy of the comment or of the change's history rows, so it
  // shows exactly while that copy does.
  if (told.length)
    await withCommandTx(async (tx) => {
      const who = sql`${`{${told.map((t) => t.actor.principalId).join(",")}}`}::uuid[]`;
      const added = await rows<{ principal_id: Id }>(tx, p.kind === "status"
        ? sql`
          INSERT INTO portal_notice (principal_id, event_id, record_id, workspace_id)
          SELECT unnest(${who}), ${p.eventId}, ${p.recordId}, ${p.workspaceId}
          ON CONFLICT DO NOTHING RETURNING principal_id`
        : sql`
          INSERT INTO portal_notice (principal_id, comment_id, record_id, workspace_id)
          SELECT unnest(${who}), ${p.commentId}, ${p.recordId}, ${p.workspaceId}
          ON CONFLICT DO NOTHING RETURNING principal_id`);
      if (added.length) await reproject(tx, [p.recordId], { history: "incremental", notices: p.kind === "status" });
    });
  for (const t of told) if (!(await sendMail(t.mail)).sent) return 0;
  return told.length;
}

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]!);
// eslint-disable-next-line no-control-regex
const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 200);

function message(to: string, subject: string, paragraphs: string[], url: string, ctx: { firm: string; words: PortalWordsSetting }, emailType: "portal_status" | "portal_reply" | "portal_message"): MailMessage {
  const { firm, words } = ctx;
  const where = `${firm ? `${firm}'s` : "your"} ${portalInSentence(words)}`;
  const tail = emailType !== "portal_reply"
    ? `You get this because you follow this in ${where}. Open it there to stop following.`
    : `You get this because you commented on this in ${where}.`;
  // Clients answer the email itself, and nobody on the record would ever see it.
  const answer = emailType === "portal_status" ? "" : "To answer, write there: a reply to this email isn't added to it. ";
  const open = `Open it in your ${portalShort(words)}`;
  const signoff = words.signoff ? [words.signoff] : [];
  return {
    to, emailType, subject: oneLine(subject),
    ...(emailType !== "portal_reply" ? { headers: unsubscribeHeaders(url) } : {}),
    text: `${paragraphs.join("\n\n")}\n\n${open}: ${url}\n\n${signoff.map((x) => `${x}\n\n`).join("")}${answer}${tail}`,
    html: `${paragraphs.map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("")}<p><a href="${esc(url)}">${esc(open)}</a></p>${signoff.map((x) => `<p>${esc(x).replace(/\n/g, "<br>")}</p>`).join("")}<p style="color:#6b6b6b;font-size:13px">${esc(answer + tail)}</p>`,
  };
}

// On globalThis: registered from instrumentation and from the worker, each bundle's copy sees one.
const g = globalThis as unknown as { __sechuraPortalNotifyHook?: () => void };

export function registerPortalNotifyHook(): void {
  g.__sechuraPortalNotifyHook ??= registerWriteHook(portalNotifyHook);
}
