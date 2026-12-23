import { meetingsBooked } from "@/lib/booking/results";
import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { fieldCatalogue } from "@/lib/audience/rules/tree";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { DEALS_REFUSE, stageNameRows } from "@/lib/journeys/stages";
import { setTopicsOffOnly, topicsOffOnly } from "@/lib/journeys/topics-rule";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import type { JourneyState } from "@/lib/db/schema";
import { linked } from "@/lib/fennec/state";
import { checkJourney, journeyFingerprint } from "@/lib/journeys/check";
import type { JourneyDefinition, Step } from "@/lib/journeys/definition";
import { createJourney, discardDraft, duplicateJourney, keepJourneyPath, sendJourneyEmailTest, updateJourney, updateJourneyEmail, type Saved } from "@/lib/journeys/drafts";
import { sendStepTranslationTest } from "@/lib/journeys/step-translations";
import { journeyWithVersions, namesFor, workingVersion, type JourneyWithVersions, type VersionRow } from "@/lib/journeys/journeys";
import { journeyStanding } from "@/lib/journeys/standing";
import { STEP_KIND_LIST, TRIGGER_KIND_LIST } from "@/lib/journeys/kinds";
import { suiteTriggerOffered } from "@/lib/journeys/kinds/suite";
import { suiteTriggerLinks } from "@/lib/journeys/suite-links";
import { listJourneys } from "@/lib/journeys/list";
import { STARTER_IDS, STARTER_WORDS } from "@/lib/journeys/starters";
import { conditionWords, entryWords, exitWords, goalWords, JOURNEY_REFUSE, laneWords, pathWords, stateChip, stepWords, triggerWords, waitForLanes, type Names } from "@/lib/journeys/words";
import { publishJourney, startJourney, type Released } from "@/lib/journeys/release";
import { archiveJourney, leaveOutHeld, pauseJourney, removeFromJourney, resumeJourney } from "@/lib/journeys/control";
import { journeyResults, type JourneyResults } from "@/lib/journeys/results";
import { listJourneyPeople, PEOPLE_STATES, type PeopleState } from "@/lib/journeys/people";
import type { ExitReason } from "@/lib/db/schema";
import { EXIT_COPY } from "@/lib/journeys/words";
import { frequencyCapTools } from "./frequency-cap";
import { outcomesOut } from "./results";
import { ADD, answer, CHANGE, confirmProp, DESTROY, OUTWARD, READ, refuse, SEND, type Tool } from "./kit";

/** Starting or publishing one is a release (`release.ts`), which a tool call asks for while the hold is on. */

const JOURNEY_ID = { type: "string", description: "A journey_id from list_journeys" } as const;
const STEP_ID = { type: "string", description: "A step_id from get_journey" } as const;
const REVISION = {
  type: "integer",
  description: "Optional: the draft's revision get_journey answered. Refused, with nothing changed, if the draft changed since.",
} as const;
const STATES: JourneyState[] = ["draft", "live", "paused", "archived"];

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

function stepOut(s: Step, names: Names): Record<string, unknown> {
  const base = { step_id: s.id, kind: s.kind, label: s.label, words: stepWords(s, names) };
  switch (s.kind) {
    case "email":
      return { ...base, subject: s.subject, preheader: s.document.settings.preheader, sender_id: s.sender_id, past_cap: s.past_cap === true, document: s.document };
    case "wait":
      return { ...base, for: s.for, until: s.until };
    case "wait_for": {
      const lanes = waitForLanes(s);
      return { ...base, until: s.until, within: s.within, yes_words: lanes.yes, no_words: lanes.no, yes: s.yes.map((x) => stepOut(x, names)), no: s.no.map((x) => stepOut(x, names)) };
    }
    case "branch": {
      const lanes = laneWords(s.condition);
      return { ...base, condition: s.condition, yes_words: lanes.yes, no_words: lanes.no, yes: s.yes.map((x) => stepOut(x, names)), no: s.no.map((x) => stepOut(x, names)) };
    }
    case "split":
      return {
        ...base,
        lanes: s.lanes.map((l) => ({ key: l.key, label: l.label, share: l.share, words: pathWords(l), steps: l.steps.map((x) => stepOut(x, names)) })),
      };
    case "tag":
      return { ...base, tags: s.tags, remove: s.remove };
    case "topic_off":
    case "topic_on":
      return { ...base, topic_ids: s.topic_ids };
    case "field":
      return { ...base, attribute_key: s.attribute_key, set: s.set };
    case "notify":
      return { ...base, member_ids: s.member_ids, note: s.note };
    case "fennec_task":
      return { ...base, title: s.title, body: s.body, due_business_days: s.due_business_days, assign: s.assign };
    case "webhook":
      return { ...base, destination_id: s.destination_id, send: s.send, attribute_keys: s.attribute_keys };
    case "outreach":
      return { ...base, sequence_id: s.sequence_id, reason: s.reason };
    case "end":
      return base;
  }
}

