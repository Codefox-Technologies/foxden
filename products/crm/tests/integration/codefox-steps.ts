import type { DbOrTx } from "@/db/client";
import * as schema from "@/db/schema";

/**
 * Codefox's milestone steps and paper kinds on a test's own pipeline, as migration 0170 and
 * `db:seed` write them on its instance (PROC-08): a fixture for the tests that
 * were written against them, now that a new pipeline starts with none. The
 * caller's `db`: importing the client here would read the environment before
 * a test has set it.
 */
export function writeCodefoxSteps(db: DbOrTx, pipelineId: string) {
  const steps: Array<[string, string, string | null]> = [
    ["nda_sent", "NDA sent", null],
    ["nda_signed", "NDA signed", null],
    ["scoping_call_held", "Scoping call held", null],
    ["audit_findings_held", "Audit findings meeting held", null],
    ["commercial_discussion_held", "Commercial discussion held", "negotiation"],
  ];
  // And its paper kinds (migration 0171): the NDA, and the SOW, which closes the deal.
  return db
    .insert(schema.optionListItems)
    .values([
      ...steps.map(([key, label, role], i) => ({ list: `milestone_step:${pipelineId}`, key, label, position: i + 1, role })),
      { list: `paper_kind:${pipelineId}`, key: "nda", label: "NDA", position: 1, role: null },
      { list: `paper_kind:${pipelineId}`, key: "sow", label: "SOW", position: 2, role: "closes" },
    ])
    .onConflictDoNothing();
}
