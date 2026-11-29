import { and, count, desc, eq, gte, lte, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { auditEvents, users } from "@/db/schema";
import { businessDayBounds, businessWallClock } from "@/common/business-days";

/**
 * One reader over `audit_events`, for the two settings screens that show it.
 *
 * They had drifted into opposites: /settings/audit paged 100 rows at a time
 * with no `where` at all, so "who deleted this lead" was a hand-scan through
 * screenfuls; /settings/mcp filtered the same table five ways and then rendered
 * up to 200 rows with no pager and no total, so a narrowed feed could not tell
 * 200-of-200 from 200-of-9000. Each had the half the other was missing.
 *
 * `listActivity` in `modules/activities/service` stays where it is — the MCP
 * tools read through it — but it takes no offset and orders by `created_at`
 * alone, which is not a total order: a transaction writes several rows at the
 * same `now()`, and two pages of an ambiguous sort silently repeat and skip
 * rows. Paging it as-is would have shipped the bug the audit page had already
 * fixed with a `desc(id)` tiebreak, so this carries that tiebreak instead.
 */

export interface ActivityFilterValues {
  action?: string;
  entityType?: string;
  actor?: string;
  /** `YYYY-MM-DD` exactly as typed, kept so the date inputs redraw. */
  from?: string;
  to?: string;
}

function str(v: string | string[] | undefined): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

export function parseActivityFilters(
  params: Record<string, string | string[] | undefined>,
): ActivityFilterValues {
  return {
    action: str(params.action),
    entityType: str(params.entityType),
    actor: str(params.actor),
    from: str(params.from),
    to: str(params.to),
  };
}

export function hasActivityFilters(values: ActivityFilterValues): boolean {
  return Object.values(values).some(Boolean);
}

/**
 * Parse a `YYYY-MM-DD` filter value into the instance's business day;
 * `endOfDay` makes the upper bound inclusive.
 *
 * It used to be `new Date(v)` — UTC midnight — plus `setHours(23,59,59,999)`,
 * which is the SERVER's zone and is UTC in the container. So the window was the
 * UTC day while every timestamp in the table beside it renders on the business
 * clock: on `Asia/Dubai`, "today" missed calls made between midnight and 04:00
 * and included four hours of yesterday.
 */
function parseDate(v: string | undefined, endOfDay = false): Date | undefined {
  if (!v) return undefined;
  const start = businessWallClock(v, "00:00");
  if (Number.isNaN(start.getTime())) return undefined;
  if (!endOfDay) return start;
  // The last millisecond of that business day — what 23:59:59.999 meant.
  return new Date(businessDayBounds(start).end.getTime() - 1);
}

/**
 * One page of the feed, plus the size of the whole filtered set.
 *
 * `pinnedActorId` is the "mine" scope: the feed is that person's, and the
 * actor filter is ignored rather than trusted, which is what keeps a non-admin
 * from reading the team's trail by typing `?actor=`.
 */
export async function activityPage(
  db: DbOrTx,
  opts: {
    filters: ActivityFilterValues;
    pinnedActorId?: string;
    page: number;
    pageSize: number;
  },
) {
  const f = opts.filters;
  const conditions: SQL[] = [];
  if (opts.pinnedActorId) conditions.push(eq(auditEvents.actorUserId, opts.pinnedActorId));
  else if (f.actor) conditions.push(eq(auditEvents.actorUserId, f.actor));
  if (f.action) conditions.push(eq(auditEvents.action, f.action));
  if (f.entityType) conditions.push(eq(auditEvents.entityType, f.entityType));
  const from = parseDate(f.from);
  const to = parseDate(f.to, true);
  if (from) conditions.push(gte(auditEvents.createdAt, from));
  if (to) conditions.push(lte(auditEvents.createdAt, to));
  const where = conditions.length ? and(...conditions) : undefined;

  const [rows, [totals]] = await Promise.all([
    db
      .select({ event: auditEvents, actorName: users.name })
      .from(auditEvents)
      .leftJoin(users, eq(users.id, auditEvents.actorUserId))
      .where(where)
      .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
      .limit(opts.pageSize)
      .offset((opts.page - 1) * opts.pageSize),
    // No join here: every column the filters touch lives on `audit_events`, so
    // counting through the left join would only make Postgres do the work twice.
    db.select({ total: count() }).from(auditEvents).where(where),
  ]);

  return { rows, total: totals?.total ?? 0 };
}
