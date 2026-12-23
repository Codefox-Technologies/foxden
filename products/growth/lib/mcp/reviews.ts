import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { createReviewCampaign } from "@/lib/feedback/campaign";
import { addReviewSite, listReviewSites, removeReviewSite, updateReviewSite, type ReviewSiteRow, type SiteInput } from "@/lib/feedback/reviews";
import { ADD, answer, CHANGE, confirmProp, DESTROY, READ, refuse, type Tool } from "./kit";

/** A review request never goes to a segment built from survey answers. */

const SITE_ID = { type: "string", description: "A review_site_id from list_review_sites" } as const;
const FIELDS = {
  name: { type: "string", description: "What the team calls it (default the site's own name), at most 60 characters" },
  url: { type: "string", description: "The site's review page, https: Google's on google.com or g.page (never a goo.gl short link), Trustpilot's on trustpilot.com, G2's on g2.com. Not for own_page" },
  button_label: { type: "string", description: "The words on its button in the email (default 'Review us on Google' and the like), at most 60" },
  prompt: { type: "string", description: "own_page only: the question on the page, at most 300 characters" },
  agreement: { type: "string", description: "own_page only: the words a customer agrees to before their words may be used, at most 600. A change applies to agreements made after it" },
} as const;

const input = (args: Record<string, unknown>): SiteInput => ({ kind: args.kind, name: args.name, url: args.url, buttonLabel: args.button_label, prompt: args.prompt, agreement: args.agreement });

export function siteOut(s: ReviewSiteRow) {
  return { review_site_id: s.id, kind: s.kind, name: s.name, url: s.url, button_label: s.buttonLabel, prompt: s.prompt, agreement: s.agreement, removed: s.removedAt !== null, updated_at: s.updatedAt.toISOString() };
}

const listReviewSitesTool: Tool = {
  def: {
    name: "list_review_sites",
    title: "List where you ask for reviews",
    description:
      "List the places the company asks for reviews, as the Reviews page does: each with its review_site_id, kind (google, " +
      "trustpilot, g2, other, own_page: a page here where a customer writes a few words and agrees to their use), its link " +
      "and button words. A review request goes to everyone alike: never to a segment built from survey answers, which the " +
      "sites forbid and consumer law treats as misleading.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => answer({ review_sites: (await listReviewSites(getDb())).map(siteOut) }),
};

const addReviewSiteTool: Tool = {
  def: {
    name: "add_review_site",
    title: "Add a place to ask for reviews",
    description: "Add a place to ask for reviews: Google, Trustpilot, G2, another site (each with its review link), or the company's own page (at most one). Nothing is sent.",
    inputSchema: { type: "object", properties: { kind: { type: "string", enum: ["google", "trustpilot", "g2", "other", "own_page"], description: "Which kind of place" }, ...FIELDS }, required: ["kind"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const made = await addReviewSite(getDb(), ctx.user, input(args));
    return isRefused(made) ? refuse(made.error) : answer(siteOut(made));
  },
};

const updateReviewSiteTool: Tool = {
  def: {
    name: "update_review_site",
    title: "Change a place to ask for reviews",
    description: "Change a review site; only what is given changes. Its link, button words, question and agreement words are refused while a campaign that carries it is let go or asked for, or while a journey that is not archived carries it in its live version or one waiting for a person: what a person approved is what goes.",
    inputSchema: { type: "object", properties: { review_site_id: SITE_ID, ...FIELDS }, required: ["review_site_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateReviewSite(getDb(), ctx.user, strArg(args.review_site_id), { ...input(args), kind: undefined });
    return isRefused(done) ? refuse(done.error) : answer(siteOut(done));
  },
};

const removeReviewSiteTool: Tool = {
  def: {
    name: "remove_review_site",
    title: "Remove a place to ask for reviews",
    description:
      "Remove a review site, refused while a campaign that is not done carries it, or a journey that is not archived does in " +
      "its live version or one waiting for a person. A survey that asked for reviews there no " +
      "longer does. Testimonials and past campaigns are kept. Removing the company's own page is for a person who can " +
      "manage the app: it stops new words there, and every customer who agreed keeps their own page and its Withdraw.",
    inputSchema: { type: "object", properties: { review_site_id: SITE_ID, ...confirmProp("review_site_id") }, required: ["review_site_id", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "review_site_id" },
  },
  handler: async (ctx, args) => {
    const done = await removeReviewSite(getDb(), ctx.user, strArg(args.review_site_id));
    return isRefused(done) ? refuse(done.error) : answer(siteOut(done));
  },
};

const createFeedbackCampaignTool: Tool = {
  def: {
    name: "create_feedback_campaign",
    title: "Make the email that asks for reviews",
    description:
      "Make a campaign draft whose email asks for a review, with up to three sites (review_site_ids). Nothing is sent: the draft is a campaign " +
      "like any, checked (check_campaign), then sent or scheduled with send_campaign or schedule_campaign, which wait for a person while the " +
      "hold is on. Answers the campaign_id.",
    inputSchema: {
      type: "object",
      properties: {
        review_site_ids: { type: "array", items: { type: "string" }, description: "One to three review_site_ids from list_review_sites" },
        name: { type: "string", description: "The campaign's name; default 'Review request: <Month YYYY>'" },
      },
      required: ["review_site_ids"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const made = await createReviewCampaign(getDb(), ctx.user, args.review_site_ids, { name: args.name });
    if (isRefused(made)) return refuse(made.error);
    return answer({ campaign_id: made.id, name: made.name, subject: made.subject, state: made.state });
  },
};

export const reviewTools: readonly Tool[] = [createFeedbackCampaignTool, listReviewSitesTool, addReviewSiteTool, updateReviewSiteTool, removeReviewSiteTool];
