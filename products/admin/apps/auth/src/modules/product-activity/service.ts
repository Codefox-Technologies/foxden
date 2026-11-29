import "server-only";
import { eq, sql, type SQL } from "drizzle-orm";
import { ACTIVITY_PAGE_MAX, activityPageSchema, activityRequest, type ActivityEntry } from "@codefox/shared/contracts/activity.ts";
import { newId } from "@/common/ids";
import { feedSecretFor } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { productActivity, productActivityCursor } from "@/db/schema";
import { PAGE_SIZE, finishPage, type Page, type PageAt } from "@/lib/keyset";
import { productOrigin, type MirroredApp } from "@/modules/mirror/service";
import type { AppId } from "@codefox/shared/contracts/events.ts";

/**
 * Every product's activity in Admin (product owner). Two halves:
 *
 *  - `readProductActivity`: Admin asks one product for the entries after the last one it holds
 *    (`@codefox/shared/contracts/activity`), keeps them and moves its position, in one transaction. Run from this
 *    service's own loop (`loop.ts`), never on a request.
 *  - `pageActivityLog`: the Activity log's page, Admin's own `audit_log` and the products' rows as one newest-first
 *    list.
 */

const TIMEOUT_MS = 8000;
/** Pages read from one product in one look: a first read of a long log catches up in minutes, not in one request. */
const PAGES_A_LOOK = 5;

export type ActivityLook = { app: AppId; stored: number } | { app: AppId; skipped: string } | { app: AppId; error: string };

