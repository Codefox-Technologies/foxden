/**
 * Sessions read from versions. A version names its AI session in
 * `versions.mcp_session_id`, and what that id means depends on when it was written:
 *
 * - **An id 0034 or later handed out** (`mcs_`, `ais_`), or any other a writer passed (a brain run's
 *   `brn_`): the session is every version that names it.
 * - **A credential's own id, from before 0034**: a key's row id (`key_…`), or `codefox:<person>` for the
 *   gateway. Those never ended, so they are cut by the same rule a run is today (question 5): a gap longer
 *   than `LIBRARY_AI_SESSION_IDLE_MINUTES` between two of the credential's writes starts a new session.
 *   Such a session is named `<credential>@<its first write, in ms>`, which is stable: versions are never
 *   edited, so a cut, once made, stays where it is (unless the operator changes the setting, which moves
 *   the cuts of old sessions with it, and only theirs).
 *
 * Every cut is made over all of a credential's versions, whoever reads them, so a session's edges never
 * depend on who is looking; who may see which of its pages is decided after (lib/ai-sessions/read.ts).
 */
import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";

const LEGACY = /^(key_[0-9A-Za-z]{16}|codefox:usr_[0-9A-Za-z]{16})$/;

/** Whether a stored session id is a credential's own, from before 0034. */
export const isLegacyRef = (id: string) => LEGACY.test(id);

export type ParsedSession = { kind: "stored"; id: string } | { kind: "legacy"; ref: string; start: Date };

/** The id of a credential's session from before 0034 that starts at `start`. */
export const legacySessionId = (ref: string, start: Date) => `${ref}@${start.getTime()}`;

/** What a session id names, or null for one that is no session's shape. */
export function parseSessionId(id: string): ParsedSession | null {
  if (!id || id.length > 200) return null;
  const at = id.lastIndexOf("@");
  if (at > 0) {
    const ref = id.slice(0, at);
    const ms = id.slice(at + 1);
    if (!isLegacyRef(ref) || !/^\d{1,15}$/.test(ms)) return null;
    return { kind: "legacy", ref, start: new Date(Number(ms)) };
  }
  return isLegacyRef(id) ? null : { kind: "stored", id };
}

export interface VersionInSession {
  id: string;
  pageId: string;
  number: number;
  createdAt: Date;
}

/** The SQL that numbers each of these credentials' versions by the session it falls in (`seg`). */
const segmented = (organisationId: string, refs: string[], idleMs: number) => sql`
  SELECT id, page_id, number, created_at, mcp_session_id AS ref,
         sum(CASE WHEN prev IS NULL OR created_at - prev > make_interval(secs => ${idleMs / 1000}) THEN 1 ELSE 0 END)
           OVER (PARTITION BY mcp_session_id ORDER BY created_at, id) AS seg
    FROM (SELECT id, page_id, number, created_at, mcp_session_id,
                 lag(created_at) OVER (PARTITION BY mcp_session_id ORDER BY created_at, id) AS prev
            FROM versions
           WHERE organisation_id = ${organisationId} AND mcp_session_id = ANY(${sql.param(refs)}::text[])) v`;

type Row = { id: string; page_id: string; number: number; created_at: Date | string; ref: string; seg: number | string };
const toVersion = (r: Row): VersionInSession => ({ id: r.id, pageId: r.page_id, number: Number(r.number), createdAt: new Date(r.created_at) });

/** Every version in the session, organisation-wide, oldest first: no one's reading decides them. */
export async function sessionVersions(db: DbOrTx, organisationId: string, session: ParsedSession, idleMs: number): Promise<VersionInSession[]> {
  if (session.kind === "stored") {
    const rows = (await db.execute(sql`
      SELECT id, page_id, number, created_at FROM versions
       WHERE organisation_id = ${organisationId} AND mcp_session_id = ${session.id}
       ORDER BY created_at, id`)) as unknown as Row[];
    return rows.map(toVersion);
  }
  const rows = (await db.execute(sql`
    WITH s AS (${segmented(organisationId, [session.ref], idleMs)}),
         first AS (SELECT seg FROM s WHERE date_trunc('milliseconds', created_at) = ${session.start.toISOString()}::timestamptz ORDER BY id LIMIT 1)
    SELECT s.id, s.page_id, s.number, s.created_at FROM s, first WHERE s.seg = first.seg
     ORDER BY s.created_at, s.id`)) as unknown as Row[];
  // The id names the session's first write: one that only falls inside a session is no session's id.
  if (!rows.length || new Date(rows[0]!.created_at).getTime() !== session.start.getTime()) return [];
  return rows.map(toVersion);
}

export interface LegacySession {
  id: string;
  ref: string;
  start: Date;
  end: Date;
}

/** These credentials' sessions from before 0034, each with its first and last write. */
export async function legacySessions(db: DbOrTx, organisationId: string, refs: string[], idleMs: number): Promise<LegacySession[]> {
  const legacy = [...new Set(refs.filter(isLegacyRef))];
  if (!legacy.length) return [];
  const rows = (await db.execute(sql`
    SELECT ref, date_trunc('milliseconds', min(created_at)) AS start, max(created_at) AS "end" FROM (${segmented(organisationId, legacy, idleMs)}) s
     GROUP BY ref, seg`)) as unknown as Array<{ ref: string; start: Date | string; end: Date | string }>;
  return rows.map((r) => ({ id: legacySessionId(r.ref, new Date(r.start)), ref: r.ref, start: new Date(r.start), end: new Date(r.end) }));
}

/** The session each version is in, for versions that name one (a history screen's rows). */
export async function sessionsOfVersions(
  db: DbOrTx,
  organisationId: string,
  rows: Array<{ number: number; mcpSessionId: string | null; createdAt: Date }>,
  idleMs: number,
): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  const legacy = await legacySessions(db, organisationId, rows.flatMap((r) => (r.mcpSessionId ? [r.mcpSessionId] : [])), idleMs);
  for (const r of rows) {
    if (!r.mcpSessionId) continue;
    if (!isLegacyRef(r.mcpSessionId)) {
      out.set(r.number, r.mcpSessionId);
      continue;
    }
    const t = r.createdAt.getTime();
    const s = legacy.find((x) => x.ref === r.mcpSessionId && x.start.getTime() <= t && t <= x.end.getTime());
    if (s) out.set(r.number, s.id);
  }
  return out;
}
