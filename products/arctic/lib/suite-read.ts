import "server-only";
import type { Role } from "@codefox/shared/access";
import { createReaderTokenVerifier, type ReaderTokenVerifier } from "@codefox/shared/auth/reader-token.ts";
import {
  buildSuiteReadAnswer,
  parseRecordRef,
  parseSuiteReadRequest,
  recordRef,
  type SuiteRecord,
} from "@codefox/shared/contracts/suite-graph.ts";
import { formatDate } from "@codefox/shared/format";
import { readJson } from "@codefox/shared/http/body.ts";
import { decideAccess } from "./access";
import { getDb, visibleTo } from "./db";
import { appBase, codefoxIssuer } from "./deployment";
import { slugForMeeting } from "./utils";

/**
 * Arctic's side of the suite graph (Library phase 4, `@codefox/shared/contracts/suite-graph.ts`): Library asks,
 * as one person, which meetings match a title (`find`) or which of these meetings that person may see
 * (`may_see`). The bearer is a reader-bound token Codefox Admin minted for that person, for Arctic (`recall`) and
 * for that one operation; the shared verifier checks all of it, and single use.
 *
 * What is Arctic's:
 *
 *  - **Who the reader is.** The `users` row named by `app_user_id`, never by email: its org, email and role, live.
 *    A deactivated account, or one the console's access feed denies (`decideAccess`), is refused. The suite MCP
 *    token's path (`lib/mcp-suite-token.ts`) skips `decideAccess`; this one does not.
 *  - **What they may see.** `visibleTo` from `lib/db.ts`, the one predicate behind `canViewMeetingById`: the
 *    ladder, plus the meeting's invitees and per-person shares. Find goes through it too, never through
 *    `searchMeetings`, whose predicate has no participant arm and would miss a private meeting the reader was
 *    invited to. So find and may-see cannot disagree.
 *  - **What a record says.** The meeting's title, its date as the detail, and its `/m/…` address on `appBase()`.
 *
 * Every refusal says nothing about why: a ref left out of the answer is a no, as the contract has it.
 */

export const SUITE_READ_APP = "recall" as const;

/** The largest body read: 500 refs of at most 140 characters, with room to spare. */
const MAX_BODY_BYTES = 128 * 1024;

type Env = Record<string, string | undefined>;

// One verifier per process: its JWKS cache and its replay set live in it. Keyed on the issuer, so a changed env
// (tests, a reconfigured box) gets its own.
let cached: { issuer: string; verify: ReaderTokenVerifier } | null = null;

/** The process's verifier, or null when this box has no central issuer. */
export function suiteReadVerifier(env: Env = process.env): ReaderTokenVerifier | null {
  const issuer = codefoxIssuer(env);
  if (!issuer) return null;
  if (cached?.issuer !== issuer) cached = { issuer, verify: createReaderTokenVerifier({ issuer, appId: SUITE_READ_APP }) };
  return cached.verify;
}

export interface SuiteReader {
  userId: string;
  orgId: string;
  email: string;
  role: Role;
}

/** The person a verified token names, or null: unknown, deactivated, or denied by the access feed. */
export async function resolveReader(appUserId: string): Promise<SuiteReader | null> {
  const db = getDb();
  if (!db) return null;
  const [row] = await db<
    { id: string; org_id: string; email: string; role: string | null; deactivated_at: string | null }[]
  >`select id, org_id, email, role, deactivated_at from users where id = ${appUserId} limit 1`;
  if (!row || row.deactivated_at) return null;
  const decision = await decideAccess(row.id);
  if (decision.wouldDeny) console.warn(`[access] would deny ${row.id}: ${decision.reason}`);
  if (!decision.allow) return null;
  return { userId: row.id, orgId: row.org_id, email: row.email, role: row.role === "admin" ? "admin" : "member" };
}

type MeetingRow = { id: string; title: string | null; started_at: string };

function toRecord(row: MeetingRow, base: string): SuiteRecord {
  const title = (row.title ?? "").trim().slice(0, 300).trim() || "Untitled meeting";
  return {
    ref: recordRef({ type: "meeting", id: row.id }),
    title,
    detail: Number.isNaN(Date.parse(row.started_at)) ? null : formatDate(row.started_at),
    url: `${base}/m/${slugForMeeting({ id: row.id, title: row.title ?? "" })}`,
  };
}

/** Of these meeting ids, the ones the reader may see. */
export async function maySeeMeetings(reader: SuiteReader, ids: readonly string[], base: string): Promise<SuiteRecord[]> {
  const db = getDb();
  if (!db || ids.length === 0) return [];
  const rows = await db<MeetingRow[]>`
    select id, data->>'title' as title, started_at from meetings
     where id in ${db([...ids])}
       and ${visibleTo(db, reader.orgId, reader.userId, reader.email, reader.role)}`;
  return rows.map((r) => toRecord(r, base));
}

/** Meetings the reader may see whose title holds `q` (any case, taken literally), newest first. */
export async function findMeetings(reader: SuiteReader, q: string, limit: number, base: string): Promise<SuiteRecord[]> {
  const db = getDb();
  if (!db) return [];
  // LIKE's own characters, escaped with its default escape (the backslash), so `%` finds a percent sign.
  const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = await db<MeetingRow[]>`
    select id, data->>'title' as title, started_at from meetings
     where coalesce(data->>'title', '') ilike ${pattern}
       and ${visibleTo(db, reader.orgId, reader.userId, reader.email, reader.role)}
     order by started_at desc, id
     limit ${limit}`;
  return rows.map((r) => toRecord(r, base));
}

const refuse = (status: number, error: "not_configured" | "unauthorized" | "invalid_body") =>
  Response.json({ error }, { status });

/**
 * The whole exchange. 503 `not_configured` while this box has no issuer, no database or no `appBase()` (a record
 * needs an address); 401 `unauthorized` for a missing or refused token, or a reader it cannot resolve; 400
 * `invalid_body` for a body it cannot read or one naming something Arctic does not have; otherwise the answer.
 */
export async function serveSuiteRead(req: Request, verify: ReaderTokenVerifier | null = suiteReadVerifier()): Promise<Response> {
  const base = appBase();
  if (!verify || !getDb() || !base) return refuse(503, "not_configured");
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!bearer) return refuse(401, "unauthorized");

  const body = await readJson(req, MAX_BODY_BYTES);
  if (!body.ok) return refuse(400, "invalid_body");
  const parsed = parseSuiteReadRequest(body.value, SUITE_READ_APP);
  if (!parsed.ok) return refuse(400, "invalid_body");
  const { request } = parsed;

  const token = await verify(bearer, { op: request.op });
  if (!token.ok) {
    console.warn(`[suite-read] token refused: ${token.code}`);
    return refuse(401, "unauthorized");
  }
  const reader = await resolveReader(token.claims.app_user_id);
  if (!reader) return refuse(401, "unauthorized");

  const records =
    request.op === "find"
      ? await findMeetings(reader, request.q, request.limit, base)
      : await maySeeMeetings(reader, request.refs.flatMap((r) => parseRecordRef(SUITE_READ_APP, r)?.id ?? []), base);
  return Response.json(buildSuiteReadAnswer(SUITE_READ_APP, request, records));
}
