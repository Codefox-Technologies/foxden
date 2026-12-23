import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { addPlanItem, listPlanItems, removePlanItem, type PlanItem } from "@/lib/plans/items";
import { archivePlan, createPlan, getPlan, listPlans, mayChangePlan, updatePlan, asPlan, type Plan, type PlanInput, type PlanRow } from "@/lib/plans/plans";
import { readPlanResults, type PlanResults } from "@/lib/plans/results";
import { broughtLine, GOAL_KINDS, PLAN_OBJECT_KINDS, PLAN_RESULTS_WORDS } from "@/lib/plans/words";
import { dealsState } from "@/lib/revenue/deals";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { ADD, answer, CHANGE, READ, refuse, type Tool } from "./kit";

/**
 * A plan sends nothing, so none of these asks the hold. A person who may not see revenue gets no money field at all
 * (no budget, no credit, no cost, no revenue target).
 */

const PLAN_ID = { type: "string", description: "A plan's id (pln_...), from list_plans" } as const;
const THING = {
  object_kind: { type: "string", enum: [...PLAN_OBJECT_KINDS], description: `The kind of thing: ${PLAN_OBJECT_KINDS.join(", ")}` },
  object_id: { type: "string", description: "The thing's id, from its own area's list tool (list_campaigns, list_posts and so on)" },
} as const;
const FIELDS = {
  name: { type: "string", maxLength: 80, description: "The plan's name, such as Spring open day" },
  brief: { type: "string", maxLength: 2000, description: "Optional: what the launch is for, in a few lines" },
  goal_kind: { type: "string", enum: [...GOAL_KINDS], description: `Optional: what the goal counts, one of ${GOAL_KINDS.join(", ")} (none by default)` },
  goal_target: { type: "integer", minimum: 1, description: "The goal's target, a whole number (revenue in hundredths of the plan's currency)" },
  starts_on: { type: "string", description: "Optional: the first day, YYYY-MM-DD" },
  ends_on: { type: "string", description: "Optional: the last day, YYYY-MM-DD, not before the first" },
  owner_id: { type: "string", description: "Optional: the person who owns it (a user id from list_members); the maker by default" },
  budget_minor: { type: "integer", minimum: 0, description: "Optional: its budget in hundredths of its currency; needs currency" },
  currency: { type: "string", description: "Optional: its currency's three-letter code, such as USD (needed for a budget or a revenue goal)" },
} as const;

/** A field not sent stays as it was. */
const inputOf = (args: Record<string, unknown>): PlanInput => ({
  name: args.name,
  brief: args.brief,
  goalKind: args.goal_kind,
  goalTarget: args.goal_target,
  startsOn: args.starts_on,
  endsOn: args.ends_on,
  ownerId: args.owner_id,
  budgetMinor: args.budget_minor,
  currency: args.currency,
  slug: args.slug,
});

/** Money only for someone who may see revenue. */
function planOut(p: Plan & { things?: number }, viewer: User, money: boolean) {
  return {
    plan_id: p.id,
    name: p.name,
    campaign_tag: p.slug,
    brief: p.brief,
    goal_kind: p.goalKind,
    ...(p.goalKind === "revenue" && !money ? {} : { goal_target: p.goalTarget }),
    starts_on: p.startsOn,
    ends_on: p.endsOn,
    owner_id: p.ownerId,
    ...(money ? { budget_minor: p.budgetMinor, currency: p.currency } : { money: PLAN_RESULTS_WORDS.noMoney }),
    version: p.version,
    archived: p.archivedAt !== null,
    archived_at: iso(p.archivedAt),
    created_at: iso(p.createdAt),
    updated_at: iso(p.updatedAt),
    you_may_change: !p.archivedAt && mayChangePlan(viewer, p),
    ...(p.things !== undefined ? { things: p.things } : {}),
  };
}

async function savedPlanOut(plan: PlanRow & { things?: number }, viewer: User) {
  return planOut({ ...asPlan(plan), things: plan.things }, viewer, await eye(getDb(), viewer));
}

const itemOut = (i: PlanItem) => ({
  object_kind: i.kind,
  object_id: i.id,
  name: i.name,
  state: i.state,
  state_words: i.stateWords,
  at: iso(i.at),
  href: i.href,
  added_at: iso(i.addedAt),
  exists: i.exists,
});

/** Never a money field for someone who may not see revenue. */
function resultsOut(r: PlanResults, items: PlanItem[]) {
  const names = new Map(items.map((i) => [`${i.kind}:${i.id}`, i.name]));
  const hidden = !r.money;
  const goal = !r.goal
    ? null
    : r.goal.kind === "revenue" && hidden
      ? { kind: r.goal.kind, days_left: r.goal.daysLeft, words: PLAN_RESULTS_WORDS.noMoney }
      : { kind: r.goal.kind, target: r.goal.target, current: r.goal.current, days_left: r.goal.daysLeft, words: r.goal.line };
  return {
    honesty: r.honesty,
    credit_model: r.model,
    figures: r.figures,
    goal,
    by_tag_alone: r.byTag,
    items: r.items.map((it) => ({
      object_kind: it.kind,
      object_id: it.id,
      name: names.get(`${it.kind}:${it.id}`) ?? "",
      figures: it.figures,
      words: it.kind === "sequence" ? PLAN_RESULTS_WORDS.sequences : broughtLine({ signups: it.figures.signups, people: it.figures.people, deals: it.money?.deals }),
      ...(it.money ? { money: it.money } : {}),
    })),
    ...(r.money ? { money: r.money } : { money_hidden: r.noMoney ?? PLAN_RESULTS_WORDS.noMoney }),
  };
}

const eye = (dbx: DbOrTx, user: User) => mayReadRevenue(dbx, user);

