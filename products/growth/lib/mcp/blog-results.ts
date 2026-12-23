import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { postView } from "@/lib/blog/posts";
import { postResults } from "@/lib/blog/results";
import { countriesOut, visitorsOut } from "@/lib/analytics/words";
import { shareBlogPost } from "@/lib/blog/share";
import { POST_REFUSE } from "@/lib/blog/words";
import { getDb } from "@/lib/db/client";
import { RESULT_DAYS, resultDays } from "@/lib/pages/results";
import { POST_ID } from "./blog-post-out";
import { ADD, answer, READ, refuse, type Tool } from "./kit";

/** A social draft goes nowhere until someone schedules it, so sharing is never held. */

const resultsTool: Tool = {
  def: {
    name: "get_blog_post_results",
    title: "Get a blog post's views, guide requests and sign-ups",
    description:
      "How many times a blog post was read, and how many people requested a guide or signed up through it, as its " +
      "record's results show: views, guide requests (its guide blocks, and the blog's guide at the end of every post), " +
      "sign-ups through its forms (its own, and the blog's end-of-post form), how many confirmed, guide requests per " +
      "100 views, all by day, and where the views came from (a campaign tag, another site, or direct). " +
      "The last 30 UTC days, today included, or 7 or 90. words says what each figure counts: report them with the " +
      "numbers. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: { post_id: POST_ID, days: { type: "integer", enum: [...RESULT_DAYS], description: "How many days back (default 30)" } },
      required: ["post_id"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const id = strArg(args.post_id);
    const view = await postView(db, id);
    if (!view) return refuse(POST_REFUSE.notFound(id));
    const r = await postResults(db, id, resultDays(args.days));
    return answer({
      post_id: id,
      headline: view.post.headline,
      address: view.live ? view.address : null,
      days: r.days,
      views: r.views,
      guide_requests: r.guideRequests,
      signups: r.signups,
      confirmed: r.confirmed,
      per_100_views: r.per100,
      by_day: r.byDay,
      sources: r.sources,
      ...visitorsOut(r.visitors),
      ...countriesOut(r.countries),
      words: r.words,
    });
  },
};

const shareTool: Tool = {
  def: {
    name: "share_blog_post",
    title: "Share a blog post on social media, as a new social draft",
    description:
      "Share a live or scheduled blog post on social media: a social post draft carrying its link, as its record's " +
      "\"Draft a social post\" does. Its words are the post's description, its link the post's address with the " +
      "card the post itself gives (title, description, link card picture), the company's account when it has exactly " +
      "one, planned for an hour after the post's time (the next whole hour once it is live). It is a draft: nothing is " +
      "scheduled or posted, and it waits for nobody; change it with update_post, and schedule it as any post. Refused " +
      "for a post that is not live or scheduled. Returns { post_id (the social draft's, for get_post), blog_post_id, " +
      "name, state, planned_at, account_ids, link }.",
    inputSchema: { type: "object", properties: { post_id: POST_ID }, required: ["post_id"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const id = strArg(args.post_id);
    const done = await shareBlogPost(getDb(), ctx.user, id);
    if (isRefused(done)) return refuse(done.error);
    return answer({
      post_id: done.id,
      blog_post_id: id,
      name: done.name,
      state: done.state,
      planned_at: done.publishAt?.toISOString() ?? null,
      account_ids: done.accountIds,
      link: done.link?.url ?? null,
    });
  },
};

export const blogResultTools: readonly Tool[] = [resultsTool, shareTool];
