import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { aiMonth } from "@/lib/listening/ai-runs";
import type { WatchState } from "@/lib/db/schema/listening";
import { listForgottenAuthors, removeForgottenAuthor } from "@/lib/listening/forget";
import { termText } from "@/lib/listening/match";
import { getListeningSettings, updateListeningSettings, usdOf, type ListeningSettings } from "@/lib/listening/settings";
import { TERM_KIND_WORDS, WATCH_LIMITS } from "@/lib/listening/terms";
import { createWatchItem, getWatchItem, listWatchItems, updateWatchItem, wordsUsed, type WatchItemView } from "@/lib/listening/watch";
import { TO_INBOX_WORDS, WATCH_REFUSE } from "@/lib/listening/words";
import { ADD, answer, CHANGE, managersOnly, READ, refuse, type Tool } from "./kit";

/** Writes are a manager's. */

const WATCH_ID = { type: "string", description: "The watch item's id (wch_...), from list_watch_items or create_watch_item" } as const;

const FIELDS = {
  name: { type: "string", description: "Its name, such as Larkmoor Supply Co. or Northbay Storage" },
  terms: {
    type: "array",
    items: { type: "string" },
    description: `The words that count, one token each, as a person types them: a word, a "quoted phrase", a #hashtag, a web address such as larkmoor-supply.example (it and its subdomains), or an @handle. At most ${WATCH_LIMITS.wordsPerItem} an item and the workspace word limit from list_watch_items across all active items`,
  },
  rule_out: { type: "array", items: { type: "string" }, description: "Optional: phrases that rule a mention out for this item, such as Larkmoor Hotel" },
  account_ids: { type: "array", items: { type: "string" }, description: "Optional, company kind only: the company's connected social accounts (list_social_accounts) whose mentions count" },
  languages: { type: "array", items: { type: "string" }, description: "Optional: ISO 639-1 codes (en, de); empty for any language" },
  sources: { type: "array", items: { type: "string" }, description: "Choose source ids from list_listening_sources or agent for links filed with file_mention. Leave empty for all active sources, including agent." },
  inbox_intents: { type: "array", items: { type: "string" }, description: "For to_inbox=intents, choose one or more names from get_listening_settings. Only AI readings that match enter by this rule." },
  to_inbox: { type: "string", enum: ["all", "unhappy", "none", "intents"], description: "Optional: where its mentions go: all (every mention to the inbox), unhappy (only unhappy ones), intents (selected intents), none (counted only). Defaults: all for the company and products, none for rivals and topics" },
} as const;

function itemOut(i: WatchItemView) {
  return {
    watch_item_id: i.id,
    kind: i.kind,
    name: i.name,
    terms: i.terms.map((t) => ({ kind: t.t, value: t.v, as_typed: termText(t), ...(t.network ? { network: t.network } : {}), said_as: TERM_KIND_WORDS[t.t] })),
    rule_out: i.ruleOut,
    account_ids: i.accountIds,
    languages: i.languages,
    sources: i.sources,
    inbox_intents: i.inboxIntents,
    to_inbox: i.toInbox,
    goes: TO_INBOX_WORDS[i.toInbox].line,
    state: i.state,
    mentions_7_days: i.sevenDays,
    updated_at: iso(i.updatedAt),
  };
}

export function settingsOut(s: ListeningSettings) {
  return {
    ai_on: s.aiOn,
    ai_month_limit_usd: usdOf(s.aiMonthLimitMicro),
    intents: s.intents,
    watch_items_limit: s.watchItemsLimit,
    watch_words_limit: s.watchWordsLimit,
    ai_daily_per_item: s.aiDailyPerItem,
    keep_days: s.keepDays,
    answer_by: s.answerBy,
    reply_line_minutes: s.replyLineMinutes,
    breach_minutes: s.breachMinutes,
    fennec_lead_source: s.fennecLeadSource,
    export_leave_out_who: s.exportLeaveOutWho,
    authors_name_only: s.authorsNameOnly,
    updated_at: iso(s.updatedAt),
  };
}

const inputOf = (args: Record<string, unknown>) => {
  const keys = ["kind", "name", "terms", "rule_out", "account_ids", "languages", "sources", "to_inbox", "inbox_intents", "state"] as const;
  return Object.fromEntries(keys.filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));
};

