import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { and, asc, eq, isNotNull, isNull, like, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { campaignNames, plans, users, type PlanGoalKind } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { slugOf } from "@/lib/revenue/campaign-names";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { GOAL_KINDS, PLAN_LIMITS, PLAN_REFUSE } from "./words";

/**
 * Plans: one launch, its brief, goal, days, owner and budget, and the things in it. Anyone who can use the app sees
 * every plan and may make one; its owner, its maker, or a person who can manage the app changes or archives it
 * (`mayChangePlan`). A change names the version it read and is refused when the plan moved since. A plan is archived,
 * never deleted.
 * Its slug is its campaign tag, claimed in campaign_names in the same transaction (an existing live name is reused,
 * so links already tagged with it count). The slug never changes after the plan is made: links carry it.
 */

export type PlanRow = typeof plans.$inferSelect;

/** One made on a number, a goal nothing counts any more, has no goal. */
export type Plan = Omit<PlanRow, "goalKind"> & { goalKind: PlanGoalKind };
const planGoalKind = (p: Pick<PlanRow, "goalKind">): PlanGoalKind => (p.goalKind === "number" || p.goalKind === "gain" ? "none" : p.goalKind);
export const asPlan = (p: PlanRow): Plan => ({ ...p, goalKind: planGoalKind(p), goalTarget: planGoalKind(p) === "none" ? null : p.goalTarget });

export interface PlanInput {
  name?: unknown;
  brief?: unknown;
  goalKind?: unknown;
  goalTarget?: unknown;
  startsOn?: unknown;
  endsOn?: unknown;
  ownerId?: unknown;
  budgetMinor?: unknown;
  currency?: unknown;
  /** Only when making a plan. */
  slug?: unknown;
}

type Fields = Pick<Plan, "name" | "brief" | "goalKind" | "goalTarget" | "startsOn" | "endsOn" | "ownerId" | "budgetMinor" | "currency">;

export const mayChangePlan = (by: Pick<User, "id" | "role">, p: Pick<PlanRow, "ownerId" | "createdBy">): boolean => p.ownerId === by.id || p.createdBy === by.id || canManage(by);

/** A campaign tag made from a name or typed: lower case, `a-z0-9` runs joined by one hyphen, at most 60; null when none is left. */
export function planSlugOf(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, PLAN_LIMITS.slug)
    .replace(/-+$/, "");
  // The campaign names' own rules too: an address or a token is never a tag.
  return s && slugOf(s) === s ? s : null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
function readDay(v: unknown): string | null | undefined {
  if (v === null || v === "") return null;
  if (typeof v !== "string" || !DAY.test(v)) return undefined;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : undefined;
}
const wholeNumber = (v: unknown): number | undefined => {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof n === "number" && Number.isSafeInteger(n) ? n : undefined;
};

/** Goals whose figures are money's: set only by a person who may see revenue. */
const MONEY_GOALS: readonly PlanGoalKind[] = ["deals", "revenue"];

/**
 * Read a plan's fields: a whole one for a new plan, or what is sent laid over the plan it changes. A person who may
 * not see revenue (`mayReadRevenue`) sets no budget, currency or money goal and changes no revenue goal; their
 * refusal names no figure, so it says nothing of what the plan holds.
 */
async function readFields(dbx: DbOrTx, input: PlanInput, was: PlanRow | null, by: User): Promise<Refused | Fields> {
  const has = (k: keyof PlanInput) => input[k] !== undefined;
  const money = await mayReadRevenue(dbx, by);
  const wasKind = was ? planGoalKind(was) : "none";
  const changesGoal = has("goalKind") || has("goalTarget");
  if (!money) {
    const sentKind = has("goalKind") ? (input.goalKind === null ? "none" : input.goalKind) : undefined;
    const newMoneyGoal = sentKind !== undefined && sentKind !== wasKind && MONEY_GOALS.includes(sentKind as PlanGoalKind);
    const touchesRevenueGoal = was?.goalKind === "revenue" && changesGoal;
    if (has("budgetMinor") || has("currency") || newMoneyGoal || touchesRevenueGoal) return { error: PLAN_REFUSE.money };
  }
  const name = has("name") ? (typeof input.name === "string" ? input.name.trim().replace(/\s+/g, " ") : "") : (was?.name ?? "");
  if (!name || name.length > PLAN_LIMITS.name) return { error: PLAN_REFUSE.name };
  const brief = has("brief") ? (input.brief === null ? "" : typeof input.brief === "string" ? input.brief.trim() : null) : (was?.brief ?? "");
  if (brief === null || brief.length > PLAN_LIMITS.brief) return { error: PLAN_REFUSE.brief };

  const goalKind = (has("goalKind") ? (input.goalKind === null ? "none" : input.goalKind) : wasKind) as PlanGoalKind;
  if (!GOAL_KINDS.includes(goalKind)) return { error: PLAN_REFUSE.goalKind };
  let goalTarget: number | null;
  if (goalKind === "none") {
    if (has("goalTarget") && input.goalTarget !== null && input.goalTarget !== "") return { error: PLAN_REFUSE.goalNone };
    goalTarget = null;
  } else {
    // A target is never carried across a change of kind: it counted something else (and may have been money).
    const raw = has("goalTarget") ? input.goalTarget : goalKind === was?.goalKind ? was.goalTarget : null;
    const n = wholeNumber(raw);
    if (n === undefined || n < 1) return { error: PLAN_REFUSE.goalTarget };
    goalTarget = n;
  }

  const startsOn = has("startsOn") ? readDay(input.startsOn) : (was?.startsOn ?? null);
  if (startsOn === undefined) return { error: PLAN_REFUSE.day("start") };
  const endsOn = has("endsOn") ? readDay(input.endsOn) : (was?.endsOn ?? null);
  if (endsOn === undefined) return { error: PLAN_REFUSE.day("end") };
  if (startsOn && endsOn && endsOn < startsOn) return { error: PLAN_REFUSE.days };

  let currency: string | null = was?.currency ?? null;
  if (has("currency")) {
    if (input.currency === null || input.currency === "") currency = null;
    else if (typeof input.currency === "string" && /^[A-Za-z]{3}$/.test(input.currency.trim())) currency = input.currency.trim().toUpperCase();
    else return { error: PLAN_REFUSE.currency };
  }
  let budgetMinor: number | null = was?.budgetMinor ?? null;
  if (has("budgetMinor")) {
    if (input.budgetMinor === null || input.budgetMinor === "") budgetMinor = null;
    else {
      const n = wholeNumber(input.budgetMinor);
      if (n === undefined || n < 0) return { error: PLAN_REFUSE.budget };
      budgetMinor = n;
    }
  }
  if (budgetMinor !== null && !currency) return { error: PLAN_REFUSE.budgetCurrency };
  if (goalKind === "revenue" && !currency) return { error: PLAN_REFUSE.revenueCurrency };

  // Never an agent.
  let ownerId: string | null = was ? was.ownerId : by.kind === "person" ? by.id : null;
  if (has("ownerId")) {
    if (input.ownerId === null || input.ownerId === "") ownerId = null;
    else {
      if (typeof input.ownerId !== "string") return { error: PLAN_REFUSE.owner };
      const [who] = await dbx.select({ id: users.id }).from(users).where(and(eq(users.id, input.ownerId), eq(users.kind, "person"))).limit(1);
      if (!who) return { error: PLAN_REFUSE.owner };
      ownerId = who.id;
    }
  }
  return { name, brief, goalKind, goalTarget, startsOn, endsOn, ownerId, budgetMinor, currency };
}

async function freeSlug(dbx: DbOrTx, base: string): Promise<string> {
  const taken = new Set((await dbx.select({ slug: plans.slug }).from(plans).where(and(isNull(plans.archivedAt), like(plans.slug, `${base.slice(0, 50)}%`)))).map((r) => r.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const end = `-${n}`;
    const s = `${base.slice(0, PLAN_LIMITS.slug - end.length).replace(/-+$/, "")}${end}`;
    if (!taken.has(s)) return s;
  }
}

/** `byDays`: by the day each starts (else ends), those with no days last. */
export async function listPlans(dbx: DbOrTx, opts: { archived?: boolean; limit?: number; offset?: number; byDays?: boolean } = {}): Promise<Array<Plan & { things: number }>> {
  const things = sql<number>`(SELECT count(*)::int FROM plan_items i WHERE i.plan_id = ${plans.id} AND i.object_kind <> 'task')`;
  const q = dbx
    .select({ plan: plans, things })
    .from(plans)
    .where(opts.archived ? isNotNull(plans.archivedAt) : isNull(plans.archivedAt))
    .orderBy(...(opts.byDays ? [sql`coalesce(${plans.startsOn}, ${plans.endsOn}) ASC NULLS LAST`, asc(sql`lower(${plans.name})`)] : opts.archived ? [sql`${plans.archivedAt} DESC`] : [asc(sql`lower(${plans.name})`)]), asc(plans.id))
    .$dynamic();
  if (opts.limit !== undefined) q.limit(opts.limit).offset(opts.offset ?? 0);
  const rows = await q;
  return rows.map((r) => ({ ...asPlan(r.plan), things: Number(r.things) }));
}

export async function countPlans(dbx: DbOrTx, opts: { archived?: boolean } = {}): Promise<number> {
  const [row] = await dbx.select({ n: sql<number>`count(*)::int` }).from(plans).where(opts.archived ? isNotNull(plans.archivedAt) : isNull(plans.archivedAt));
  return Number(row?.n ?? 0);
}

export async function getPlan(dbx: DbOrTx, id: string): Promise<Refused | Plan> {
  const [row] = await dbx.select().from(plans).where(eq(plans.id, id)).limit(1);
  return row ? asPlan(row) : { error: PLAN_REFUSE.notFound(id) };
}

/** Make a plan, and claim its campaign tag in campaign_names (reused when a live name already has it). */
export async function createPlan(db: DbOrTx, by: User, input: PlanInput): Promise<Refused | PlanRow> {
  let base: string | null = null;
  try {
    return await db.transaction(async (tx) => {
      const fields = await readFields(tx, input, null, by);
      if ("error" in fields) return fields;
      const typed = input.slug !== undefined && input.slug !== null && input.slug !== "";
      base = planSlugOf(typed ? input.slug : fields.name);
      if (!base) return { error: PLAN_REFUSE.slug };
      const slug = typed ? base : await freeSlug(tx, base);
      const now = new Date();
      const [row] = await tx
        .insert(plans)
        .values({ id: newId("pln"), slug, ...fields, createdBy: by.id, createdAt: now, updatedAt: now })
        .returning();
      const [known] = await tx.select({ id: campaignNames.id }).from(campaignNames).where(and(eq(campaignNames.slug, slug), isNull(campaignNames.archivedAt))).limit(1);
      if (!known) {
        const [name] = await tx.insert(campaignNames).values({ id: newId("cpn"), slug, label: fields.name, createdBy: by.id }).returning({ id: campaignNames.id });
        await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign_name.added", targetType: "campaign_name", targetId: name!.id });
      }
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "plan.created", targetType: "plan", targetId: row!.id });
      return row!;
    });
  } catch (err) {
    if (base && isUniqueViolation(err)) return { error: PLAN_REFUSE.slugTaken(base) };
    throw err;
  }
}

