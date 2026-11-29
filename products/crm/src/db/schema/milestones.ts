import { sql } from "drizzle-orm";
import { type AnyPgColumn, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { deals } from "./crm";
import { leads } from "./leads";

/**
 * The milestone log (migration 0093): one row per proof that a company reached
 * a step of the sales cycle. Never deleted; a mistake is voided. The rules that
 * write and read it live in `modules/milestones`.
 */
export const pipelineMilestones = pgTable(
  "pipeline_milestones",
  {
    id: text("id").primaryKey(),
    companyKey: text("company_key").notNull(),
    cycle: integer("cycle").notNull().default(1),
    leadId: text("lead_id").references(() => leads.id, { onDelete: "set null" }),
    dealId: text("deal_id").references(() => deals.id, { onDelete: "set null" }),
    step: text("step").notNull(),
    happenedAt: timestamp("happened_at", { withTimezone: true }).notNull(),
    proof: text("proof").notNull(),
    proofRef: text("proof_ref"),
    causedById: text("caused_by_id").references((): AnyPgColumn => pipelineMilestones.id, { onDelete: "set null" }),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "set null" }),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedBy: text("voided_by").references(() => users.id, { onDelete: "set null" }),
    voidReason: text("void_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("pipeline_milestones_company_step_idx").on(t.companyKey, t.step, t.cycle),
    index("pipeline_milestones_lead_idx").on(t.leadId),
    index("pipeline_milestones_deal_idx").on(t.dealId),
    index("pipeline_milestones_proof_ref_idx").on(t.proofRef),
    index("pipeline_milestones_caused_by_idx").on(t.causedById),
    uniqueIndex("pipeline_milestones_proof_once_idx")
      .on(t.step, t.proof, t.proofRef, sql`COALESCE(${t.leadId}, CASE WHEN ${t.proof} = 'nda_paper' THEN ${t.dealId} END, ${t.id})`)
      .where(sql`${t.proofRef} IS NOT NULL`),
  ],
);

export type PipelineMilestone = typeof pipelineMilestones.$inferSelect;
