import { sql } from "drizzle-orm";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { decodeCursor, encodeCursor } from "@codefox/shared/list/cursor.ts";
import type { Actor } from "@/lib/access/actor";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { rows, toDate, type Tx } from "@/lib/db/tx";
import { recordSecurityEvent, type DetailValue } from "./security";

/**
 * A person's own security activity. Leak rule: a reader gets only rows whose SUBJECT is themselves, of
 * these kinds, whatever the actor. A session is ended only by its own person, from the app.
 */
export const OWN_KINDS = [
  "sign_in.succeeded", "sign_in.failed", "reauth.confirmed", "session.signed_out", "session.revoked",
  "api_key.created", "api_key.revoked", "api_key.updated", "break_glass.set", "break_glass.cleared",
] as const;

export interface OwnEventView {
  id: string;
  at: Date;
  action: string;
  /** Who did it: "you", someone else (an admin revoking your key), or nobody signed in. */
  by: { you: true } | { you: false; name: string } | null;
  channel: string | null;
  detail: Record<string, DetailValue>;
  ip: string | null;
  userAgent: string | null;
}

export interface OwnSession {
  id: string; method: string; ip: string | null; userAgent: string | null;
  signedInAt: Date; confirmedAt: Date; expiresAt: Date; current: boolean;
}

export const OWN_PAGE = 50;

/** Members, guests and agents read their own; a deactivated principal reads nothing. */
function requireOwnReader(actor: Actor): void {
  const p = actor.principal;
  if (p.deactivatedAt || (p.kind !== "member" && p.kind !== "guest" && p.kind !== "agent"))
    throw new DomainError("forbidden", "There is no security activity to show for this account.");
}

const badCursor = () => new DomainError("validation", "That page link is out of date. Start from the newest events.", { field: "cursor" });

export async function listOwnSecurityEvents(
  tx: Tx, actor: Actor, page: { cursor?: string | null; limit?: number } = {},
): Promise<{ events: OwnEventView[]; nextCursor: string | null }> {
  requireOwnReader(actor);
  const limit = Math.min(Math.max(Math.trunc(page.limit ?? OWN_PAGE), 1), 200);
  let after = sql``;
  if (page.cursor) {
    const c = decodeCursor(page.cursor);
    if (c === "invalid" || c === null || c.k === null || !/^\d{1,20}$/.test(c.id)) throw badCursor();
    after = sql`AND (s.at, s.id) < (${c.k}::timestamptz, ${c.id}::bigint)`;
  }
  const me = actor.principal.id;
  const r = await rows<{ id: string; k: string; at: unknown; kind: string; actor_id: Id | null; actor_name: string | null; channel: string | null; detail: Record<string, unknown>; ip: string | null; user_agent: string | null }>(tx, sql`
    SELECT s.id::text, to_char(s.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS k, s.at, s.kind, s.actor_id, a.name AS actor_name,
           s.channel, s.detail, s.ip, s.user_agent
    FROM security_event s LEFT JOIN principal a ON a.id = s.actor_id
    WHERE s.workspace_id = ${actor.principal.workspaceId} AND s.subject_id = ${me}
      AND s.kind = ANY(ARRAY[${sql.join(OWN_KINDS.map((k) => sql`${k}`), sql`, `)}]::text[]) ${after}
    ORDER BY s.at DESC, s.id DESC LIMIT ${limit + 1}`);
  const shown = r.slice(0, limit);
  const last = shown[shown.length - 1];
  return {
    events: shown.map((x) => ({
      id: x.id, at: toDate(x.at)!, action: x.kind,
      by: x.actor_id === me ? { you: true } : x.actor_id ? { you: false, name: x.actor_name ?? "Someone" } : null,
      channel: x.channel, detail: flatDetail(x.detail), ip: x.ip, userAgent: x.user_agent,
    })),
    nextCursor: r.length > limit && last ? encodeCursor({ k: last.k, id: last.id }) : null,
  };
}

function flatDetail(v: Record<string, unknown>): Record<string, DetailValue> {
  const out: Record<string, DetailValue> = {};
  for (const [k, x] of Object.entries(v ?? {})) if (x === null || ["string", "number", "boolean"].includes(typeof x)) out[k] = x as DetailValue;
  return out;
}

/** Newest first; `current` marks the session making the request. */
export async function listOwnSessions(tx: Tx, actor: Actor, currentToken?: string | null): Promise<OwnSession[]> {
  requireOwnReader(actor);
  const current = currentToken ? sha256Hex(currentToken) : null;
  const r = await rows<{ id: string; method: string; ip: string | null; user_agent: string | null; created_at: unknown; authed_at: unknown; expires_at: unknown }>(tx, sql`
    SELECT id, method, ip, user_agent, created_at, authed_at, expires_at FROM session
    WHERE principal_id = ${actor.principal.id} AND expires_at > now() ORDER BY created_at DESC, id`);
  return r.map((s) => ({
    id: s.id, method: s.method, ip: s.ip, userAgent: s.user_agent,
    signedInAt: toDate(s.created_at)!, confirmedAt: toDate(s.authed_at)!, expiresAt: toDate(s.expires_at)!, current: s.id === current,
  }));
}

/** Someone else's session, or one already gone, is `not_found`. Recorded as `session.revoked`. */
export async function endOwnSession(tx: Tx, actor: Actor, sessionId: string, meta: { ip?: string; userAgent?: string } = {}): Promise<void> {
  requireOwnReader(actor);
  if (actor.channel !== "ui") throw new DomainError("forbidden", "Sessions can only be ended from the app.");
  if (!/^[0-9a-f]{64}$/.test(sessionId)) throw notFound("session");
  const gone = await rows(tx, sql`DELETE FROM session WHERE id = ${sessionId} AND principal_id = ${actor.principal.id} RETURNING 1`);
  if (!gone.length) throw notFound("session");
  await recordSecurityEvent(tx, { kind: "session.revoked", actor, subjectId: actor.principal.id, detail: { sessions: 1, reason: "ended_by_owner" }, meta });
}
