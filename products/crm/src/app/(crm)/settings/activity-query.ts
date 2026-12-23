import { and, count, desc, eq, gte, lte, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { auditEvents, users } from "@/db/schema";
import { businessDayBounds, businessWallClock } from "@/common/business-days";

/**
 * One reader over `audit_events` for the two settings screens that show it. Not `listActivity`
 * (modules/activities/service): it takes no offset and orders by `created_at` alone, which is not a total
 * order, so pages would repeat and skip rows. This carries a `desc(id)` tiebreak.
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

/** `YYYY-MM-DD` as the instance's business day, not a UTC one; `endOfDay` makes the upper bound inclusive. */
function parseDate(v: string | undefined, endOfDay = false): Date | undefined {
  if (!v) return undefined;
  const start = businessWallClock(v, "00:00");
  if (Number.isNaN(start.getTime())) return undefined;
  if (!endOfDay) return start;
  // The last millisecond of that business day.
  return new Date(businessDayBounds(start).end.getTime() - 1);
}

/**
 * `pinnedActorId` is the "mine" scope: the actor filter is ignored rather than trusted, which keeps a
 * non-admin from reading the team's trail by typing `?actor=`.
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
    // No join here: every column the filters touch lives on `audit_events`.
    db.select({ total: count() }).from(auditEvents).where(where),
  ]);

  return { rows, total: totals?.total ?? 0 };
}
