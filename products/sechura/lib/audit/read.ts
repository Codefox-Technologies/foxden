import { activityAnswer, activityPosition, type ActivityRow } from "@codefox/shared/contracts/activity-rows.ts";
import { sql, type SQL } from "drizzle-orm";
import { decodeCursor, encodeCursor } from "@codefox/shared/list/cursor.ts";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { canReadRecord, recordAccessView } from "@/lib/access/decision";
import { loadTypeDefs } from "@/lib/core/defs";
import { DomainError } from "@/lib/core/errors";
import { loadRecords } from "@/lib/core/records/rows";
import type { VoterChannel } from "@/lib/core/approvals/approvals";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import type { DetailValue } from "./security";

/**
 * The audit log's one read service, for admins only: every append-only record Sechura keeps, newest first.
 * The sharing ladder holds (private excludes admins): an event on a board or record the reader can't read
 * shows only THAT something happened (when, who, what kind), with its target withheld: no name, id, title,
 * value or proposal summary.
 * Vote comments and record values are never shown to anyone here.
 * Each source is a branch with its own ORDER BY and LIMIT, so every page is a handful of index scans.
 */
export const AUDIT_SOURCES = ["security", "records", "config", "approvals", "automations", "secrets", "public_links", "scim", "ai", "teams"] as const;
export type AuditSource = (typeof AUDIT_SOURCES)[number];
/**
 * Must hold every Channel of lib/core/types.ts. `portal` is a client contact's own act; `link` a vote cast
 * through an emailed approval link.
 */
export const AUDIT_CHANNELS = ["ui", "api_key", "oauth", "suite", "agent", "automation", "internal", "public", "scim", "portal", "link"] as const;
/** A channel added to `Channel` or `VoterChannel` and not here fails to compile on this line. */
const EVERY_CHANNEL: [Exclude<VoterChannel, (typeof AUDIT_CHANNELS)[number]>] extends [never] ? true : never = true;
void EVERY_CHANNEL;
export const AUDIT_PERIODS = { "24h": 1, "7d": 7, "30d": 30, "90d": 90, "1y": 365 } as const;
export type AuditPeriod = keyof typeof AUDIT_PERIODS;

/** Ties at the same instant: a higher rank comes first. */
const RANK: Record<AuditSource, number> = { security: 7, records: 6, config: 5, approvals: 4, automations: 3, secrets: 2, public_links: 1, scim: 0, ai: -1, teams: -2 };

/**
 * A directory's successful reads are routine traffic (a full sync is thousands): the SCIM page shows them
 * on request.
 */
const SCIM_READS = ["users.list", "users.get", "groups.list", "groups.get"];

/** Effects that leave the workspace. */
const SENT_EFFECTS = ["send_email", "call_webhook", "notify", "send_form", "create_signature_document"];

export interface AuditFilter {
  source?: AuditSource;
  actorId?: Id;
  channel?: string;
  since?: Date;
  until?: Date;
}

export type TargetKind = "record" | "proposal" | "automation" | "link" | "principal" | "secret" | "team" | "other";

export interface AuditEventView {
  /** Stable and opaque: `<source>:<id>`. */
  id: string;
  at: Date;
  source: AuditSource;
  /** `noun.past_tense_verb`, e.g. `record.updated`, `sign_in.failed`. */
  action: string;
  actor: { id: Id; name: string; kind: string } | null;
  channel: string | null;
  target: { kind: TargetKind; id: Id | null; label: string; href: string | null } | null;
  /** It happened where the reader can't see: the target is withheld. */
  private: boolean;
  detail: Record<string, DetailValue>;
  ip: string | null;
}

export interface AuditPage { events: AuditEventView[]; nextCursor: string | null }

export const AUDIT_PAGE = 50;
const MAX_PAGE = 1000;

/** An admin member, active, through the app or a credential they hold. Agents never. */
export function canReadAudit(actor: Actor): boolean {
  const p = actor.principal;
  return p.kind === "member" && p.role === "admin" && !p.deactivatedAt && ["ui", "api_key", "oauth", "suite"].includes(actor.channel);
}

export function requireAuditReader(actor: Actor): void {
  if (!canReadAudit(actor)) throw new DomainError("forbidden", "Only a manager can read the audit log.");
}

const badCursor = () => new DomainError("validation", "That page link is out of date. Start from the newest events.", { field: "cursor" });

interface Position { k: string; rank: number; nid: string }