async function fetchPage(app: AppId, origin: string, secret: string, after: string | null) {
  const { url, headers } = activityRequest(origin, secret, after, ACTIVITY_PAGE_MAX);
  // Never follow a redirect: a product whose session middleware catches this path answers with its sign-in page.
  const response = await fetch(url, { headers, cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`the product answered ${response.status}`);
  const page = activityPageSchema.parse(await response.json());
  if (page.app !== app) throw new Error(`the answer names ${page.app}, not ${app}`);
  return page;
}

const rowOf = (app: AppId, entry: ActivityEntry) => ({
  id: newId("pac"),
  app,
  entryId: entry.id,
  at: new Date(entry.at),
  action: entry.action,
  actorKind: entry.actor.kind,
  actorRef: entry.actor.ref,
  subjectType: entry.subject.type,
  subjectId: entry.subject.id,
});

/** One look at one installed product's log, when Admin is connected to it. */
export async function readProductActivity(db: DbOrTx, app: MirroredApp): Promise<ActivityLook> {
  const origin = productOrigin(app);
  const secret = feedSecretFor(app);
  if (!origin || !secret) return { app, skipped: "not connected" };
  return readProductActivityFrom(db, app, { origin, secret });
}

/** The look itself: up to `PAGES_A_LOOK` pages from one address, each kept with the position after it. */
export async function readProductActivityFrom(db: DbOrTx, app: AppId, { origin, secret }: { origin: string; secret: string }, fetcher: typeof fetchPage = fetchPage): Promise<ActivityLook> {
  const [held] = await db.select({ position: productActivityCursor.position }).from(productActivityCursor).where(eq(productActivityCursor.app, app));
  let position = held?.position ?? null;
  let stored = 0;
  try {
    for (let n = 0; n < PAGES_A_LOOK; n++) {
      const page = await fetcher(app, origin, secret, position);
      // A product built before the route has none: nothing to read, and nothing wrong.
      if (page === null) return { app, skipped: "no activity route yet" };
      const next = page.next ?? position;
      await db.transaction(async (tx) => {
        if (page.entries.length > 0) {
          const inserted = await tx.insert(productActivity).values(page.entries.map((entry) => rowOf(app, entry))).onConflictDoNothing({ target: [productActivity.app, productActivity.entryId] }).returning({ id: productActivity.id });
          stored += inserted.length;
        }
        await tx
          .insert(productActivityCursor)
          .values({ app, position: next, readAt: new Date(), lastError: null })
          .onConflictDoUpdate({ target: productActivityCursor.app, set: { position: next, readAt: new Date(), lastError: null } });
      });
      const moved = next !== position;
      position = next;
      // A short page, or a position that did not move, is the end of the log for now.
      if (page.entries.length < ACTIVITY_PAGE_MAX || !moved) break;
    }
    return { app, stored };
  } catch (error) {
    const said = String(error instanceof Error ? error.message : error).slice(0, 300);
    await db
      .insert(productActivityCursor)
      .values({ app, position, readAt: new Date(), lastError: said })
      .onConflictDoUpdate({ target: productActivityCursor.app, set: { readAt: new Date(), lastError: said } });
    return { app, error: said };
  }
}

export interface ActivityLogRow {
  id: string;
  /** `management` for a change made in Admin itself. */
  app: AppId;
  action: string;
  at: Date;
  cursorKey: string;
  /** Admin's own rows: the person, already resolved, and what changed. */
  actorName: string | null;
  actorEmail: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  /** A product's rows: who acted, as the product knows them. */
  actorKind: string | null;
  actorRef: string | null;
  subjectType: string | null;
  subjectId: string | null;
}

const KEY = sql.raw(`'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`);

/**
 * One page of the Activity log: Admin's own changes and every product's, newest first, or one app's alone. Each
 * half is asked for its own page under the page's window (so each reads its own (time, id) index) and the two are
 * merged here; a page is `PAGE_SIZE` rows, so that is at most two short index reads.
 */
export async function pageActivityLog(db: DbOrTx, at: PageAt, app?: AppId, person?: string): Promise<Page<ActivityLogRow> & { total: number }> {
  // One person: their own acts in Admin, and each product's entries under the user id they are linked by there.
  const ownBy = person ? sql`and a.actor_identity_id = ${person}` : sql``;
  const theirsBy = person
    ? sql`and exists (select 1 from app_identities ai where ai.identity_id = ${person} and ai.app = p.app and ai.external_user_id = p.actor_ref)`
    : sql``;
  const run = async (window: PageAt): Promise<ActivityLogRow[]> => {
    const edge = window.after ?? window.before;
    const compare = window.after ? sql.raw(">") : sql.raw("<");
    const direction = window.after ? sql.raw("asc") : sql.raw("desc");
    const within = (column: SQL, id: SQL) => (edge ? sql`and (${column}, ${id}) ${compare} (${edge.k}::timestamptz, ${edge.id})` : sql``);
    const limit = PAGE_SIZE + 1;
    const own = app && app !== "management" ? [] : await db.execute(sql`
      select a.id, 'management' as app, a.action, a.created_at as at,
             to_char(a.created_at at time zone 'UTC', ${KEY}) as "cursorKey",
             i.name as "actorName", i.email as "actorEmail", a.before, a.after,
             null as "actorKind", null as "actorRef", a.entity_type as "subjectType", a.entity_id as "subjectId"
      from audit_log a left join identities i on i.id = a.actor_identity_id
      where true ${ownBy} ${within(sql`a.created_at`, sql`a.id`)}
      order by a.created_at ${direction}, a.id ${direction} limit ${limit}`);
    const theirs = app === "management" ? [] : await db.execute(sql`
      select p.id, p.app, p.action, p.at,
             to_char(p.at at time zone 'UTC', ${KEY}) as "cursorKey",
             null as "actorName", null as "actorEmail", null as before, null as after,
             p.actor_kind as "actorKind", p.actor_ref as "actorRef", p.subject_type as "subjectType", p.subject_id as "subjectId"
      from product_activity p
      where ${app ? sql`p.app = ${app}` : sql`true`} ${theirsBy} ${within(sql`p.at`, sql`p.id`)}
      order by p.at ${direction}, p.id ${direction} limit ${limit}`);
    const rows = [...(own as unknown as ActivityLogRow[]), ...(theirs as unknown as ActivityLogRow[])].map((row) => ({ ...row, at: new Date(row.at) }));
    // The window's own order: oldest first when stepping towards newer rows, newest first otherwise.
    const oldestFirst = (a: ActivityLogRow, b: ActivityLogRow) => (a.cursorKey < b.cursorKey ? -1 : a.cursorKey > b.cursorKey ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    rows.sort(window.after ? oldestFirst : (a, b) => oldestFirst(b, a));
    return rows.slice(0, limit);
  };

  let fetched = await run(at);
  let window = at;
  // A step back towards the newest rows that does not fill a page is the newest page itself (`lib/keyset.ts`).
  if (at.after && fetched.length <= PAGE_SIZE) {
    window = {};
    fetched = await run(window);
  }
  const page = finishPage(fetched, window);
  const [counts] = (await db.execute(sql`
    select (${app && app !== "management" ? sql`0` : sql`(select count(*) from audit_log a where true ${ownBy})`})
         + (${app === "management" ? sql`0` : sql`(select count(*) from product_activity p where ${app ? sql`p.app = ${app}` : sql`true`} ${theirsBy})`}) as total`)) as unknown as { total: string | number }[];
  return { ...page, total: Number(counts?.total ?? 0) };
}

/** Everyone who appears in the log by name, in Admin or in a product they are linked in, for the page's person filter. */
export async function activityPeople(db: DbOrTx): Promise<{ id: string; name: string | null; email: string }[]> {
  const rows = await db.execute(sql`
    select i.id, i.name, i.email from identities i
    where exists (select 1 from audit_log a where a.actor_identity_id = i.id)
       or exists (select 1 from app_identities ai join product_activity p on p.app = ai.app and p.actor_ref = ai.external_user_id where ai.identity_id = i.id)
    order by lower(coalesce(i.name, i.email))`);
  return rows as unknown as { id: string; name: string | null; email: string }[];
}

/** Which products have rows here, for the page's filter. */
export async function activityApps(db: DbOrTx): Promise<AppId[]> {
  const rows = await db.selectDistinct({ app: productActivity.app }).from(productActivity);
  return rows.map((row) => row.app as AppId);
}

