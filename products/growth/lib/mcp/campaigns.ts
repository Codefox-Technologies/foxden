import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { postLeftOut } from "@/lib/emails/post-draft-server";
import { archiveStanding } from "@/lib/emails/archive";
import { standingOut } from "./emails";
import { isRefused } from "@/lib/access/manage";
import { NOT_MAILABLE_COPY } from "@/lib/audience/words";
import { HEAD } from "@/lib/brand/head";
import { sentThrough } from "@/lib/delivery/sent-through";
import {
  audienceGroup,
  audienceSplit,
  checkCampaign,
  createCampaign,
  duplicateCampaign,
  listCampaigns,
  saveCampaignAsTemplate,
  sendCampaignTest,
  splitFrom,
  updateCampaign,
  viewCampaign,
  type AudienceSplit,
  type CampaignView,
  type StartFrom,
} from "@/lib/campaigns/campaigns";
import { cancelCampaign, pauseByPerson, resumeCampaign } from "@/lib/campaigns/control";
import { readCounts } from "@/lib/campaigns/counts";
import { listRecipients, standingOf } from "@/lib/campaigns/recipients";
import { agentHoldOn, setAgentHold } from "@/lib/campaigns/hold";
import { releaseCampaign } from "@/lib/campaigns/release";
import { sendCampaignTranslationTest } from "@/lib/campaigns/translations";
import { campaignFingerprint } from "@/lib/campaigns/fingerprint";
import { listWaiting } from "@/lib/campaigns/waiting";
import { CAMPAIGN_REFUSE, CAMPAIGN_STATES, HOLD_COPY, RECIPIENT_STATE_COPY, RECIPIENT_STATES, SEND_HOUR_COPY, sendHourLine, SKIP_COPY, SPLIT_GROUPS, stateChip, type SplitKey } from "@/lib/campaigns/words";
import { whenItWent } from "@/lib/campaigns/send-hour";
import { campaignResults, OUTCOME_COPY, outcomeRules, RECIPIENT_OUTCOMES, type RecipientOutcome } from "@/lib/campaigns/results";
import { SENT_WITH } from "@/lib/tracking/words";
import { STARTERS } from "@/lib/design/starters";
import { CONDITION_WORDS } from "@/lib/design/conditions";
import { SHOW } from "./templates";
import { testSentence } from "@/lib/campaigns/subject-test";
import { resultsOut } from "./results";
import { getDb } from "@/lib/db/client";
import type { CampaignState, RecipientState, SkipReason } from "@/lib/db/schema";
import { ADD, answer, CHANGE, confirmProp, FINGERPRINT, OUTWARD, READ, refuse, SEND, type Tool } from "./kit";

/**
 * Both sending and scheduling go through `releaseCampaign`, the one way a campaign leaves its draft. Sending,
 * scheduling, pausing, resuming and cancelling are a manager's, and an agent (never a manager) is refused them.
 */

const CAMPAIGN_ID = { type: "string", description: "A campaign_id from list_campaigns" } as const;
const SKIP_REASONS = Object.keys(SKIP_COPY) as SkipReason[];
const GROUPS = SPLIT_GROUPS.map((g) => g.key);

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

/** Part of what is released, so of the fingerprint too. */
const TIMING_PROPS = {
  timing: { type: "string", enum: ["at_once", "person_hour"], description: "at_once (the default): all at once; person_hour: each person at the hour they usually open, inside window_hours of the release" },
  window_hours: { type: "integer", enum: [6, 12, 24], description: "With person_hour: within 6, 12 or 24 hours (the default) of the release" },
} as const;

function audienceOut(c: CampaignView) {
  return c.audience === "segment" ? { kind: "segment", segment_id: c.segmentId, segment: c.segmentName } : c.audience === "topic" ? { kind: "everyone_on_the_topic" } : null;
}

function campaignOut(c: CampaignView) {
  const counts = c.countsNow;
  return {
    campaign_id: c.id,
    name: c.name,
    state: c.state,
    state_words: stateChip(c).label,
    subject: c.frozen?.subject ?? c.subject,
    topic: c.topicId ? { topic_id: c.topicId, name: c.topicName } : null,
    audience: audienceOut(c),
    sent: counts.handed,
    to_send: Math.max(0, counts.total - counts.skipped),
    scheduled_at: iso(c.scheduledAt),
    past_frequency_cap: c.frozen ? c.frozen.pastCap === true : c.pastCap,
    started_at: iso(c.startedAt),
    finished_at: iso(c.finishedAt),
    updated_at: c.updatedAt.toISOString(),
    waiting_for_fennec: c.state === "scheduled" && c.fennecWaitSince ? { since: c.fennecWaitSince.toISOString(), why: c.fennecWaitReason } : null,
  };
}

