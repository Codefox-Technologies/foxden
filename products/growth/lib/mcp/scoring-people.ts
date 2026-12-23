import { eq } from "drizzle-orm";
import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { contacts } from "@/lib/db/schema";
import { liveModel } from "@/lib/scoring/live";
import { addScorePoints, contactScore, scoredContacts, scoreLedger, stopScoring } from "@/lib/scoring/people";
import { ADD, answer, CHANGE, READ, refuse, type Tool } from "./kit";

const CONTACT_REFUSE = "No contact has that id: list_contacts gives them.";

const getContactScoreTool: Tool = {
  def: {
    name: "get_contact_score",
    title: "Explain a person's lead score",
    description:
      "One person's lead score, every point of it explained: the score, the threshold they are in (Warm, Sales-ready) and since when, " +
      "their interest groups and top interest, whether they asked not to be scored, and each point newest first: the rule, what they did, " +
      "when, the points given, what they are worth now as points fade, the rules version, and who added them by hand and why. " +
      "before (an award_id) pages back. Read this to explain a score; never guess one. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        contact_id: { type: "string", description: "A contact_id from list_contacts" },
        before: { type: "integer", description: "Optional: the oldest award_id of the last page" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Optional: at most this many points, 50 by default" },
      },
      required: ["contact_id"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const id = strArg(args.contact_id);
    const [contact] = await getDb().select({ id: contacts.id }).from(contacts).where(eq(contacts.id, id)).limit(1);
    if (!contact) return refuse(CONTACT_REFUSE);
    const [score, ledger] = await Promise.all([contactScore(getDb(), id), scoreLedger(getDb(), id, { before: typeof args.before === "number" ? args.before : null, limit: typeof args.limit === "number" ? args.limit : 50 })]);
    return answer({
      contact_id: id,
      scoring_on: score.on,
      score: score.value,
      threshold: score.band ? { threshold_id: score.band.id, name: score.band.name, since: score.bandSince?.toISOString() ?? null } : null,
      groups: score.groups.map((g) => ({ group_id: g.id, name: g.name, score: g.value })),
      top_interest: score.topInterest,
      not_scored: score.objection ? { since: score.objection.at.toISOString(), how: score.objection.how } : null,
      rules_version: score.version,
      points: ledger.lines.map((l) => ({ award_id: l.id, at: l.at.toISOString(), rule: l.rule, what: l.what, points: l.points, worth_now: l.worthNow, version: l.version, by: l.by, reason: l.reason, group_id: l.groupId })),
      more: ledger.more,
    });
  },
};

const listScoredContactsTool: Tool = {
  def: {
    name: "list_scored_contacts",
    title: "List people by lead score",
    description:
      "People by lead score, highest first: who is sales-ready, who is warm, who is heating up. score_key is main (the default) or an " +
      "interest group's id; threshold_id keeps those in one threshold; heating_up_days keeps those given points in the last N days. " +
      "Each with their score, threshold and last activity; next reads the page after. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        score_key: { type: "string", description: "Optional: main, or a group_id from get_scoring" },
        threshold_id: { type: "string", description: "Optional: a threshold_id from get_scoring" },
        heating_up_days: { type: "integer", minimum: 1, maximum: 90, description: "Optional: given points in the last this many days" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Optional: at most this many, 50 by default" },
        after: { type: "string", description: "Optional: the next value of the last page" },
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const page = await scoredContacts(getDb(), {
      scoreKey: typeof args.score_key === "string" && args.score_key ? args.score_key : "main",
      thresholdId: typeof args.threshold_id === "string" ? args.threshold_id : null,
      heatingUpDays: typeof args.heating_up_days === "number" ? args.heating_up_days : null,
      limit: typeof args.limit === "number" ? args.limit : 50,
      after: typeof args.after === "string" ? args.after : null,
    });
    const live = await liveModel(getDb());
    const name = (id: string | null) => (id ? (live?.model.thresholds.find((t) => t.id === id)?.name ?? null) : null);
    return answer({ contacts: page.rows.map((r) => ({ contact_id: r.contactId, name: r.name, email: r.email, score: r.score, threshold: name(r.band), last_activity_at: r.lastActivityAt?.toISOString() ?? null })), next: page.next });
  },
};

const addScorePointsTool: Tool = {
  def: {
    name: "add_score_points",
    title: "Add points to a person's score",
    description:
      "Add (or, negative, take away) from -100 to 100 points on a person's lead score by hand, with the reason (\"Met at the Harrogate trade " +
      "show\"), into the main score or an interest group. They fade like any point and show on the person's score with who added them " +
      "and why; a threshold they carry the person over counts as reached. Refused for someone who asked not to be scored. Returns the award " +
      "and the new score.",
    inputSchema: {
      type: "object",
      properties: {
        contact_id: { type: "string", description: "A contact_id from list_contacts" },
        points: { type: "integer", minimum: -100, maximum: 100, description: "The points, not 0" },
        reason: { type: "string", description: "Why, up to 120 characters" },
        group_id: { type: "string", description: "Optional: an interest group's id from get_scoring" },
      },
      required: ["contact_id", "points", "reason"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await addScorePoints(getDb(), ctx.user, { contactId: args.contact_id, points: args.points, reason: args.reason, groupId: args.group_id }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ award_id: done.awardId, score: done.score });
  },
};

const stopScoringContactTool: Tool = {
  def: {
    name: "stop_scoring_contact",
    title: "Stop scoring a person",
    description:
      "Record, for a manager, that a person asked not to be scored (for example by email): their points and scores are deleted at once, " +
      "nothing they do is scored from now on, and Fennec's copy of their score is cleared. Never held. Their activity stays. Only the " +
      "person undoes it, from their preferences page. Returns { stopped, changed }.",
    inputSchema: { type: "object", properties: { contact_id: { type: "string", description: "A contact_id from list_contacts" } }, required: ["contact_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await stopScoring(getDb(), ctx.user, strArg(args.contact_id), "manager");
    if (isRefused(done)) return refuse(done.error);
    return answer(done);
  },
};

export const scoringPeopleTools: readonly Tool[] = [getContactScoreTool, listScoredContactsTool, addScorePointsTool, stopScoringContactTool];
