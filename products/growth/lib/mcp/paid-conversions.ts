import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import type { ConversionSendState } from "@/lib/db/schema";
import { conversionFunnel, listConversionEvents, type ConversionFunnel } from "@/lib/paid/conversion-events";
import { createConversion, getConversion, listConversions, pastEvents, pauseConversion, resumeConversion, sendPastConversions, startConversion, updateConversion, type ConversionInput, type ConversionView } from "@/lib/paid/conversions";
import { sendAgain } from "@/lib/paid/send";
import { conversionTargets, LINKEDIN_RULE_TYPES, makeLinkedInRule } from "@/lib/paid/targets";
import { CONVERSION_REFUSE } from "@/lib/paid/words";
import { ADD, answer, CHANGE, confirmProp, OUTWARD, READ, refuse, SEND, type Tool } from "./kit";

/**
 * Starting, releasing new rules, resuming and sending past events are always an ask through a tool, whatever the hold
 * switch says. Events say what became of each send in words, never a click id or a hash.
 */

const CONVERSION_ID = { type: "string", description: "The conversion's id (acv_...), from list_ad_conversions" } as const;
const ACCOUNT_ID = { type: "string", description: "The ad account's id (aac_...), from list_ad_accounts" } as const;
const NOTE = { type: "string", description: "Optional: a note for the person who decides, up to 1,000 characters" } as const;
const FINGERPRINT = { type: "string", description: "Optional: the fingerprint get_ad_conversion answered. Refused, with nothing asked, if the conversion changed since." } as const;
const DRAFT_PROPS = {
  name: { type: "string", description: "What the team calls it (also the event's name at Google and LinkedIn)" },
  source: { type: "string", enum: ["signup", "deal_won"], description: "signup (confirmed sign-ups on the forms named, or any form) or deal_won (deals won in Fennec)" },
  forms: { type: "array", items: { type: "string" }, description: "Sign-ups only: the forms counted, from list_forms; empty for any form" },
  value: { type: "string", enum: ["none", "fixed", "deal"], description: "none, a fixed value (give fixed_value and currency), or the deal's value (won deals only, in its own currency)" },
  fixed_value: { type: "string", description: "A fixed value in the currency's major units, such as 49.90" },
  currency: { type: "string", description: "Three letters, such as GBP, for a fixed value" },
  destinations: {
    type: "array",
    description: "Where it is told: one entry per ad account (used for conversions), with its place there from list_ad_conversion_targets",
    items: {
      type: "object",
      properties: {
        account_id: ACCOUNT_ID,
        target_id: { type: "string", description: "The place's id: a Meta dataset (pixel), a Google conversion action, a LinkedIn rule" },
        target_name: { type: "string", description: "Optional: the place's name, as listed" },
        event_name: { type: "string", description: "Meta only: the event, such as Lead, CompleteRegistration or Purchase" },
      },
      required: ["account_id", "target_id"],
    },
  },
} as const;

const funnelOut = (f: ConversionFunnel) => ({ happened: f.happened, from_an_ad: f.fromAd, allowed: f.allowed, sent: f.sent, sent_by_click_id: f.byClick, sent_by_address: f.byAddress, not_from_an_ad: f.notFromAd, not_allowed: f.notAllowed });
const monthStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

const conversionOut = async (v: ConversionView, opts: { past?: boolean } = {}) => {
  const now = new Date();
  const funnel = await conversionFunnel(getDb(), v.id, monthStart(now));
  const past = opts.past && (v.state === "live" || v.state === "paused") ? await pastEvents(getDb(), v, now) : null;
  return {
    conversion_id: v.id,
    name: v.name,
    source: v.source,
    source_words: v.sourceWords,
    forms: v.forms.map((f) => ({ form_id: f.id, name: f.name })),
    value: { rule: v.value.rule, words: v.value.words },
    state: v.state,
    fingerprint: v.fingerprint,
    destinations: v.destinations.filter((d) => !d.removed).map((d) => ({ account_id: d.accountId, platform: d.platform, account: d.name, practice: d.practice, target_id: d.target.id, target: d.targetName, event_name: d.target.eventName, released: d.released })),
    this_month: funnelOut(funnel),
    released: v.releasedAt ? { by: v.releasedBy, at: iso(v.releasedAt), sends_from: iso(v.startedFrom), past_events_from: iso(v.pastFrom) } : null,
    differs_from_released: v.differsFromReleased,
    ...(past ? { past_events_platforms_still_take: past.count } : {}),
    ask: v.ask ? { asks_for: v.ask.for, asked_by: v.ask.by, by_agent: v.ask.agent, asked_at: iso(v.ask.at), note: v.ask.note, ...(v.ask.count !== null ? { past_events: v.ask.count } : {}) } : null,
    sent_back: v.sentBack ? { reason: v.sentBack.reason, by: v.sentBack.by, at: iso(v.sentBack.at) } : null,
  };
};