function definitionOut(def: JourneyDefinition, names: Names) {
  return {
    topic_id: def.topic_id,
    topic: def.topic_id ? names.topic(def.topic_id) : null,
    sender_id: def.sender_id,
    time_zone: def.time_zone,
    trigger: { ...def.trigger, words: triggerWords(def.trigger, names) },
    entry: { ...def.entry, words: entryWords(def) },
    steps: def.steps.map((s) => stepOut(s, names)),
    exit: { ...def.exit, when_words: def.exit.when ? conditionWords(def.exit.when, names) : null, words: exitWords(def, names) },
    goal: def.goal ? { ...def.goal, words: goalWords(def, names) } : null,
  };
}

async function versionOut(v: VersionRow | null) {
  if (!v) return null;
  const names = await namesFor(getDb(), v.definition);
  return { version: v.number, state: v.state, revision: v.revision, published_at: iso(v.publishedAt), definition: definitionOut(v.definition, names) };
}

function savedOut(s: Saved) {
  return {
    journey_id: s.journey.id,
    revision: s.version.revision,
    problems: s.problems.map((p) => ({ level: p.level, words: p.sentence, step_id: p.stepId ?? null })),
    findings: s.findings.map((f) => ({ step_id: f.stepId, level: f.finding.level, words: f.finding.where ? `${f.finding.where}: ${f.finding.sentence}` : f.finding.sentence })),
  };
}

const listJourneyKindsTool: Tool = {
  def: {
    name: "list_journey_kinds",
    title: "List what a journey is made of",
    description:
      "Say what a journey's definition holds: each trigger kind (who enters, and when it looks), each step kind (email, wait, " +
      "if / else, split, end) with its fields and limits, the six starters, and the rule fields a condition may use (as " +
      "list_segment_fields). A definition is { topic_id, sender_id, time_zone, trigger, entry: { daily_limit, reentry, " +
      "reentry_after_days }, steps, exit: { on_goal, on_stop_matching, when }, goal: { condition, within_days } }. for_you says whether you may use a trigger or starter: the deal-stage ones need " +
      "the link to Fennec and someone who may see revenue, and meeting_booked, call_wrapped and release_signed each need " +
      "their product linked (Arctic, Cape, Corsac). Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async (ctx) => {
    // The deal-stage trigger and its starter read Fennec's deals.
    const deals = linked() && (await mayReadRevenue(getDb(), ctx.user));
    const suite = suiteTriggerLinks();
    return answer({
      triggers: TRIGGER_KIND_LIST.map((k) => ({ kind: k.kind, label: k.label, about: k.about, cadence: k.cadence, fields: k.fields, for_you: (k.kind !== "deal_stage" || deals) && suiteTriggerOffered(k.kind, suite) })),
      steps: STEP_KIND_LIST.map((k) => ({ kind: k.kind, label: k.label, about: k.about, goes_out: k.goesOut, fields: k.fields })),
      starters: STARTER_IDS.map((id) => ({ starter: id, ...STARTER_WORDS[id], for_you: id !== "deal_stage" || deals })),
      rule_fields: fieldCatalogue({ fennec: linked(), deals: await mayReadRevenue(getDb(), ctx.user) }),
      // True while journeys may only take people off topics.
      topics_off_only: await topicsOffOnly(getDb()),
      limits: { steps: 40, emails: 20, lane_depth: 3, label: 80, daily_limit: "1 to 10,000 (500 by default)" },
    });
  },
};

