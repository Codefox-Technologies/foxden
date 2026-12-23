import "server-only";
import type { Role } from "@codefox/shared/access";
import type { ReaderTokenVerifier } from "@codefox/shared/auth/reader-token.ts";
import {
  SUITE_MATERIAL_LIMITS,
  parseRecordRef,
  recordRef,
  type SuiteMaterial,
  type SuiteMaterialFindRequest,
  type SuiteRecord,
} from "@codefox/shared/contracts/suite-graph.ts";
import { answerSuiteMaterial, readerVerifierFor } from "@codefox/shared/contracts/suite-read-route.ts";
import { formatDate } from "@codefox/shared/format";
import { decideAccess } from "./access";
import { getDb, getMeeting, openTitle, visibleTo } from "./db";
import { meetingTermSets } from "./meeting-seal";
import { appBase, codefoxIssuer } from "./deployment";
import { displayedTranscriptLines } from "./speakers";
import { slugForMeeting } from "./utils";

/**
 * Another product asks as one person, with a token Codefox Admin minted for them. The reader is the `users`
 * row named by `app_user_id`, never by email; a deactivated account, or one the console denies
 * (`decideAccess`), is refused. What they may see is `visibleTo` (lib/db.ts), never `searchMeetings`, which
 * leaves invitees out. A refusal never says why: a ref left out of the answer is a no, and material they may
 * not see is null.
 */

const SUITE_READ_APP = "recall" as const;

type Env = Record<string, string | undefined>;

const verifierFor = readerVerifierFor(SUITE_READ_APP);

/** Null when this box has no central issuer. */
export function suiteReadVerifier(env: Env = process.env): ReaderTokenVerifier | null {
  return verifierFor(codefoxIssuer(env));
}

export interface SuiteReader {
  userId: string;
  orgId: string;
  email: string;
  role: Role;
}

/** Null when unknown, deactivated or denied by the access feed. */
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

type MeetingRow = { id: string; title: string | null; started_at: string; sealed: string | null; sealed_key_id: string | null };

function toRecord(row: MeetingRow, base: string): SuiteRecord {
  // Sealed for a private meeting, and opened only for a reader the access rule already admitted.
  const opened = openTitle(row) ?? "";
  const title = opened.trim().slice(0, 300).trim() || "Untitled meeting";
  return {
    ref: recordRef({ type: "meeting", id: row.id }),
    title,
    detail: Number.isNaN(Date.parse(row.started_at)) ? null : formatDate(row.started_at),
    url: `${base}/m/${slugForMeeting({ id: row.id, title: opened })}`,
  };
}

async function maySeeMeetings(reader: SuiteReader, ids: readonly string[], base: string): Promise<SuiteRecord[]> {
  const db = getDb();
  if (!db || ids.length === 0) return [];
  const rows = await db<MeetingRow[]>`
    select id, data->>'title' as title, started_at, sealed, sealed_key_id from meetings
     where id in ${db([...ids])}
       and ${visibleTo(db, reader.orgId, reader.userId, reader.email, reader.role)}`;
  return rows.map((r) => toRecord(r, base));
}

async function findMeetings(reader: SuiteReader, q: string, limit: number, base: string): Promise<SuiteRecord[]> {
  const db = getDb();
  if (!db) return [];
  // LIKE's own characters, escaped with its default escape (the backslash), so `%` finds a percent sign.
  const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  // A private meeting has no title in `data`: it is found by whole words through its blind index.
  const sets = meetingTermSets(q);
  const sealedMatch = sets
    ? db`(meetings.sealed is not null and (${sets.map((set) => db`meetings.bi_terms @> ${set}::text[]`).reduce((a, b) => db`${a} or ${b}`)}))`
    : db`false`;
  const rows = await db<MeetingRow[]>`
    select id, data->>'title' as title, started_at, sealed, sealed_key_id from meetings
     where (coalesce(data->>'title', '') ilike ${pattern} or ${sealedMatch})
       and ${visibleTo(db, reader.orgId, reader.userId, reader.email, reader.role)}
     order by started_at desc, id
     limit ${limit}`;
  return rows.map((r) => toRecord(r, base));
}