function position(raw: string | null | undefined): Position | null {
  if (!raw) return null;
  const c = decodeCursor(raw);
  if (c === "invalid" || c === null || c.k === null) throw badCursor();
  const at = c.id.indexOf(":");
  const src = c.id.slice(0, at) as AuditSource;
  const nid = c.id.slice(at + 1);
  if (at < 1 || !(src in RANK) || !/^[A-Za-z0-9:_.-]{1,200}$/.test(nid)) throw badCursor();
  if ((src === "security" || src === "records") && !/^\d{1,20}$/.test(nid)) throw badCursor();
  return { k: c.k, rank: RANK[src], nid };
}

interface Raw {
  src: AuditSource; nid: string; k: string; at: unknown; action: string; actor_id: Id | null; channel: string | null;
  board_id: Id | null; record_id: Id | null; ref: string | null; extra: Record<string, unknown> | null; ip: string | null;
}

/** One branch of the union: its columns, its table, and the per-source filters already known. */
interface Branch {
  src: AuditSource;
  select: SQL; from: SQL; where: SQL[];
  at: SQL; nid: SQL; actor: SQL; channel: SQL; action: SQL; localOnly?: boolean;
  /** A bigint id that orders like `nid`: keyset and ORDER BY use it natively. */
  numeric?: SQL;
}

const COLS = (src: AuditSource, nid: SQL, at: SQL, action: SQL, actor: SQL, channel: SQL, board: SQL, record: SQL, ref: SQL, extra: SQL, ip: SQL) => sql`
  ${src}::text AS src, ${nid} AS nid, to_char(${at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS k, ${at} AS at,
  ${action}::text AS action, ${actor}::uuid AS actor_id, ${channel}::text AS channel, ${board}::uuid AS board_id,
  ${record}::uuid AS record_id, ${ref}::text AS ref, ${extra}::jsonb AS extra, ${ip}::text AS ip`;

const pad = (col: SQL) => sql`lpad(${col}::text, 20, '0')`;
const NULL = sql`NULL`;

