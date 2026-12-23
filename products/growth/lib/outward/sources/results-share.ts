import { decidesShare, listShares, shareAsked } from "@/lib/results-share/shares";
import { shareWhatWords } from "@/lib/results-share/words";
import type { OutwardSource, WaitingItem } from "../types";

/**
 * Shared links that wait: one a tool made while the hold is on, and a tool's widening of a live link, which keeps
 * showing what was released. A manager decides one that shares revenue; anyone who can use Growth the rest; an agent
 * never does.
 */
export const resultsShareSource: OutwardSource = {
  kind: "results_share",
  async waiting(dbx, viewer) {
    const rows = await listShares(dbx, { waiting: true });
    return rows.map((v): WaitingItem => {
      const asked = shareAsked(v.share);
      return {
        kind: "results_share",
        id: v.share.id,
        title: v.share.name,
        detail: shareWhatWords(asked),
        href: `/results/reports#${v.share.id}`,
        asks: v.share.state === "waiting" ? "Make the link work" : "Show more on a live link",
        askedBy: v.share.askedBy ? { id: v.share.askedBy, name: v.askedByName ?? "An agent", agent: v.askedByAgent } : null,
        askedAt: v.share.askedAt ?? v.share.createdAt,
        askedFor: null,
        note: v.share.askNote,
        where: "Anyone who has the link, without signing in",
        decide: decidesShare(viewer, asked),
      };
    });
  },
};
