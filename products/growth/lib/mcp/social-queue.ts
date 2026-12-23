import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { getAccount } from "@/lib/social/accounts";
import { bestHour } from "@/lib/social/best-hours";
import { bestHourSamples } from "@/lib/social/best-hours.server";
import { nextFreeTimes } from "@/lib/social/free-times";
import { DAY_IDS, postingTimesOf, setPostingTimes, timesOut, type Stranded } from "@/lib/social/posting-times";
import { queuePost, takenTimes } from "@/lib/social/queue";
import { isZone } from "@/lib/time/zones";
import { FEED_REFUSE, listPostFeeds, setPostFeed, type PostFeedView } from "@/lib/social/feed-drafts";
import { QUEUE_LIMITS, SOCIAL_REFUSE } from "@/lib/social/words";
import { answer, CHANGE, confirmProp, OUTWARD, READ, refuse, SEND, type Tool } from "./kit";

/**
 * Setting posting times is a manager's (a company account) or its owner's (a person's own), through their own
 * assistant too; an agent never sets them.
 */

const ACCOUNT_ID = { type: "string", description: "The account's id (sac_...), from list_social_accounts" } as const;
const DAY_MS = 86_400_000;

const strandedOut = (s: Stranded[]) => s.map((p) => ({ post_id: p.id, name: p.name, state: p.state, at: iso(p.at) }));

const getPostingTimes: Tool = {
  def: {
    name: "get_posting_times",
    title: "Get an account's posting times",
    description:
      "An account's posting times on its own clock, its next five free ones (add_post_to_queue takes the first free on " +
      "all a post's accounts), and the hour of day its posts have drawn most from its own figures, or why that is not " +
      "known yet. Changes nothing.",
    inputSchema: { type: "object", properties: { account_id: ACCOUNT_ID, zone: { type: "string", description: 'Optional: the clock to read that hour on (the posting clock if not given), such as "Europe/London"' } }, required: ["account_id"] },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const account = await getAccount(db, ctx.user, strArg(args.account_id));
    if (!account) return refuse(SOCIAL_REFUSE.notFound);
    if (args.zone !== undefined && !isZone(args.zone)) return refuse('Give zone as a time zone, such as "Europe/London".');
    const schedule = (await postingTimesOf(db, [account.id])).get(account.id) ?? null;
    const now = new Date();
    const taken = await takenTimes(db, [account.id], now, new Date(now.getTime() + QUEUE_LIMITS.horizonDays * DAY_MS));
    const free = schedule ? nextFreeTimes({ schedules: [{ accountId: account.id, label: account.networkLabel, zone: schedule.zone, times: schedule.times }], taken, from: now, count: 5 }) : null;
    const zone = (args.zone as string | undefined) ?? schedule?.zone ?? "UTC";
    const best = bestHour((await bestHourSamples(db, [account.id]))[account.id] ?? [], zone, account);
    return answer({
      account_id: account.id,
      network: account.network,
      zone: schedule?.zone ?? null,
      times: schedule ? timesOut(schedule.times) : [],
      next_free: free && "times" in free ? free.times.map((t) => t.toISOString()) : [],
      ...(free && "error" in free ? { no_free: free.error } : !schedule ? { no_free: "No posting times: add_post_to_queue is off for this account; schedule_post still works." } : {}),
      best_hour:
        "hour" in best
          ? { zone, hour: best.hour, figure: best.unit, median: best.median, posts: best.count, median_other_hours: best.others, posts_read: best.total, said: best.sentence }
          : { zone, none: best.none, said: best.words, posts_read: best.total },
    });
  },
};

