import { sql } from "drizzle-orm";
import type { DatasetDef } from "../datasets";
import { NUMBER, PERSON_COLUMNS } from "./common";

/** A post's category is its first live one. */
export const blogDataset: DatasetDef = {
  id: "blog",
  name: "The blog",
  about: "One row a sign-up through a post, or the views of a post, a category or the index from one source on one day.",
  rowWords: "One row a sign-up through a post, or the views of a post, a category or the index from one source on one day: Sign-ups and Views say how many each row holds.",
  personLevel: true,
  manageOnly: false,
  from: sql`(
      SELECT 'signup'::text AS kind, ps.signup_id AS id, ps.created_at AS at, ps.post_id AS target, fs.contact_id, NULL::text AS source, 1 AS signups, 0 AS views
        FROM post_signups ps JOIN form_signups fs ON fs.id = ps.signup_id
      UNION ALL
      SELECT 'view', bv.target || ':' || bv.day || ':' || bv.source, (bv.day::timestamp AT TIME ZONE 'UTC'), bv.target, NULL, bv.source, 0, bv.views
        FROM blog_visits bv
    ) x
    LEFT JOIN blog_posts bp ON bp.id = x.target
    LEFT JOIN blog_categories bc ON bc.id = CASE WHEN bp.id IS NOT NULL THEN bp.live_category_ids[1] ELSE x.target END
    LEFT JOIN contacts c ON c.id = x.contact_id AND c.archived_at IS NULL`,
  time: { at: sql`x.at` },
  dayLabel: "Day",
  key: sql`(x.kind || ':' || x.id)`,
  columns: [
    { id: "kind", label: "What", type: "text", expr: sql`x.kind`, group: true, values: ["signup", "view"] },
    {
      id: "opened",
      label: "Page of the blog",
      type: "text",
      expr: sql`CASE WHEN bp.id IS NOT NULL THEN 'post' WHEN x.target = 'index' THEN 'index' WHEN bc.id IS NOT NULL THEN 'category' END`,
      group: true,
      values: ["post", "category", "index"],
    },
    { id: "post", label: "Post", type: "text", expr: sql`coalesce(nullif(bp.headline, ''), bp.slug)`, key: sql`bp.id`, group: true },
    { id: "category", label: "Category", type: "text", expr: sql`bc.name`, key: sql`bc.id`, group: true },
    { id: "source", label: "Source of the views", type: "text", expr: sql`x.source`, group: true },
    ...PERSON_COLUMNS,
    { id: "signups", label: "Sign-ups", type: "number", expr: sql`x.signups`, aggs: NUMBER },
    { id: "views", label: "Views", type: "number", expr: sql`x.views`, aggs: NUMBER },
  ],
  starts: { columns: ["day", "kind", "post", "views"], sort: "day" },
};
