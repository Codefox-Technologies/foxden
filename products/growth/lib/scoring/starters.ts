import type { ScoreModel } from "./model";

/** Configuration written into the draft, never a constant the engine reads. Client-safe. */
export interface Starter {
  key: "b2b";
  name: string;
  line: string;
  model: Omit<ScoreModel, "rules" | "thresholds" | "groups"> & {
    rules: Array<Omit<ScoreModel["rules"][number], "id"> & { id?: string }>;
    thresholds: Array<Omit<ScoreModel["thresholds"][number], "id"> & { id?: string }>;
    groups: ScoreModel["groups"];
  };
}

export const STARTERS: readonly Starter[] = [
  {
    key: "b2b",
    name: "B2B: visits, guides and clicks",
    line: "Points for a pricing page, clicks, guides, sign-ups and survey answers that are not low; fewer for an unsubscribe or a careers page. Warm at 30, Sales-ready at 60.",
    model: {
      version: 1,
      half_life_days: 45,
      ceiling: 150,
      groups: [],
      thresholds: [
        { name: "Warm", points: 30, tone: "warm" },
        { name: "Sales-ready", points: 60, tone: "hot" },
      ],
      rules: [
        { name: "Viewed a pricing page", match: { kind: "page_view", site_id: null, path: { op: "starts_with", text: "/pricing" } }, points: 10, group_id: null, repeat: { every: "day" }, from: null, until: null },
        { name: "Clicked an email", match: { kind: "email_click", campaign_id: null, link: null }, points: 5, group_id: null, repeat: { every: "day" }, from: null, until: null },
        { name: "Opened an email", match: { kind: "email_open", campaign_id: null }, points: 1, group_id: null, repeat: { every: "day" }, from: null, until: null },
        { name: "Downloaded a guide", match: { kind: "guide", guide_id: null, did: "downloaded" }, points: 15, group_id: null, repeat: { every: "once_per_object" }, from: null, until: null },
        { name: "Signed up on a form", match: { kind: "signup", form_id: null }, points: 20, group_id: null, repeat: { every: "once_per_object" }, from: null, until: null },
        // A low answer gives nothing: someone unhappy is not a warmer lead.
        { name: "Answered a survey with a high score", match: { kind: "survey_answer", survey_id: null, band: "high" }, points: 5, group_id: null, repeat: { every: "once_per_object" }, from: null, until: null },
        { name: "Answered a survey with a middle score", match: { kind: "survey_answer", survey_id: null, band: "middle" }, points: 5, group_id: null, repeat: { every: "once_per_object" }, from: null, until: null },
        { name: "Unsubscribed", match: { kind: "unsubscribed", topic_id: null }, points: -20, group_id: null, repeat: { every: "time", per_day: 1 }, from: null, until: null },
        { name: "Viewed a careers page", match: { kind: "page_view", site_id: null, path: { op: "contains", text: "/careers" } }, points: -10, group_id: null, repeat: { every: "once" }, from: null, until: null },
      ],
      to_fennec: true,
    },
  },
];

export const starterOf = (key: unknown): Starter | null => STARTERS.find((s) => s.key === key) ?? null;
