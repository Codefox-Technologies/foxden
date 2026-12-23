import type { z } from "zod/v4";
import "server-only";
import { VISIBILITY_ORDER } from "@codefox/shared/access";
import { exportableEmail } from "@codefox/shared/contracts/events.ts";
import {
  LIBRARY_LOAD_PEOPLE_CALLS,
  LIBRARY_LOAD_PEOPLE_EMAILS,
  LIBRARY_LOAD_PEOPLE_SETS,
  libraryArcticMessageSchema,
  type LibraryCallChoice,
} from "@codefox/shared/contracts/library-arctic.ts";
import { defaultOrgId, policyFromEnv } from "@codefox/shared/tenancy";
import type { PendingQuery, Row } from "postgres";
import { enqueueCrm, kickCrmDrain } from "./crm-outbox";
import { getDb, hasSummarySql } from "./db";
import { visibilityOf } from "./types";

/**
 * Library's admin chooses which calls it gets; an org with no row is `shared`. `matched` adds calls with notes
 * and someone from outside. The newest choice wins (`set_at`). Past calls are queued a page at a time, oldest
 * first after Library's cursor; a dry run only counts them and names the outside people on them.
 */

/** As lib/crm-outbox.ts's backfill excludes them. */
const NOT_ORG_WIDE = VISIBILITY_ORDER.filter((v) => visibilityOf({ visibility: v }) !== "org");

/** `never`: no row, so Library never said. `unknown`: the row cannot be read. */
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
 * `shared` whenever Arctic does not know, so not knowing only ever sends less. Withdrawing is the other way
 * round (lib/crm-notify.ts).
 */
export async function libraryWants(orgId: string): Promise<LibraryCallChoice> {
  return (await libraryAsked(orgId)) === "matched" ? "matched" : "shared";
}

/**
 * The newest choice wins, except that a narrowing to `shared` is always kept, whatever its time: Arctic must
 * never send more than Library asks for now. Only a strictly newer `matched` widens again, so a replay never
 * does. Answers the choice it holds now.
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

/** The last page's last meeting: its start and its id. */
const cursorOf = (row: { started_at: string; id: string }) => `${row.started_at}|${row.id}`;

async function loadPage(input: { orgId: string; calls: LibraryCallChoice; since: string | null; after: string | null; limit: number; dryRun: boolean }) {
  const db = getDb()!;
  const fallbackOrg = defaultOrgId(policyFromEnv());
  const shared = db`coalesce(visibility, '') not in ${db([...NOT_ORG_WIDE])}`;
  // lib/crm-notify.ts hasOutsider, in SQL.
  const outsider = db`exists (select 1 from jsonb_array_elements(case when jsonb_typeof(data->'invitedAttendees') = 'array' then data->'invitedAttendees' else '[]'::jsonb end) a
    where coalesce(a->>'isOrgMember', 'false') <> 'true')`;
  const [afterStart, afterId] = input.after ? [input.after.slice(0, input.after.lastIndexOf("|")), input.after.slice(input.after.lastIndexOf("|") + 1)] : [null, null];
  const where = db`coalesce(nullif(org_id, ''), ${fallbackOrg}) = ${input.orgId}
    and ${hasSummarySql(db)}
    and coalesce(data->>'organizerPrivate', 'false') <> 'true'
    and ${input.calls === "matched" ? db`(${shared} or (${outsider} and coalesce(visibility, '') <> 'private'))` : shared}
    ${input.since ? db`and started_at >= ${input.since}` : db``}
    ${afterStart !== null ? db`and (started_at, id) > (${afterStart}, ${afterId})` : db``}`;
  const [{ n }] = await db<{ n: number }[]>`select count(*)::int as n from meetings where ${where}`;
  if (input.dryRun) return { count: n, queued: 0, cursor: input.after, done: n === 0, ...(await peopleOn(where)) };
  const rows = await db<{ id: string; started_at: string }[]>`select id, started_at from meetings where ${where} order by started_at, id limit ${input.limit}`;
  const now = new Date();
  // The lane builds and checks each one again when it sends it.
  for (const r of rows) await enqueueCrm(r.id, input.orgId, "enhanced", now, 0, "library");
  if (rows.length) kickCrmDrain();
  return { count: n, queued: rows.length, cursor: rows.length ? cursorOf(rows[rows.length - 1]!) : input.after, done: rows.length >= n };
}

/**
 * Each distinct set of outside addresses once, with how many calls have it. An address the contract refuses is
 * left out, never sent. `looked` is how many calls the sets account for: one with nobody from outside counts,
 * one whose set did not fit does not.
 */
async function peopleOn(where: PendingQuery<Row[]>): Promise<{ people: Array<{ emails: string[]; calls: number }>; looked: number }> {
  const db = getDb()!;
  const rows = await db<{ invited: unknown }[]>`select data->'invitedAttendees' as invited from meetings where ${where} order by started_at, id limit ${LIBRARY_LOAD_PEOPLE_CALLS}`;
  const sets = new Map<string, { emails: string[]; calls: number }>();
  let looked = 0;
  for (const r of rows) {
    const invited = Array.isArray(r.invited) ? (r.invited as Array<{ email?: unknown; isOrgMember?: unknown }>) : [];
    // As a live push keeps them: trimmed, lower case, and only what the contract takes.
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

export async function takeLibraryWants(m: z.infer<typeof libraryArcticMessageSchema>) {
  const calls = await recordWants(m.orgId, m.calls, m.setAt);
  if (m.type === "library.calls") return { calls };
  // Follows the newest choice Arctic holds, never an older message's wider one.
  return { calls, ...(await loadPage({ orgId: m.orgId, calls, since: m.since, after: m.after, limit: m.limit, dryRun: m.dryRun })) };
}