const inputOf = (args: Record<string, unknown>): ConversionInput => ({
  name: args.name,
  source: args.source,
  forms: args.forms,
  valueRule: args.value,
  fixedValue: args.fixed_value,
  currency: args.currency,
  destinations: Array.isArray(args.destinations) ? (args.destinations as Array<Record<string, unknown>>).map((d) => ({ accountId: d?.account_id, targetId: d?.target_id, targetName: d?.target_name, eventName: d?.event_name })) : args.destinations,
});

const listAdConversionTargets: Tool = {
  def: {
    name: "list_ad_conversion_targets",
    title: "List where an ad account counts conversions",
    description:
      "List the places one ad account can be told of conversions, read from the platform through Zernio: Google Ads " +
      "conversion actions, Meta datasets (pixels), LinkedIn conversion rules. Pass a place's target_id in " +
      "create_ad_conversion's destinations. Reads only; sends no one.",
    inputSchema: { type: "object", properties: { account_id: ACCOUNT_ID }, required: ["account_id"] },
    annotations: OUTWARD,
  },
  handler: async (_ctx, args) => {
    const done = await conversionTargets(getDb(), strArg(args.account_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ account_id: strArg(args.account_id), platform: done.platform, targets: done.targets.map((t) => ({ target_id: t.id, name: t.name, type: t.type, active: t.active })) });
  },
};