const setJourneyTopicsRuleTool: Tool = {
  def: {
    name: "set_journey_topics_rule",
    title: "Set what journeys may do with topics",
    description:
      "Set the workspace rule \"Journeys may only take people off topics\", as Settings, Sending does, for a person who can " +
      "manage the app (never an agent). off_only true: a journey's Put on a topic step is refused on save, blocks Before it " +
      "starts and passes everyone over; false (the default): a journey may put people on a topic as existing customers, never " +
      "anyone who left it or is on the do-not-mail list. While the hold is on, setting it false is a person's. Returns " +
      "{ off_only, changed }.",
    inputSchema: { type: "object", properties: { off_only: { type: "boolean", description: "true: journeys only take people off topics" } }, required: ["off_only"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setTopicsOffOnly(getDb(), ctx.user, args.off_only, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ off_only: done.on, changed: done.changed });
  },
};

const listFennecStagesTool: Tool = {
  def: {
    name: "list_fennec_stages",
    title: "List Fennec's stages",
    description:
      `List what Fennec (the CRM) calls its stages, as ${HEAD.name} last read them with its deals: each pipeline with its deal ` +
      "stages in order (stage_id, name, won, lost, archived), for the fennec_deal_stage rule field and the deal-stage " +
      "trigger, and the lead stages (key, name) for fennec_lead_stage. The pipelines only to a person who may see revenue; " +
      "nothing while the link to Fennec is off. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async (ctx) => {
    if (!linked()) return answer({ linked: false, pipelines: [], lead_stages: [] });
    const db = getDb();
    // What Fennec still lists.
    const rows = (await stageNameRows(db)).filter((r) => !r.gone);
    const deals = await mayReadRevenue(db, ctx.user);
    const pipelines = rows
      .filter((r) => r.kind === "pipeline")
      .map((p) => ({
        pipeline_id: p.id,
        name: p.name,
        archived: p.archived,
        stages: rows.filter((r) => r.kind === "deal_stage" && r.pipelineId === p.id).map((s) => ({ stage_id: s.id, name: s.name, won: s.won, lost: s.lost, archived: s.archived })),
      }));
    return answer({
      linked: true,
      pipelines: deals ? pipelines : null,
      ...(deals ? {} : { pipelines_note: DEALS_REFUSE }),
      lead_stages: rows.filter((r) => r.kind === "lead_stage").map((l) => ({ key: l.id, name: l.name, archived: l.archived })),
    });
  },
};

const listJourneysTool: Tool = {
  def: {
    name: "list_journeys",
    title: "List journeys",
    description:
      "List the journeys (automated email series) and whether each is running, as the Journeys page shows them, most " +
      "recently changed first: each journey_id, name, state, " +
      "its trigger in words, its topic, how many are in it now and wait to enter, how many entered, were sent an email and " +
      "clicked (by people, likely mail scanners left out) in the last 30 days, its goal, and an ask waiting for a person. " +
      "state narrows the list; waiting: true lists only those where a version or people wait for a person; next_cursor pages it.",
    inputSchema: {
      type: "object",
      properties: {
        state: { type: "string", enum: STATES, description: "Only journeys in this state" },
        waiting: { type: "boolean", description: "Only journeys where something waits for a person" },
        cursor: { type: "string", description: "next_cursor from the previous page" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "How many (default 50)" },
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const page = await listJourneys(db, {
      state: typeof args.state === "string" && (STATES as string[]).includes(args.state) ? (args.state as JourneyState) : null,
      waiting: args.waiting === true,
      cursor: typeof args.cursor === "string" ? args.cursor : null,
      limit: typeof args.limit === "number" ? args.limit : undefined,
    });
    const rows = await Promise.all(
      page.rows.map(async (r) => {
        const names = r.definition ? await namesFor(db, r.definition) : null;
        return {
          journey_id: r.journey.id,
          name: r.journey.name,
          state: r.journey.state,
          state_words: stateChip({ state: r.journey.state, pauseReason: r.journey.pauseReason, waiting: r.waiting !== null }).label,
          trigger: r.definition && names ? triggerWords(r.definition.trigger, names) : null,
          topic: r.topicName,
          in_now: r.figures.inNow,
          held: r.figures.held,
          entered_30d: r.figures.entered30d,
          sent_30d: r.figures.sent30d,
          clicked_30d: r.figures.clicked30d,
          goal: r.figures.goal ? { reached: r.figures.goal.reached, of: r.figures.goal.of } : null,
          waiting: r.waiting ? { asks: r.waiting.kind, asked_by: r.waiting.askedByName, asked_at: iso(r.waiting.askedAt), note: r.waiting.note } : null,
          updated_at: r.journey.updatedAt.toISOString(),
        };
      }),
    );
    return answer({ journeys: rows, next_cursor: page.next });
  },
};

async function journeyOut(j: JourneyWithVersions) {
  const db = getDb();
  const working = workingVersion(j);
  const standing = await journeyStanding(db, j);
  const draft = j.draft;
  return {
    journey_id: j.journey.id,
    name: j.journey.name,
    description: j.journey.description,
    state: j.journey.state,
    state_words: stateChip({ state: j.journey.state, pauseReason: j.journey.pauseReason, waiting: draft?.state === "waiting" }).label,
    paused: j.journey.state === "paused" ? { reason: j.journey.pauseReason, words: standing.paused } : null,
    started_at: iso(j.journey.startedAt),
    prepared_by_agent: j.journey.preparedByAgent,
    live: await versionOut(j.live),
    draft: await versionOut(draft),
    revision: working?.revision ?? null,
    fingerprint: working ? await journeyFingerprint(db, working) : null,
    waiting_for_a_person: draft?.state === "waiting" ? { asks: draft.askKind, asked_by: standing.askedByName, asked_at: iso(draft.askedAt), note: draft.askNote, move: draft.askMove } : null,
    sent_back: draft?.state === "draft" && draft.sentBackAt ? { by: standing.sentBackByName, at: iso(draft.sentBackAt), reason: draft.sentBackReason } : null,
    held: standing.held,
    could_not_move: standing.couldNotMove,
    in_now: standing.inNow,
    segments_changed: standing.segmentsChanged,
    fennec_gate: standing.fennecWait,
  };
}

const getJourneyTool: Tool = {
  def: {
    name: "get_journey",
    title: "Get a journey",
    description:
      "Read one journey as its page shows it: its state and why it paused; its live definition and its draft (or the change " +
      "waiting for a person), each step with its step_id and words, every email with its subject and document; the draft's " +
      "revision (update_journey and update_journey_email may be given it) and fingerprint (start_journey and publish_journey " +
      "may be given it, so they are refused if anything changed since); an ask waiting for a person; a change sent back, " +
      "with the reason; how many wait to enter. Changes nothing.",
    inputSchema: { type: "object", properties: { journey_id: JOURNEY_ID }, required: ["journey_id"] },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const j = await journeyWithVersions(db, strArg(args.journey_id));
    if (!j) return refuse(JOURNEY_REFUSE.notFound);
    return answer(await journeyOut(j));
  },
};

const checkJourneyTool: Tool = {
  def: {
    name: "check_journey",
    title: "Check a journey before it starts",
    description:
      "Say what Before it starts says for a journey's draft: blocking (each thing that stops it starting or going live, in " +
      "words that say what to do), advice, cohort (how many would enter at once, for a trigger that lets in who matches " +
      "now), and for a started journey changes (what publishing changes) and positions (how many in it move to the new " +
      "path where they stand, how many stay), effects (what it does beyond sending email: tags, topics it takes people " +
      "off, fields, who it tells, a split's shares), languages (each email step whose ready translations go live with it, " +
      "older ones named), the fingerprint, and today's mail allowance. Changes nothing.",
    inputSchema: { type: "object", properties: { journey_id: JOURNEY_ID }, required: ["journey_id"] },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const j = await journeyWithVersions(db, strArg(args.journey_id));
    if (!j) return refuse(JOURNEY_REFUSE.notFound);
    // A journey that reads Fennec's deals answers no count to a person who may not see revenue.
    const c = await checkJourney(db, j, ctx.user, new Date(), { viewer: ctx.user });
    return answer({
      journey_id: j.journey.id,
      version: c.version.number,
      blocking: c.blocking,
      advice: c.advice,
      cohort: c.cohort,
      changes: c.changes,
      effects: c.effects,
      languages: c.languages,
      positions: c.positions,
      fingerprint: c.fingerprint,
      allowance: { limit: c.allowance.limit, left_today: c.allowance.left, resets_at: c.allowance.resetsAt.toISOString() },
    });
  },
};

const createJourneyTool: Tool = {
  def: {
    name: "create_journey",
    title: "Start a journey",
    description:
      "Set up a new journey, an automated email series such as a welcome series for new subscribers, as a draft, as New " +
      "journey does: from a starter (welcome, tag_drip, win_back, sunset, anniversary, blank; " +
      "blank by default), on a topic (the first live one by default), from a sender (the default one), in a time zone (an " +
      "IANA name such as Europe/London; UTC by default). Its emails start from the plain letter with no subject: write " +
      "them with update_journey_email, then check_journey. Anyone may; it sends nothing. Returns { journey_id, state, revision, words }.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "What the team calls it (default: the starter's name)" },
        starter: { type: "string", enum: [...STARTER_IDS], description: "The shape to start from" },
        topic_id: { type: "string", description: "The topic its emails go out on (list_topics)" },
        sender_id: { type: "string", description: "Who its emails come from (list_senders)" },
        time_zone: { type: "string", description: "Where its waits and dates are read, such as Europe/London" },
      },
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const made = await createJourney(db, ctx.user, { name: args.name, starter: args.starter, topicId: args.topic_id, senderId: args.sender_id, timeZone: args.time_zone });
    if (isRefused(made)) return refuse(made.error);
    const j = (await journeyWithVersions(db, made.id))!;
    const names = await namesFor(db, j.draft!.definition);
    return answer({ journey_id: made.id, name: made.name, state: made.state, revision: j.draft!.revision, words: triggerWords(j.draft!.definition.trigger, names) });
  },
};

const duplicateJourneyTool: Tool = {
  def: {
    name: "duplicate_journey",
    title: "Copy a journey",
    description:
      "Copy a journey as a new draft, as Duplicate does: its draft, else its live version; segments are read again when the " +
      "copy starts. Use it to send the same path on another topic. Anyone may, except that a journey holding a condition on " +
      "Fennec's deals (or a deal-stage trigger) is copied only by people who can see revenue. Returns { journey_id, name }.",
    inputSchema: { type: "object", properties: { journey_id: JOURNEY_ID, name: { type: "string", description: "Its name (default: Copy of ...)" } }, required: ["journey_id"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const made = await duplicateJourney(getDb(), ctx.user, strArg(args.journey_id), { name: args.name });
    if (isRefused(made)) return refuse(made.error);
    return answer({ journey_id: made.id, name: made.name });
  },
};

const updateJourneyTool: Tool = {
  def: {
    name: "update_journey",
    title: "Change a journey's draft",
    description:
      "Change a journey's name, description or draft definition, as its editor's Save does. definition is the whole of it " +
      "(list_journey_kinds says what it holds); steps keep their step_id, a new step leaves it out, and an email step may " +
      "leave out document to keep the one it has. A started journey's change goes into a draft; the live version runs on " +
      "until publish_journey. A change to one waiting for a person sends the ask back. Drafts send nothing. Returns " +
      "{ journey_id, revision, problems (fix and advice), findings }.",
    inputSchema: {
      type: "object",
      properties: {
        journey_id: JOURNEY_ID,
        revision: REVISION,
        name: { type: "string", description: "What the team calls it" },
        description: { type: "string", description: "A line on what it is for, at most 500 characters" },
        definition: { type: "object", description: "The whole definition (list_journey_kinds)" },
      },
      required: ["journey_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const saved = await updateJourney(getDb(), ctx.user, strArg(args.journey_id), { revision: args.revision, name: args.name, description: args.description, definition: args.definition });
    if (isRefused(saved)) return refuse(saved.error);
    return answer(savedOut(saved));
  },
};

const updateJourneyEmailTool: Tool = {
  def: {
    name: "update_journey_email",
    title: "Change an email of a journey",
    description:
      "Change one email step of a journey's draft, as its email page's Save does: subject, preheader (the preview line), " +
      "document (list_email_blocks), sender_id, label. A started journey's change goes into a draft. Returns { journey_id, " +
      "revision, problems, findings } (findings: the email's wording advice).",
    inputSchema: {
      type: "object",
      properties: {
        journey_id: JOURNEY_ID,
        step_id: STEP_ID,
        revision: REVISION,
        subject: { type: "string", description: "The subject line" },
        preheader: { type: "string", description: "The preview line inboxes show after the subject" },
        document: { type: "object", description: "The email document (list_email_blocks)" },
        sender_id: { type: "string", description: "Its own sender (list_senders), or an empty string for the journey's" },
        label: { type: "string", description: "Its name on the path" },
      },
      required: ["journey_id", "step_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const saved = await updateJourneyEmail(getDb(), ctx.user, strArg(args.journey_id), strArg(args.step_id), {
      revision: args.revision,
      subject: args.subject,
      preheader: args.preheader,
      document: args.document,
      senderId: args.sender_id,
      label: args.label,
    });
    if (isRefused(saved)) return refuse(saved.error);
    return answer(savedOut(saved));
  },
};

const keepJourneyPathTool: Tool = {
  def: {
    name: "keep_journey_path",
    title: "Keep one path of a split",
    description:
      "Draft the change a split's page offers as Keep Path A: the split is replaced, where it stands, by the steps of the " +
      "path kept (a or b), and the other path's steps go. It only drafts; it is published as any change is " +
      "(publish_journey), and people at a step it removes finish on their version. get_journey_results compares the " +
      "paths first. Returns { journey_id, revision, problems, findings }.",
    inputSchema: {
      type: "object",
      properties: {
        journey_id: JOURNEY_ID,
        step_id: { type: "string", description: "The split's step_id, from get_journey" },
        path: { type: "string", enum: ["a", "b"], description: "The path to keep" },
        revision: REVISION,
      },
      required: ["journey_id", "step_id", "path"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const saved = await keepJourneyPath(getDb(), ctx.user, strArg(args.journey_id), strArg(args.step_id), args.path, { revision: args.revision });
    if (isRefused(saved)) return refuse(saved.error);
    return answer(savedOut(saved));
  },
};

const discardDraftTool: Tool = {
  def: {
    name: "discard_journey_draft",
    title: "Discard a change to a journey",
    description:
      "Throw away a started journey's draft, as Discard this change does: the live version runs on as it was. Refused for one " +
      "waiting for a person and for a journey that never started (archive that instead). Pass confirm equal to journey_id. " +
      "Returns { discarded: true }.",
    inputSchema: { type: "object", properties: { journey_id: JOURNEY_ID, ...confirmProp("journey_id") }, required: ["journey_id", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "journey_id" },
  },
  handler: async (ctx, args) => {
    const done = await discardDraft(getDb(), ctx.user, strArg(args.journey_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(done);
  },
};

const sendJourneyTestTool: Tool = {
  def: {
    name: "send_journey_email_test",
    title: "Send yourself a test of a journey's email",
    description:
      `Send a test of one email of a journey to yourself, as Send me a test does: its design and subject, from its sender, ` +
      `only ever to your own address in ${HEAD.name}, counted against the daily limit and a few an hour. Returns { test_send_id, to, outcome }.`,
    inputSchema: {
      type: "object",
      properties: {
        journey_id: JOURNEY_ID,
        step_id: STEP_ID,
        language: { type: "string", description: 'Send the test of its translation in this language instead (two letters, such as "fr"): that subject and email, that language\'s words under it' },
      },
      required: ["journey_id", "step_id"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    // A step translation's test carries its own subject and its language's footer words.
    const done = strArg(args.language)
      ? await sendStepTranslationTest(getDb(), ctx.user, strArg(args.journey_id), strArg(args.step_id), args.language)
      : await sendJourneyEmailTest(getDb(), ctx.user, strArg(args.journey_id), strArg(args.step_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ test_send_id: done.id, to: done.to, outcome: done.outcome });
  },
};

const FINGERPRINT = {
  type: "string",
  description: "Optional: the fingerprint get_journey or check_journey answered. Refused, with nothing changed, if the journey, its topic's rule or a segment it reads changed since.",
} as const;
const NOTE = { type: "string", description: "Optional, for the person who decides while the hold is on: why, and anything they should know (at most 1,000 characters)" } as const;
const ENTRANTS = {
  type: "integer",
  description: "Optional: how many check_journey said would enter at once. Refused if many more would now; at most this many enter with the start.",
} as const;

function releasedOut(r: Released, kind: "start" | "publish") {
  return {
    journey_id: r.journey.id,
    state: r.journey.state,
    version: r.version.number,
    waiting: r.waiting,
    ...(kind === "publish" ? { moved: r.moved, stayed: r.stayed } : { entrants: r.entrants }),
    words: r.waiting
      ? `It waits for a person who can manage ${HEAD.name}: they let it go, or send it back, on its page. Nothing goes before then.`
      : kind === "start"
        ? "It is live: people enter as its trigger says."
        : `The change is live: ${r.moved} moved to the new path, ${r.stayed} finish as they started.`,
  };
}

const startJourneyTool: Tool = {
  def: {
    name: "start_journey",
    title: "Start a journey",
    description:
      "Start a journey that has never started, as its Start does: from then on people enter as its trigger says and its emails " +
      "go out. A person who can manage the app may; through a tool while the hold is on it is an ask: it waits for a person " +
      "on the journey's page (note is shown to them), and nothing goes before then. Refused while check_journey says something " +
      "stops it. Pass confirm equal to journey_id. Returns { journey_id, state, waiting, entrants, words }.",
    inputSchema: {
      type: "object",
      properties: { journey_id: JOURNEY_ID, fingerprint: FINGERPRINT, entrants: ENTRANTS, note: NOTE, ...confirmProp("journey_id") },
      required: ["journey_id", "confirm"],
    },
    annotations: SEND,
    confirm: { arg: "journey_id" },
  },
  handler: async (ctx, args) => {
    const done = await startJourney(getDb(), ctx.user, strArg(args.journey_id), { fingerprint: args.fingerprint, entrants: args.entrants, note: args.note, via: "tool" });
    if (isRefused(done)) return refuse(done.error);
    return answer(releasedOut(done, "start"));
  },
};

const publishJourneyTool: Tool = {
  def: {
    name: "publish_journey",
    title: "Publish a change to a journey",
    description:
      "Put a started journey's draft live, as Publish changes does: email changes reach everyone who has not reached that " +
      "email yet; people at steps the new path keeps move to it where they stand (move: false keeps everyone on the version " +
      "they started); people at removed steps, or who would miss an email still due on their path, finish as they started; nobody gets an email twice. A person who can manage the app may; through a tool " +
      "while the hold is on it is an ask that waits for a person. Pass confirm equal to journey_id. Returns { journey_id, " +
      "version, waiting, moved, stayed, words }.",
    inputSchema: {
      type: "object",
      properties: {
        journey_id: JOURNEY_ID,
        fingerprint: FINGERPRINT,
        entrants: ENTRANTS,
        move: { type: "boolean", description: "Move people to the new path where they can (true, the default), or keep everyone where they started" },
        note: NOTE,
        ...confirmProp("journey_id"),
      },
      required: ["journey_id", "confirm"],
    },
    annotations: SEND,
    confirm: { arg: "journey_id" },
  },
  handler: async (ctx, args) => {
    const done = await publishJourney(getDb(), ctx.user, strArg(args.journey_id), { fingerprint: args.fingerprint, entrants: args.entrants, move: args.move, note: args.note, via: "tool" });
    if (isRefused(done)) return refuse(done.error);
    return answer(releasedOut(done, "publish"));
  },
};

const pauseJourneyTool: Tool = {
  def: {
    name: "pause_journey",
    title: "Pause a journey",
    description:
      "Pause a live journey, as its Pause does: nothing moves and nobody enters until a person resumes it; its emails already " +
      "queued wait; people still leave by its rules. Anyone may, agents included: stopping is never held. A journey that " +
      "paused itself (its sending domain, bounces, a missing part) would resume by itself once that is put right: pausing it " +
      "makes the pause a person's, as its Keep it paused does, so it stays paused until a person resumes it (changed: true). " +
      "Pausing one a person paused changes nothing. Returns { journey_id, state, changed }.",
    inputSchema: { type: "object", properties: { journey_id: JOURNEY_ID }, required: ["journey_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await pauseJourney(getDb(), ctx.user, strArg(args.journey_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ journey_id: done.journey.id, state: done.journey.state, changed: done.changed });
  },
};

const resumeJourneyTool: Tool = {
  def: {
    name: "resume_journey",
    title: "Resume a journey",
    description:
      "Resume a paused journey, as its Resume does, once what paused it is put right: whoever waited moves on, whoever " +
      "triggered it while it was paused enters. A person who can manage the app may; through a tool it is refused while the " +
      "hold is on (a person resumes it on its page). Pass confirm equal to journey_id. Returns { journey_id, state }.",
    inputSchema: { type: "object", properties: { journey_id: JOURNEY_ID, ...confirmProp("journey_id") }, required: ["journey_id", "confirm"] },
    annotations: SEND,
    confirm: { arg: "journey_id" },
  },
  handler: async (ctx, args) => {
    const done = await resumeJourney(getDb(), ctx.user, strArg(args.journey_id), { via: "tool" });
    if (isRefused(done)) return refuse(done.error);
    return answer({ journey_id: done.id, state: done.state });
  },
};

const archiveJourneyTool: Tool = {
  def: {
    name: "archive_journey",
    title: "Archive a journey",
    description:
      "Archive a journey, as its Archive does: everyone in it and waiting to enter leaves, its emails not yet handed over " +
      "are not sent, and it cannot start again (duplicate_journey makes a new draft of it); what went, went, and its " +
      "results stay. A person who can manage the app may; anyone may archive one that never started. Pass confirm equal " +
      "to journey_id. Returns { journey_id, state, ended }.",
    inputSchema: { type: "object", properties: { journey_id: JOURNEY_ID, ...confirmProp("journey_id") }, required: ["journey_id", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "journey_id" },
  },
  handler: async (ctx, args) => {
    const done = await archiveJourney(getDb(), ctx.user, strArg(args.journey_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ journey_id: done.journey.id, state: done.journey.state, ended: done.ended });
  },
};

const removeContactsTool: Tool = {
  def: {
    name: "remove_contacts_from_journey",
    title: "Take people out of a journey",
    description:
      "Take contacts out of a journey, as its people list's Remove does: in it or waiting to enter, they leave, and an email " +
      "of theirs still queued is not sent. At most 1,000 at once. Anyone may. Returns { removed, not_in_it }.",
    inputSchema: {
      type: "object",
      properties: { journey_id: JOURNEY_ID, contact_ids: { type: "array", items: { type: "string" }, description: "contact_ids from list_journey_contacts" } },
      required: ["journey_id", "contact_ids"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await removeFromJourney(getDb(), ctx.user, strArg(args.journey_id), args.contact_ids);
    if (isRefused(done)) return refuse(done.error);
    return answer({ removed: done.removed, not_in_it: done.notInIt });
  },
};

const leaveOutTool: Tool = {
  def: {
    name: "leave_out_held_contacts",
    title: "Leave out people waiting to enter a journey",
    description:
      "Leave out people waiting to enter a journey past its daily limit, as Leave them out does: these contact_ids, or all " +
      "of them when none are given. They never get its emails. Anyone may; letting them in is a person's click on the " +
      "journey's page. Returns { left_out }.",
    inputSchema: {
      type: "object",
      properties: { journey_id: JOURNEY_ID, contact_ids: { type: "array", items: { type: "string" }, description: "Optional: only these (default: everyone waiting)" } },
      required: ["journey_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await leaveOutHeld(getDb(), ctx.user, strArg(args.journey_id), args.contact_ids);
    if (isRefused(done)) return refuse(done.error);
    return answer({ left_out: done.leftOut });
  },
};

function journeyResultsOut(r: JourneyResults) {
  return {
    journey_id: r.journeyId,
    version: r.filter.version,
    days: r.filter.days,
    entered: r.entered,
    in_now: r.inNow,
    waiting_to_enter: r.held,
    left_out_while_waiting: r.leftOut,
    finished: r.finished,
    left: r.leftTotal,
    left_by_reason: r.left.map((l) => ({ reason: l.reason, words: l.words, people: l.n })),
    goal: r.goal ? { reached: r.goal.reached, of: r.goal.of, words: `${r.goal.reached} of the ${r.goal.of} who entered more than ${r.goal.withinDays} days ago` } : null,
    emails: outcomesOut(r.outcomes),
    steps: r.steps.map((st) => ({
      step_id: st.stepId,
      kind: st.kind,
      label: st.label,
      words: st.words,
      reached: st.reached,
      here_now: st.hereNow,
      ...(st.email
        ? {
            email: { ...outcomesOut(st.email.outcomes), links: st.email.links, skipped: st.email.skips.map((k) => ({ reason: k.reason, people: k.n })) },
            held_by_cap: { waiting: st.email.heldByCap.n, next_goes_at: iso(st.email.heldByCap.nextAt) },
          }
        : {}),
      ...(st.wait ? { waiting: st.wait.waiting, next_move_at: iso(st.wait.nextAt) } : {}),
      ...(st.branch ? { yes: st.branch.yes, no: st.branch.no } : {}),
      ...(st.action ? { actions: { done: st.action.done, unchanged: st.action.unchanged, queued: st.action.queued, skipped: Object.fromEntries(st.action.skipped.map((k) => [k.detail, k.n])), failed: st.action.failed } } : {}),
      ...(st.split
        ? {
            lanes: st.split.lanes.map((l) => ({ path: l.key, label: l.label, share: l.share, took: l.reached, on_it_now: l.hereNow, measured: l.measured.of, result: l.measured.reached })),
            compared_by: st.split.by === "goal" ? `the goal, over people whose ${st.split.days} days are over` : `clicks by people within ${st.split.days} days of the split`,
            comparison: st.split.comparison.sentence,
          }
        : {}),
      ...(st.end ? { ended_here: st.end.ended } : {}),
    })),
    notes: { opens: r.notes.opens, early_clicks: r.notes.automatic, shares: "Delivered and bounced are shares of sent; the rest are shares of delivered." },
  };
}

const getJourneyResultsTool: Tool = {
  def: {
    name: "get_journey_results",
    title: "Get a journey's results",
    description:
      "Read how a journey (an automated email series) is doing, in the numbers its page and step pages show: entered, in " +
      "it now, waiting to enter, finished, left " +
      "(by reason), the goal, and what its emails did (in a campaign's words: sent, delivered, opened at least, clicked by " +
      "people and by likely mail scanners apart, bounced, marked as spam, unsubscribed); and per step: reached, here now, " +
      "an email's outcomes, links and skips, a wait's people, an if / else's yes and no. step_id narrows to one step; " +
      "version (a number) to one version's own runs and emails; days to the last so many days. meetings_booked: the " +
      "meetings booked through a booking link in its emails, a cancelled one left out. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        journey_id: JOURNEY_ID,
        step_id: { type: "string", description: "Optional: one step only" },
        version: { type: "integer", minimum: 1, description: "Optional: one version's own runs and emails" },
        days: { type: "integer", minimum: 1, maximum: 3650, description: "Optional: the last so many days (all time by default)" },
      },
      required: ["journey_id"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const j = await journeyWithVersions(db, strArg(args.journey_id));
    if (!j) return refuse(JOURNEY_REFUSE.notFound);
    const def = (j.live ?? j.draft)?.definition;
    const names = def ? await namesFor(db, def) : null;
    const r = await journeyResults(db, j.journey.id, names, { version: typeof args.version === "number" ? args.version : null, days: typeof args.days === "number" ? args.days : null }, new Date(), {
      stepId: typeof args.step_id === "string" ? args.step_id : undefined,
    });
    if ("error" in r) return refuse(r.error);
    // A cancelled one left out.
    return answer({ ...journeyResultsOut(r), meetings_booked: await meetingsBooked(db, { journeyId: j.journey.id }) });
  },
};

const EXIT_REASONS = Object.keys(EXIT_COPY) as ExitReason[];

const listJourneyContactsTool: Tool = {
  def: {
    name: "list_journey_contacts",
    title: "List who is in a journey",
    description:
      "List the people of a journey (journey_id), or the journeys of one contact (contact_id), as the people list and a " +
      "contact's Journeys card show them: where each is (the step's words), since when, their next move, when they entered, " +
      "their round, and why they left. state narrows to in_it, held (waiting to enter), finished or left; step_id to one " +
      "step; exit_reason to one reason. next_cursor pages it. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        journey_id: { type: "string", description: "A journey's people (this or contact_id)" },
        contact_id: { type: "string", description: "A contact's journeys (this or journey_id)" },
        state: { type: "string", enum: [...PEOPLE_STATES], description: "Only people in this state" },
        step_id: { type: "string", description: "Only people at this step" },
        exit_reason: { type: "string", enum: EXIT_REASONS, description: "Only people who left for this reason" },
        cursor: { type: "string", description: "next_cursor from the previous page" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "How many (default 50)" },
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const journeyId = typeof args.journey_id === "string" && args.journey_id ? args.journey_id : null;
    const contactId = typeof args.contact_id === "string" && args.contact_id ? args.contact_id : null;
    if (!journeyId === !contactId) return refuse("Give journey_id or contact_id, one of them.");
    const page = await listJourneyPeople(getDb(), {
      journeyId,
      contactId,
      state: typeof args.state === "string" && (PEOPLE_STATES as readonly string[]).includes(args.state) ? (args.state as PeopleState) : null,
      stepId: typeof args.step_id === "string" ? args.step_id : null,
      exitReason: typeof args.exit_reason === "string" && (EXIT_REASONS as string[]).includes(args.exit_reason) ? (args.exit_reason as ExitReason) : null,
      after: typeof args.cursor === "string" ? args.cursor : null,
      limit: typeof args.limit === "number" ? args.limit : undefined,
    });
    return answer({
      people: page.rows.map((p) => ({
        contact_id: p.contactId,
        email: p.email,
        name: p.name,
        journey_id: p.journeyId,
        journey: p.journey,
        state: p.state === "active" ? "in_it" : p.state === "done" ? "finished" : p.state,
        state_words: p.stateWords,
        step: p.stepId ? { step_id: p.stepId, words: p.stepWords } : null,
        since: iso(p.since),
        next_move_at: p.state === "active" ? iso(p.nextMoveAt) : null,
        entered_at: iso(p.enteredAt),
        round: p.round,
        exit_reason: p.exitReason ? { reason: p.exitReason, words: p.exitWords } : null,
        goal_met_at: iso(p.goalMetAt),
      })),
      next_cursor: page.next,
    });
  },
};

export const journeysTools: readonly Tool[] = [
  listJourneyKindsTool,
  listJourneysTool,
  getJourneyTool,
  getJourneyResultsTool,
  listJourneyContactsTool,
  checkJourneyTool,
  createJourneyTool,
  duplicateJourneyTool,
  updateJourneyTool,
  updateJourneyEmailTool,
  keepJourneyPathTool,
  discardDraftTool,
  sendJourneyTestTool,
  startJourneyTool,
  publishJourneyTool,
  pauseJourneyTool,
  resumeJourneyTool,
  archiveJourneyTool,
  removeContactsTool,
  leaveOutTool,
  ...frequencyCapTools,
  listFennecStagesTool,
  setJourneyTopicsRuleTool,
];

export { definitionOut, journeyOut };