function branches(ws: Id): Branch[] {
  const b = (src: AuditSource, parts: Omit<Branch, "src" | "select"> & { board: SQL; record: SQL; ref: SQL; extra: SQL; ip: SQL }): Branch => ({
    src, ...parts,
    select: COLS(src, parts.nid, parts.at, parts.action, parts.actor, parts.channel, parts.board, parts.record, parts.ref, parts.extra, parts.ip),
  });
  return [
    b("security", {
      from: sql`security_event s`, where: [sql`s.workspace_id = ${ws}`],
      at: sql`s.at`, nid: pad(sql`s.id`), numeric: sql`s.id`, actor: sql`s.actor_id`, channel: sql`s.channel`,
      action: sql`s.kind`, board: NULL, record: NULL, ref: sql`s.subject_id`,
      extra: sql`jsonb_build_object('subjectRef', s.subject_ref, 'detail', s.detail)`, ip: sql`s.ip`,
    }),
    b("records", {
      from: sql`record_event e`, where: [sql`e.workspace_id = ${ws}`, sql`(e.kind <> 'time_logged' OR e.cause_ref IS NULL OR e.cause_ref NOT LIKE 'timer:%')`],
      at: sql`e.created_at`, nid: pad(sql`e.id`), numeric: sql`e.id`, actor: sql`e.principal_id`, channel: sql`e.channel`,
      action: sql`'record.' || e.kind`, board: sql`e.board_id`, record: sql`e.record_id`, ref: NULL,
      extra: sql`jsonb_build_object('cause', e.cause)`, ip: NULL,
    }),
    b("config", {
      from: sql`config_proposal cp`, where: [sql`cp.workspace_id = ${ws}`],
      at: sql`cp.created_at`, nid: sql`'p:' || cp.id || ':' || lpad(cp.version::text, 6, '0')`, actor: sql`cp.proposer_id`, channel: sql`cp.channel`,
      action: sql`'config.proposed'`, board: NULL, record: NULL, ref: NULL,
      extra: proposalExtra(sql`cp`, sql`NULL::bigint`), ip: NULL,
    }),
    b("config", {
      from: sql`config_approval ca JOIN config_proposal cp ON cp.id = ca.proposal_id AND cp.version = ca.version`, where: [sql`cp.workspace_id = ${ws}`],
      at: sql`ca.decided_at`, nid: sql`'a:' || ca.proposal_id || ':' || lpad(ca.version::text, 6, '0') || ':' || ca.approver_id`,
      actor: sql`ca.approver_id`, channel: sql`ca.channel`,
      action: sql`'config.approved'`, board: NULL, record: NULL, ref: NULL, extra: proposalExtra(sql`cp`, sql`NULL::bigint`), ip: NULL,
    }),
    b("config", {
      from: sql`config_revision cr JOIN config_proposal cp ON cp.id = cr.proposal_id AND cp.version = cr.proposal_version`, where: [sql`cr.workspace_id = ${ws}`],
      at: sql`cr.applied_at`, nid: sql`'r:' || lpad(cr.revision::text, 20, '0')`, actor: sql`cr.applied_by`, channel: sql`cr.channel`,
      action: sql`'config.applied'`, board: NULL, record: NULL, ref: NULL, extra: proposalExtra(sql`cp`, sql`cr.revision`), ip: NULL,
    }),
    b("approvals", {
      from: sql`approval a JOIN approval_policy ap ON ap.id = a.policy_id`, where: [sql`a.workspace_id = ${ws}`],
      at: sql`a.created_at`, nid: sql`'q:' || a.id`, actor: sql`a.requested_by`, channel: sql`CASE WHEN a.run_id IS NOT NULL THEN 'automation' END`,
      action: sql`'approval.requested'`, board: NULL, record: sql`a.record_id`, ref: sql`a.id`,
      extra: sql`jsonb_build_object('policy', ap.name)`, ip: NULL,
    }),
    b("approvals", {
      from: sql`approval_vote v JOIN approval a ON a.id = v.approval_id JOIN approval_policy ap ON ap.id = a.policy_id`, where: [sql`a.workspace_id = ${ws}`],
      at: sql`v.created_at`, nid: sql`'v:' || v.id`, actor: sql`v.voter_id`, channel: sql`v.channel`,
      action: sql`'approval.voted'`, board: NULL, record: sql`a.record_id`, ref: sql`a.id`,
      extra: sql`jsonb_build_object('policy', ap.name, 'decision', v.decision, 'onBehalfOf', v.on_behalf_of, 'viaLink', v.via_link)`, ip: NULL,
    }),
    b("automations", {
      localOnly: true, from: sql`effect f JOIN automation_run r ON r.id = f.run_id JOIN automation au ON au.id = r.automation_id`,
      where: [sql`f.workspace_id = ${ws}`, sql`f.state IN ('sent', 'succeeded', 'failed', 'uncertain')`,
        sql`f.action_kind = ANY(ARRAY[${sql.join(SENT_EFFECTS.map((k) => sql`${k}`), sql`, `)}]::text[])`],
      at: sql`f.created_at`, nid: sql`'e:' || f.id`, actor: sql`au.service_principal_id`, channel: sql`'automation'`,
      action: sql`'effect.sent'`, board: NULL, record: sql`r.record_id`, ref: sql`au.id`,
      extra: sql`jsonb_build_object('action', f.action_kind, 'state', f.state, 'attempts', f.attempts, 'automation', au.name, 'automationKey', au.key)`, ip: NULL,
    }),
    b("secrets", {
      from: sql`secret_access x`, where: [sql`x.workspace_id = ${ws}`],
      at: sql`x.at`, nid: sql`'s:' || x.id`, actor: sql`x.actor_id`, channel: sql`x.channel`,
      action: sql`'secret.' || x.action`, board: NULL, record: NULL, ref: NULL,
      extra: sql`jsonb_build_object('kind', x.subject_kind, 'subject', x.subject)`, ip: NULL,
    }),
    b("public_links", {
      from: sql`public_link l JOIN board_view bv ON bv.id = l.view_id`, where: [sql`l.workspace_id = ${ws}`],
      at: sql`l.created_at`, nid: sql`'c:' || l.id`, actor: sql`l.created_by`, channel: sql`'ui'`,
      action: sql`'public_link.created'`, board: sql`l.board_id`, record: NULL, ref: sql`l.id`,
      extra: sql`jsonb_build_object('view', bv.name)`, ip: NULL,
    }),
    b("public_links", {
      from: sql`public_link l JOIN board_view bv ON bv.id = l.view_id`, where: [sql`l.workspace_id = ${ws}`, sql`l.revoked_at IS NOT NULL`],
      at: sql`l.revoked_at`, nid: sql`'r:' || l.id`, actor: sql`l.revoked_by`, channel: sql`'ui'`,
      action: sql`'public_link.revoked'`, board: sql`l.board_id`, record: NULL, ref: sql`l.id`,
      extra: sql`jsonb_build_object('view', bv.name)`, ip: NULL,
    }),
    b("public_links", {
      from: sql`public_link_access pa JOIN public_link l ON l.id = pa.link_id JOIN board_view bv ON bv.id = l.view_id`, where: [sql`pa.workspace_id = ${ws}`],
      at: sql`pa.at`, nid: sql`'o:' || lpad(pa.id::text, 20, '0')`, actor: NULL, channel: sql`'public'`,
      action: sql`'public_link.opened'`, board: sql`l.board_id`, record: NULL, ref: sql`l.id`,
      extra: sql`jsonb_build_object('view', bv.name, 'outcome', pa.outcome, 'recordNumber', pa.record_number, 'userAgent', pa.user_agent)`, ip: sql`pa.ip`,
    }),
    b("scim", {
      from: sql`scim_event se LEFT JOIN scim_token st ON st.id = se.token_id`,
      where: [sql`se.workspace_id = ${ws}`,
        sql`NOT (se.outcome = 'ok' AND se.action = ANY(ARRAY[${sql.join(SCIM_READS.map((a) => sql`${a}`), sql`, `)}]::text[]))`],
      at: sql`se.at`, nid: sql`se.id::text`, actor: sql`se.actor_id`, channel: sql`se.channel`,
      action: sql`'scim.' || se.action`, board: NULL, record: NULL, ref: sql`se.target_id`,
      extra: sql`jsonb_build_object('outcome', se.outcome, 'reason', se.reason, 'targetType', se.target_type, 'tokenId', se.token_id,
        'token', st.label, 'changed', se.detail->'changed',
        'targetName', CASE se.target_type WHEN 'group' THEN (SELECT t.name FROM team t WHERE t.id = se.target_id)
                                          WHEN 'token' THEN (SELECT tt.label FROM scim_token tt WHERE tt.id = se.target_id) END)`,
      ip: sql`se.ip`,
    }),
    // Ids, codes and counts only, never a prompt or an output. A call about a record names it through the
    // ladder.
    b("ai", {
      from: sql`ai_call c`, where: [sql`c.workspace_id = ${ws}`],
      at: sql`c.created_at`, nid: sql`'c:' || c.id`, actor: sql`c.principal_id`, channel: sql`c.channel`,
      action: sql`'ai.called'`, board: uuidRef(sql`c.refs->>'boardId'`), record: uuidRef(sql`c.refs->>'recordId'`), ref: NULL,
      extra: sql`jsonb_build_object('feature', c.feature, 'tier', c.tier, 'outcome', c.outcome, 'evaluated', c.evaluated)`, ip: NULL,
    }),
    // One row a UTC day per feature and reason, placed at its newest refusal.
    b("ai", {
      localOnly: true, from: sql`ai_refusal_count n`, where: [sql`n.workspace_id = ${ws}`],
      at: sql`n.last_at`, nid: sql`'n:' || to_char(n.day, 'YYYY-MM-DD') || ':' || n.feature || ':' || n.reason`, actor: NULL, channel: NULL,
      action: sql`'ai.refused'`, board: NULL, record: NULL, ref: NULL,
      extra: sql`jsonb_build_object('feature', n.feature, 'reason', n.reason, 'refused', n.refused, 'day', to_char(n.day, 'YYYY-MM-DD'))`, ip: NULL,
    }),
    // Teams hold no record content.
    b("teams", {
      from: sql`team_event te JOIN team t ON t.id = te.team_id`, where: [sql`te.workspace_id = ${ws}`],
      at: sql`te.at`, nid: sql`'t:' || te.id`, actor: sql`te.actor_id`, channel: sql`te.channel`,
      action: sql`'team.' || te.action`, board: NULL, record: NULL, ref: sql`te.team_id`,
      extra: sql`jsonb_build_object('team', t.name, 'principalId', te.principal_id, 'from', te.detail->>'from', 'to', te.detail->>'to')`, ip: NULL,
    }),
  ];
}

