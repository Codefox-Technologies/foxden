import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { blogPostFaces } from "@/lib/blog/calendar";
import type { Db, DbOrTx } from "@/lib/db/client";
import { planItems, plans, type PlanObjectKind } from "@/lib/db/schema";
import { campaignLooks, postPictures } from "@/lib/home/brief";
import { mayChangePlan } from "./plans";
import { PLAN_OBJECT_KINDS, PLAN_REFUSE, STATE_WORDS } from "./words";

/**
 * The things in a plan, each in one plan at a time. Adding or taking a thing out writes only the plan's own row: it
 * never touches the thing, never releases a held one and never changes its state. A thing in an archived plan is
 * free: adding it to a live plan takes it from the archived one.
 */

const THINGS: Readonly<Record<PlanObjectKind, { table: string; name: string; at: string; state: string }>> = {
  campaign: { table: "campaigns", name: "name", at: "coalesce(finished_at, started_at, scheduled_at)", state: "state" },
  journey: { table: "journeys", name: "name", at: "started_at", state: "state" },
  post: { table: "posts", name: "name", at: "publish_at", state: "state" },
  page: { table: "pages", name: "name", at: "published_at", state: "CASE WHEN archived_at IS NOT NULL THEN 'archived' WHEN live_version_id IS NOT NULL THEN 'live' ELSE 'draft' END" },
  form: { table: "forms", name: "name", at: "created_at", state: "CASE WHEN archived_at IS NOT NULL THEN 'archived' WHEN switched_off_at IS NOT NULL THEN 'off' ELSE 'on' END" },
  blog_post: { table: "blog_posts", name: "headline", at: "published_at", state: "CASE WHEN archived_at IS NOT NULL THEN 'archived' WHEN live_version_id IS NOT NULL THEN 'live' ELSE 'draft' END" },
  short_link: { table: "short_links", name: "name", at: "turned_on_at", state: "state" },
  sequence: { table: "sequences", name: "name", at: "NULL::timestamptz", state: "state" },
};

const HREFS: Readonly<Record<(typeof PLAN_OBJECT_KINDS)[number], string>> = { campaign: "/campaigns/", journey: "/journeys/", post: "/posts/", page: "/pages/", form: "/forms/", blog_post: "/blog/", short_link: "/links/", sequence: "/outreach/" };
const thingHref = (kind: (typeof PLAN_OBJECT_KINDS)[number], id: string): string => `${HREFS[kind]}${encodeURIComponent(id)}`;

export const isPlanObjectKind = (v: unknown): v is PlanObjectKind => typeof v === "string" && (PLAN_OBJECT_KINDS as readonly string[]).includes(v);

interface ThingFace {
  name: string;
  at: Date | null;
  state: string;
}

async function thingsOf(dbx: DbOrTx, kind: PlanObjectKind, ids: readonly string[]): Promise<Map<string, ThingFace>> {
  if (!ids.length) return new Map();
  const t = THINGS[kind];
  const rows = (await dbx.execute(sql`
    SELECT id, ${sql.raw(t.name)} AS name, ${sql.raw(t.at)} AS at, ${sql.raw(t.state)} AS state
    FROM ${sql.raw(t.table)} WHERE id IN (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )})`)) as unknown as Array<{ id: string; name: string | null; at: string | Date | null; state: string }>;
  return new Map(rows.map((r) => [r.id, { name: r.name ?? "", at: r.at === null ? null : new Date(r.at), state: r.state }]));
}

export interface PlanItem {
  kind: PlanObjectKind;
  id: string;
  name: string;
  /** Null for one with no day. */
  at: Date | null;
  state: string;
  stateWords: string;
  href: string;
  picture: string | null;
  addedAt: Date;
  addedBy: string | null;
  /** False when the thing is gone from its own table since it was added. */
  exists: boolean;
}

export async function listPlanItems(dbx: DbOrTx, planId: string): Promise<PlanItem[]> {
  return (await listPlansItems(dbx, [planId])).get(planId) ?? [];
}

/** One pass per kind rather than one per plan. */
export async function listPlansItems(dbx: DbOrTx, planIds: readonly string[]): Promise<Map<string, PlanItem[]>> {
  const out = new Map<string, PlanItem[]>();
  if (!planIds.length) return out;
  const all = await dbx.select().from(planItems).where(inArray(planItems.planId, [...planIds])).orderBy(asc(planItems.addedAt), asc(planItems.objectKind), asc(planItems.objectId));
  const rows = all.flatMap((r) => (isPlanObjectKind(r.objectKind) ? [{ ...r, objectKind: r.objectKind }] : []));
  const byKind = new Map<PlanObjectKind, string[]>();
  for (const r of rows) byKind.set(r.objectKind, [...(byKind.get(r.objectKind) ?? []), r.objectId]);
  const faces = new Map<string, ThingFace>();
  for (const [kind, ids] of byKind) for (const [id, face] of await thingsOf(dbx, kind, ids)) faces.set(`${kind}:${id}`, face);
  const [looks, pictures, blog] = await Promise.all([campaignLooks(dbx, byKind.get("campaign") ?? []), postPictures(dbx, byKind.get("post") ?? []), blogPostFaces(dbx, byKind.get("blog_post") ?? [])]);
  const pictureOf = (kind: PlanObjectKind, id: string): string | null =>
    kind === "campaign" ? (looks.get(id)?.picture ?? null) : kind === "post" ? (pictures.get(id) ?? null) : kind === "blog_post" ? (blog[`blog_post:${id}`]?.picture ?? null) : null;
  for (const r of rows) {
    const face = faces.get(`${r.objectKind}:${r.objectId}`);
    const state = face?.state ?? "gone";
    const item: PlanItem = {
      kind: r.objectKind,
      id: r.objectId,
      name: face?.name ?? "",
      at: face?.at ?? null,
      state,
      stateWords: face ? (STATE_WORDS[state] ?? state) : "Gone",
      href: thingHref(r.objectKind, r.objectId),
      picture: face ? pictureOf(r.objectKind, r.objectId) : null,
      addedAt: r.addedAt,
      addedBy: r.addedBy,
      exists: Boolean(face),
    };
    out.set(r.planId, [...(out.get(r.planId) ?? []), item]);
  }
  return out;
}

