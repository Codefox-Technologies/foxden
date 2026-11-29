import "server-only";
import { VISIBILITY_ORDER } from "@codefox/shared/access";
import { exportableEmail } from "@codefox/shared/contracts/events.ts";
import {
  LIBRARY_LOAD_PEOPLE_CALLS,
  LIBRARY_LOAD_PEOPLE_EMAILS,
  LIBRARY_LOAD_PEOPLE_SETS,
  libraryArcticMessageSchema,
  verifyLibraryToArctic,
  type LibraryCallChoice,
} from "@codefox/shared/contracts/library-arctic.ts";
import { defaultOrgId, policyFromEnv } from "@codefox/shared/tenancy";
import type { PendingQuery, Row } from "postgres";
import { libraryDestination } from "./crm-notify";
import { enqueueCrm, kickCrmDrain } from "./crm-outbox";
import { getDb } from "./db";
import { visibilityOf } from "./types";

/**
 * What Library asks of Arctic, while the two are paired (`@codefox/shared/contracts/library-arctic.ts`). Library's lane of the outbox (lib/crm-notify.ts, lib/crm-outbox.ts) sends
 * Library the calls this says, and nothing else:
 *
 *  - **Which calls** is Library's admin's choice, never Arctic's and never a default that arrives by upgrading: an org
 *    with no row is `shared` (calls shared with the whole org, what the lane always sent). `matched` adds every call
 *    with notes and someone from outside on it, so Library can file the ones whose people Fennec places under a
 *    company, in that company's space; Library refuses one unless its own setting still says so. The newest choice
 *    Library made wins (`set_at`).
 *  - **Past calls**: a page of the meetings with notes that the choice covers, oldest first after Library's cursor,
 *    queued on the lane as any push is (rebuilt from the meeting when it is sent, so the queue holds no content);
 *    or, as a dry run, how many there are, and who from outside was on them (`people`: each distinct set of outside
 *    addresses once, with how many calls have it, so Library can ask Fennec whose company has no space before a
 *    person loads them; only what a load would send Library anyway). Arctic keeps nothing of a load: Library holds the
 *    cursor.
 *
 * One door, `POST /api/webhooks/library` (the middleware lets `/api/webhooks/*` through without a session; the
 * signature is the caller's only credential), signed over `${timestamp}.${body}` with LIBRARY_ARCTIC_SECRET. While
 * Library is not paired (LIBRARY_ORIGIN and the secret, as for the lane) it answers 503 and writes nothing, so an
 * Arctic with no Library behaves exactly as before.
 */

/** A Library message is a few hundred bytes; a body far past that is not Library's. */
const MAX_BODY_CHARS = 20_000;

/** The rungs {@link visibilityOf} does not read as `org`, as lib/crm-outbox.ts's backfill excludes them. */
const NOT_ORG_WIDE = VISIBILITY_ORDER.filter((v) => visibilityOf({ visibility: v }) !== "org");

const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/**
 * What Library last told Arctic it asks for this org: `shared` or `matched`; `never` when Library never told it (no
 * row: Arctic never deletes one, so none means none was ever written); `unknown` when the row cannot be read.
 */
export type LibraryAsked = LibraryCallChoice | "never" | "unknown";

export async function libraryAsked(orgId: string): Promise<LibraryAsked> {
  const db = getDb();
  if (!db) return "never";
  try {
    const [row] = await db<{ calls: LibraryCallChoice }[]>`select calls from library_wants where org_id = ${orgId}`;
    return row?.calls === "matched" ? "matched" : row?.calls === "shared" ? "shared" : "never";
  } catch (err) {
    console.error(`[library-pairing] could not read what Library asked for: ${err instanceof Error ? err.message : "failed"}`);
    return "unknown";
  }
}

/**
 * Which calls to send Library for this org: `shared` until it asks for more, and whenever Arctic does not know, so
 * not knowing only ever sends less. (Withdrawing is the other way round: lib/crm-notify.ts withdraws a call Library
 * may hold when the ask cannot be read.)
 */
export async function libraryWants(orgId: string): Promise<LibraryCallChoice> {
  return (await libraryAsked(orgId)) === "matched" ? "matched" : "shared";
}

/**
 * Keeps Library's choice if it is the newest Arctic has heard, and answers the one it holds now. A narrowing to
 * `shared` is always kept, whatever its time: a Library restored from a backup says `shared` with an older time than
 * the `matched` Arctic holds, and Arctic must never send more than Library asks for now. The time kept only moves on,
 * and only a strictly newer `matched` widens again, so a replay of the one a narrowing overrode never does.
 */
async function recordWants(orgId: string, calls: LibraryCallChoice, setAt: string): Promise<LibraryCallChoice> {
  const db = getDb()!;
  const at = new Date(setAt).toISOString();
  await db`
    insert into library_wants (org_id, calls, set_at, updated_at) values (${orgId}, ${calls}, ${at}, ${new Date().toISOString()})
    on conflict (org_id) do update set calls = excluded.calls, set_at = greatest(library_wants.set_at, excluded.set_at), updated_at = excluded.updated_at
     where library_wants.set_at < excluded.set_at or excluded.calls = 'shared'`;
  return libraryWants(orgId);
}

/** A cursor is the last page's last meeting: its start and its id. */
const cursorOf = (row: { started_at: string; id: string }) => `${row.started_at}|${row.id}`;