/** A ledger ref as a uuid, or NULL: refs hold ids only, but not every id is a uuid (a brief's is not). */
function uuidRef(text: SQL): SQL {
  return sql`CASE WHEN ${text} ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (${text})::uuid END`;
}

function proposalExtra(cp: SQL, revision: SQL): SQL {
  return sql`jsonb_build_object('summary', ${cp}.summary, 'first', ${cp}.review->'changes'->0->>'text', 'risk', ${cp}.risk, 'proposalKind', ${cp}.kind, 'version', ${cp}.version,
    'changes', jsonb_array_length(COALESCE(${cp}.review->'changes', '[]'::jsonb)), 'revision', ${revision}, 'proposerId', ${cp}.proposer_id,
    'boardIds', to_jsonb(${cp}.board_ids), 'newPrivateOwner', to_jsonb(${cp}.new_private_owner), 'newPrivateUnowned', ${cp}.new_private_unowned)`;
}

/** One index-ordered branch per source, newest first. */
function branchQuery(br: Branch, filter: AuditFilter, pos: Position | null, limit: number): SQL {
  const rank = RANK[br.src];
  const where = [...br.where];
  if (filter.actorId) where.push(sql`${br.actor} = ${filter.actorId}::uuid`);
  if (filter.channel) where.push(sql`${br.channel} = ${filter.channel}`);
  if (filter.since) where.push(sql`${br.at} >= ${filter.since.toISOString()}::timestamptz`);
  if (filter.until) where.push(sql`${br.at} < ${filter.until.toISOString()}::timestamptz`);
  if (pos) {
    const k = sql`${pos.k}::timestamptz`;
    if (rank > pos.rank) where.push(sql`${br.at} < ${k}`);
    else if (rank < pos.rank) where.push(sql`${br.at} <= ${k}`);
    else if (br.numeric) where.push(sql`${br.at} <= ${k} AND (${br.at}, ${br.numeric}) < (${k}, ${BigInt(pos.nid).toString()}::bigint)`);
    else where.push(sql`${br.at} <= ${k} AND (${br.at} < ${k} OR (${br.nid}) COLLATE "C" < ${pos.nid})`);
  }
  const order = br.numeric ? sql`${br.at} DESC, ${br.numeric} DESC` : sql`${br.at} DESC, (${br.nid}) COLLATE "C" DESC`;
  return sql`(SELECT ${br.select} FROM ${br.from} WHERE ${sql.join(where, sql` AND `)} ORDER BY ${order} LIMIT ${limit})`;
}

