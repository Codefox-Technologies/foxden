import { eq } from "drizzle-orm";
import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { getDb } from "@/lib/db/client";
import { HEAD } from "@/lib/brand/head";
import { contacts } from "@/lib/db/schema";
import { kindsHere } from "@/lib/scoring/activity/available";
import { contactActivityPage } from "@/lib/scoring/activity/history";
import { KIND_GROUPS } from "@/lib/scoring/activity/kinds";
import { matchRefs, matchWords } from "@/lib/scoring/activity/match";
import type { ScoreModel } from "@/lib/scoring/model";
import { namesForMatches } from "@/lib/scoring/names";
import { checkScoreRules, discardScoreDraft, publishScoreRules, RESCORE_DAYS, scoringOn, scoringRows, turnScoringOff, updateScoreRules } from "@/lib/scoring/rules";
import { ceilingWords, fadeWords, progressWords, ruleWords, RULES_REFUSE } from "@/lib/scoring/words";
import { scoreFigures } from "@/lib/scoring/figures";
import { askPreview, previewWords } from "@/lib/scoring/preview";
import { isRefused } from "@/lib/access/manage";
import { answer, CHANGE, DESTROY, OUTWARD, READ, refuse, type Tool } from "./kit";
import { scoringPeopleTools } from "./scoring-people";

const CONTACT_REFUSE = "No contact has that id: list_contacts gives them.";

const listActivityKindsTool: Tool = {
  def: {
    name: "list_activity_kinds",
    title: "List the kinds of activity",
    description:
      `The things a known person can do that ${HEAD.name} sees, which point rules (lead scoring), journey triggers and segment fields name: ` +
      "opening or clicking a campaign, signing up on a form, answering a form's question, asking for or downloading a guide, " +
      "viewing a page on the company's website (a remembered, joined browser), a named event the website sends, " +
      "unsubscribing. Each with where it comes from, the fields of its match, an example match, and whether it works here now " +
      "(page views need a site that remembers visitors). Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const kinds = await kindsHere(getDb());
    return answer({
      kinds: kinds.map((k) => ({
        kind: k.kind,
        label: k.label,
        group: KIND_GROUPS.find((g) => g.id === k.group)!.label,
        from: k.from,
        fields: k.fields,
        example: { match: k.example, words: matchWords(k.example) },
        available: k.available,
        why_not: k.why,
      })),
    });
  },
};

const KINDS = ["email_open", "email_click", "signup", "form_answer", "guide", "survey_answer", "unsubscribed", "page_view", "site_event", "points"] as const;

