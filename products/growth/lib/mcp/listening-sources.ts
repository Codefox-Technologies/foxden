import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { sourceOf } from "@/lib/listening/sources";
import { AGENT_SOURCE, sourceCredit } from "@/lib/listening/source-policy";
import { filedCandidate } from "@/lib/listening/file-mention";
import { storeHeard } from "@/lib/listening/intake";
import { headlineStays } from "@/lib/listening/keeping";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import type { Mood } from "@/lib/db/schema/listening";
import { feedAddress, FEED_FORMATS } from "@/lib/listening/sources/feed-address";
import { followThread, listThreads, stopThread } from "@/lib/listening/follows";
import { ownChannels } from "@/lib/listening/own";
import { listProviders, redditAppView, removeProvider } from "@/lib/listening/sources/bought";
import { followersOf, listMentions, MENTION_MOODS, MENTIONS_MAX, type MentionRow } from "@/lib/listening/mentions";
import { getListeningSettings } from "@/lib/listening/settings";
import { addListeningFeed, listFeeds, listSources, readSourceNow, removeListeningFeed, updateListeningSource, type SourceView } from "@/lib/listening/sources/state";
import { CANNOT_HEAR, SOURCES_COPY } from "@/lib/listening/sources/words";
import { tryWatchTerms } from "@/lib/listening/try";
import { answer, CHANGE, confirmProp, DESTROY, managersOnly, OUTWARD, READ, refuse, type Tool } from "./kit";

/**
 * Changing a source or the feeds is a manager's; reading a source now and trying words are anyone's, within their
 * pace. Never a secret.
 */

function toolCredit(credit: ReturnType<typeof sourceCredit>) {
  return credit && { words: credit.words, url: credit.url };
}

const SOURCE_ID = { type: "string", description: "The source's id, from list_listening_sources" } as const;

const STATE_SAID: Readonly<Record<SourceView["state"], string>> = {
  on: "On",
  off: "Off",
  needs_setup: "Needs setting up",
  waiting: "Waiting: the source asked for a pause",
  stopped_today: SOURCES_COPY.stoppedToday,
  failing: "Not answering",
};

/** Never a secret. */
export function sourceOut(s: SourceView) {
  return {
    source: s.id,
    label: s.label,
    on: s.on,
    state: s.state,
    state_words: STATE_SAID[s.state],
    ...(s.waitingUntil ? { waiting_until: iso(s.waitingUntil) } : {}),
    ...(s.detail ? { said: s.detail } : {}),
    covers: s.covers,
    cannot: s.cannot,
    terms_url: s.terms.url,
    terms_read: s.terms.read,
    read_every_minutes: s.everyMinutes,
    last_read_at: iso(s.lastReadAt),
    last_found: s.lastFound,
    needs: s.needs,
    ...(s.watchProblem ? { watch_required: s.watchProblem, watch_page: "/listening" } : {}),
    ...(s.setupProblem ? { setup_required: s.setupProblem, setup_page: "/listening" } : {}),
    ...(s.note ? { note: s.note } : {}),
    ...(sourceOf(s.id)?.editor === "mastodon" ? { servers: s.servers } : {}),
    credit: toolCredit(sourceCredit(s.id)),
  };
}