/** Add a thing to a plan; refused while it is in another live plan. Writes the plan's row and nothing of the thing. */
export async function addPlanItem(db: DbOrTx, by: User, planId: string, kind: unknown, objectId: unknown): Promise<Refused | { added: boolean }> {
  if (!isPlanObjectKind(kind)) return { error: PLAN_REFUSE.kind };
  if (typeof objectId !== "string" || !objectId || objectId.length > 40) return { error: PLAN_REFUSE.thingNotFound(kind, String(objectId ?? "")) };
  return db.transaction(async (tx) => {
    const [plan] = await tx.select().from(plans).where(eq(plans.id, planId)).for("update").limit(1);
    if (!plan) return { error: PLAN_REFUSE.notFound(planId) };
    if (plan.archivedAt) return { error: PLAN_REFUSE.archived };
    if (!mayChangePlan(by, plan)) return { error: PLAN_REFUSE.notYours };
    if (!(await thingsOf(tx, kind, [objectId])).has(objectId)) return { error: PLAN_REFUSE.thingNotFound(kind, objectId) };
    // A journey's email: its clicks name the journey, never the campaign, so it would count nothing here.
    if (kind === "campaign" && (await tx.execute(sql`SELECT 1 FROM campaigns WHERE id = ${objectId} AND journey_id IS NOT NULL`)).length) return { error: PLAN_REFUSE.journeyEmail };
    const [held] = await tx
      .select({ planId: planItems.planId, name: plans.name, archivedAt: plans.archivedAt })
      .from(planItems)
      .innerJoin(plans, eq(plans.id, planItems.planId))
      .where(and(eq(planItems.objectKind, kind), eq(planItems.objectId, objectId)))
      .for("update", { of: planItems })
      .limit(1);
    if (held?.planId === planId) return { added: false };
    if (held && !held.archivedAt) return { error: PLAN_REFUSE.inOtherPlan(kind, held.name) };
    if (held) await tx.delete(planItems).where(and(eq(planItems.objectKind, kind), eq(planItems.objectId, objectId)));
    // A race with another add of the same thing ends on the key: the second is refused as in another plan.
    const [row] = await tx.insert(planItems).values({ planId, objectKind: kind, objectId, addedBy: by.id }).onConflictDoNothing().returning();
    if (!row) {
      const [other] = await tx.select({ name: plans.name }).from(planItems).innerJoin(plans, eq(plans.id, planItems.planId)).where(and(eq(planItems.objectKind, kind), eq(planItems.objectId, objectId))).limit(1);
      return { error: PLAN_REFUSE.inOtherPlan(kind, other?.name ?? "") };
    }
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "plan.item_added", targetType: "plan", targetId: planId, meta: { kind, object_id: objectId, moved: Boolean(held) } });
    return { added: true };
  });
}

/** Its own rows, its hold and its state stay as they were. */
export async function removePlanItem(db: Db, by: User, planId: string, kind: unknown, objectId: unknown): Promise<Refused | { removed: boolean }> {
  if (!isPlanObjectKind(kind)) return { error: PLAN_REFUSE.kind };
  if (typeof objectId !== "string" || !objectId) return { error: PLAN_REFUSE.notInPlan(kind) };
  return db.transaction(async (tx) => {
    const [plan] = await tx.select().from(plans).where(eq(plans.id, planId)).for("update").limit(1);
    if (!plan) return { error: PLAN_REFUSE.notFound(planId) };
    if (plan.archivedAt) return { error: PLAN_REFUSE.archived };
    if (!mayChangePlan(by, plan)) return { error: PLAN_REFUSE.notYours };
    const gone = await tx
      .delete(planItems)
      .where(and(eq(planItems.planId, planId), eq(planItems.objectKind, kind), eq(planItems.objectId, objectId)))
      .returning({ id: planItems.objectId });
    if (!gone.length) return { error: PLAN_REFUSE.notInPlan(kind) };
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "plan.item_removed", targetType: "plan", targetId: planId, meta: { kind, object_id: objectId } });
    return { removed: true };
  });
}

export async function planThingIds(dbx: DbOrTx, planId: string): Promise<Set<string>> {
  const rows = await dbx.select({ kind: planItems.objectKind, id: planItems.objectId }).from(planItems).where(eq(planItems.planId, planId));
  return new Set(rows.map((r) => `${r.kind}:${r.id}`));
}
