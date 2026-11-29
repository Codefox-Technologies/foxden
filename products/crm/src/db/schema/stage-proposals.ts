import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, text, timestamp, unique } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { deals, pipelineStages, tasks } from "./crm";

/** What a proposal rests on. Names only — this renders on a lock screen. */
export interface ProposalEvidence {
  documentId?: string;
  documentTitle?: string;
  signedAt?: string;
  signers?: string[];
}

export const PROPOSAL_RESOLUTIONS = ["confirmed", "dismissed", "overtaken"] as const;
export type ProposalResolution = (typeof PROPOSAL_RESOLUTIONS)[number];

/**
 * Play 18: a stage a rule proposed and a person decides (migration 0083).
 * One per (deal, stage), ever. `rule_id`'s FK to automation_rules is declared
 * in SQL only — messaging imports this module's neighbours.
 */
export const stageProposals = pgTable(
  "stage_proposals",
  {
    id: text("id").primaryKey(),
    dealId: text("deal_id")
      .notNull()
      .references(() => deals.id, { onDelete: "cascade" }),
    toStageId: text("to_stage_id")
      .notNull()
      .references(() => pipelineStages.id, { onDelete: "cascade" }),
    minStageId: text("min_stage_id").references(() => pipelineStages.id, { onDelete: "set null" }),
    ruleId: text("rule_id"),
    evidence: jsonb("evidence").$type<ProposalEvidence>().notNull().default({}),
    taskId: text("task_id").references(() => tasks.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolution: text("resolution").$type<ProposalResolution>(),
    resolvedBy: text("resolved_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    unique("stage_proposals_once").on(t.dealId, t.toStageId),
    index("stage_proposals_open_idx").on(t.dealId).where(sql`${t.resolvedAt} IS NULL`),
  ],
);

export type StageProposal = typeof stageProposals.$inferSelect;