/** Began since `since`, and with `q` the title holds it. Newest first. */
async function findMaterial(reader: SuiteReader, request: SuiteMaterialFindRequest, base: string): Promise<SuiteRecord[]> {
  const db = getDb();
  if (!db) return [];
  const pattern = request.q ? `%${request.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  // A private meeting's title is sealed: found by its blind index.
  const sets = request.q ? meetingTermSets(request.q) : null;
  const sealedMatch = sets
    ? db`(meetings.sealed is not null and (${sets.map((set) => db`meetings.bi_terms @> ${set}::text[]`).reduce((a, b) => db`${a} or ${b}`)}))`
    : db`false`;
  const rows = await db<MeetingRow[]>`
    select id, data->>'title' as title, started_at, sealed, sealed_key_id from meetings
     where ${visibleTo(db, reader.orgId, reader.userId, reader.email, reader.role)}
       ${pattern ? db`and (coalesce(data->>'title', '') ilike ${pattern} or ${sealedMatch})` : db``}
       ${request.since ? db`and started_at >= ${request.since}` : db``}
     order by started_at desc, id
     limit ${request.limit}`;
  return rows.map((r) => ({ ...toRecord(r, base), ...(Number.isNaN(Date.parse(r.started_at)) ? {} : { at: new Date(r.started_at).toISOString() }) }));
}

const L = SUITE_MATERIAL_LIMITS;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

/**
 * Null when they may not see it. A summary written without AI is left out. Every speaker's side is `unknown`:
 * a guest can join under any name, and nothing ties a speaker to an account. Lines past the contract's limits
 * are cut, and it says so.
 */
async function readMaterial(reader: SuiteReader, id: string, base: string): Promise<SuiteMaterial | null> {
  const m = await getMeeting(id, reader.orgId, reader.userId, reader.email, reader.role);
  if (!m || Number.isNaN(Date.parse(m.startedAt))) return null;
  const speakers = new Map<string, SuiteMaterial["speakers"][number]>();
  const lines: SuiteMaterial["lines"] = [];
  let total = 0;
  let cut = false;
  for (const line of displayedTranscriptLines(m)) {
    const name = (line.speaker || "Speaker").trim().slice(0, L.name) || "Speaker";
    let speaker = speakers.get(name);
    if (!speaker && speakers.size < L.speakers) {
      speaker = { id: `s${speakers.size + 1}`, name, side: "unknown" };
      speakers.set(name, speaker);
    }
    const text = clip(line.text, L.lineChars);
    if (lines.length >= L.lines || total + text.length > L.totalChars) {
      cut = true;
      break;
    }
    total += text.length;
    lines.push({ n: lines.length + 1, ...(speaker ? { speaker: speaker.id } : {}), t: Math.max(0, line.t), text });
  }
  const summary = m.summary && !m.summary.local ? [m.summary.tldr, ...m.summary.decisions].filter((x) => x?.trim()).slice(0, L.summary).map((x) => clip(x, L.summaryChars)) : [];
  return {
    ref: recordRef({ type: "meeting", id: m.id }),
    kind: "meeting",
    title: (m.title ?? "").trim().slice(0, L.title).trim() || "Untitled meeting",
    at: new Date(m.startedAt).toISOString(),
    url: `${base}/m/${slugForMeeting({ id: m.id, title: m.title ?? "" })}`,
    summary,
    speakers: [...speakers.values()],
    lines,
    outside_words: false,
    cut,
  };
}

/**
 * Order: issuer, bearer, capped body, the contract's parse, the token for the operation the body names, then
 * the reader. 503 `not_configured` without an issuer, a database or `appBase()`; 401 for a refused token or an
 * unknown reader; 400 for a body it cannot read.
 */
export function serveSuiteRead(req: Request, verify: ReaderTokenVerifier | null = suiteReadVerifier()): Promise<Response> {
  // Empty only when there is no verifier either.
  const base = appBase() ?? "";
  return answerSuiteMaterial(req, {
    app: SUITE_READ_APP,
    verify: getDb() && base ? verify : null,
    reader: (claims) => resolveReader(claims.app_user_id),
    find: (reader, request) => findMaterial(reader, request, base),
    read: (reader, ref) => readMaterial(reader, ref.id, base),
    graph: {
      app: SUITE_READ_APP,
      answer: (reader, request) =>
        request.op === "find"
          ? findMeetings(reader, request.q, request.limit, base)
          : maySeeMeetings(reader, request.refs.flatMap((r) => parseRecordRef(SUITE_READ_APP, r)?.id ?? []), base),
    },
    onTokenRefused: (code) => console.warn(`[suite-read] token refused: ${code}`),
  });
}