const listContactActivityTool: Tool = {
  def: {
    name: "list_contact_activity",
    title: "List what a person did",
    description:
      `Everything one person did that ${HEAD.name} saw, newest first, in words: campaigns they opened and links they clicked, forms they signed up on ` +
      "and what they answered, guides they asked for or downloaded, survey answers, unsubscribes, pages they viewed on the company's website " +
      "(once their browser was remembered and joined to them) and points added by hand. kinds narrows it; before (an activity_id) pages back. " +
      "live is false for a page back-filled when their browser was joined (it gives points and starts no journey). overflow names the days " +
      `on which more was done than the 200 a day ${HEAD.name} keeps. Changes nothing.`,
    inputSchema: {
      type: "object",
      properties: {
        contact_id: { type: "string", description: "A contact_id from list_contacts" },
        kinds: { type: "array", items: { type: "string", enum: [...KINDS] }, description: "Optional: only these kinds" },
        before: { type: "integer", description: "Optional: the oldest activity_id of the last page" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Optional: at most this many, 50 by default" },
      },
      required: ["contact_id"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const id = strArg(args.contact_id);
    const [contact] = await getDb().select({ id: contacts.id }).from(contacts).where(eq(contacts.id, id)).limit(1);
    if (!contact) return refuse(CONTACT_REFUSE);
    const kinds = Array.isArray(args.kinds) ? args.kinds.filter((k): k is (typeof KINDS)[number] => (KINDS as readonly unknown[]).includes(k)) : [];
    const page = await contactActivityPage(getDb(), id, { kinds, before: typeof args.before === "number" ? args.before : null, limit: typeof args.limit === "number" ? args.limit : 50 });
    return answer({
      contact_id: id,
      activity: page.lines.map((l) => ({ activity_id: l.id, at: l.at.toISOString(), kind: l.kind, words: l.words, live: l.live, object: l.object })),
      more: page.more,
      overflow: page.overflow,
    });
  },
};

async function modelAnswer(model: ScoreModel) {
  const names = await namesForMatches(getDb(), model.rules.flatMap((r) => matchRefs(r.match)));
  return {
    in_words: {
      rules: model.rules.map((r) => ({ rule_id: r.id, words: ruleWords(r, names, model.groups) })),
      thresholds: model.thresholds.map((t) => `${t.name} at ${t.points}`),
      fading: fadeWords(model.half_life_days),
      ceiling: ceilingWords(model.ceiling),
    },
    model,
  };
}

const getScoringTool: Tool = {
  def: {
    name: "get_scoring",
    title: "Get the lead scoring rules",
    description:
      `How ${HEAD.name} scores people (lead scoring): whether scoring is on, the live version of the point rules, thresholds (who is warm, who is ` +
      "sales-ready), interest groups, fading and the ceiling, in words and as JSON; the draft, if any, with its revision (update_score_rules " +
      "and publish_score_rules name it) and whether it waits for a person to publish it. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const { live, draft } = await scoringRows(getDb());
    const figures = live ? await scoreFigures(getDb(), live.model) : null;
    return answer({
      on: scoringOn(live),
      live: live ? { version: live.version, published_at: live.publishedAt?.toISOString() ?? null, cleared: live.clear, ...(await modelAnswer(live.model)) } : null,
      people: figures
        ? {
            per_threshold: live!.model.thresholds.map((t) => ({ threshold_id: t.id, name: t.name, points: t.points, people: figures.perThreshold[t.id] ?? 0 })),
            below_lowest: figures.below,
            no_points: figures.none,
            heating_up_this_week: figures.heatingUp,
            cooling_this_week: figures.cooling,
          }
        : null,
      rescoring: live?.progress ? { ...live.progress, words: progressWords(live.progress) } : null,
      draft: draft
        ? {
            version: draft.version,
            revision: draft.revision,
            waits_for_person: !!draft.askedAt,
            rescore_days: draft.rescoreDays,
            sent_back: draft.sentBackNote,
            problems: await checkScoreRules(getDb(), draft.model),
            ...(await modelAnswer(draft.model)),
          }
        : null,
    });
  },
};

const MODEL_DOC =
  "The whole model: { half_life_days (7 to 365, or null: never fade), ceiling (10 to 100000, or null), groups [{ id?, name }] (up to 10), " +
  "thresholds [{ id?, name, points, tone: warm | hot }] (up to 5, rising), rules [{ id?, name, match, points (-100 to 100, not 0), group_id, " +
  "repeat { every: once | once_per_object | day | time, per_day }, from, until (YYYY-MM-DD) }] (up to 60), to_fennec }. A rule's match is " +
  "what list_activity_kinds describes. Leave an id out for a new part.";

const updateScoreRulesTool: Tool = {
  def: {
    name: "update_score_rules",
    title: "Change the draft of the score rules",
    description:
      "Change the draft of the lead scoring rules (the points each act is worth, thresholds, fading): give the whole model, " +
      "or one rule (points for an act such as visiting the pricing page or clicking an email; with its rule_id to change " +
      "it, none to add it, remove: true to take it out). A draft " +
      `changes nothing until it is published (publish_score_rules). For a person who can manage ${HEAD.name}, or an agent at that level. Returns ` +
      "the draft's revision and its problems: fix (stops a publish) and advice.",
    inputSchema: {
      type: "object",
      properties: {
        model: { type: "object", description: MODEL_DOC },
        rule: { type: "object", description: "One rule: { id?, name, match, points, group_id?, repeat?, from?, until? }" },
        remove: { type: "boolean", description: "With rule: take that rule out of the draft" },
        revision: { type: "integer", description: "Optional: the draft's revision you read (get_scoring); refused if it moved on since" },
      },
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateScoreRules(getDb(), ctx.user, { model: args.model, rule: args.rule, remove: args.remove, revision: args.revision });
    if (isRefused(done)) return refuse(done.error);
    return answer({ version: done.version, revision: done.revision, problems: done.problems });
  },
};

const discardScoreDraftTool: Tool = {
  def: {
    name: "discard_score_rules_draft",
    title: "Discard the draft of the score rules",
    description: `Throw away the draft of the lead scoring rules; the live version stays as it is. For a person who can manage ${HEAD.name}. Returns { discarded }.`,
    inputSchema: { type: "object", properties: { revision: { type: "integer", description: "The draft's revision you read (get_scoring)" } }, required: ["revision"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await discardScoreDraft(getDb(), ctx.user, args.revision);
    if (isRefused(done)) return refuse(done.error);
    return answer(done);
  },
};

const publishScoreRulesTool: Tool = {
  def: {
    name: "publish_score_rules",
    title: "Publish the score rules",
    description:
      "Publish the draft of the lead scoring rules as the next version. It changes who reaches each threshold, and so who a journey on the " +
      "score starts for: while the hold is on it asks instead, an agent's call and anyone's through a tool alike, and waits in Waiting for you until a person who can " +
      `manage ${HEAD.name} releases exactly this draft. rescore_days: 0 scores from now on; 7, 30, 90, 180 or 365 scores that many days of what ` +
      "people already did (90 by default the first time). Returns { published: version } or { asked: true }.",
    inputSchema: {
      type: "object",
      properties: {
        rescore_days: { type: "integer", enum: [...RESCORE_DAYS], description: "Optional: how many days of past activity to score" },
        revision: { type: "integer", description: "The draft's revision you read (get_scoring)" },
        note: { type: "string", description: "Optional: a note for the person who decides, up to 500 characters" },
      },
      required: ["revision"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await publishScoreRules(getDb(), ctx.user, { rescore_days: args.rescore_days, revision: args.revision, note: args.note }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer("asked" in done ? { asked: true, version: done.version } : done);
  },
};

/** Stopping is never held, so it is never asked. */
const turnScoringOffTool: Tool = {
  def: {
    name: "turn_scoring_off",
    title: "Turn scoring off",
    description:
      `Turn lead scoring off at once, for a person who can manage ${HEAD.name}: a version with no rules is published, every score and point ` +
      "is cleared (and the score's copy in Fennec), and nobody is given points from now on. Stopping is never held: it does not wait for a " +
      "person, whatever the hold. version is the live version you read (get_scoring), repeated in confirm. A draft waiting keeps its changes, " +
      "numbered after it. Returns { off: true, version }, or { off: true, already: true } when it was off.",
    inputSchema: {
      type: "object",
      properties: {
        version: { type: "integer", description: "The live version you read (get_scoring)" },
        confirm: { type: "string", description: "Repeat the version value to confirm this irreversible action." },
      },
      required: ["version", "confirm"],
    },
    annotations: DESTROY,
    confirm: { arg: "version" },
  },
  handler: async (ctx, args) => {
    const { live } = await scoringRows(getDb());
    if (live && !live.clear && args.version !== live.version) return refuse(`The live version is ${live.version}, not the one named: read get_scoring, then name it.`);
    const done = await turnScoringOff(getDb(), ctx.user);
    if (isRefused(done)) return done.error === RULES_REFUSE.alreadyOff ? answer({ off: true, already: true }) : refuse(done.error);
    return answer({ off: true, version: done.version });
  },
};

const checkScoreRulesTool: Tool = {
  def: {
    name: "check_score_rules",
    title: "Preview what publishing the score rules would do",
    description:
      "Before publishing the draft of the lead scoring rules: what stops it (fix) and what to know (advice), and the preview of what " +
      "publishing would do: how many people get a score, whose score moves by 5 or more, who enters and leaves each threshold (who " +
      "becomes sales-ready), which live journeys and segments read the score, and the rules that would give nobody points. The preview " +
      "is worked out in the background: state working means ask again in a moment. rescore_days as publish_score_rules takes it. Changes nothing.",
    inputSchema: { type: "object", properties: { rescore_days: { type: "integer", enum: [...RESCORE_DAYS], description: "Optional: the days publishing would score, 0 by default" } } },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const days = typeof args.rescore_days === "number" && (RESCORE_DAYS as readonly number[]).includes(args.rescore_days) ? args.rescore_days : 0;
    const { draft } = await scoringRows(getDb());
    if (!draft) return refuse(RULES_REFUSE.noDraft);
    const [problems, preview] = await Promise.all([checkScoreRules(getDb(), draft.model), askPreview(getDb(), days)]);
    return answer({ version: draft.version, revision: draft.revision, problems, rescore_days: days, ...(preview.state === "ready" ? { state: "ready", preview: preview.preview, in_words: previewWords(preview.preview) } : { state: preview.state }) });
  },
};

export const scoringTools: readonly Tool[] = [listActivityKindsTool, listContactActivityTool, getScoringTool, updateScoreRulesTool, discardScoreDraftTool, publishScoreRulesTool, turnScoringOffTool, checkScoreRulesTool, ...scoringPeopleTools];