export async function listAuditEvents(
  tx: Tx, reader: Actor, filter: AuditFilter, page: { cursor?: string | null; limit?: number } = {},
): Promise<AuditPage> {
  requireAuditReader(reader);
  const limit = Math.min(Math.max(Math.trunc(page.limit ?? AUDIT_PAGE), 1), MAX_PAGE);
  const pos = position(page.cursor);
  const chosen = branches(reader.principal.workspaceId).filter((b) => !filter.source || b.src === filter.source);
  const union = sql.join(chosen.map((b) => branchQuery(b, filter, pos, limit + 1)), sql` UNION ALL `);
  const raw = await rows<Raw>(tx, sql`
    SELECT * FROM (${union}) u
    ORDER BY u.at DESC, CASE u.src ${sql.join(AUDIT_SOURCES.map((s) => sql`WHEN ${s} THEN ${RANK[s]}`), sql` `)} END DESC, u.nid COLLATE "C" DESC
    LIMIT ${limit + 1}`);
  const more = raw.length > limit;
  const shown = raw.slice(0, limit);
  const events = await present(tx, reader, shown);
  const last = shown[shown.length - 1];
  return { events, nextCursor: more && last ? encodeCursor({ k: last.k, id: `${last.src}:${last.nid}` }) : null };
}

interface Who { id: Id; name: string; kind: string; automationId: Id | null }

const HIDDEN = {
  record: "A record on a private board",
  unreadable: "A record you can't open",
  automation: "An automation on a private board",
  change: "A change on a private board",
  link: "A link on a private board",
} as const;