/** From the version the caller read: refused when it moved since. */
export async function updatePlan(db: Db, by: User, id: string, input: PlanInput, version: unknown): Promise<Refused | PlanRow> {
  if (typeof version !== "number" || !Number.isInteger(version)) return { error: PLAN_REFUSE.version };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(plans).where(eq(plans.id, id)).for("update").limit(1);
    if (!row) return { error: PLAN_REFUSE.notFound(id) };
    if (row.archivedAt) return { error: PLAN_REFUSE.archived };
    if (!mayChangePlan(by, row)) return { error: PLAN_REFUSE.notYours };
    if (row.version !== version) return { error: PLAN_REFUSE.stale };
    const fields = await readFields(tx, input, row, by);
    if ("error" in fields) return fields;
    // A goal on a number stays stored as it was until another goal takes its place.
    const goal = row.goalKind === planGoalKind(row) ? {} : fields.goalKind === "none" ? { goalKind: row.goalKind, goalTarget: row.goalTarget } : { goalNumberId: null };
    const [saved] = await tx
      .update(plans)
      .set({ ...fields, ...goal, version: row.version + 1, updatedAt: new Date() })
      .where(eq(plans.id, id))
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "plan.updated", targetType: "plan", targetId: id });
    return saved!;
  });
}

/**
 * Archive a plan. Its things keep every row of their own, their holds included, and stay listed with it. Its campaign
 * name stays: links carry it.
 */
export async function archivePlan(db: Db, by: User, id: string, version?: unknown): Promise<Refused | PlanRow> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(plans).where(eq(plans.id, id)).for("update").limit(1);
    if (!row) return { error: PLAN_REFUSE.notFound(id) };
    if (row.archivedAt) return row;
    if (!mayChangePlan(by, row)) return { error: PLAN_REFUSE.notYours };
    if (version !== undefined && version !== row.version) return { error: PLAN_REFUSE.stale };
    const [saved] = await tx
      .update(plans)
      .set({ archivedAt: new Date(), version: row.version + 1, updatedAt: new Date() })
      .where(eq(plans.id, id))
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "plan.archived", targetType: "plan", targetId: id });
    return saved!;
  });
}