export function mentionOut(m: MentionRow, items: ReadonlyMap<string, string>, now: Date = new Date(), nameOnly = false) {
  const followers = followersOf(m, nameOnly, now);
  const { followers: _kept, ...reach } = m.reach ?? {};
  // Past their keeping the words, a person's title, the name and the handle are not answered, whatever the daily sweep
  // has done yet.
  const gone = m.wordsUntil <= now;
  const nameGone = gone || (!!m.nameUntil && m.nameUntil <= now);
  return {
    item_id: m.id,
    source: m.source,
    ...(m.alsoOn.length ? { also_on: m.alsoOn } : {}),
    network: m.network,
    kind: m.kind,
    url: m.url,
    title: gone && !headlineStays(m.source) ? null : m.title,
    words: gone ? null : m.words,
    author: !nameGone && (m.authorName || m.authorHandle) ? { name: m.authorName, handle: m.authorHandle, url: m.authorUrl, ...(followers !== null ? { followers } : {}) } : null,
    outlet: m.outlet,
    credit: toolCredit(sourceCredit(m.source, m.alsoOn)),
    watch_items: m.watchItemIds.map((id) => ({ watch_item_id: id, name: items.get(id) ?? null })),
    matched: m.matched.map((x) => ({ watch_item_id: x.item, term: x.term })),
    intent: m.intent,
    mood: m.mood,
    mood_by: m.moodBy,
    in_inbox: m.inInbox,
    status: m.status,
    // The author's follower count is the author's, answered above (or not at all).
    reach: m.reach ? reach : null,
    published_at: iso(m.publishedAt),
    heard_at: iso(m.heardAt),
  };
}

const listSourcesTool: Tool = {
  def: {
    name: "list_listening_sources",
    title: "List where listening reads, and what it cannot hear",
    description:
      `Every open source ${HEAD.name} reads for the watch list (Bluesky, Mastodon, Hacker News, the news through the GDELT Project, feeds): whether it is on, its state ` +
      "(on, off, needs setting up, waiting until a time a source asked for, not answering), what it covers and cannot see, the address of its terms, " +
      "how often it is read, when it was last read and what it found, and a note where it reads less than it could (Bluesky without the company's account, Mastodon's search); " +
      "Mastodon's servers; the feeds with their state; Reddit's app as set up (its client id, username, subreddits and approval, never its secret); the company's own channels " +
      "and the state of reading each; the data providers plugged in (bought data: each door's address, its keeping and whether its data may go to the AI, never its secret); " +
      "and what cannot be heard, with why. Reddit's app and a provider are set up by a person on Sources. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const db = getDb();
    const [sources, feeds, own, reddit, providers, threads] = await Promise.all([listSources(db), listFeeds(db), ownChannels(db), redditAppView(db), listProviders(db), listThreads(db)]);
    return answer({
      sources: sources.map(sourceOut),
      followed_links: threads.map(t => ({ id: t.id, url: t.url, until: iso(t.untilAt), last_read_at: iso(t.lastReadAt), detail: t.detail })),
      feeds: feeds.map((f) => ({ feed_id: f.id, url: f.url, title: f.title, state: f.state, ...(f.detail ? { said: f.detail } : {}), last_read_at: iso(f.lastReadAt) })),
      own_channels: own.map((c) => ({ account_id: c.accountId, network: c.network, handle: c.handle, on: c.on, state: c.state, says: c.words, reads: c.capabilities, every_minutes: c.everyMinutes, last_read_at: iso(c.lastReadAt) })),
      reddit_app: { client_id: reddit.clientId || null, username: reddit.username || null, subreddits: reddit.subreddits, approved: reddit.approved, secret_kept: reddit.secretKept },
      providers: providers.map((p) => ({ source: p.id, name: p.label, terms_url: p.termsUrl, door: p.address, keep_hours: p.keepHours, sends_to_ai: p.sendsToAi, watch_item_ids: p.watchItemIds, last_received_at: iso(p.lastReadAt), last_received: p.lastFound })),
      cannot_hear: CANNOT_HEAR.map((c) => ({ what: c.what, why: c.why })),
    });
  },
};

