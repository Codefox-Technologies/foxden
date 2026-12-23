import { sql } from "drizzle-orm";
import type { DatasetDef } from "../datasets";
import { NUMBER } from "./common";

/** A count holds no mention's words or author. */
export const mentionsDataset: DatasetDef = {
  id: "mentions",
  name: "Mentions",
  about: "One row a watch item's mentions from one source on one day.",
  rowWords: "One row a watch item's mentions from one source on one day: Mentions says how many, and each feeling how many of them.",
  personLevel: false,
  manageOnly: false,
  from: sql`mention_days md JOIN watch_items w ON w.id = md.watch_item_id`,
  time: { day: sql`md.day` },
  dayLabel: "Day",
  key: sql`(md.day::text || ':' || md.watch_item_id || ':' || md.source)`,
  columns: [
    { id: "watch_item", label: "Watch item", type: "text", expr: sql`w.name`, key: sql`w.id`, group: true },
    { id: "source", label: "Source", type: "text", expr: sql`md.source`, group: true },
    { id: "mentions", label: "Mentions", type: "number", expr: sql`md.mentions`, aggs: NUMBER },
    { id: "positive", label: "Positive", type: "number", expr: sql`md.positive`, aggs: NUMBER },
    { id: "neutral", label: "Neutral", type: "number", expr: sql`md.neutral`, aggs: NUMBER },
    { id: "negative", label: "Negative", type: "number", expr: sql`md.negative`, aggs: NUMBER },
    { id: "mixed", label: "Mixed", type: "number", expr: sql`md.mixed`, aggs: NUMBER },
    { id: "off_topic", label: "Off topic", type: "number", expr: sql`md.off_topic`, aggs: NUMBER },
    { id: "sampled", label: "Sampled", type: "bool", expr: sql`md.sampled` },
  ],
  starts: { columns: ["day", "watch_item", "source", "mentions"], sort: "day" },
};
