import { sql } from "drizzle-orm";
import type { DatasetDef } from "../datasets";
import { PERSON_COLUMNS } from "./common";

const STEP_KINDS = ["email", "wait", "branch", "end", "split", "tag", "topic_off", "topic_on", "field", "notify", "fennec_task", "webhook"] as const;
const OUTCOMES = ["sent", "skipped", "failed", "waited", "yes", "no", "ended", "lane_a", "lane_b", "done", "unchanged", "queued"] as const;
const ENROLMENT_STATES = ["held", "active", "done", "left"] as const;

/** An erased person's steps stay, without a name. */
export const journeysDataset: DatasetDef = {
  id: "journeys",
  name: "Journeys",
  about: "One row a step a person reached in a journey, and what came of it.",
  rowWords: "One row a step a person reached in a journey, on the day they reached it.",
  personLevel: true,
  manageOnly: false,
  from: sql`journey_step_runs s
    JOIN journeys j ON j.id = s.journey_id
    JOIN journey_versions v ON v.id = s.version_id
    JOIN journey_enrolments e ON e.id = s.enrolment_id
    LEFT JOIN contacts c ON c.id = e.contact_id AND c.archived_at IS NULL`,
  time: { at: sql`s.started_at` },
  dayLabel: "Reached",
  key: sql`lpad((s.id)::text, 19, '0')`,
  columns: [
    ...PERSON_COLUMNS,
    { id: "journey", label: "Journey", type: "text", expr: sql`j.name`, key: sql`j.id`, group: true },
    { id: "version", label: "Version", type: "text", expr: sql`('Version ' || v.number)`, key: sql`v.id`, group: true },
    // Grouped and filtered by its id.
    { id: "step", label: "Step", type: "text", expr: sql`coalesce(jsonb_path_query_first(v.definition, '$.** ? (@.id == $id)', jsonb_build_object('id', s.step_id)) ->> 'label', s.step_id)`, key: sql`s.step_id`, group: true },
    { id: "step_kind", label: "Kind of step", type: "text", expr: sql`s.kind`, group: true, values: STEP_KINDS },
    { id: "outcome", label: "What came of it", type: "text", expr: sql`s.outcome`, group: true, values: OUTCOMES },
    { id: "where_now", label: "Where they are now", type: "text", expr: sql`e.state`, group: true, values: ENROLMENT_STATES },
    { id: "exit_reason", label: "Why they left", type: "text", expr: sql`e.exit_reason`, group: true },
  ],
  starts: { columns: ["day", "journey", "step", "outcome", "email"], sort: "day" },
};