async function present(tx: Tx, reader: Actor, raw: Raw[]): Promise<AuditEventView[]> {
  if (!raw.length) return [];
  const scope = await loadAccessScope(tx, reader);
  const aboutPerson = (r: Raw) => (r.src === "security" || (r.src === "scim" && r.extra?.targetType === "user")) && isUuid(r.ref ?? "");
  const teamPerson = (r: Raw) => (r.src === "teams" && typeof r.extra?.principalId === "string" ? r.extra.principalId : null);
  const people = await principals(tx, raw.flatMap((r) => [r.actor_id, aboutPerson(r) ? r.ref : null, teamPerson(r)]));
  const autoIds = new Set<Id>();
  for (const w of people.values()) if (w.automationId) autoIds.add(w.automationId);
  for (const r of raw) if (r.src === "automations" && r.ref) autoIds.add(r.ref);
  const openAutomations = await wholeScope(tx, scope, [...autoIds]);
  const recs = await readableRecords(tx, scope, raw.flatMap((r) => (r.record_id ? [r.record_id] : [])));

  const actorOf = (id: Id | null): AuditEventView["actor"] => {
    const w = id ? people.get(id) : undefined;
    if (!w) return null;
    if (w.kind === "automation") return { id: w.id, kind: w.kind, name: !w.automationId ? "System" : openAutomations.has(w.automationId) ? w.name : "An automation" };
    return { id: w.id, kind: w.kind, name: w.name };
  };
  const boardOpen = (id: Id | null) => !!id && scope.grants.has(id);
  const boardPrivate = (id: Id | null) => !!id && scope.boards.get(id)?.visibility === "private" && !scope.grants.has(id);

  return raw.map((r): AuditEventView => {
    const x = r.extra ?? {};
    const base = {
      id: `${r.src}:${r.nid}`, at: toDate(r.at)!, source: r.src, action: r.action,
      actor: actorOf(r.actor_id), channel: r.channel, ip: r.ip ?? null,
    };
    const hidden = (label: string, detail: AuditEventView["detail"] = {}): AuditEventView =>
      ({ ...base, private: true, target: { kind: "other", id: null, label, href: null }, detail });
    /** Shown only if the record is readable now AND its board (when the event names one) is. */
    const recordTarget = (recordId: Id, eventBoard: Id | null, detail: AuditEventView["detail"]): AuditEventView => {
      const rec = recs.get(recordId);
      if (!rec || (eventBoard && !boardOpen(eventBoard)))
        return hidden(boardPrivate(eventBoard) || recs.privateIds.has(recordId) ? HIDDEN.record : HIDDEN.unreadable, pick(detail, ["cause", "decision"]));
      return { ...base, private: false, target: { kind: "record", id: recordId, label: `${rec.displayId} ${rec.title}`, href: `/records/${recordId}` }, detail };
    };

    switch (r.src) {
      case "security": {
        const subject = r.ref && isUuid(r.ref) && r.ref !== r.actor_id ? people.get(r.ref) : undefined;
        const ref = typeof x.subjectRef === "string" ? x.subjectRef : null;
        const target = subject
          ? { kind: "principal" as const, id: subject.id, label: subject.name, href: null }
          : ref ? { kind: "other" as const, id: null, label: ref, href: null } : null;
        return { ...base, private: false, target, detail: flat(x.detail) };
      }
      case "records": {
        const board = r.board_id ? scope.boards.get(r.board_id) : undefined;
        const detail: AuditEventView["detail"] = {};
        if (board) detail.board = board.name;
        if (x.cause !== "command") detail.cause = x.cause as string;
        return recordTarget(r.record_id!, r.board_id, detail);
      }
      case "approvals":
        return recordTarget(r.record_id!, null, {
          policy: x.policy as string,
          ...(r.action === "approval.voted" ? { decision: x.decision as string, ...(x.viaLink ? { viaLink: true } : {}) } : {}),
        });
      case "automations": {
        const autoId = r.ref!;
        if (!openAutomations.has(autoId)) return hidden(HIDDEN.automation, pick(flat(x), ["action", "state"]));
        const detail = pick(flat(x), ["action", "state", "attempts"]);
        if (r.record_id) {
          const rec = recs.get(r.record_id);
          if (!rec) return hidden(recs.privateIds.has(r.record_id) ? HIDDEN.record : HIDDEN.unreadable, pick(detail, ["action", "state"]));
          detail.record = `${rec.displayId} ${rec.title}`;
        }
        return { ...base, private: false, target: { kind: "automation", id: autoId, label: String(x.automation), href: `/automations/${String(x.automationKey)}` }, detail };
      }
      case "config": {
        if (!proposalVisible(reader, scope, x)) return hidden(HIDDEN.change);
        const detail: AuditEventView["detail"] = { risk: x.risk as string, changes: x.changes as number };
        if (x.proposalKind === "rollback") detail.rollback = true;
        if (x.revision !== null && x.revision !== undefined) detail.revision = Number(x.revision);
        const more = Number(x.changes) > 1 ? ` and ${Number(x.changes) - 1} more` : "";
        const label = (x.summary as string | null) || (x.first ? `${String(x.first)}${more}` : `A change set (version ${x.version})`);
        return { ...base, private: false, target: { kind: "proposal", id: null, label, href: "/settings/changes" }, detail };
      }
      case "secrets":
        return { ...base, private: false, target: { kind: "secret", id: null, label: String(x.subject), href: null }, detail: { kind: x.kind as string } };
      case "public_links": {
        if (!boardOpen(r.board_id)) return hidden(HIDDEN.link, r.action === "public_link.opened" ? { outcome: x.outcome as string } : {});
        const board = scope.boards.get(r.board_id!)!;
        const detail: AuditEventView["detail"] = r.action === "public_link.opened"
          ? { outcome: x.outcome as string, ...(x.recordNumber != null ? { recordNumber: Number(x.recordNumber) } : {}), ...(x.userAgent ? { userAgent: String(x.userAgent).slice(0, 200) } : {}) }
          : {};
        return { ...base, private: false, target: { kind: "link", id: r.ref, label: `${board.name} · ${String(x.view)}`, href: `/b/${board.key}` }, detail };
      }
      case "scim": {
        // A token acts for the directory (its label names the identity provider); a `ui` row is the admin who acted.
        const actor = base.actor ?? (typeof x.tokenId === "string" ? { id: x.tokenId, kind: "scim_token", name: `SCIM token “${String(x.token)}”` } : null);
        const person = x.targetType === "user" && r.ref ? people.get(r.ref) : undefined;
        const target = person
          ? { kind: "principal" as const, id: person.id, label: person.name, href: null }
          : typeof x.targetName === "string" ? { kind: "other" as const, id: null, label: x.targetName, href: null } : null;
        const detail: AuditEventView["detail"] = { outcome: x.outcome as string };
        if (typeof x.reason === "string") detail.reason = x.reason;
        if (Array.isArray(x.changed) && x.changed.length) detail.changed = x.changed.map(String).join(", ");
        return { ...base, actor, private: false, target, detail };
      }
      case "ai": {
        const detail = pick(flat(x), r.action === "ai.refused" ? ["feature", "reason", "refused", "day"] : ["feature", "tier", "outcome", "evaluated"]);
        if (!r.record_id) return { ...base, private: false, target: null, detail };
        // The ladder withholds the record; the call's own facts (feature, tier, outcome) name nothing of it.
        const shown = recordTarget(r.record_id, r.board_id, detail);
        return shown.private ? { ...shown, detail } : shown;
      }
      case "teams": {
        const detail: AuditEventView["detail"] = {};
        const person = teamPerson(r) ? people.get(teamPerson(r)!) : undefined;
        if (person) detail.person = person.name;
        if (typeof x.from === "string") detail.from = x.from;
        if (typeof x.to === "string") detail.to = x.to;
        return { ...base, private: false, target: { kind: "team", id: r.ref, label: String(x.team), href: `/settings/teams/${r.ref}` }, detail };
      }
    }
  });
}