const listPlansTool: Tool = {
  def: {
    name: "list_plans",
    title: "List campaigns (plans)",
    description:
      "Every plan, which screens call a campaign (a launch: its things, goal, days, owner and budget), live ones by name, or the archived ones with archived true. Each with its version, how many things are in it and whether you may change it. Changes nothing.",
    inputSchema: { type: "object", properties: { archived: { type: "boolean", description: "The archived plans instead" } } },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const money = await eye(getDb(), ctx.user);
    return answer({ plans: (await listPlans(getDb(), { archived: args.archived === true })).map((p) => planOut(p, ctx.user, money)) });
  },
};

const getPlanTool: Tool = {
  def: {
    name: "get_plan",
    title: "Read a campaign (plan)",
    description:
      "One plan (screens call it a campaign): its name, campaign tag, brief, goal, days, owner, version and the things in it (each with its name, state and day), with what it brought or helped, each person once: people, sign-ups, visits, replies and meetings, the goal so far, and each thing's own. Money (deals, credit, cost, budget) only for someone who may see revenue. Changes nothing.",
    inputSchema: { type: "object", properties: { plan_id: PLAN_ID }, required: ["plan_id"] },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const plan = await getPlan(db, strArg(args.plan_id));
    if (isRefused(plan)) return refuse(plan.error);
    const [money, items, state] = await Promise.all([eye(db, ctx.user), listPlanItems(db, plan.id), dealsState(db)]);
    const results = await readPlanResults(db, plan, { money, timeZone: state.timeZone ?? "UTC" });
    return answer({ ...planOut({ ...plan, things: items.length }, ctx.user, money), items: items.map(itemOut), results: resultsOut(results, items) });
  },
};

const createPlanTool: Tool = {
  def: {
    name: "create_plan",
    title: "Make a campaign (plan)",
    description:
      "Make a plan, which screens call a campaign (list_campaigns lists single emails), for a launch: a name, and optionally a brief, a goal and its target, its days, an owner, a budget and its currency. Its campaign tag is made from its name unless you give one, and links tagged with it count for the plan. Sends nothing. Returns it.",
    inputSchema: {
      type: "object",
      properties: { ...FIELDS, slug: { type: "string", description: "Optional: its campaign tag (letters, numbers and hyphens); made from its name otherwise" } },
      required: ["name"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await createPlan(getDb(), ctx.user, inputOf(args));
    if (isRefused(done)) return refuse(done.error);
    return answer(await savedPlanOut({ ...done, things: 0 }, ctx.user));
  },
};

const updatePlanTool: Tool = {
  def: {
    name: "update_plan",
    title: "Change a campaign (plan)",
    description:
      "Change a plan (its owner, its maker, or a person who can manage the app): only the fields sent change; null clears an optional one. Give the version get_plan answered: a plan changed since is refused. Its campaign tag never changes. Returns it.",
    inputSchema: {
      type: "object",
      properties: { plan_id: PLAN_ID, version: { type: "integer", description: "The version get_plan or list_plans answered" }, ...FIELDS },
      required: ["plan_id", "version"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const { slug: _slug, ...input } = inputOf(args);
    const done = await updatePlan(getDb(), ctx.user, strArg(args.plan_id), input, args.version);
    if (isRefused(done)) return refuse(done.error);
    return answer(await savedPlanOut(done, ctx.user));
  },
};

const addToPlanTool: Tool = {
  def: {
    name: "add_to_plan",
    title: "Add a thing to a campaign (plan)",
    description:
      "Put a campaign, journey, post, page, form, blog post, short link or sequence in a plan. A thing is in one plan at a time; one in an archived plan moves. It never releases, sends or changes the thing: a held thing stays held. Its past counts at once.",
    inputSchema: { type: "object", properties: { plan_id: PLAN_ID, ...THING }, required: ["plan_id", "object_kind", "object_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await addPlanItem(getDb(), ctx.user, strArg(args.plan_id), args.object_kind, strArg(args.object_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ plan_id: strArg(args.plan_id), object_kind: args.object_kind, object_id: strArg(args.object_id), added: done.added });
  },
};

const removeFromPlanTool: Tool = {
  def: {
    name: "remove_from_plan",
    title: "Take a thing out of a campaign (plan)",
    description:
      "Take a thing out of a plan: it stops counting for the plan, unless its links carry the plan's campaign tag. The thing itself, its state and its hold stay exactly as they were. Returns whether it was removed.",
    inputSchema: { type: "object", properties: { plan_id: PLAN_ID, ...THING }, required: ["plan_id", "object_kind", "object_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await removePlanItem(getDb(), ctx.user, strArg(args.plan_id), args.object_kind, strArg(args.object_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ plan_id: strArg(args.plan_id), object_kind: args.object_kind, object_id: strArg(args.object_id), removed: done.removed });
  },
};

const archivePlanTool: Tool = {
  def: {
    name: "archive_plan",
    title: "Archive a campaign (plan)",
    description:
      "Archive a plan (its owner, its maker, or a person who can manage the app): it leaves the list and nothing in it can change. Its things stay as they were, held ones included, and may join another plan. Optionally give the version. Returns it.",
    inputSchema: { type: "object", properties: { plan_id: PLAN_ID, version: { type: "integer", description: "Optional: the version you read; refused if the plan changed since" } }, required: ["plan_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await archivePlan(getDb(), ctx.user, strArg(args.plan_id), args.version);
    if (isRefused(done)) return refuse(done.error);
    return answer(await savedPlanOut(done, ctx.user));
  },
};

export const plansTools: readonly Tool[] = [listPlansTool, getPlanTool, createPlanTool, updatePlanTool, addToPlanTool, removeFromPlanTool, archivePlanTool];
