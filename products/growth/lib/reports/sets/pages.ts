import { sql } from "drizzle-orm";
import type { DatasetDef } from "../datasets";
import { NUMBER, PERSON_COLUMNS } from "./common";

const VIA = ["hosted", "embed", "site", "page", "pampas", "post", "script", "popup"] as const;

/** A sign-up goes with its person when they are erased; views name nobody. */
export const pagesDataset: DatasetDef = {
  id: "pages_forms",
  name: "Pages and forms",
  about: "One row a sign-up, a guide asked for on a page, or a page's views from one source on one day.",
  rowWords: "One row a sign-up a form took, a guide asked for on a page (that page's sign-up), or a page's views from one source on one day: Sign-ups and Views say how many each row holds.",
  personLevel: true,
  manageOnly: false,
  // Each branch keeps its own day column, so the period reaches each table's index through the UNION ALL.
  from: sql`(
      SELECT 'signup'::text AS kind, fs.id AS id, fs.created_at AS at, fs.form_id, ps.page_id, fs.contact_id, fs.state, fs.evidence ->> 'page' AS via, NULL::text AS source, 1 AS signups, 0 AS views
        FROM form_signups fs LEFT JOIN page_signups ps ON ps.signup_id = fs.id
      UNION ALL
      SELECT 'view', pv.page_id || ':' || pv.day || ':' || pv.source, (pv.day::timestamp AT TIME ZONE 'UTC'), NULL, pv.page_id, NULL, NULL, NULL, pv.source, 0, pv.views
        FROM page_visits pv
      UNION ALL
      -- A guide asked for on a page is that page's sign-up (as its figures count it: lib/pages/results.ts).
      SELECT 'guide_request', gr.id, gr.created_at, NULL, gr.via ->> 'id', gr.contact_id, NULL, 'page', NULL, 1, 0
        FROM guide_requests gr
       WHERE gr.via ->> 'kind' = 'page' AND gr.via ->> 'id' IS NOT NULL AND gr.state <> 'trap'
         AND NOT EXISTS (SELECT 1 FROM page_signups p2 WHERE p2.signup_id = gr.signup_id)
    ) x
    LEFT JOIN pages pg ON pg.id = x.page_id
    LEFT JOIN forms f ON f.id = x.form_id
    LEFT JOIN contacts c ON c.id = x.contact_id AND c.archived_at IS NULL`,
  time: { at: sql`x.at` },
  dayLabel: "Day",
  key: sql`(x.kind || ':' || x.id)`,
  columns: [
    { id: "kind", label: "What", type: "text", expr: sql`x.kind`, group: true, values: ["signup", "guide_request", "view"] },
    { id: "page", label: "Page", type: "text", expr: sql`pg.name`, key: sql`pg.id`, group: true },
    { id: "form", label: "Form", type: "text", expr: sql`f.name`, key: sql`f.id`, group: true },
    { id: "state", label: "Sign-up", type: "text", expr: sql`x.state`, group: true, values: ["pending", "confirmed", "expired"] },
    { id: "via", label: "Where they signed up", type: "text", expr: sql`x.via`, group: true, values: VIA },
    { id: "source", label: "Source of the views", type: "text", expr: sql`x.source`, group: true },
    ...PERSON_COLUMNS,
    { id: "signups", label: "Sign-ups", type: "number", expr: sql`x.signups`, aggs: NUMBER },
    { id: "views", label: "Views", type: "number", expr: sql`x.views`, aggs: NUMBER },
  ],
  starts: { columns: ["day", "kind", "page", "form", "email"], sort: "day" },
};