function askOut(c: CampaignView) {
  if (c.state !== "waiting") return null;
  return { asked_by: c.askedByName, asked_at: iso(c.askedAt), asks: c.askedFor ? "schedule" : "send_now", at: iso(c.askedFor), note: c.askNote, words: WAITING_WORDS };
}

const WAITING_WORDS = "It waits for a person who can manage the app to release it or send it back. Nothing goes before then; a change to it sends it back to draft.";

function splitOut(split: AudienceSplit) {
  return {
    total: split.total,
    will_receive: split.receive,
    left_out: Object.fromEntries(SPLIT_GROUPS.filter((g) => g.key !== "receive").map((g) => [g.key, { words: g.label, count: split.groups[g.key] }])),
  };
}

const listCampaignsTool: Tool = {
  def: {
    name: "list_campaigns",
    title: "List emails",
    description:
      "List the emails (these tools call each a campaign; a campaign on screen is a plan, list_plans), as the Emails page shows them, most recently changed first: each campaign_id, name, " +
      "state (draft, waiting for a person, scheduled, sending, paused, sent, cancelled), subject, topic, audience, how many it was sent to of how " +
      "many it is for, and its times. state narrows the list; next_cursor pages it. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        state: { type: "string", enum: CAMPAIGN_STATES, description: "Only campaigns in this state" },
        cursor: { type: "string", description: "next_cursor from the previous page" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "How many (default 50)" },
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const state = typeof args.state === "string" && (CAMPAIGN_STATES as string[]).includes(args.state) ? [args.state as CampaignState] : undefined;
    const page = await listCampaigns(getDb(), { states: state, cursor: typeof args.cursor === "string" ? args.cursor : null, limit: typeof args.limit === "number" ? args.limit : undefined });
    return answer({ campaigns: page.rows.map(campaignOut), next_cursor: page.next });
  },
};

const getCampaignTool: Tool = {
  def: {
    name: "get_campaign",
    title: "Get an email",
    description:
      "Read one campaign as its page shows it: its state, subject, preview line, sender, topic and audience; the audience " +
      "split (who will get it and, for each reason, who will not: read live for a draft, as it was sent once started); " +
      "its progress (\"1,240 of 3,000 sent\"), what it is waiting for (the daily limit, its time), why it paused, and the " +
      "recipients by state; whether it was sent with opens and clicks tracked, its results (as get_campaign_results), and a " +
      "test of two subjects with its phase and winner; which mail services carried it (sent_through: each service and how " +
      "many it carried); and its fingerprint, which send_campaign, schedule_campaign and " +
      "pick_campaign_winner may be given so that they are refused if anything changed since this read. The email itself is " +
      "its file, /swift/emails/<campaign_id>.yaml in foxden_shell. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        campaign_id: CAMPAIGN_ID,
      },
      required: ["campaign_id"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const c = await viewCampaign(db, strArg(args.campaign_id));
    if (!c) return refuse(CAMPAIGN_REFUSE.notFound);
    const started = c.frozen !== null;
    const counts = started ? await readCounts(db, c.id) : c.countsNow;
    const standing = await standingOf(db, c, counts);
    let split: AudienceSplit | { error: string };
    if (started) {
      split = splitFrom(
        [{ reason: null, n: Math.max(0, counts.total - counts.skipped) }, ...Object.entries(counts.skippedBy).map(([reason, n]) => ({ reason: reason as SkipReason, n: n ?? 0 }))],
        { topic: c.frozen!.topic, segment: c.frozen!.audience.kind === "segment" ? { id: c.frozen!.audience.id, name: c.frozen!.audience.name } : null },
      );
    } else split = await audienceSplit(db, c);
    return answer({
      ...campaignOut({ ...c, countsNow: counts }),
      preview_line: (c.frozen?.document ?? c.document).settings.preheader,
      sender: c.senderId ? { sender_id: c.senderId, name: c.senderName, email: c.senderEmail } : null,
      stage: c.state === "draft" ? c.stage : null,
      audience_split: "error" in split ? { not_ready: split.error } : splitOut(split),
      progress: started ? { sent: standing.sent, to_send: standing.toSend, words: standing.progress } : null,
      recipients_by_state: started ? Object.fromEntries(RECIPIENT_STATES.map((s) => [s, counts[s]])) : null,
      waiting: standing.waiting,
      paused: c.state === "paused" ? { reason: c.pauseReason, words: standing.paused } : null,
      prepared_by_agent: c.preparedByAgent,
      released_by: c.releasedByName,
      released_by_agent: c.releasedByAgent,
      approved_by: c.approvedByName,
      asked_to_send: askOut(c),
      sent_back: c.state === "draft" && c.sentBackAt ? { by: c.sentBackByName, at: iso(c.sentBackAt), reason: c.sentBackReason } : null,
      results: started ? (await campaignResults(db, c).then((r) => (r ? resultsOut(r) : null))) : null,
      results_note: started ? (c.frozen!.tracking ? SENT_WITH.tracked : SENT_WITH.untracked) : "It has not been sent, so it has no results yet.",
      subject_test: (c.frozen?.subjectTest ?? c.subjectTest)
        ? {
            subject_b: (c.frozen?.subjectTest ?? c.subjectTest)!.subject,
            share_percent: (c.frozen?.subjectTest ?? c.subjectTest)!.sharePercent,
            wait_minutes: (c.frozen?.subjectTest ?? c.subjectTest)!.waitMinutes,
            pick: (c.frozen?.subjectTest ?? c.subjectTest)!.pick,
            phase: c.testPhase,
            decide_at: iso(c.testDecideAt),
            winner: c.testWinner,
            decided_how: c.testDecision,
            what: (c.frozen?.subjectTest ?? c.subjectTest)!.what ?? "subject",
            versions: (c.frozen?.subjectTest ?? c.subjectTest)!.versions ?? 2,
            ...((c.frozen?.subjectTest ?? c.subjectTest)!.c?.subject ? { subject_c: (c.frozen?.subjectTest ?? c.subjectTest)!.c!.subject } : {}),
            ...((c.frozen?.subjectTest ?? c.subjectTest)!.b?.senderId ? { sender_id_b: (c.frozen?.subjectTest ?? c.subjectTest)!.b!.senderId } : {}),
            ...((c.frozen?.subjectTest ?? c.subjectTest)!.c?.senderId ? { sender_id_c: (c.frozen?.subjectTest ?? c.subjectTest)!.c!.senderId } : {}),
            ...(started || "error" in split ? {} : { words: testSentence(c.subjectTest, split.receive) }),
          }
        : null,
      sent_through: started ? (await sentThrough(db, c.id)).map((t) => ({ service_id: t.serviceId, name: t.name, count: t.count })) : [],
      archive: standingOut(await archiveStanding(db, c)),
      ...(await timingOut(db, c)),
      fingerprint: await campaignFingerprint(db, c),
    });
  },
};