async function loadPage(input: { orgId: string; calls: LibraryCallChoice; since: string | null; after: string | null; limit: number; dryRun: boolean }) {
  const db = getDb()!;
  const fallbackOrg = defaultOrgId(policyFromEnv());
  const shared = db`coalesce(visibility, '') not in ${db([...NOT_ORG_WIDE])}`;
  // lib/crm-notify.ts hasOutsider, in SQL: an invitee who is not a member of the org.
  const outsider = db`exists (select 1 from jsonb_array_elements(case when jsonb_typeof(data->'invitedAttendees') = 'array' then data->'invitedAttendees' else '[]'::jsonb end) a
    where coalesce(a->>'isOrgMember', 'false') <> 'true')`;
  const [afterStart, afterId] = input.after ? [input.after.slice(0, input.after.lastIndexOf("|")), input.after.slice(input.after.lastIndexOf("|") + 1)] : [null, null];
  const where = db`coalesce(nullif(org_id, ''), ${fallbackOrg}) = ${input.orgId}
    and jsonb_typeof(data->'summary') = 'object'
    and coalesce(data->>'organizerPrivate', 'false') <> 'true'
    and ${input.calls === "matched" ? db`(${shared} or (${outsider} and coalesce(visibility, '') <> 'private'))` : shared}
    ${input.since ? db`and started_at >= ${input.since}` : db``}
    ${afterStart !== null ? db`and (started_at, id) > (${afterStart}, ${afterId})` : db``}`;
  const [{ n }] = await db<{ n: number }[]>`select count(*)::int as n from meetings where ${where}`;
  if (input.dryRun) return { count: n, queued: 0, cursor: input.after, done: n === 0, ...(await peopleOn(where)) };
  const rows = await db<{ id: string; started_at: string }[]>`select id, started_at from meetings where ${where} order by started_at, id limit ${input.limit}`;
  const now = new Date();
  // Queued as any push is: the lane rebuilds each from the meeting when it sends it, and checks it again then.
  for (const r of rows) await enqueueCrm(r.id, input.orgId, "enhanced", now, 0, "library");
  if (rows.length) kickCrmDrain();
  return { count: n, queued: rows.length, cursor: rows.length ? cursorOf(rows[rows.length - 1]!) : input.after, done: rows.length >= n };
}

/**
 * Who from outside was on the oldest calls a dry run counts (the same `where`), as lib/crm-notify.ts marks them and a
 * live push keeps their addresses (`exportableEmail`; one the contract would refuse is left out, never sent): each
 * distinct set of addresses once, with how many calls have it, at most LIBRARY_LOAD_PEOPLE_SETS sets from at most
 * LIBRARY_LOAD_PEOPLE_CALLS calls. `looked` is how many calls the sets say all of: a call with nobody from outside on it
 * counts, and one whose set did not fit does not.
 */
async function peopleOn(where: PendingQuery<Row[]>): Promise<{ people: Array<{ emails: string[]; calls: number }>; looked: number }> {
  const db = getDb()!;
  const rows = await db<{ invited: unknown }[]>`select data->'invitedAttendees' as invited from meetings where ${where} order by started_at, id limit ${LIBRARY_LOAD_PEOPLE_CALLS}`;
  const sets = new Map<string, { emails: string[]; calls: number }>();
  let looked = 0;
  for (const r of rows) {
    const invited = Array.isArray(r.invited) ? (r.invited as Array<{ email?: unknown; isOrgMember?: unknown }>) : [];
    // As a live push keeps them (exportableEmail): trimmed, lower case, and only an address the contract takes.
    const outside = [...new Set(invited.filter((a) => a.isOrgMember !== true && typeof a.email === "string").map((a) => exportableEmail(a.email as string)).filter((e): e is string => !!e))]
      .sort()
      .slice(0, LIBRARY_LOAD_PEOPLE_EMAILS);
    if (!outside.length) {
      looked++;
      continue;
    }
    const key = outside.join(",");
    const set = sets.get(key);
    if (set) set.calls++;
    else if (sets.size < LIBRARY_LOAD_PEOPLE_SETS) sets.set(key, { emails: outside, calls: 1 });
    else continue;
    looked++;
  }
  return { people: [...sets.values()], looked };
}

export async function serveLibraryWebhook(req: Request): Promise<Response> {
  const paired = libraryDestination();
  if (!paired) return answer({ error: "not_configured" }, 503);
  if (!getDb()) return answer({ error: "no_database" }, 503);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_CHARS) return answer({ error: "invalid_body" }, 400);
  const raw = await req.text();
  if (raw.length > MAX_BODY_CHARS) return answer({ error: "invalid_body" }, 400);
  if (!verifyLibraryToArctic({ rawBody: raw, headers: req.headers, secret: paired.secret })) return answer({ error: "bad_signature" }, 401);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return answer({ error: "invalid_body" }, 400);
  }
  const parsed = libraryArcticMessageSchema.safeParse(body);
  if (!parsed.success) return answer({ error: "invalid_body" }, 400);
  const m = parsed.data;
  const calls = await recordWants(m.orgId, m.calls, m.setAt);
  if (m.type === "library.calls") return answer({ calls });
  // A page follows the newest choice Arctic holds, never an older message's wider one.
  return answer({ calls, ...(await loadPage({ orgId: m.orgId, calls, since: m.since, after: m.after, limit: m.limit, dryRun: m.dryRun })) });
}