function flat(v: unknown): AuditEventView["detail"] {
  const out: AuditEventView["detail"] = {};
  if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
    if (x === null || typeof x === "string" || typeof x === "number" || typeof x === "boolean") out[k] = x;
  }
  return out;
}

function pick(d: AuditEventView["detail"], keys: string[]): AuditEventView["detail"] {
  return Object.fromEntries(keys.filter((k) => d[k] !== undefined).map((k) => [k, d[k]!]));
}

async function principals(tx: Tx, ids: Array<Id | null>): Promise<Map<Id, Who>> {
  const want = [...new Set(ids.filter((i): i is Id => !!i && isUuid(i)))];
  if (!want.length) return new Map();
  const r = await rows<{ id: Id; name: string; kind: string; automation_id: Id | null }>(tx, sql`
    SELECT p.id, p.name, p.kind, a.id AS automation_id FROM principal p LEFT JOIN automation a ON a.service_principal_id = p.id
    WHERE p.id = ANY(ARRAY[${sql.join(want.map((i) => sql`${i}`), sql`, `)}]::uuid[])`);
  return new Map(r.map((x) => [x.id, { id: x.id, name: x.name, kind: x.kind, automationId: x.automation_id }]));
}

/** Automations whose every scope board the reader can read: their names are no board's secret. */
async function wholeScope(tx: Tx, scope: AccessScope, ids: Id[]): Promise<Set<Id>> {
  if (!ids.length) return new Set();
  const r = await rows<{ automation_id: Id; board_id: Id }>(tx, sql`
    SELECT automation_id, board_id FROM automation_grant
    WHERE scope AND automation_id = ANY(ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[])`);
  const out = new Set(ids);
  for (const g of r) if (!scope.grants.has(g.board_id)) out.delete(g.automation_id);
  return out;
}