const listWatchItemsTool: Tool = {
  def: {
    name: "list_watch_items",
    title: "List what listening watches for",
    description:
      `List the watch list: what ${HEAD.name} listens for across Bluesky, Mastodon, Hacker News, the news, feeds and the company's own social accounts, as four kinds (company, product, rival, topic). ` +
      "Each item with its words, rule-outs, where its mentions go, its state and its mentions in the last 7 days, and the words used and limits for active items and words. Archived items only with state archived or all. Changes nothing.",
    inputSchema: { type: "object", properties: { state: { type: "string", enum: ["on", "paused", "archived", "all"], description: "Optional: only items in this state; all for every item. Default: on and paused" } } },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const state = args.state === undefined ? undefined : (strArg(args.state) as WatchState | "all");
    if (state !== undefined && !["on", "paused", "archived", "all"].includes(state)) return refuse(WATCH_REFUSE.state);
    const db = getDb();
    const [items, used, settings] = await Promise.all([listWatchItems(db, state ? { state } : {}), wordsUsed(db), getListeningSettings(db)]);
    return answer({ items: items.map(itemOut), words_used: used, words_limit: settings.watchWordsLimit, items_on_limit: settings.watchItemsLimit });
  },
};

const getWatchItemTool: Tool = {
  def: {
    name: "get_watch_item",
    title: "Get one watch item",
    description: "Get one watch item: its kind, name, words with their kinds, rule-outs, accounts, languages, sources, where its mentions go, its state and its mentions in the last 7 days. Changes nothing.",
    inputSchema: { type: "object", properties: { watch_item_id: WATCH_ID }, required: ["watch_item_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const item = await getWatchItem(getDb(), strArg(args.watch_item_id));
    return item ? answer({ item: itemOut(item) }) : refuse(WATCH_REFUSE.notFound);
  },
};

const createWatchItemTool: Tool = {
  def: {
    name: "create_watch_item",
    title: "Add to the watch list",
    description:
      "Add something for listening to watch for: the company, a product, a rival or a topic, with the words that count. From then on each source that is on reads it, about every 15 minutes, and only a mention matching its words (and none of its rule-outs) is kept. " +
      `Only a person who can manage ${HEAD.name}. Returns the item.`,
    inputSchema: { type: "object", properties: { kind: { type: "string", enum: ["company", "product", "rival", "topic"], description: "What it is: company, product, rival or topic" }, ...FIELDS }, required: ["kind", "name", "terms"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const no = managersOnly(ctx, "change");
    if (no) return no;
    const done = await createWatchItem(getDb(), ctx.user, inputOf(args));
    if (isRefused(done)) return refuse(done.error);
    return answer({ item: itemOut(done) });
  },
};

const updateWatchItemTool: Tool = {
  def: {
    name: "update_watch_item",
    title: "Change, pause or archive a watch item",
    description:
      "Change a watch item: only what is given. state paused stops hearing it, on resumes it, archived puts it away with its counts kept. Changes must stay within the workspace limits in list_watch_items. " +
      `Only a person who can manage ${HEAD.name}. Returns the item and the fields that changed.`,
    inputSchema: {
      type: "object",
      properties: {
        watch_item_id: WATCH_ID,
        kind: { type: "string", enum: ["company", "product", "rival", "topic"], description: "Optional: what it is" },
        ...FIELDS,
        state: { type: "string", enum: ["on", "paused", "archived"], description: "Optional: on, paused or archived" },
      },
      required: ["watch_item_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const no = managersOnly(ctx, "change");
    if (no) return no;
    const done = await updateWatchItem(getDb(), ctx.user, strArg(args.watch_item_id), inputOf(args));
    if (isRefused(done)) return refuse(done.error);
    return answer({ item: itemOut(done.item), changed: done.changed });
  },
};

const getListeningSettingsTool: Tool = {
  def: {
    name: "get_listening_settings",
    title: "Get listening's settings",
    description:
      "Get the limits for active watch items and words, whether the AI reads the mood of mentions, its monthly limit in USD and how many mentions a watch item a day it reads before sampling, how many days what people wrote is kept, who may answer as the company (anyone or managers), the answer times (reply line and breach, in minutes), the Fennec lead source, whether the Mentions export leaves out words and authors, and whether nothing about an author but name and handle is shown (no follower counts); and this month's AI: how many mentions it read, what it spent in USD (Foxden Admin's own figure where it gave one, else the estimate) and whether it has stopped (off, or at the limit until the next month). Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const db = getDb();
    const [settings, month] = await Promise.all([getListeningSettings(db), aiMonth(db)]);
    return answer({ settings: settingsOut(settings), ai_this_month: { mentions_read: month.read, spent_usd: usdOf(month.micro), limit_usd: usdOf(month.limitMicro), stopped: month.stop } });
  },
};

const updateListeningSettingsTool: Tool = {
  def: {
    name: "update_listening_settings",
    title: "Change listening's settings",
    description:
      `Change listening's settings: only what is given. keep_days is 30, 90, 180 or 365 (the default), or 0 to keep them until deleted; the breach comes after the reply line. Only a person who can manage ${HEAD.name}. Returns the settings and the fields that changed.`,
    inputSchema: {
      type: "object",
      properties: {
        watch_items_limit: { type: "integer", minimum: 1, maximum: 2147483647, description: "Maximum active watch items. Pause items first to lower it below current use." },
        watch_words_limit: { type: "integer", minimum: 1, maximum: 2147483647, description: "Maximum words across active watch items. More searches can cost more. Provider quotas still apply." },
        ai_on: { type: "boolean", description: "Optional: whether the AI reads the mood of mentions" },
        ai_month_limit_usd: { type: "number", description: "Optional: the AI's monthly limit for listening, in USD (0 to 1,000)" },
        intents: { type: "array", items: { type: "string" }, description: "Replace the company list of intents with up to 20 short descriptions. The AI reads one intent alongside mood when enabled. Clear unused definitions with an empty list." },
        ai_daily_per_item: { type: "integer", description: "Optional: mentions a watch item a UTC day the AI reads before it samples (1 to 10,000)" },
        keep_days: { type: "integer", enum: [30, 90, 180, 365, 0], description: "Optional: days what people wrote is kept; 0 keeps it until deleted" },
        answer_by: { type: "string", enum: ["anyone", "managers"], description: "Optional: who may answer as the company from an inbox item" },
        reply_line_minutes: { type: "integer", description: "Optional: minutes before an item's wait shows in amber (15 to 10,080)" },
        breach_minutes: { type: "integer", description: "Optional: minutes before an item's wait shows in red (30 to 43,200), after the reply line" },
        fennec_lead_source: { type: "string", description: "Optional: the lead source Fennec gets with a lead made from a mention; empty sends none" },
        export_leave_out_who: { type: "boolean", description: "Optional: true makes the Mentions export leave out what people wrote and who wrote it" },
        authors_name_only: { type: "boolean", description: "Optional: true shows nothing about an author but name and handle (no follower counts, no order by them)" },
      },
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const no = managersOnly(ctx, "change");
    if (no) return no;
    const done = await updateListeningSettings(getDb(), ctx.user, args);
    if (isRefused(done)) return refuse(done.error);
    return answer({ settings: settingsOut(done.settings), changed: done.changed });
  },
};

const listForgottenTool: Tool = {
  def: {
    name: "list_forgotten_authors",
    title: "List the forgotten authors",
    description: `List the people listening never collects again (each forgotten from an inbox item), by source and handle, with when and by whom. Only a person who can manage ${HEAD.name}. Changes nothing.`,
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async (ctx) => {
    const no = managersOnly(ctx, "see");
    if (no) return no;
    const rows = await listForgottenAuthors(getDb(), ctx.user);
    if (isRefused(rows)) return refuse(rows.error);
    return answer({ authors: rows.map((r) => ({ author_key: r.authorKey, shown_as: r.shownAs, forgotten_by: r.forgottenBy, forgotten_at: iso(r.forgottenAt) })) });
  },
};

const removeForgottenTool: Tool = {
  def: {
    name: "remove_forgotten_author",
    title: "Collect a forgotten author's posts again",
    description: `Take an author off the forgotten list, so their later posts are collected again; what was deleted stays deleted. Only a person who can manage ${HEAD.name}.`,
    inputSchema: { type: "object", properties: { author_key: { type: "string", description: "The author's key, from list_forgotten_authors" } }, required: ["author_key"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const no = managersOnly(ctx, "change");
    if (no) return no;
    const done = await removeForgottenAuthor(getDb(), ctx.user, strArg(args.author_key));
    if (isRefused(done)) return refuse(done.error);
    return answer({ removed: true });
  },
};

export const watchTools: readonly Tool[] = [
  listWatchItemsTool,
  getWatchItemTool,
  createWatchItemTool,
  updateWatchItemTool,
  getListeningSettingsTool,
  updateListeningSettingsTool,
  listForgottenTool,
  removeForgottenTool,
];
