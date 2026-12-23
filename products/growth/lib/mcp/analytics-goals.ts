import { isRefused } from "@/lib/access/manage";
import { addGoal, archiveGoal, formNames, goalFigures, goalWhat, listGoals, updateGoal, type GoalFigures, type GoalRow } from "@/lib/analytics/goals";
import { eventsSeen } from "@/lib/analytics/events";
import { readWebsiteQuestion } from "@/lib/analytics/website";
import { GOAL_WORDS } from "@/lib/analytics/goal-words";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { readScope } from "@/lib/revenue/results";
import { QUESTION_PARAMS } from "./analytics-question";
import { ADD, answer, CHANGE, READ, refuse, type Tool } from "./kit";

const SITE = { type: "string", description: `all (the default), or a site_id from list_tracked_sites` } as const;
const GOAL_ID = { type: "string", description: "The goal, from list_goals" } as const;
const GOAL_FIELDS = {
  name: { type: "string", maxLength: 80, description: "Its name, such as Asked for a check" },
  kind: { type: "string", enum: ["event", "page", "signup"], description: `event: an action happens; page: a page is viewed; signup: a sign-up on a ${HEAD.name} form` },
  event_name: { type: "string", maxLength: 60, description: "For event: the action's name as the site sends it (list_site_events)" },
  prop_key: { type: "string", maxLength: 40, description: "For event, optional: a property's key the action must carry" },
  prop_value: { type: "string", maxLength: 100, description: "With prop_key: its value" },
  path: { type: "string", maxLength: 300, description: "For page: the path, such as /price-book; a * at its end matches anything after it" },
  form_id: { type: "string", description: "For signup, optional: one form (list_forms); left out, any form" },
  value_kind: { type: "string", enum: ["none", "fixed", "event"], description: "What a conversion is worth: nothing (the default), a fixed amount, or the action's own value" },
  value: { type: "number", minimum: 0, description: "For fixed: the amount, in whole units (1800.50)" },
  currency: { type: "string", maxLength: 3, description: "For fixed: its three-letter currency (USD)" },
  site_id: { type: "string", description: "Its site; left out, every site" },
} as const;

const rememberedOut = (r: GoalFigures["remembered"]) => (r ? { converted: r.converted, visits: r.visits, median_seconds_to_reach: r.medianSeconds } : null);

const goalOut = (g: GoalRow, forms: Map<string, string>) => ({
  goal_id: g.id,
  name: g.name,
  what: goalWhat(g, g.formId ? forms.get(g.formId) : null),
  kind: g.kind,
  event_name: g.eventName,
  prop_key: g.propKey,
  prop_value: g.propValue,
  path: g.pathPattern,
  form_id: g.formId,
  value_kind: g.valueKind,
  value: g.valueMinor === null ? null : { amount: Number(g.valueMinor) / 100, currency: g.currency },
  site_id: g.siteId,
  archived: g.archivedAt !== null,
});

const listGoalsTool: Tool = {
  def: {
    name: "list_goals",
    title: "List the website's goals",
    description:
      "The website's goals with their figures over a period (and filters, as get_website_results takes them): completions, converting visitors and the " +
      "conversion rate (with visitors told apart), per 100 visits, value per currency (never added to won revenue), and remembered visits that reached it. Changes nothing.",
    inputSchema: { type: "object", properties: { site: SITE, ...QUESTION_PARAMS } },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const q = readWebsiteQuestion(readScope(args.site), args);
    if ("error" in q) return refuse(q.error);
    const db = getDb();
    const [list, forms] = await Promise.all([listGoals(db), formNames(db)]);
    const rows = [];
    for (const g of list) {
      const f = await goalFigures(db, g, q);
      rows.push({
        ...goalOut(g, forms),
        completions: f.completions,
        converting_visitors: f.converting,
        conversion_rate_percent: f.ratePercent,
        per_100_visits: f.per100Visits,
        value: f.value.map((v) => ({ currency: v.currency, amount: v.minor / 100 })),
        remembered: rememberedOut(f.remembered),
      });
    }
    return answer({ goals: rows, words: GOAL_WORDS.notes });
  },
};

const addGoalTool: Tool = {
  def: {
    name: "add_goal",
    title: "Add a goal",
    description: `Add a website goal (at most 50 live): an action, a page viewed or a sign-up, worth nothing, a fixed amount or the action's value. Anyone who can use ${HEAD.name} may; nothing leaves ${HEAD.name}. Returns the goal.`,
    inputSchema: { type: "object", properties: GOAL_FIELDS, required: ["name", "kind"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await addGoal(getDb(), ctx.user, { ...args, site_id: args.site_id });
    if (isRefused(done)) return refuse(done.error);
    return answer(goalOut(done, await formNames(getDb())));
  },
};

const updateGoalTool: Tool = {
  def: {
    name: "update_goal",
    title: "Change a goal",
    description: "Change a goal: any of its fields, the rest kept. Returns the goal.",
    inputSchema: { type: "object", properties: { goal_id: GOAL_ID, ...GOAL_FIELDS }, required: ["goal_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateGoal(getDb(), ctx.user, String(args.goal_id ?? ""), args);
    if (isRefused(done)) return refuse(done.error);
    return answer(goalOut(done, await formNames(getDb())));
  },
};

const archiveGoalTool: Tool = {
  def: {
    name: "archive_goal",
    title: "Archive a goal",
    description: "Archive a goal: it leaves every list and figure, and is kept for 25 months. Returns the goal.",
    inputSchema: { type: "object", properties: { goal_id: GOAL_ID }, required: ["goal_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await archiveGoal(getDb(), ctx.user, String(args.goal_id ?? ""));
    if (isRefused(done)) return refuse(done.error);
    return answer(goalOut(done, await formNames(getDb())));
  },
};

const listSiteEventsTool: Tool = {
  def: {
    name: "list_site_events",
    title: "List the actions a website sent",
    description:
      "Every action name the website's script sent in a period (button presses, SiteSignup.event calls, outbound links, downloads, forms sent, pages not found), " +
      "with counts, the pages it happened on (the top three) and whether a goal counts it. Changes nothing.",
    inputSchema: { type: "object", properties: { site: SITE, ...QUESTION_PARAMS } },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const q = readWebsiteQuestion(readScope(args.site), args);
    if ("error" in q) return refuse(q.error);
    const seen = await eventsSeen(getDb(), q);
    return answer({ events: seen.map((e) => ({ name: e.name, kind: e.kind, events: e.events, pages: e.pages, goal_id: e.goalId })) });
  },
};

export const analyticsGoalTools: readonly Tool[] = [listGoalsTool, addGoalTool, updateGoalTool, archiveGoalTool, listSiteEventsTool];
