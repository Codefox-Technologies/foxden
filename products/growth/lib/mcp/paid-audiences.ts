import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { createAudience, getAudience, listAudiences, previewAudience, runsOf, storyOf, updateAudience, type AudiencePreview, type AudienceView } from "@/lib/paid/audiences";
import { heldCount } from "@/lib/paid/held";
import { pauseAudience, resumeAudience, startAudience } from "@/lib/paid/release";
import { removeAudience, syncNow } from "@/lib/paid/sync";
import { AUDIENCE_REFUSE } from "@/lib/paid/words";
import { ADD, answer, CHANGE, confirmProp, DESTROY, OUTWARD, READ, refuse, SEND, type Tool } from "./kit";

/** A draft sends nothing. */

const AUDIENCE_ID = { type: "string", description: "The audience's id (adn_...), from list_ad_audiences" } as const;
const DRAFT_PROPS = {
  name: { type: "string", description: "What the team calls it (the segment's name when left out)" },
  segment_id: { type: "string", description: "The segment it follows, from list_segments" },
  kind: { type: "string", enum: ["people", "companies"], description: "people (hashed addresses, the default) or companies (the companies they work at, by name and email domain; LinkedIn only)" },
  account_ids: { type: "array", items: { type: "string" }, description: "The ad accounts it goes to, from list_ad_accounts (each used for audiences)" },
  send_names: { type: "boolean", description: "LinkedIn only: also send first and last names, in plain text, which LinkedIn matches by when an address does not. On unless set false" },
} as const;

export const storyOut = (p: AudiencePreview) => ({
  rule: p.rule,
  in_segment: p.inSegment,
  will_send: p.willSend,
  not_asked: p.notAsked,
  said_no: p.saidNo,
  do_not_mail: p.doNotMail,
  no_address: p.noAddress,
  archived: p.archived,
  ...(p.region ? { region_only_a_yes_counts: p.region } : {}),
  agreed_before_platform_named: p.notNamedFor,
  ...(Object.keys(p.yesOnlyFor).length ? { not_asked_platform_takes_only_a_yes: p.yesOnlyFor } : {}),
  changed_by_a_tool_waiting_for_a_person: p.heldForPerson,
  address_no_platform_takes: p.unusable,
  ...(p.companies ? { companies: p.companies.companies, personal_addresses_no_company: p.companies.personal } : {}),
});

export const audienceOut = (a: AudienceView, story: AudiencePreview | null) => ({
  audience_id: a.id,
  name: a.name,
  segment: { segment_id: a.segment.id, name: a.segment.name, frozen: a.segment.kind === "frozen" },
  kind: a.kind,
  send_names: a.sendNames,
  state: a.state,
  fingerprint: a.fingerprint,
  destinations: a.destinations.map((d) => ({
    account_id: d.accountId,
    platform: d.platform,
    account: d.name,
    practice: d.practice,
    state: d.state,
    size: d.sizeWords,
    last_synced_at: iso(d.lastSyncedAt),
    ...(d.lastRun ? { last_run: { at: iso(d.lastRun.at), added: d.lastRun.added, removed: d.lastRun.removed } } : {}),
    ...(d.failureDetail ? { problem: d.failureDetail } : {}),
    ...(d.unreachable ? { disconnected: true } : {}),
    released: d.released,
  })),
  ...(story ? { story: storyOut(story) } : {}),
  released: a.released ? { by: a.released.by, at: iso(a.released.at), people_counted: a.released.count, fingerprint: a.released.fingerprint } : null,
  differs_from_released: a.differsFromReleased,
  ask: a.ask ? { asked_by: a.ask.by, by_agent: a.ask.agent, asked_at: iso(a.ask.at), note: a.ask.note, asks_for: a.ask.for } : null,
  sent_back: a.sentBack ? { reason: a.sentBack.reason, by: a.sentBack.by, at: iso(a.sentBack.at) } : null,
});

const withStory = async (a: AudienceView) => {
  const story = await storyOf(getDb(), a);
  return audienceOut(a, isRefused(story) ? null : story);
};