type Readable = Map<Id, { displayId: string; title: string }> & { privateIds: Set<Id> };

/** The records the reader can read now (the yes/no form of the read decision), and which of the rest sit on a private board. */
async function readableRecords(tx: Tx, scope: AccessScope, ids: Id[]): Promise<Readable> {
  const out = new Map() as Readable;
  out.privateIds = new Set();
  const want = [...new Set(ids.filter(isUuid))];
  if (!want.length) return out;
  const types = await rows<{ id: Id; object_type_id: Id }>(tx, sql`
    SELECT id, object_type_id FROM record_index
    WHERE workspace_id = ${scope.actor.principal.workspaceId} AND id = ANY(ARRAY[${sql.join(want.map((i) => sql`${i}`), sql`, `)}]::uuid[])`);
  const byType = new Map<Id, Id[]>();
  for (const t of types) byType.set(t.object_type_id, [...(byType.get(t.object_type_id) ?? []), t.id]);
  for (const [typeId, recordIds] of byType) {
    const defs = await loadTypeDefs(tx, typeId);
    for (const l of await loadRecords(tx, defs, recordIds)) {
      if (canReadRecord(scope, recordAccessView(defs, l.row))) out.set(l.row.id, { displayId: l.row.displayId, title: l.row.title });
      else if (scope.boards.get(l.row.boardId)?.visibility === "private") out.privateIds.add(l.row.id);
    }
  }
  return out;
}

/**
 * Must match `canSee` in lib/changesets/proposals.ts: a change set that touches a private board (or
 * creates one with a named owner) is its owner's alone, and its proposer's; one that creates an unowned
 * private board is an admin's.
 */
function proposalVisible(reader: Actor, scope: AccessScope, x: Record<string, unknown>): boolean {
  const me = reader.principal.id;
  if (x.proposerId === me) return true;
  const owners = new Set<Id>();
  for (const id of (x.boardIds as Id[] | null) ?? []) {
    const b = scope.boards.get(id);
    if (b?.visibility === "private") owners.add(b.ownerId);
  }
  for (const o of (x.newPrivateOwner as Id[] | null) ?? []) owners.add(o);
  if (owners.size) return [...owners].every((o) => o === me);
  return true; // an admin reads every other change set, an unowned private board's included
}

/** Admin gets immutable event keys only: a refusal counter and a changing effect state stay local. */
export function suiteActivity(after: string | null, limit: number) {
  const pos = activityPosition(after);
  return withReadSnapshot(async (tx) => {
    const ws = await one<{ id: string }>(tx, sql`SELECT id FROM workspace ORDER BY created_at LIMIT 1`);
    if (!ws) return activityAnswer([]);
    const parts = branches(ws.id).filter((b) => !b.localOnly).map((b) => {
      const id = sql`${b.src}::text || ':' || ${b.nid}`;
      const where = [...b.where];
      if (pos) where.push(sql`(${b.at}, ${id}) > (${pos.at}::timestamptz, ${pos.id}::text)`);
      return sql`(SELECT ${id} AS id, ${b.at} AS at, ${b.action}::text AS action,
                    ${b.actor}::uuid AS actor, ${b.channel}::text AS channel
                  FROM ${b.from} WHERE ${sql.join(where, sql` AND `)}
                  ORDER BY 2, 1 LIMIT ${limit})`;
    });
    const data = await rows<ActivityRow & Record<string, unknown>>(tx, sql`
      SELECT e.id, e.at, to_char(e.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS key,
        e.action, e.actor AS "actorRef",
        CASE WHEN p.kind = 'agent' THEN 'agent'
             WHEN e.channel = 'api_key' THEN 'key'
             WHEN p.kind = 'client' OR e.channel IN ('portal','public','link') THEN 'outsider'
             WHEN p.kind IN ('member','guest') THEN 'person'
             ELSE 'system' END AS "actorKind"
      FROM (${sql.join(parts, sql` UNION ALL `)}) e
      LEFT JOIN principal p ON p.id = e.actor
      ORDER BY e.at, e.id LIMIT ${limit}`);
    return activityAnswer(data.map((row) => ({ ...row, at: toDate(row.at)! })));
  });
}
