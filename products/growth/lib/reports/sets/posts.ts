import { sql } from "drizzle-orm";
import { NETWORKS } from "@/lib/social/networks";
import type { ColumnDef, DatasetDef } from "../datasets";
import { NUMBER } from "./common";

const TARGET_STATES = ["queued", "publishing", "published", "failed", "unknown", "skipped"] as const;

/**
 * Each figure a network gives (`limits.figures`), once. It is read only where the network gave it as a number
 * (`jsonb_typeof`): anything else is no figure, never a zero and never an error. A figure is each network's own, so a
 * sum across networks adds only what bears the same name.
 */
export const FIGURE_COLUMNS: readonly ColumnDef[] = (() => {
  const seen = new Map<string, string>();
  for (const n of Object.values(NETWORKS))
    for (const f of n.limits.figures) if (!seen.has(f)) seen.set(f, n.figureWords[f as keyof typeof n.figureWords]?.label ?? f.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()));
  return [...seen].map(([id, label]) => ({
    id,
    label,
    type: "number" as const,
    expr: sql`(CASE WHEN jsonb_typeof(t.figures -> ${id}::text) = 'number' THEN (t.figures ->> ${id}::text)::numeric END)`,
    aggs: NUMBER,
  }));
})();

/**
 * Posts: one row a post on one account, on the day it went out (until then, the day it is planned for). Names no
 * person.
 */
export const postsDataset: DatasetDef = {
  id: "posts",
  name: "Posts",
  about: "One row a post on one account, with the figures its network gave.",
  rowWords: "One row a post on one account, on the day it went out (or is planned for): each figure as its network last gave it, a figure it did not give as a number left out.",
  personLevel: false,
  manageOnly: false,
  from: sql`post_targets t
    JOIN posts p ON p.id = t.post_id
    JOIN social_accounts a ON a.id = t.account_id
    LEFT JOIN post_series ps ON ps.id = p.series_id`,
  time: { at: sql`coalesce(t.published_at, p.publish_at, p.created_at)` },
  dayLabel: "Out",
  key: sql`(t.post_id || ':' || t.account_id)`,
  columns: [
    { id: "post", label: "Post", type: "text", expr: sql`coalesce(nullif(p.name, ''), left(p.text, 80))`, key: sql`p.id`, group: true },
    { id: "account", label: "Account", type: "text", expr: sql`coalesce(nullif(a.display_name, ''), a.handle)`, key: sql`a.id`, group: true },
    { id: "network", label: "Network", type: "text", expr: sql`t.network`, group: true, values: Object.keys(NETWORKS) },
    { id: "state", label: "State", type: "text", expr: sql`t.state`, group: true, values: TARGET_STATES },
    { id: "series", label: "Series", type: "text", expr: sql`ps.name`, key: sql`ps.id`, group: true },
    ...FIGURE_COLUMNS,
  ],
  starts: { columns: ["day", "post", "network", "state"], sort: "day" },
};
