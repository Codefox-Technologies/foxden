import { asc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { users, type PlanObjectKind } from "@/lib/db/schema";
import { PLAN_OBJECT_KINDS } from "./words";

export async function planOwners(dbx: DbOrTx): Promise<Array<{ id: string; name: string; email: string }>> {
  return dbx.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.kind, "person")).orderBy(asc(users.name), asc(users.id));
}

/** Where each kind's live things are, with the column that names one. Archived things are not offered, nor a journey's emails (they count by their journey). */
const TABLES: Readonly<Record<(typeof PLAN_OBJECT_KINDS)[number], { table: string; name: string; live: string }>> = {
  campaign: { table: "campaigns", name: "name", live: "journey_id IS NULL" },
  journey: { table: "journeys", name: "name", live: "archived_at IS NULL" },
  post: { table: "posts", name: "name", live: "true" },
  page: { table: "pages", name: "name", live: "archived_at IS NULL" },
  form: { table: "forms", name: "name", live: "archived_at IS NULL" },
  blog_post: { table: "blog_posts", name: "headline", live: "archived_at IS NULL" },
  short_link: { table: "short_links", name: "name", live: "true" },
  sequence: { table: "sequences", name: "name", live: "archived_at IS NULL" },
};

export const CHOICES_PER_KIND = 200;

export interface ThingChoice {
  kind: PlanObjectKind;
  id: string;
  name: string;
  /** Such a thing is shown and cannot be chosen. */
  inPlan: string | null;
}

export async function thingChoices(dbx: DbOrTx, planId: string): Promise<ThingChoice[]> {
  const parts = PLAN_OBJECT_KINDS.map((kind) => {
    const t = TABLES[kind];
    return sql`(SELECT ${kind}::text AS kind, x.id, coalesce(x.${sql.raw(t.name)}, '') AS name, x.created_at FROM ${sql.raw(t.table)} x WHERE ${sql.raw(t.live)} ORDER BY x.created_at DESC, x.id LIMIT ${CHOICES_PER_KIND})`;
  });
  const rows = (await dbx.execute(sql`
    WITH things AS (${sql.join(parts, sql` UNION ALL `)})
    SELECT t.kind, t.id, t.name, p.name AS in_plan, p.id AS plan_id
    FROM things t
    LEFT JOIN plan_items i ON i.object_kind = t.kind AND i.object_id = t.id
    LEFT JOIN plans p ON p.id = i.plan_id AND p.archived_at IS NULL
    WHERE i.plan_id IS DISTINCT FROM ${planId}
    ORDER BY t.kind, t.created_at DESC, t.id`)) as unknown as Array<{ kind: PlanObjectKind; id: string; name: string; in_plan: string | null }>;
  return rows.map((r) => ({ kind: r.kind, id: r.id, name: r.name, inPlan: r.in_plan }));
}
