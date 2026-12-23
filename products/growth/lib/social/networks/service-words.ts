import type { FigureId } from "./types";

/** Each service's own figure names are mapped to these where they mean the same (`routes/service-kit.ts`). */
export const SERVICE_FIGURE_WORDS: Partial<Record<FigureId, { label: string; means: string }>> = {
  views: { label: "Views", means: "Views, as the network counts them and the posting service reports them." },
  impressions: { label: "Impressions", means: "Times it was shown, counting the same person more than once." },
  reach: { label: "Reach", means: "People it was shown to at least once." },
  likes: { label: "Likes", means: "Likes, or the network's own word for them." },
  comments: { label: "Comments", means: "Comments or replies on the post." },
  shares: { label: "Shares", means: "Times it was shared or reposted." },
  saves: { label: "Saves", means: "Times people saved it." },
  clicks: { label: "Clicks", means: "Clicks on the post or its link." },
};

export const wordsFor = (ids: readonly FigureId[]) => Object.fromEntries(ids.map((id) => [id, SERVICE_FIGURE_WORDS[id]!])) as Partial<Record<FigureId, { label: string; means: string }>>;