const createCampaignTool: Tool = {
  def: {
    name: "create_campaign",
    title: "Start an email",
    description:
      "Start a new email draft (a campaign to these tools; the screens' campaigns are plans, create_plan), as New email's Start does: blank, from one of the starter designs (starter: " +
      `${STARTERS.map((s) => s.id).join(", ")}), from a template (its design copied, never linked: template_id), or ` +
      "a copy of a past campaign (campaign_id), or a live blog post (blog_post_id: the post's cover, headline, standfirst and its own blocks, and a button to it). It starts from the default sender. Its subject, topic, " +
      "audience and email are then its file, /swift/emails/<campaign_id>.yaml in foxden_shell. Anyone may. Returns { campaign_id, name }.",
    inputSchema: {
      type: "object",
      properties: {
        starter: { type: "string", enum: STARTERS.map((s) => s.id), description: "Start from this starter design" },
        template_id: { type: "string", description: "Copy this template's design (from list_templates)" },
        campaign_id: { type: "string", description: "Copy this campaign: its design, subject, sender, topic and audience" },
        blog_post_id: { type: "string", description: "Start from this live blog post (from list_blog_posts): what the post itself carries, with a button to read it" },
        name: { type: "string", description: "What the team calls it (default: the template's, or Untitled campaign)" },
      },
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    if ([args.starter, args.template_id, args.campaign_id, args.blog_post_id].filter(Boolean).length > 1) return refuse("Start from a starter, a template, a campaign or a blog post: one of them.");
    const from: StartFrom = args.starter
      ? { kind: "starter", starter: strArg(args.starter) }
      : args.template_id
        ? { kind: "template", templateId: strArg(args.template_id) }
        : args.campaign_id
          ? { kind: "campaign", campaignId: strArg(args.campaign_id) }
          : args.blog_post_id
            ? { kind: "blog_post", postId: strArg(args.blog_post_id) }
            : { kind: "blank" };
    const done = await createCampaign(getDb(), ctx.user, { from, name: args.name });
    if (isRefused(done)) return refuse(done.error);
    // What of the post the email cannot carry.
    const leftOut = from.kind === "blog_post" ? await postLeftOut(getDb(), from.postId) : null;
    return answer({ campaign_id: done.id, name: done.name, ...(leftOut ? { left_out: leftOut } : {}) });
  },
};

const previewAudienceTool: Tool = {
  def: {
    name: "preview_campaign_audience",
    title: "Preview who an email reaches, and who is left out",
    description:
      "Read who a campaign would reach now, as New email's Audience stage shows it: how many will receive it and, for " +
      "each reason, how many will not (unsubscribed, no permission on record, on the do-not-mail list, archived, no " +
      "address), and the contacts behind one of those numbers (group). topic_id, audience and segment_id preview a " +
      "choice before it is saved. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        campaign_id: CAMPAIGN_ID,
        topic_id: { type: "string", description: "Preview this topic instead of the saved one" },
        audience: { type: "string", enum: ["everyone_on_the_topic", "segment"], description: "Preview this audience instead of the saved one" },
        segment_id: { type: "string", description: "Preview this segment instead of the saved one" },
        group: { type: "string", enum: GROUPS, description: "Whose contacts to list (default: receive, those who will get it)" },
        cursor: { type: "string", description: "next_cursor from the previous page of the group" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "How many contacts of the group (default 10)" },
      },
      required: ["campaign_id"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const c = await viewCampaign(db, strArg(args.campaign_id));
    if (!c) return refuse(CAMPAIGN_REFUSE.notFound);
    const choice = {
      topicId: typeof args.topic_id === "string" ? args.topic_id : c.topicId,
      audience: args.audience === "segment" ? ("segment" as const) : args.audience === "everyone_on_the_topic" ? ("topic" as const) : c.audience,
      segmentId: typeof args.segment_id === "string" ? args.segment_id : c.segmentId,
    };
    const split = await audienceSplit(db, choice);
    if (isRefused(split)) return refuse(split.error);
    const group = (typeof args.group === "string" && (GROUPS as string[]).includes(args.group) ? args.group : "receive") as SplitKey;
    const rows = await audienceGroup(db, choice, group, { after: typeof args.cursor === "string" ? args.cursor : null, limit: typeof args.limit === "number" ? args.limit : 10 });
    if (isRefused(rows)) return refuse(rows.error);
    return answer({
      ...splitOut(split),
      topic: split.topic,
      segment: split.segment,
      group,
      contacts: rows.rows.map((r) => ({ contact_id: r.contactId, email: r.email, name: r.name, why_not: r.why ? (r.why === "no_address" ? "No address mail can go to." : NOT_MAILABLE_COPY[r.why]) : null, do_not_mail_reason: r.suppression })),
      next_cursor: rows.next,
    });
  },
};

const checkCampaignTool: Tool = {
  def: {
    name: "check_campaign",
    title: "Check an email is ready to send, before it goes",
    description:
      "Read \"Before it goes\" for a campaign, as its Check stage shows it: what stops it going (each a sentence that says " +
      "what to do: the mail service, the postal address where the workspace refuses to send without one, the subject, " +
      "the sender and its domain, the topic and audience, the design), the advice that stops nothing (a missing postal " +
      "address, by default), the sender and whether its domain passes, and today's daily limit " +
      "against the audience. spread, when a new sending domain's slow start spreads the send over days, is { domain, days }: " +
      "how many go each day, today first (null when it all goes as the daily limit allows). reach is who gets it at the " +
      "time it is scheduled or asked for, else now: will_receive, held_back (how many do not, by reason; capped is the " +
      "frequency cap) and all_clear_at (when everyone held only by the cap could get it). Say about when reach.exact is " +
      "false. The outer will_receive counts permission alone, the cap not taken off. ready is true when nothing stops it. " +
      "Changes nothing.",
    inputSchema: { type: "object", properties: { campaign_id: CAMPAIGN_ID }, required: ["campaign_id"] },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const c = await viewCampaign(db, strArg(args.campaign_id));
    if (!c) return refuse(CAMPAIGN_REFUSE.notFound);
    const check = await checkCampaign(db, c, ctx.user);
    return answer({
      ready: check.blocking.length === 0,
      blocking: check.blocking,
      advice: check.advice,
      sender: check.sender && { sender_id: check.sender.id, name: check.sender.name, email: check.sender.email, domain: check.sender.domain, domain_passes: check.sender.domainStatus === "passing" },
      daily_limit: { limit: check.allowance.limit, left_today: check.allowance.left, resets_at: check.allowance.resetsAt.toISOString() },
      // Each day's exact figure, where advice says only the first three.
      spread: check.spread && { domain: check.spread.domain, days: check.spread.days },
      will_receive: check.audience?.receive ?? null,
      reach: check.reach && { at: check.reach.at.toISOString(), exact: check.reach.exact, will_receive: check.reach.willReceive, held_back: check.reach.heldBack, all_clear_at: iso(check.reach.allClearAt) },
      // How many who will receive it match each now.
      ...(check.conditions.length ? { conditions: check.conditions.map((c) => ({ condition_id: c.id, name: c.name, matching_now: c.matching, will_receive: c.receive })), conditions_note: CONDITION_WORDS.decided } : {}),
    });
  },
};

const sendTestCampaignTool: Tool = {
  def: {
    name: "send_test_campaign",
    title: "Send yourself a test of an email",
    description:
      `Send a test of a campaign to yourself, as its editor's and its Check stage's Send me a test do: its design and subject, ` +
      `from its sender (or sender_id), only ever to your own address in ${HEAD.name}, counted against the daily limit. Refused ` +
      "when no mail service is set up or the design has something to fix. Returns { test_send_id, to, outcome }.",
    inputSchema: {
      type: "object",
      properties: {
        campaign_id: CAMPAIGN_ID,
        sender_id: { type: "string", description: "Send from this sender instead (list_senders)" },
        show: SHOW,
        as_contact_id: { type: "string", description: "Draw it as this contact now: their merge values and the conditions that hold for them (a contact_id from list_contacts)" },
        language: { type: "string", description: 'Send the test of its translation in this language instead (two letters, such as "fr"): that subject and email, that language\'s words under it' },
      },
      required: ["campaign_id"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const opts = {
      senderId: typeof args.sender_id === "string" ? args.sender_id : undefined,
      ...(args.show !== undefined ? { show: args.show } : {}),
      ...(strArg(args.as_contact_id) ? { asContactId: strArg(args.as_contact_id) } : {}),
    };
    // A translation's test carries its own subject and its language's footer words.
    const done = strArg(args.language) ? await sendCampaignTranslationTest(getDb(), ctx.user, strArg(args.campaign_id), args.language, opts) : await sendCampaignTest(getDb(), ctx.user, strArg(args.campaign_id), opts);
    if (isRefused(done)) return refuse(done.error);
    return answer({ test_send_id: done.id, to: done.to, outcome: done.outcome });
  },
};

const NOTE = { type: "string", description: "Why you want it sent: shown to the person who releases it (up to 1,000 characters)" } as const;

async function timingOut(dbx: ReturnType<typeof getDb>, c: CampaignView) {
  const spread = c.frozen ? c.frozen.sendHours ?? null : c.sendTiming === "person_hour" && !c.journeyId ? { windowHours: c.sendWindowHours } : null;
  if (!spread) return { timing: "at_once" as const };
  const went = c.frozen && c.startedAt ? await whenItWent(dbx, c.id, new Date(c.frozen.at), spread.windowHours) : null;
  return {
    timing: "person_hour" as const,
    window_hours: spread.windowHours,
    timing_words: `${sendHourLine(spread.windowHours)} ${SEND_HOUR_COPY.fewOpens} ${SEND_HOUR_COPY.honesty}`,
    ...(went ? { when_it_went: { at_their_own_hour: went.ownHour, at_the_audience_hour: went.audienceHour, by_hour: went.hours.filter((h) => h.own + h.audience > 0).map((h) => ({ hour: h.at, at_their_own_hour: h.own, at_the_audience_hour: h.audience })) } } : {}),
  };
}

async function timingFirst(ctx: { user: Parameters<typeof updateCampaign>[1] }, id: string, args: Record<string, unknown>): Promise<string | null> {
  if (args.timing === undefined && args.window_hours === undefined) return null;
  const c = await viewCampaign(getDb(), id);
  if (!c) return null;
  // A window means nothing for all at once, so it is left as it is and the draft is not changed for it.
  const window = (args.timing ?? c.sendTiming) === "at_once" ? undefined : args.window_hours;
  // Already so (a scheduled campaign being moved): nothing to write, and nothing refused for it.
  if ((args.timing === undefined || args.timing === c.sendTiming) && (window === undefined || Number(window) === c.sendWindowHours)) return null;
  const done = await updateCampaign(getDb(), ctx.user, id, { sendTiming: args.timing, sendWindowHours: window });
  return isRefused(done) ? done.error : null;
}

function releaseWords(state: string): string {
  if (state === "waiting") return WAITING_WORDS;
  return state === "scheduled" ? "It is scheduled, and is checked again at its time." : "It is sending.";
}


const sendCampaignTool: Tool = {
  def: {
    name: "send_campaign",
    title: "Send an email now",
    description:
      "Ask for a draft campaign to go now, to everyone on its audience who may be mailed. While the workspace's hold is on " +
      "(the default, get_agent_hold) every call asks, whoever's connection it comes over (an agent's, or a manager's " +
      "assistant's): the campaign moves to state waiting and nothing goes until a person releases it on its page or sends " +
      "it back (get_campaign then says why in sent_back); note says why you want it sent. With the hold off it goes at once " +
      "for a person who can manage the app, or an agent. Mail that goes cannot be called back. Refused with the first " +
      "thing check_campaign says stops it. Pass confirm equal to campaign_id. Returns { campaign_id, state, words }.",
    inputSchema: { type: "object", properties: { campaign_id: CAMPAIGN_ID, note: NOTE, fingerprint: FINGERPRINT, ...TIMING_PROPS, ...confirmProp("campaign_id") }, required: ["campaign_id", "confirm"] },
    annotations: SEND,
    confirm: { arg: "campaign_id" },
  },
  handler: async (ctx, args) => {
    const timing = await timingFirst(ctx, strArg(args.campaign_id), args);
    if (timing) return refuse(timing);
    const done = await releaseCampaign(getDb(), ctx.user, strArg(args.campaign_id), { note: args.note, fingerprint: args.fingerprint, via: "tool" });
    if (isRefused(done)) return refuse(done.error);
    return answer({ campaign_id: done.id, state: done.state, words: releaseWords(done.state) });
  },
};

const scheduleCampaignTool: Tool = {
  def: {
    name: "schedule_campaign",
    title: "Schedule an email",
    description:
      "Ask for a draft campaign to go at a time: at is an ISO 8601 instant with its offset (\"2026-12-02T09:00:00+00:00\"), " +
      "up to a year ahead. While the hold is on, every call asks, as send_campaign says: the campaign waits for a person " +
      "with the time it asked for, and a person moves a scheduled one on its page. With the hold off it is scheduled (or " +
      "moved) for a person who can manage the app, or an agent, and checked again at its time; cancel_campaign stops it. " +
      "Pass confirm equal to campaign_id. Returns { campaign_id, state, scheduled_at, asked_for, words }.",
    inputSchema: {
      type: "object",
      properties: { campaign_id: CAMPAIGN_ID, at: { type: "string", description: "When it goes: an ISO 8601 instant with its offset" }, note: NOTE, fingerprint: FINGERPRINT, ...TIMING_PROPS, ...confirmProp("campaign_id") },
      required: ["campaign_id", "at", "confirm"],
    },
    annotations: SEND,
    confirm: { arg: "campaign_id" },
  },
  handler: async (ctx, args) => {
    if (typeof args.at !== "string" || !args.at.trim()) return refuse('Give the time it goes, as an instant with its offset, such as "2026-12-02T09:00:00+00:00".');
    const timing = await timingFirst(ctx, strArg(args.campaign_id), args);
    if (timing) return refuse(timing);
    const done = await releaseCampaign(getDb(), ctx.user, strArg(args.campaign_id), { at: args.at, note: args.note, fingerprint: args.fingerprint, via: "tool" });
    if (isRefused(done)) return refuse(done.error);
    return answer({ campaign_id: done.id, state: done.state, scheduled_at: iso(done.scheduledAt), asked_for: iso(done.askedFor), words: releaseWords(done.state) });
  },
};

const pauseCampaignTool: Tool = {
  def: {
    name: "pause_campaign",
    title: "Pause an email",
    description:
      "Pause a campaign that is sending, as its page's Pause does: an emergency brake anyone who can use the app may pull. " +
      "Never held. Nothing more goes until a person who can manage the app resumes it (on its page while the hold is on). " +
      "What already went cannot be called back. Returns { campaign_id, state, changed }.",
    inputSchema: { type: "object", properties: { campaign_id: CAMPAIGN_ID }, required: ["campaign_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await pauseByPerson(getDb(), ctx.user, strArg(args.campaign_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ campaign_id: done.campaign.id, state: done.campaign.state, changed: done.changed });
  },
};

const resumeCampaignTool: Tool = {
  def: {
    name: "resume_campaign",
    title: "Resume an email",
    description:
      "Resume a paused campaign, as its page's Resume does, for a person who can manage the app: sending goes on from " +
      "where it stopped. While the hold is on (get_agent_hold) it is refused, whoever's connection it comes over: a person " +
      "resumes a send on its page. Refused until what paused it is put right (the mail service, the sending domain). One " +
      "that paused itself on bounces or complaints is watched afresh. Returns { campaign_id, state }.",
    inputSchema: { type: "object", properties: { campaign_id: CAMPAIGN_ID }, required: ["campaign_id"] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  handler: async (ctx, args) => {
    const done = await resumeCampaign(getDb(), ctx.user, strArg(args.campaign_id), "tool", new Date());
    if (isRefused(done)) return refuse(done.error);
    return answer({ campaign_id: done.id, state: done.state });
  },
};

const cancelCampaignTool: Tool = {
  def: {
    name: "cancel_campaign",
    title: "Cancel an email",
    description:
      "Cancel a scheduled, sending or paused campaign, as its page's Cancel does, for a person who can manage the app: it " +
      "never starts, or sends nothing more; its waiting recipients are recorded as not sent. Never held. What already went " +
      "cannot be called back. Pass confirm equal to campaign_id. Returns { campaign_id, state, not_sent }.",
    inputSchema: { type: "object", properties: { campaign_id: CAMPAIGN_ID, ...confirmProp("campaign_id") }, required: ["campaign_id", "confirm"] },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    confirm: { arg: "campaign_id" },
  },
  handler: async (ctx, args) => {
    const done = await cancelCampaign(getDb(), ctx.user, strArg(args.campaign_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ campaign_id: done.campaign.id, state: done.campaign.state, not_sent: done.notSent });
  },
};

const duplicateCampaignTool: Tool = {
  def: {
    name: "duplicate_campaign",
    title: "Duplicate an email",
    description:
      "Copy any campaign as a new draft, as its page's Duplicate does: \"Copy of ...\" (or name), with the same design, " +
      "subject, sender, topic and audience. Anyone may. Returns { campaign_id, name }.",
    inputSchema: { type: "object", properties: { campaign_id: CAMPAIGN_ID, name: { type: "string", description: "The copy's name" } }, required: ["campaign_id"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await duplicateCampaign(getDb(), ctx.user, strArg(args.campaign_id), { name: args.name });
    if (isRefused(done)) return refuse(done.error);
    return answer({ campaign_id: done.id, name: done.name });
  },
};

const listRecipientsTool: Tool = {
  def: {
    name: "list_campaign_recipients",
    title: "List an email's recipients",
    description:
      "List a started campaign's recipients, as its page's list shows them: each contact_id, address, name, state (waiting, " +
      "sending, sent, delivered, bounced, marked as spam, not sent, failed) and, for one not sent, why; the subject they got " +
      "in a test of two; and, with tracking, their opens (at least), clicks and whether they unsubscribed from it. state, " +
      "reason, outcome (clicked, opened at least, neither: sent with no click and no recorded open, unsubscribed) and query " +
      "narrow it; with an outcome it also gives the segment rules that hold those contacts (for create_segment). next_cursor " +
      "pages it. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        campaign_id: CAMPAIGN_ID,
        state: { type: "string", enum: RECIPIENT_STATES, description: "Only recipients in this state" },
        reason: { type: "string", enum: SKIP_REASONS, description: "Only those not sent for this reason" },
        outcome: { type: "string", enum: RECIPIENT_OUTCOMES, description: "Only those who clicked, opened (at least), did neither, unsubscribed from it, or were held back by the frequency cap" },
        query: { type: "string", description: "Part of an address or a name" },
        cursor: { type: "string", description: "next_cursor from the previous page" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "How many (default 50)" },
      },
      required: ["campaign_id"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const c = await viewCampaign(db, strArg(args.campaign_id));
    if (!c) return refuse(CAMPAIGN_REFUSE.notFound);
    const state = typeof args.state === "string" && (RECIPIENT_STATES as string[]).includes(args.state) ? [args.state as RecipientState] : undefined;
    const reason = typeof args.reason === "string" && (SKIP_REASONS as string[]).includes(args.reason) ? [args.reason as SkipReason] : undefined;
    const outcome = typeof args.outcome === "string" && (RECIPIENT_OUTCOMES as readonly string[]).includes(args.outcome) ? (args.outcome as RecipientOutcome) : null;
    const page = await listRecipients(db, c.id, { states: state, reasons: reason, outcome, q: typeof args.query === "string" ? args.query : undefined, cursor: typeof args.cursor === "string" ? args.cursor : null, limit: typeof args.limit === "number" ? args.limit : undefined });
    return answer({
      total: page.total,
      recipients: page.rows.map((r) => ({
        contact_id: r.contactId,
        email: r.email || null,
        name: r.name,
        state: r.state,
        state_words: RECIPIENT_STATE_COPY[r.state].label,
        reason: r.skipReason,
        reason_words: r.skipReason ? SKIP_COPY[r.skipReason] : null,
        failure: r.failure,
        sent_at: iso(r.sentAt),
        delivered_at: iso(r.deliveredAt),
        subject_variant: r.variant,
        opens_at_least: r.opens,
        clicks: r.clicks,
        clicks_within_a_minute: r.autoClicks,
        first_clicked_at: iso(r.firstClickedAt),
        unsubscribed_at: iso(r.unsubscribedAt),
        archived: r.archived,
      })),
      next_cursor: page.next,
      ...(outcome ? { outcome_words: OUTCOME_COPY[outcome].label, segment_rules: outcomeRules(c.id, outcome) } : {}),
    });
  },
};

const saveAsTemplateTool: Tool = {
  def: {
    name: "save_campaign_as_template",
    title: "Save an email's design as a template",
    description:
      "Keep a campaign's design as a template, as its page's Save as a template does: under the campaign's name or name, " +
      "to start other emails from. Anyone may. Returns { template_id, name }.",
    inputSchema: { type: "object", properties: { campaign_id: CAMPAIGN_ID, name: { type: "string", description: "The template's name" } }, required: ["campaign_id"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await saveCampaignAsTemplate(getDb(), ctx.user, strArg(args.campaign_id), { name: args.name });
    if (isRefused(done)) return refuse(done.error);
    return answer({ template_id: done.id, name: done.name });
  },
};

const listWaitingTool: Tool = {
  def: {
    name: "list_waiting_campaigns",
    title: "List emails waiting for a person",
    description:
      "List the campaigns an agent asked to send that wait for a person, as \"Waiting for you\" on Home and Campaigns shows " +
      "them, oldest ask first: each campaign_id, name, subject, who prepared it, what it asks (send_now, or schedule at a " +
      "time), its note, and the audience split read now. A person who can manage the app releases each one, or sends it " +
      "back with a reason, on its page; no tool does either. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const rows = await listWaiting(getDb());
    return answer({
      campaigns: rows.map(({ campaign: c, split }) => ({ ...campaignOut(c), ...askOut(c)!, audience_split: "error" in split ? { not_ready: split.error } : splitOut(split) })),
      hold_on: await agentHoldOn(getDb()),
    });
  },
};

function holdOut(on: boolean) {
  return { on, label: HOLD_COPY.label, words: on ? HOLD_COPY.on : HOLD_COPY.off };
}

const getAgentHoldTool: Tool = {
  def: {
    name: "get_agent_hold",
    title: "Get whether what a tool asks to send or publish waits for a person",
    description:
      `Read the workspace's one hold, "${HOLD_COPY.label}" (Settings, Privacy; on by default). On: everything a tool asks ` +
      "to send or publish waits for a person's click on its page, whoever's connection it comes over (send_campaign and " +
      "schedule_campaign leave the campaign waiting, list_waiting lists every ask), a tool's resume_campaign and " +
      "pick_campaign_winner are refused, and stopping (pause_campaign, cancel_campaign) is never held. Off: a tool sends " +
      "and publishes as its caller may. Returns { on, label, words }. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => answer(holdOut(await agentHoldOn(getDb()))),
};

const setAgentHoldTool: Tool = {
  def: {
    name: "set_agent_hold",
    title: "Turn the hold on: an agent's sends wait for approval",
    description:
      `Turn "${HOLD_COPY.label}" on, as Settings, Privacy' switch does, for a person who can manage the app (an agent ` +
      "never can). Turning it off is a person's, on that page: a tool that could switch it off could send past it. Returns " +
      "{ on, label, words, changed }.",
    inputSchema: { type: "object", properties: { on: { type: "boolean", description: "true: everything a tool asks to send or publish waits for a person (false is refused here: a person turns it off on Settings, Privacy)" } }, required: ["on"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setAgentHold(getDb(), ctx.user, args.on, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ ...holdOut(done.on), changed: done.changed });
  },
};

export const campaignTools: readonly Tool[] = [
  listCampaignsTool,
  getCampaignTool,
  createCampaignTool,
  previewAudienceTool,
  checkCampaignTool,
  sendTestCampaignTool,
  scheduleCampaignTool,
  sendCampaignTool,
  pauseCampaignTool,
  resumeCampaignTool,
  cancelCampaignTool,
  duplicateCampaignTool,
  listRecipientsTool,
  saveAsTemplateTool,
  listWaitingTool,
  getAgentHoldTool,
  setAgentHoldTool,
];
