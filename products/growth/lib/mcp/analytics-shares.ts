import { iso } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { createShare, listShares, revokeShare, shareAsked, shareWaits, updateShare, type ShareRow } from "@/lib/results-share/shares";
import { SHARE_ENDS, SHARE_PERIODS, SHARE_SECTIONS, SHARE_WORDS } from "@/lib/results-share/words";
import { answer, CHANGE, OUTWARD, READ, refuse, type Tool } from "./kit";
import { HEAD } from "@/lib/brand/head";

/**
 * A tool's new link, and a tool's widening of a live one, wait for a person while the hold is on; a narrowing, a
 * password put on and a revoke never wait. No answer carries a token or a password but `create_results_share`'s link,
 * once.
 */

const shareOut = (s: ShareRow, views30?: number) => {
  const asked = shareAsked(s);
  return {
    share_id: s.id,
    name: s.name,
    state: shareWaits(s) ? "waiting" : s.state,
    sections: s.sections,
    site_id: s.siteId,
    ...(s.viewId ? { view_id: s.viewId } : {}),
    periods: s.periods,
    fold_small: s.foldSmall,
    ends_at: iso(s.endsAt),
    password: s.passwordSetAt !== null,
    embed: s.embed,
    report_ids: s.reportIds,
    ...(s.boardId ? { board_id: s.boardId } : {}),
    ...(views30 !== undefined ? { views_30_days: views30, last_viewed_on: s.lastViewedOn } : {}),
    ...(s.state === "live" && s.askedChange ? { waiting_change: { sections: asked.sections, periods: asked.periods, ends_at: iso(asked.endsAt), embed: asked.embed, fold_small: asked.foldSmall, password: asked.passwordSetAt !== null, report_ids: asked.reportIds, board_id: asked.boardId } } : {}),
    ...(s.sentBackNote ? { sent_back_note: s.sentBackNote } : {}),
  };
};

const SHAPE = {
  name: { type: "string", maxLength: 80, description: "For the company's own list; viewers never see it" },
  sections: { type: "array", items: { type: "string", enum: [...SHARE_SECTIONS] }, description: `What the page shows. revenue (by channel and campaign) only for a person who can manage ${HEAD.name}` },
  site_id: { type: "string", description: "all (the default) or a site_id from list_tracked_sites" },
  periods: { type: "array", items: { type: "string", enum: [...SHARE_PERIODS] }, description: "The periods a viewer may pick (30d and 90d by default)" },
  fold_small: { type: "boolean", description: "Show rows under 5 visitors as 'under 5' (off by default)" },
  ends: { type: "string", enum: [...SHARE_ENDS], description: "When it stops opening, from now (90d by default)" },
  password: { type: "string", minLength: 12, maxLength: 256, description: "A password viewers type; never shown again. Not with embed" },
  embed: { type: "boolean", description: "Allow it inside the company's own tracked sites (an iframe). Not with a password" },
  note: { type: "string", maxLength: 500, description: "Why, for the person who releases it" },
  report_ids: { type: "array", items: { type: "string" }, maxItems: 10, description: "Saved reports (list_reports) it shows, none that names people; sections may then be empty. A report changed later waits for a person" },
} as const;

const listResultsSharesTool: Tool = {
  def: {
    name: "list_results_shares",
    title: "List the shared Results links",
    description: "Every read-only Results link: its state (live, waiting, ended, revoked), what it shows, its end, whether it has a password, and its views in the last 30 days. Never a link's address. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => answer({ shares: (await listShares(getDb())).map((v) => shareOut(v.share, v.views30)) }),
};

const createResultsShareTool: Tool = {
  def: {
    name: "create_results_share",
    title: "Make a shared Results link",
    description:
      "Make a read-only link to a page of results that anyone who has it opens without signing in, in the company's brand. While the hold is on it waits for a person before it opens. Answers its address once: give it to the person who asked.",
    inputSchema: { type: "object", properties: { ...SHAPE }, required: ["name", "sections"] },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await createShare(getDb(), ctx.user, args, "tool");
    if (isRefused(done)) return refuse(done.error);
    const link = `${env().BASE_URL}/share/${done.token}`;
    return answer({ ...shareOut(done.share), link, said: done.share.state === "waiting" ? `${SHARE_WORDS.madeTold(link)} ${SHARE_WORDS.waitingTold}` : SHARE_WORDS.madeTold(link) });
  },
};

const updateResultsShareTool: Tool = {
  def: {
    name: "update_results_share",
    title: "Change a shared Results link",
    description:
      "Change a link from list_results_shares; what you leave out stays. Showing less (a section or a period off, an earlier end, embed off, a password put on) applies at once; showing more waits for a person while the hold is on, and the live link stays as it was meanwhile.",
    inputSchema: {
      type: "object",
      properties: { share_id: { type: "string", description: "The link, from list_results_shares" }, ...SHAPE, remove_password: { type: "boolean", description: "Take its password off (showing more: it waits)" } },
      required: ["share_id"],
    },
    annotations: { ...CHANGE, openWorldHint: true },
  },
  handler: async (ctx, args) => {
    const done = await updateShare(getDb(), ctx.user, String(args.share_id ?? ""), args, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer(shareOut(done));
  },
};

const revokeResultsShareTool: Tool = {
  def: {
    name: "revoke_results_share",
    title: "Revoke a shared Results link",
    description: "Revoke a link from list_results_shares: it stops opening at once, for everyone who has it. Never waits. Nothing brings it back; a person makes a new link.",
    inputSchema: { type: "object", properties: { share_id: { type: "string", description: "The link, from list_results_shares" } }, required: ["share_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await revokeShare(getDb(), ctx.user, String(args.share_id ?? ""));
    if (isRefused(done)) return refuse(done.error);
    return answer(shareOut(done));
  },
};

export const analyticsShareTools: readonly Tool[] = [listResultsSharesTool, createResultsShareTool, updateResultsShareTool, revokeResultsShareTool];