const setPostingTimesTool: Tool = {
  def: {
    name: "set_posting_times",
    title: "Set an account's posting times",
    description:
      "Set the days and times an account normally posts at, on a clock (an IANA zone): add_post_to_queue puts a post at " +
      "the next of these free on all its accounts. copy_to gives other accounts of the same voice the same times and clock. " +
      "A person's who can manage the app (a company account) or its owner's (a person's own), through their own assistant " +
      "too; an agent is refused. Moves nothing: answers the posts in the queue that no longer sit on a posting time " +
      "(move_calendar_item moves one). Returns { account_id, zone, times, copied_to, stranded }.",
    inputSchema: {
      type: "object",
      properties: {
        account_id: ACCOUNT_ID,
        zone: { type: "string", description: 'The clock the times are on, such as "Europe/London"' },
        times: {
          type: "array",
          description: `Every posting time, replacing the account's (an empty list removes them): at most ${QUEUE_LIMITS.perDay} a day, ${QUEUE_LIMITS.total} in all, on five-minute steps`,
          items: { type: "object", properties: { day: { type: "string", enum: [...DAY_IDS] }, time: { type: "string", description: '"HH:MM", such as "09:00"' } }, required: ["day", "time"] },
        },
        copy_to: { type: "array", items: { type: "string" }, description: "Optional: other account ids of the same voice to give the same times and clock" },
      },
      required: ["account_id", "zone", "times"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setPostingTimes(getDb(), ctx.user, strArg(args.account_id), { zone: args.zone, times: args.times, copyTo: args.copy_to });
    if (isRefused(done)) return refuse(done.error);
    return answer({ account_id: done.schedule.accountId, zone: done.schedule.zone, times: timesOut(done.schedule.times), copied_to: done.copiedTo, stranded: strandedOut(done.stranded) });
  },
};

const addPostToQueue: Tool = {
  def: {
    name: "add_post_to_queue",
    title: "Add a social post to the queue",
    description:
      "Put a post at the next posting time free on every account it goes to (get_posting_times says them; check_post " +
      "first). Released as schedule_post is: while the hold is on, or when it goes to LinkedIn, it asks instead, and the " +
      "post waits for a person with that time. Refused when an account has no posting times or none is free in 60 days. " +
      "Once people have seen a post it cannot be called back. Pass confirm equal to post_id. Returns { post_id, state, " +
      "waits, goes_at or asked_for, in_queue }.",
    inputSchema: {
      type: "object",
      properties: {
        post_id: { type: "string", description: "The post's id (pst_...), from list_posts or create_post" },
        note: { type: "string", description: "Optional: why it should go, for the person who decides (when it asks)" },
        version: { type: "integer", description: "Optional: the version get_post answered; refused, with nothing sent, if the post changed since" },
        ...confirmProp("post_id"),
      },
      required: ["post_id", "confirm"],
    },
    annotations: SEND,
    confirm: { arg: "post_id" },
  },
  handler: async (ctx, args) => {
    const done = await queuePost(getDb(), ctx.user, strArg(args.post_id), { via: "tool", note: args.note, version: typeof args.version === "number" ? args.version : undefined });
    if (isRefused(done)) return refuse(done.error);
    return answer({
      post_id: done.post.id,
      state: done.post.state,
      waits: done.waits,
      ...(done.waits ? { asked_for: iso(done.at), said: "It waits for a person, who releases it or sends it back on its page." } : { goes_at: iso(done.at) }),
      in_queue: true,
    });
  },
};

const shortenPostLinkTool: Tool = {
  def: {
    name: "shorten_post_link",
    title: "Shorten a social post's link",
    description:
      "Give a draft post's link (or url, one https address in its words or first comment) one of the app's own short " +
      "links, put in every place the address appears. While the hold is on the short link waits for a person to turn it " +
      "on, and a post whose short link is not live does not go. Returns { post_id, version, short_link_id, short_address, live }.",
    inputSchema: {
      type: "object",
      properties: {
        post_id: { type: "string", description: "The post's id (pst_...)" },
        url: { type: "string", description: "Optional: the address to shorten; the post's link if not given" },
        version: { type: "integer", description: "Optional: the version get_post answered; refused if the post changed since" },
      },
      required: ["post_id"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const { shortenPostLink } = await import("@/lib/social/shorten");
    const done = await shortenPostLink(getDb(), ctx.user, strArg(args.post_id), { url: args.url, version: typeof args.version === "number" ? args.version : undefined }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ post_id: done.post.id, version: done.post.version, short_link_id: done.short.id, short_address: done.short.address, live: done.short.live, ...(done.short.live ? {} : { said: "The short link waits for a person to turn it on; the post does not go until it is live." }) });
  },
};

const repeatPostTool: Tool = {
  def: {
    name: "repeat_post",
    title: "Repeat a social post on dated days",
    description:
      "Make a draft post into a set of 2 to 12 dated posts, each a post of its own (change one and the others stay): " +
      "every week, 2_weeks, 4_weeks, month (the same date) or series (the series' day), from first_at, on zone's clock. " +
      "Released as schedule_post is: while the hold is on, or when it goes to LinkedIn, each asks for its date. Pass " +
      "confirm equal to post_id. Returns each post's id, time and state.",
    inputSchema: {
      type: "object",
      properties: {
        post_id: { type: "string", description: "The draft's id (pst_...)" },
        every: { type: "string", enum: ["week", "2_weeks", "4_weeks", "month", "series"], description: "How often" },
        times: { type: "integer", description: "How many posts in all, 2 to 12" },
        first_at: { type: "string", description: "The first one's time: an ISO 8601 instant with its offset" },
        zone: { type: "string", description: 'Optional: the clock the times keep to across a change of the clocks, such as "Europe/London"; UTC if not given' },
        note: { type: "string", description: "Optional: why, for the person who decides (when they ask)" },
        version: { type: "integer", description: "Optional: the version get_post answered; refused if the post changed since" },
        ...confirmProp("post_id"),
      },
      required: ["post_id", "every", "times", "first_at", "confirm"],
    },
    annotations: SEND,
    confirm: { arg: "post_id" },
  },
  handler: async (ctx, args) => {
    const { repeatPost } = await import("@/lib/social/repeats");
    const done = await repeatPost(getDb(), ctx.user, strArg(args.post_id), { every: args.every, times: args.times, firstAt: args.first_at, zone: args.zone, note: args.note, via: "tool", version: typeof args.version === "number" ? args.version : undefined });
    if (isRefused(done)) return refuse(done.error);
    return answer({ repeat_id: done.repeatId, waits: done.waits, posts: done.posts.map((p) => ({ post_id: p.id, at: iso(p.at), state: p.state })) });
  },
};

const stopRepeatsTool: Tool = {
  def: {
    name: "stop_repeats",
    title: "Stop the rest of a post's repeats",
    description: "Take every repeat of a post's set that has not gone yet off the schedule: each becomes a draft at its time. Repeats already gone are untouched. Never waits for a person. Returns { stopped }.",
    inputSchema: { type: "object", properties: { post_id: { type: "string", description: "Any post of the set (pst_...)" } }, required: ["post_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const { stopRepeats } = await import("@/lib/social/repeats");
    const done = await stopRepeats(getDb(), ctx.user, strArg(args.post_id));
    return isRefused(done) ? refuse(done.error) : answer(done);
  },
};

const feedOut = (f: PostFeedView) => ({
  kind: f.kind,
  ...(f.feed ? { feed_id: f.feed.id, title: f.feed.title, url: f.feed.url, per_day: f.perDay } : {}),
  on: f.isOn,
  account_ids: f.accountIds,
  words_before: f.wordsBefore,
  plan: f.plan,
  short_only: f.shortOnly,
  made: f.made,
  last_made_at: f.lastMadeAt ? iso(f.lastMadeAt) : null,
  last_note: f.lastNote,
  set_by: f.setBy,
});

const getPostFeeds: Tool = {
  def: {
    name: "get_post_feeds",
    title: "Where post drafts come from",
    description:
      "The sources that make post drafts by themselves: the company's blog (a new blog post becomes a post draft) and " +
      "each feed listening reads (a new entry becomes a post draft, at most per_day a day). A draft never goes by " +
      "itself: a person adds it to the queue or schedules it. Says whether each is on, its accounts, words before, " +
      "whether it plans each draft at the next free posting time, short_only (true: only the title, the link and 300 " +
      "characters; false: what the post or entry itself carries, cut to each network's limit) and what it last made. " +
      "Changes nothing. Returns { feeds: [{ kind, feed_id, title, url, per_day, on, account_ids, words_before, plan, " +
      "short_only, made, last_made_at, last_note, set_by }] }.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const { blog, feeds } = await listPostFeeds(getDb());
    return answer({ feeds: [blog, ...feeds].map(feedOut) });
  },
};

const setPostFeedTool: Tool = {
  def: {
    name: "set_post_feed",
    title: "Switch where post drafts come from",
    description:
      'Switch a source of post drafts on or off: the company\'s blog (kind "blog") or a feed listening reads (kind ' +
      '"feed" with feed_id from get_post_feeds), with its accounts (company accounts, from list_social_accounts), words ' +
      "before, per_day (a feed's), plan and short_only. Switching it on starts from now: nothing already published is " +
      "drafted. A person's who can manage the app, through their own assistant too; an agent is refused. Makes drafts " +
      "only, never a post. Returns the source as get_post_feeds gives it.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["blog", "feed"], description: 'The source: "blog", the company\'s own blog, or "feed", one listening reads' },
        feed_id: { type: "string", description: 'With kind "feed": the feed\'s id, from get_post_feeds' },
        on: { type: "boolean", description: "Optional: on or off" },
        account_ids: { type: "array", items: { type: "string" }, description: "Optional: the company accounts its drafts are for (sac_...)" },
        words_before: { type: "string", description: "Optional: words put before each draft's own, at most 100 characters" },
        per_day: { type: "integer", description: "Optional, a feed's: at most this many drafts a day, 1 to 10 (3 when not given)" },
        plan: { type: "boolean", description: "Optional: plan each draft at the next free posting time of its accounts (true), or leave it unplanned" },
        short_only: { type: "boolean", description: "Optional: true for only the title, the link and 300 characters; false (the default) for what it carries" },
      },
      required: ["kind"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    if (args.kind !== "blog" && args.kind !== "feed") return refuse(FEED_REFUSE.kind);
    const source = args.kind === "blog" ? { kind: "blog" as const } : { kind: "feed" as const, feedId: args.feed_id };
    const done = await setPostFeed(getDb(), ctx.user, source, { isOn: args.on, accountIds: args.account_ids, wordsBefore: args.words_before, plan: args.plan, shortOnly: args.short_only, perDay: args.per_day }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer(feedOut(done));
  },
};

export const queueTools: readonly Tool[] = [getPostingTimes, setPostingTimesTool, addPostToQueue, shortenPostLinkTool, repeatPostTool, stopRepeatsTool, getPostFeeds, setPostFeedTool];