const listAdAudiences: Tool = {
  def: {
    name: "list_ad_audiences",
    title: "List the ad audiences",
    description:
      "List the audiences: segments kept in step with ad accounts. Each with its audience_id, the segment it follows, its " +
      "state (draft, waiting for a person, live, paused, removed), its destinations with each one's state and size in the " +
      "platform's own words, and the story's counts (how many will be sent, and why the rest are left out). Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => answer({ audiences: await Promise.all((await listAudiences(getDb())).map(withStory)) }),
};

const getAdAudience: Tool = {
  def: {
    name: "get_ad_audience",
    title: "Get one ad audience",
    description:
      "Get one audience: its fingerprint (pass it to start_ad_audience so nothing changed since you looked), the story's " +
      "counts, its destinations, what was released and by whom, whether the segment changed since, an open ask, any " +
      "reason it was sent back, how many people a tool changed wait for a person, and its last 30 syncs. Changes nothing.",
    inputSchema: { type: "object", properties: { audience_id: AUDIENCE_ID }, required: ["audience_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const a = await getAudience(getDb(), strArg(args.audience_id));
    if (!a) return refuse(AUDIENCE_REFUSE.notFound);
    const [held, runs] = await Promise.all([heldCount(getDb(), a.id), runsOf(getDb(), a.id)]);
    return answer({
      audience: {
        ...(await withStory(a)),
        held_for_a_person: held,
        runs: runs.map((r) => ({ at: iso(r.at), account_id: r.accountId, why: r.why, added: r.added, removed: r.removed, held: r.held, left_out: r.leftOut, address_no_platform_takes: r.unusable, outcome: r.outcome, ...(r.failureKind ? { failure: r.failureKind } : {}) })),
      },
    });
  },
};

const previewAdAudience: Tool = {
  def: {
    name: "preview_ad_audience",
    title: "See who an audience would send, and why not",
    description:
      "Count, without saving anything, who a segment would send to ad accounts: how many will be sent under the workspace's " +
      "rule (by default everyone who has not said no to ads and is not on Do not mail), and how many are left out and why " +
      "(not asked where the rule or the platform needs a yes, said no, on Do not mail, no address, agreed before a platform " +
      "was named). Counts only, never a person. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: { segment_id: DRAFT_PROPS.segment_id, kind: DRAFT_PROPS.kind, account_ids: DRAFT_PROPS.account_ids },
      required: ["segment_id"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const kind = args.kind === undefined ? "people" : args.kind;
    if (kind !== "people" && kind !== "companies") return refuse(AUDIENCE_REFUSE.kind);
    const ids = args.account_ids === undefined ? [] : Array.isArray(args.account_ids) ? args.account_ids.filter((x): x is string => typeof x === "string") : null;
    if (!ids) return refuse(AUDIENCE_REFUSE.accounts);
    const story = await previewAudience(getDb(), { segmentId: strArg(args.segment_id), kind, accountIds: ids });
    if (isRefused(story)) return refuse(story.error);
    return answer({ story: storyOut(story) });
  },
};

const inputOf = (args: Record<string, unknown>) => ({ name: args.name, segmentId: args.segment_id, kind: args.kind, accountIds: args.account_ids, sendNames: args.send_names });

const createAdAudience: Tool = {
  def: {
    name: "create_ad_audience",
    title: "Draft an ad audience",
    description:
      "Draft an audience that syncs a segment to Google Ads, Meta, LinkedIn or Microsoft Advertising, to the ad accounts " +
      "named: who it follows, people or companies, and where it goes. " +
      "A draft sends nothing; start_ad_audience asks a person to start it. Returns the audience with its story's counts.",
    inputSchema: { type: "object", properties: DRAFT_PROPS, required: ["segment_id"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await createAudience(getDb(), ctx.user, inputOf(args));
    if (isRefused(done)) return refuse(done.error);
    return answer({ audience: await withStory((await getAudience(getDb(), done.id))!) });
  },
};

const updateAdAudience: Tool = {
  def: {
    name: "update_ad_audience",
    title: "Change an ad audience",
    description:
      "Change an audience's draft fields: only what is given changes. A waiting audience goes back to a draft (a person " +
      "asked for something else). A live audience keeps syncing what was released until a person releases the new rules. " +
      "Returns the audience as it now stands.",
    inputSchema: { type: "object", properties: { audience_id: AUDIENCE_ID, ...DRAFT_PROPS }, required: ["audience_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateAudience(getDb(), ctx.user, strArg(args.audience_id), inputOf(args));
    if (isRefused(done)) return refuse(done.error);
    return answer({ changed: done.changed, sent_back_to_draft: done.sentBackToDraft, audience: await withStory((await getAudience(getDb(), done.audience.id))!) });
  },
};

const FINGERPRINT = { type: "string", description: "Optional: the fingerprint get_ad_audience answered. Refused, with nothing asked, if the audience changed since." } as const;
const NOTE = { type: "string", description: "Optional: a note for the person who decides, up to 1,000 characters" } as const;

const startAdAudience: Tool = {
  def: {
    name: "start_ad_audience",
    title: "Ask to start an ad audience",
    description:
      "Ask for a draft audience to start syncing, or for a live one to release its new rules. Through a tool this is " +
      "always an ask, whatever the hold switch says: it sends people's data to ad platforms, and what a platform has " +
      "matched cannot be called back. A person who can manage the app releases it on its page, or sends it back with a " +
      "reason (get_ad_audience shows it). Returns that it waits, and for whom.",
    inputSchema: { type: "object", properties: { audience_id: AUDIENCE_ID, note: NOTE, fingerprint: FINGERPRINT, ...confirmProp("audience_id") }, required: ["audience_id", "confirm"] },
    annotations: SEND,
    confirm: { arg: "audience_id" },
  },
  handler: async (ctx, args) => {
    const done = await startAudience(getDb(), ctx.user, strArg(args.audience_id), { note: args.note, fingerprint: args.fingerprint }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ audience_id: strArg(args.audience_id), waits_for_a_person: done.asked, said: done.sentence });
  },
};

const resumeAdAudience: Tool = {
  def: {
    name: "resume_ad_audience",
    title: "Ask to resume an ad audience",
    description:
      "Ask for an audience that stopped to sync again. Through a tool this is always an ask: a person who can manage the app " +
      "resumes it on its page, or sends it back with a reason. Returns that it waits.",
    inputSchema: { type: "object", properties: { audience_id: AUDIENCE_ID, note: NOTE, ...confirmProp("audience_id") }, required: ["audience_id", "confirm"] },
    annotations: SEND,
    confirm: { arg: "audience_id" },
  },
  handler: async (ctx, args) => {
    const done = await resumeAudience(getDb(), ctx.user, strArg(args.audience_id), { note: args.note }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ audience_id: strArg(args.audience_id), waits_for_a_person: done.asked, said: done.sentence });
  },
};

const pauseAdAudience: Tool = {
  def: {
    name: "pause_ad_audience",
    title: "Pause an ad audience",
    description: "Pause a live audience: no more syncs, and the platforms keep the lists as they stand (LinkedIn deletes a list unused for 90 days). Anyone may pause, a tool too: stopping is never held. Returns whether it paused.",
    inputSchema: { type: "object", properties: { audience_id: AUDIENCE_ID }, required: ["audience_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await pauseAudience(getDb(), ctx.user, strArg(args.audience_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ audience_id: strArg(args.audience_id), paused: done.paused });
  },
};

const syncAdAudienceNow: Tool = {
  def: {
    name: "sync_ad_audience_now",
    title: "Sync a live ad audience now",
    description:
      "Run a live audience's sync sooner than its daily time: only what a person released, to each destination, at most " +
      "once every ten minutes per destination. People a tool changed stay held. Refused unless the audience is live. " +
      "Returns the destinations queued.",
    inputSchema: { type: "object", properties: { audience_id: AUDIENCE_ID }, required: ["audience_id"] },
    annotations: OUTWARD,
  },
  handler: async (_ctx, args) => {
    const done = await syncNow(getDb(), strArg(args.audience_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ audience_id: strArg(args.audience_id), queued: done.queued });
  },
};

const removeAdAudience: Tool = {
  def: {
    name: "remove_ad_audience",
    title: "Remove an ad audience from the platforms",
    description:
      "Remove a released audience from the platforms: each list is deleted (Google's is emptied), and with it " +
      "everyone in it. One destination (account_id) or all. A draft or waiting audience was never sent: it is archived. " +
      `A person who can manage ${HEAD.name} only (never an agent), a tool too: stopping is never held. Needs confirm (the audience_id).`,
    inputSchema: {
      type: "object",
      properties: { audience_id: AUDIENCE_ID, account_id: { type: "string", description: "Optional: one destination's ad account (from get_ad_audience); all when left out" }, ...confirmProp("audience_id") },
      required: ["audience_id", "confirm"],
    },
    annotations: DESTROY,
    confirm: { arg: "audience_id" },
  },
  handler: async (ctx, args) => {
    const account = typeof args.account_id === "string" && args.account_id ? args.account_id : null;
    const done = await removeAudience(getDb(), ctx.user, strArg(args.audience_id), account);
    if (isRefused(done)) return refuse(done.error);
    return answer({ audience_id: strArg(args.audience_id), removing: done.removing, archived: done.archived });
  },
};

export const paidAudienceTools: readonly Tool[] = [listAdAudiences, getAdAudience, previewAdAudience, createAdAudience, updateAdAudience, startAdAudience, resumeAdAudience, pauseAdAudience, syncAdAudienceNow, removeAdAudience];