const updateSourceTool: Tool = {
  def: {
    name: "update_listening_source",
    title: "Turn a listening source on or off, or set Mastodon's servers or Reddit's subreddits",
    description:
      "Turn an open source on or off (list_listening_sources gives its id), and for Mastodon set the servers whose hashtag timelines are read (the whole list; " +
      "each new server is checked once as Mastodon and its rules are answered, to read before relying on it), and for Reddit the subreddits read (the whole list; empty reads all of Reddit). " +
      "For a public conversation use source thread with on=true, url and days, or on=false and thread_id from followed_links to stop. " +
      "Reddit turns on only once its own approved app is set up on Sources. A manager's: a member or an agent is refused. Answers the source as it stands.",
    inputSchema: {
      type: "object",
      properties: {
        source: SOURCE_ID,
        url: { type: "string", description: "For thread only, a public HTTPS post, GitHub issue or replies feed" },
        days: { type: "integer", minimum: 1, maximum: 365, description: "For thread only, how many days to follow" },
        thread_id: { type: "string", description: "A followed link to stop" },
        on: { type: "boolean", description: "true to read it, false to stop" },
        mastodon_servers: { type: "array", items: { type: "string" }, description: "Mastodon only: every server to read, by address (mastodon.social), at most 10" },
        subreddits: { type: "array", items: { type: "string" }, description: "Reddit only: every subreddit to read, by name without r/, at most 20; empty for all of Reddit" },
      },
      required: ["source"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const refused = managersOnly(ctx, "change");
    if (refused) return refused;
    if (args.source === "thread") {
      if (args.on === false && typeof args.thread_id === "string") {
        const result = await stopThread(getDb(), ctx.user, args.thread_id);
        return isRefused(result) ? refuse(result.error) : answer(result);
      }
      if (args.on !== true) return refuse("Choose whether to follow a link or stop an existing one.");
      const result = await followThread(getDb(), ctx.user, args.url, args.days);
      return isRefused(result) ? refuse(result.error) : answer({ id: result.id, until: iso(result.until) });
    }
    const done = await updateListeningSource(getDb(), ctx.user, { source: args.source, on: args.on, ...(args.mastodon_servers !== undefined ? { mastodonServers: args.mastodon_servers } : {}), ...(args.subreddits !== undefined ? { subreddits: args.subreddits } : {}) });
    if (isRefused(done)) return refuse(done.error);
    return answer({ source: sourceOut(done.source), changed: done.changed, ...(done.checked.length ? { checked: done.checked } : {}) });
  },
};

const readNowTool: Tool = {
  def: {
    name: "read_listening_source_now",
    title: "Read a listening source once now",
    description: "Ask for one read of an open source now instead of at its time, at most once every 10 minutes a source, never while the source asked for a pause. What it finds lands as mentions within a minute (list_mentions).",
    inputSchema: { type: "object", properties: { source: SOURCE_ID }, required: ["source"] },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await readSourceNow(getDb(), ctx.user, args.source);
    if (isRefused(done)) return refuse(done.error);
    return answer({ asked: true, said: SOURCES_COPY.readNowAsked });
  },
};

const addFeedTool: Tool = {
  def: {
    name: "add_listening_feed",
    title: "Add an RSS or Atom feed to read",
    description:
      "Add an RSS or Atom feed (its https address) to the feeds listening reads. It is fetched once to check it is a feed and to read its title and whether its publisher allows reuse; " +
      "the first feed turns the feeds on. A manager's. Answers { feed_id, title, turned_on }.",
    inputSchema: { type: "object", properties: { url: { type: "string", description: "The HTTPS feed or Discourse base address. Pass an empty string to use a preset." }, format: { type: "string", enum: Object.keys(FEED_FORMATS), description: "Defaults to feed. For discourse use the forum address. Presets cover DEV, Lobsters and Show HN. Only add feeds you may use." } }, required: ["url"] },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const refused = managersOnly(ctx, "change");
    if (refused) return refused;
    const done = await addListeningFeed(getDb(), ctx.user, feedAddress(args.url, args.format));
    if (isRefused(done)) return refuse(done.error);
    return answer({ feed_id: done.feed.id, title: done.feed.title, url: done.feed.url, turned_on: done.turnedOn });
  },
};

const removeFeedTool: Tool = {
  def: {
    name: "remove_listening_feed",
    title: "Stop reading a feed",
    description: "Take a feed off the feeds listening reads (list_listening_sources gives feed_id). What it brought stays. A manager's.",
    inputSchema: { type: "object", properties: { feed_id: { type: "string", description: "The feed's id (lfd_...)" } }, required: ["feed_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const refused = managersOnly(ctx, "change");
    if (refused) return refused;
    const done = await removeListeningFeed(getDb(), ctx.user, strArg(args.feed_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ removed: true });
  },
};

const fileMentionTool: Tool = {
  def: {
    name: "file_mention",
    title: "File one public mention for listening",
    description:
      "Only an agent identity can file a public mention. Give its link, publication time and title or text. Respect author privacy and discovery choices. " +
      "Active watch items that include the agent source decide which mentions match and reach the inbox. Only the link, time and match details are kept. " +
      "Filing never opens the link, asks AI, sends a reply or changes a hold.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        url: { type: "string", maxLength: 2000, description: "Public HTTPS permalink with a domain name and no credentials. Repeat links count once." },
        published_at: { type: "string", format: "date-time", description: "When the mention was published, in ISO 8601 with a time zone." },
        title: { type: "string", maxLength: 1000, description: "Title for local matching. Required if text is absent." },
        text: { type: "string", maxLength: 5000, description: "Public text for local matching. Required if title is absent." },
        author_key: { type: "string", maxLength: 300, description: "Give the author's network:id when known, such as bluesky:did:plc:abc or mastodon:sam@social.example. Used only to exclude forgotten and connected authors." },
      },
      required: ["url", "published_at"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    if (ctx.user.kind !== "agent") return refuse("Only an agent identity can file a mention.");
    const candidate = filedCandidate(args);
    if (isRefused(candidate)) return refuse(candidate.error);
    const result = await storeHeard(getDb(), AGENT_SOURCE.id, [candidate]);
    if (result.skipped.failed) return refuse("Could not save this mention.");
    if (result.stopped) return refuse("Agents reached today's limit. Try again after midnight UTC.");
    const item = result.stored[0] ?? result.merged[0];
    // Keep exclusions private. Only managers may read the forgotten list.
    if (!item) return answer({ status: result.skipped.duplicate ? "duplicate" : "skipped" });
    return answer({ status: result.stored.length ? "stored" : "merged", item_id: item.id, in_inbox: item.inInbox, watch_item_ids: item.watchItemIds });
  },
};

const listMentionsTool: Tool = {
  def: {
    name: "list_mentions",
    title: "List what people are saying about the company: every mention heard, in the inbox or not",
    description:
      "Every mention listening heard on Bluesky, Mastodon, Hacker News, the news and feeds, happy or unhappy, newest heard first, 50 a page (pass after with the last answer's next). Each has its source, address, title and words while they are kept, " +
      "its author, the watch items and words it matched, its mood and who set it, and whether it is in the inbox. Narrow by a heard period, a watch item, sources, moods " +
      "(unread for none yet) and in_inbox. A news mention is a headline and a link, found through the GDELT Project. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Only mentions heard from this instant (ISO 8601)" },
        to: { type: "string", description: "Only mentions heard before this instant (ISO 8601)" },
        watch_item_id: { type: "string", description: "Only mentions of this watch item (list_watch_items)" },
        sources: { type: "array", items: { type: "string" }, description: "Only these sources (list_listening_sources), own for the company's channels or agent for links filed with file_mention" },
        moods: { type: "array", items: { type: "string", enum: [...MENTION_MOODS, "unread"] }, description: "Only these moods; unread for none yet" },
        in_inbox: { type: "boolean", description: "true for only those in the inbox, false for only those outside it" },
        after: { type: "string", description: "The next page's cursor, from the last answer" },
        limit: { type: "integer", description: `At most this many, up to ${MENTIONS_MAX}` },
        order: { type: "string", enum: ["newest", "followers"], description: "newest heard first (the default), or followers: the authors with most followers first, where Bluesky or Mastodon gave a count" },
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const when = (v: unknown) => {
      if (typeof v !== "string" || !v.trim()) return null;
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? "bad" : d;
    };
    const from = when(args.from);
    const to = when(args.to);
    if (from === "bad" || to === "bad") return refuse("Give from and to as ISO 8601 instants, such as 2026-12-01T00:00:00Z.");
    const { authorsNameOnly: nameOnly } = await getListeningSettings(getDb());
    const moods = Array.isArray(args.moods) ? args.moods.filter((m): m is Mood | "unread" => typeof m === "string" && ([...MENTION_MOODS, "unread"] as string[]).includes(m)) : undefined;
    const got = await listMentions(getDb(), {
      from,
      to,
      watchItemId: typeof args.watch_item_id === "string" ? args.watch_item_id : null,
      sources: Array.isArray(args.sources) ? args.sources.filter((s): s is string => typeof s === "string") : undefined,
      moods,
      inInbox: typeof args.in_inbox === "boolean" ? args.in_inbox : null,
      after: typeof args.after === "string" ? args.after : null,
      limit: typeof args.limit === "number" ? args.limit : undefined,
      // With authors by name and handle only, no order by followers either.
      order: args.order === "followers" && !nameOnly ? "followers" : "newest",
    });
    if (got === "bad_cursor") return refuse("That cursor is not one this list gave. Start again without after.");
    return answer({ mentions: got.rows.map((m) => mentionOut(m, got.items, new Date(), nameOnly)), next: got.next });
  },
};

const tryTermsTool: Tool = {
  def: {
    name: "test_watch_terms",
    title: "Try watch words before saving them",
    description:
      "What these watch words would have found in mentions over the past seven days, read once from the sources that can look back (Bluesky, Hacker News and the news while on), " +
      "through the same matcher a stored mention passes: up to 20 matches with the words that matched, about how many in all, and how many each rule-out phrase took away. " +
      "Stores nothing. At most 6 a minute a person and 60 an hour here. Words are tokens as a person types them (a word, a \"quoted phrase\", a #hashtag, a web address, an @handle).",
    inputSchema: {
      type: "object",
      properties: {
        terms: { type: "array", items: { type: "string" }, description: "The words that count, one token each" },
        rule_out: { type: "array", items: { type: "string" }, description: "Optional: phrases that rule a mention out, such as Larkmoor Hotel" },
        languages: { type: "array", items: { type: "string" }, description: "Optional: ISO 639-1 codes; empty for any language" },
      },
      required: ["terms"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await tryWatchTerms(getDb(), ctx.user, { terms: args.terms, rule_out: args.rule_out, languages: args.languages });
    if (isRefused(done)) return refuse(done.error);
    return answer({
      sentence: done.sentence,
      found: done.found,
      sources: done.sources.map((s) => ({ source: s.id, label: s.label, answered: s.answered })),
      ruled_out: done.ruledOut,
      ...(done.waited.length ? { not_asked_now: done.waited } : {}),
      matches: done.matches.map((m) => ({ source: m.source, url: m.url, title: m.title, words: m.words, author: m.author, outlet: m.outlet, published_at: iso(m.publishedAt), matched: m.matched, ...(m.credit ? { credit: toolCredit(m.credit) } : {}) })),
    });
  },
};

const removeProviderTool: Tool = {
  def: {
    name: "remove_listening_provider",
    title: "Remove a data provider from listening",
    description:
      "Remove a data provider plugged in on Sources (list_listening_sources gives its source, provider:<name>): its secret is deleted and its door refuses every batch from then; " +
      "the mentions it sent stay. A manager's: a member or an agent is refused. A provider is added on Sources only, where its secret is shown once.",
    inputSchema: { type: "object", properties: { source: { type: "string", description: "The provider's source id, provider:<name>" }, ...confirmProp("source") }, required: ["source", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "source" },
  },
  handler: async (ctx, args) => {
    const refused = managersOnly(ctx, "change");
    if (refused) return refused;
    const done = await removeProvider(getDb(), ctx.user, args.source);
    return isRefused(done) ? refuse(done.error) : answer({ removed: true });
  },
};

export const sourceTools: readonly Tool[] = [listSourcesTool, updateSourceTool, readNowTool, addFeedTool, removeFeedTool, fileMentionTool, listMentionsTool, tryTermsTool, removeProviderTool];