const makeLinkedInConversionRule: Tool = {
  def: {
    name: "make_linkedin_conversion_rule",
    title: "Make a LinkedIn conversion rule",
    description:
      "Make a conversion rule for the Conversions API in the company's own LinkedIn ad account: a setting there, not a " +
      `send, so it is not held. A person who can manage ${HEAD.name} only (never an agent). Type is one of SIGN_UP, LEAD, ` +
      "QUALIFIED_LEAD, PURCHASE; the window is 90 days. Returns the rule's target_id for create_ad_conversion.",
    inputSchema: {
      type: "object",
      properties: { account_id: ACCOUNT_ID, name: { type: "string", description: `The rule's name, such as Became a customer (${HEAD.name})` }, type: { type: "string", enum: [...LINKEDIN_RULE_TYPES], description: "LinkedIn's kind of conversion" } },
      required: ["account_id", "name", "type"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await makeLinkedInRule(getDb(), ctx.user, strArg(args.account_id), { name: args.name, type: args.type });
    if (isRefused(done)) return refuse(done.error);
    return answer({ account_id: strArg(args.account_id), target_id: done.id, name: done.name, type: done.type });
  },
};

const listAdConversions: Tool = {
  def: {
    name: "list_ad_conversions",
    title: "List the ad conversions",
    description:
      "List the conversions: what the company counts as a result (a confirmed sign-up, a deal won in Fennec) and the ad " +
      "accounts each is told to, with its state (draft, waiting for a person, live, paused) and this month's funnel " +
      "(happened, from an ad, allowed, sent by click id or by address). Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => answer({ conversions: await Promise.all((await listConversions(getDb())).map((v) => conversionOut(v))) }),
};

const getAdConversion: Tool = {
  def: {
    name: "get_ad_conversion",
    title: "Get one ad conversion",
    description:
      "Get one conversion: its fingerprint (pass it to start_ad_conversion so nothing changed since you looked), its " +
      "source, value and destinations, this month's funnel, what was released and from when it sends, how many past " +
      "events each platform still takes, an open ask, and any reason it was sent back. Changes nothing.",
    inputSchema: { type: "object", properties: { conversion_id: CONVERSION_ID }, required: ["conversion_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const v = await getConversion(getDb(), strArg(args.conversion_id));
    if (!v) return refuse(CONVERSION_REFUSE.notFound);
    return answer({ conversion: await conversionOut(v, { past: true }) });
  },
};

const createAdConversion: Tool = {
  def: {
    name: "create_ad_conversion",
    title: "Draft an ad conversion",
    description:
      "Draft a conversion that tells Google Ads, Meta or LinkedIn which clicks became sign-ups or customers: what counts, " +
      "its value, and the places it is told (from list_ad_conversion_targets). A draft sends nothing; start_ad_conversion " +
      "asks a person to start it. Returns the conversion.",
    inputSchema: { type: "object", properties: DRAFT_PROPS, required: ["name", "source"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await createConversion(getDb(), ctx.user, inputOf(args));
    if (isRefused(done)) return refuse(done.error);
    return answer({ conversion: await conversionOut(done) });
  },
};

const updateAdConversion: Tool = {
  def: {
    name: "update_ad_conversion",
    title: "Change an ad conversion",
    description:
      "Change a conversion's draft fields: only what is given changes. A waiting one goes back to a draft. A live one " +
      "keeps sending what was released until a person releases the new rules; a destination taken away stops at once. " +
      "Returns the conversion as it now stands.",
    inputSchema: { type: "object", properties: { conversion_id: CONVERSION_ID, ...DRAFT_PROPS }, required: ["conversion_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateConversion(getDb(), ctx.user, strArg(args.conversion_id), inputOf(args));
    if (isRefused(done)) return refuse(done.error);
    return answer({ conversion: await conversionOut(done) });
  },
};

const startAdConversion: Tool = {
  def: {
    name: "start_ad_conversion",
    title: "Ask to start an ad conversion",
    description:
      "Ask for a draft conversion to start sending, or for a live one to release its new rules. Through a tool this is " +
      "always an ask, whatever the hold switch says: it tells ad platforms about people. A person who can manage the app " +
      "releases it on its page, or sends it back with a reason (get_ad_conversion shows it). Returns that it waits.",
    inputSchema: { type: "object", properties: { conversion_id: CONVERSION_ID, note: NOTE, fingerprint: FINGERPRINT, ...confirmProp("conversion_id") }, required: ["conversion_id", "confirm"] },
    annotations: SEND,
    confirm: { arg: "conversion_id" },
  },
  handler: async (ctx, args) => {
    const done = await startConversion(getDb(), ctx.user, strArg(args.conversion_id), { note: args.note, fingerprint: args.fingerprint }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ conversion_id: strArg(args.conversion_id), waits_for_a_person: done.asked, said: done.sentence });
  },
};

const pauseAdConversion: Tool = {
  def: {
    name: "pause_ad_conversion",
    title: "Pause an ad conversion",
    description: "Pause a live conversion: nothing more is sent until it is resumed. Anyone may pause, a tool too: stopping is never held. Returns whether it paused.",
    inputSchema: { type: "object", properties: { conversion_id: CONVERSION_ID }, required: ["conversion_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await pauseConversion(getDb(), ctx.user, strArg(args.conversion_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ conversion_id: strArg(args.conversion_id), paused: done.paused });
  },
};

const resumeAdConversion: Tool = {
  def: {
    name: "resume_ad_conversion",
    title: "Ask to resume an ad conversion",
    description: "Ask for a paused conversion to send again. Through a tool this is always an ask: a person who can manage the app resumes it on its page, or sends it back with a reason. Returns that it waits.",
    inputSchema: { type: "object", properties: { conversion_id: CONVERSION_ID, note: NOTE, ...confirmProp("conversion_id") }, required: ["conversion_id", "confirm"] },
    annotations: SEND,
    confirm: { arg: "conversion_id" },
  },
  handler: async (ctx, args) => {
    const done = await resumeConversion(getDb(), ctx.user, strArg(args.conversion_id), { note: args.note }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ conversion_id: strArg(args.conversion_id), waits_for_a_person: done.asked, said: done.sentence });
  },
};

const sendPastAdConversions: Tool = {
  def: {
    name: "send_past_ad_conversions",
    title: "Ask to send a conversion's past events",
    description:
      "Ask to send the events from before a conversion started that each platform still takes (Google 90 days after the " +
      "click, LinkedIn 90 days, Meta 7). Through a tool always an ask: a person who can manage the app releases it on the " +
      "conversion's page. Returns how many it counted, and that it waits.",
    inputSchema: { type: "object", properties: { conversion_id: CONVERSION_ID, note: NOTE, ...confirmProp("conversion_id") }, required: ["conversion_id", "confirm"] },
    annotations: SEND,
    confirm: { arg: "conversion_id" },
  },
  handler: async (ctx, args) => {
    const done = await sendPastConversions(getDb(), ctx.user, strArg(args.conversion_id), { note: args.note }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ conversion_id: strArg(args.conversion_id), past_events: done.count, waits_for_a_person: done.asked, said: done.sentence });
  },
};

const STATES: readonly ConversionSendState[] = ["waiting", "due", "checking", "sent", "not_sent", "refused", "failed"];

const listAdConversionEvents: Tool = {
  def: {
    name: "list_ad_conversion_events",
    title: "List a conversion's events",
    description:
      "List a conversion's events, newest first, each with what became of its send to each ad account in words (sent by " +
      "click id or by address, waits, not sent and why, refused with the platform's words, failed). Never a click id or a " +
      "hash. Filter by account_id or state; pass next as cursor for the page after. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        conversion_id: CONVERSION_ID,
        account_id: { ...ACCOUNT_ID, description: "Optional: only events with a send to this ad account" },
        state: { type: "string", enum: [...STATES], description: "Optional: only events with a send in this state" },
        cursor: { type: "string", description: "Optional: the next value of the page before" },
        limit: { type: "number", description: "Optional: how many, 1 to 200 (50)" },
      },
      required: ["conversion_id"],
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const v = await getConversion(getDb(), strArg(args.conversion_id));
    if (!v) return refuse(CONVERSION_REFUSE.notFound);
    const state = typeof args.state === "string" && STATES.includes(args.state as ConversionSendState) ? (args.state as ConversionSendState) : null;
    const page = await listConversionEvents(getDb(), v, ctx.user, { cursor: typeof args.cursor === "string" ? args.cursor : null, limit: typeof args.limit === "number" ? args.limit : 50, accountId: typeof args.account_id === "string" ? args.account_id : null, state });
    return answer({
      conversion_id: v.id,
      events: page.events.map((e) => ({
        event_id: e.id,
        kind: e.kind,
        happened_at: iso(e.happenedAt),
        contact: e.contact ? { contact_id: e.contact.id, name: e.contact.name } : null,
        what: e.title,
        value: e.value,
        sends: e.sends.map((s) => ({ account_id: s.accountId, platform: s.platform, state: s.state, ...(s.reason ? { reason: s.reason } : {}), words: s.words, sent_at: iso(s.sentAt), waits_until: iso(s.sendAfter) })),
      })),
      next: page.next,
    });
  },
};

const sendAdConversionAgain: Tool = {
  def: {
    name: "send_ad_conversion_again",
    title: "Send a failed conversion event again",
    description: "Send again an event whose send to one ad account failed or was refused (after the refusal's cause is fixed), for a live conversion: within what a person released, so it is not held. Returns that it is queued.",
    inputSchema: { type: "object", properties: { event_id: { type: "string", description: "The event's id (aev_...), from list_ad_conversion_events" }, account_id: ACCOUNT_ID }, required: ["event_id", "account_id"] },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await sendAgain(getDb(), ctx.user, strArg(args.event_id), strArg(args.account_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ event_id: strArg(args.event_id), account_id: strArg(args.account_id), queued: true });
  },
};

export const paidConversionTools: readonly Tool[] = [
  listAdConversionTargets,
  makeLinkedInConversionRule,
  listAdConversions,
  getAdConversion,
  createAdConversion,
  updateAdConversion,
  startAdConversion,
  pauseAdConversion,
  resumeAdConversion,
  sendPastAdConversions,
  listAdConversionEvents,
  sendAdConversionAgain,
];
