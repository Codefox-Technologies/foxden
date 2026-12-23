import { and, asc, eq, inArray, isNull, ne, notInArray, sql } from "drizzle-orm";
import { lostReasonValue } from "@/modules/deals/lost-reasons";
import { z } from "zod/v3";
import { closeOfBusinessIn } from "@/common/business-days";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import {
  automationRules,
  contacts,
  deals,
  leads,
  pipelines,
  ruleTrigger,
  users,
  type ProposalEvidence,
  type RuleAction,
  type RuleConditions,
} from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { queueTemplateEmail } from "@/modules/messaging/service";
import { notifyUsers } from "@/modules/notifications/service";
import { placeMatches } from "./place";
import { dateRuleProblem, MAX_DAYS_AWAY, startDateRule } from "@/modules/deals/date-rules";
import { createKickoffTask } from "@/modules/deals/kickoff";
import { proposeStage } from "@/modules/deals/proposals";
import { prepareQuoteShell, stagePaper } from "@/modules/paper/service";
import { askGrowthToEnrol, askGrowthToStop, handedToGrowth } from "@/modules/integrations/growth/sequences";
import { createTask } from "@/modules/tasks/service";
import { assignLead } from "@/modules/leads/service";
import { OFF_LADDER_KEYS } from "@/modules/leads/stage-roles";
import { STAGE_ROLES } from "@/modules/pipelines/roles";

/** Run by the worker off the `automation.evaluate` outbox job, so evaluation is durable and crash-safe. */

export interface TriggerContext {
  trigger: string;
  contactId?: string | null;
  dealId?: string | null;
  /** A `lead_created` trigger's lead. */
  leadId?: string | null;
  ownerId?: string | null;
  brandId?: string | null;
  pipelineSlug?: string | null;
  stageSlug?: string | null;
  /** The stage's role (`roleOf`), what a role condition reads. */
  stageRole?: string | null;
  fromStageSlug?: string | null;
  source?: string | null;
  idleDays?: number;
  warmthScore?: number;
  /** `deal_date_near`: the one rule it is for; each date rule has its own dates. */
  ruleId?: string;
  /** The deal and the date that is near, in words for the notice and the task. */
  about?: string;
  slaKind?: string | null;
  taskId?: string | null;
  taskTitle?: string | null;
  toStageIsTerminal?: boolean;
  [key: string]: unknown;
}

function conditionsMatch(conditions: RuleConditions, ctx: TriggerContext): boolean {
  if (!placeMatches(conditions, ctx)) return false;
  if (conditions.source && conditions.source !== ctx.source) return false;
  if (conditions.sources?.length && !conditions.sources.includes(String(ctx.source ?? ""))) return false;
  if (conditions.slaKind && conditions.slaKind !== ctx.slaKind) return false;
  // Fires only the night idle_days reaches the threshold exactly: the nightly job emits one event per day.
  if (conditions.idleDaysAtLeast !== undefined) {
    if ((ctx.idleDays ?? 0) !== conditions.idleDaysAtLeast) return false;
  }
  // A date rule's own look already decided its date (`ruleId`), so days changed since are not checked again.
  if (conditions.dateField !== undefined && !ctx.ruleId) return false;
  if (conditions.warmthBelow !== undefined) {
    if ((ctx.warmthScore ?? 100) >= conditions.warmthBelow) return false;
  }
  return true;
}

export async function evaluateRules(tx: DbOrTx, ctx: TriggerContext): Promise<number> {
  // Enrich context from the deal when the emitter didn't include it.
  if (ctx.dealId && (!ctx.pipelineSlug || !ctx.brandId || ctx.ownerId === undefined)) {
    const rows = await tx
      .select({ deal: deals, pipelineSlug: pipelines.slug, brandId: pipelines.brandId })
      .from(deals)
      .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
      .where(eq(deals.id, ctx.dealId))
      .limit(1);
    const row = rows[0];
    if (row) {
      ctx.pipelineSlug = ctx.pipelineSlug ?? row.pipelineSlug;
      ctx.brandId = ctx.brandId ?? row.brandId;
      ctx.ownerId = ctx.ownerId ?? row.deal.ownerId;
      ctx.contactId = ctx.contactId ?? row.deal.contactId;
    }
  }
  // A deal converted from a lead carries its cause (`lead_qualified:<leadId>`), not a source a rule can
  // name, so match on the lead's own source.
  if (ctx.source?.startsWith("lead_qualified:")) {
    const leadId = ctx.source.slice("lead_qualified:".length);
    ctx.source = (await tx.select({ source: leads.source }).from(leads).where(eq(leads.id, leadId)).limit(1))[0]?.source ?? null;
  }
  if (ctx.contactId && !ctx.source) {
    const contact = (
      await tx.select().from(contacts).where(eq(contacts.id, ctx.contactId)).limit(1)
    )[0];
    if (contact) ctx.source = contact.source;
  }

  const rules = await tx
    .select()
    .from(automationRules)
    .where(
      and(
        eq(automationRules.trigger, ctx.trigger as never),
        eq(automationRules.enabled, true),
        ctx.ruleId ? eq(automationRules.id, ctx.ruleId) : undefined,
      ),
    )
    .orderBy(asc(automationRules.createdAt));

  let executed = 0;
  for (const rule of rules) {
    if (rule.brandId && ctx.brandId && rule.brandId !== ctx.brandId) continue;
    if (ctx.source?.startsWith("linkedin-acquisition:") && !rule.conditions.source && !rule.conditions.sources?.length) continue;
    if (!conditionsMatch(rule.conditions, ctx)) continue;
    // A brand-scoped rule supplies its brand to actions such as send_email.
    const effectiveCtx = ctx.brandId ? ctx : { ...ctx, brandId: rule.brandId };
    for (const action of rule.actions) {
      await executeAction(tx, action, effectiveCtx, rule.id);
    }
    executed += 1;
  }
  return executed;
}

async function executeAction(
  tx: DbOrTx,
  action: RuleAction,
  ctx: TriggerContext,
  ruleId: string,
): Promise<void> {
  switch (action.type) {
    case "create_task": {
      await createTask(tx, {
        title: action.title,
        body: ctx.about ?? null,
        contactId: ctx.contactId ?? null,
        dealId: ctx.dealId ?? null,
        ownerId: action.toOwner ? (ctx.ownerId ?? null) : null,
        dueAt: closeOfBusinessIn(action.dueInBusinessDays ?? 1),
      });
      break;
    }
    case "send_email": {
      if (!ctx.contactId || !ctx.brandId) break;
      await queueTemplateEmail(tx, {
        brandId: ctx.brandId,
        contactId: ctx.contactId,
        dealId: ctx.dealId ?? null,
        templateSlug: action.templateSlug,
      });
      break;
    }
    case "enroll_in_sequence": {
      // Fennec sends no sequence, so nothing is enrolled and nothing audited; the rule's row says so
      // (`rule-state.ts`).
      if (!ctx.contactId) return;
      // Handed to Growth: Growth enters them as a rule's entry, within the sequence's daily limit.
      if (await handedToGrowth(tx)) {
        if (!(await askGrowthToEnrol(tx, { sequenceSlug: action.sequenceSlug, contactId: ctx.contactId, dealId: ctx.dealId ?? null }))) return;
        break;
      }
      return;
    }
    case "stop_sequence": {
      if (await handedToGrowth(tx)) {
        await askGrowthToStop(tx, { contactId: ctx.contactId ?? null, dealId: ctx.dealId ?? null, reason: action.reason ?? `rule:${ruleId}` });
        break;
      }
      return;
    }
    case "assign_owner": {
      // A new lead is routed only while nobody owns it: the rule runs after the lead is in, so whoever picked it
      // up first keeps it.
      if (ctx.leadId && !ctx.dealId) {
        // Locked before the check, so a person assigning the lead meanwhile is waited for and seen, not
        // overwritten.
        await tx.execute(sql`SELECT id FROM leads WHERE id = ${ctx.leadId} FOR UPDATE`);
        const [lead] = await tx.select({ ownerId: leads.ownerId }).from(leads).where(eq(leads.id, ctx.leadId)).limit(1);
        if (!lead || lead.ownerId) return;
        const ownerId = action.mode === "round_robin" ? await pickRoundRobinOwner(tx, "lead", action.userIds) : (action.userId ?? null);
        if (!ownerId) return;
        await assignLead(tx, { leadId: ctx.leadId, ownerId, actorUserId: null });
        ctx.ownerId = ownerId;
        break;
      }
      if (!ctx.dealId) break;
      let ownerId = action.userId ?? null;
      if (action.mode === "round_robin") {
        ownerId = await pickRoundRobinOwner(tx, "deal", action.userIds);
      }
      if (ownerId) {
        await tx
          .update(deals)
          .set({ ownerId, updatedAt: new Date() })
          .where(eq(deals.id, ctx.dealId));
        ctx.ownerId = ownerId;
      }
      break;
    }
    case "notify": {
      // `owner` is the record's owner, a person. `admins` and the legacy `owners` are the admins, a role; stored
      // rules may still say `owners`.
      const audience =
        action.audience === "owner" && ctx.ownerId
          ? [ctx.ownerId]
          : action.audience === "all"
            ? ("all" as const)
            : ("admins" as const); // no record owner yet → escalate to the admins
      await notifyUsers(tx, audience, {
        title: action.message,
        body: ctx.about ?? ctx.taskTitle ?? ctx.stageSlug ?? ctx.trigger,
        url: ctx.dealId ? `/deals/${ctx.dealId}` : ctx.leadId ? `/leads/${ctx.leadId}` : ctx.contactId ? `/contacts/${ctx.contactId}` : "/",
      });
      break;
    }
    case "prepare_paper": {
      // Nothing leaves this database inside the evaluate transaction. `return`, not `break`, when nothing was
      // staged, or the audit row would claim paper was prepared.
      if (!ctx.dealId) return;
      const staged = await stagePaper(tx, { dealId: ctx.dealId, kind: action.kind });
      if (!staged) return;
      break;
    }
    case "prepare_quote_shell": {
      // Same rule as prepare_paper: nothing staged, nothing audited.
      if (!ctx.dealId) return;
      const quoteId = await prepareQuoteShell(tx, { dealId: ctx.dealId });
      if (!quoteId) return;
      break;
    }
    case "propose_stage": {
      // Only a person can act on the proposal. Nothing proposed, nothing audited, as for prepare_paper.
      if (!ctx.dealId) return;
      const proposalId = await proposeStage(tx, {
        dealId: ctx.dealId,
        toStageSlug: action.toStageSlug,
        minStageSlug: action.minStageSlug,
        ruleId,
        evidence: evidenceFrom(ctx),
      });
      if (!proposalId) return;
      break;
    }
    case "create_kickoff_task": {
      // Once per deal, ever: the index refuses a second.
      if (!ctx.dealId) return;
      const taskId = await createKickoffTask(tx, ctx.dealId);
      if (!taskId) return;
      break;
    }
    case "update_field": {
      // A narrow whitelist: rules may touch presentation fields only.
      if (ctx.dealId && action.field === "deal.lost_reason") {
        await tx
          .update(deals)
          .set({ lostReason: await lostReasonValue(tx, String(action.value)), updatedAt: new Date() })
          .where(eq(deals.id, ctx.dealId));
      } else if (ctx.contactId && action.field === "contact.notes") {
        await tx
          .update(contacts)
          .set({ notes: String(action.value), updatedAt: new Date() })
          .where(eq(contacts.id, ctx.contactId));
      }
      break;
    }
  }
  await writeAudit(tx, {
    action: `automation.${action.type}`,
    entityType: "automation_rule",
    entityId: ruleId,
    after: { trigger: ctx.trigger, dealId: ctx.dealId, contactId: ctx.contactId },
  });
}

/** Names, never addresses. */
function evidenceFrom(ctx: TriggerContext): ProposalEvidence {
  const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  return {
    documentId: text(ctx.documentId),
    documentTitle: text(ctx.documentTitle),
    signedAt: text(ctx.signedAt),
    signers: Array.isArray(ctx.signers) ? ctx.signers.filter((n): n is string => typeof n === "string") : undefined,
  };
}

/**
 * Least-loaded active person wins, a lead by open leads held, a deal by open deals. The agent is never a
 * candidate: nobody would work what it was handed.
 */
export async function pickRoundRobinOwner(tx: DbOrTx, by: "deal" | "lead" = "deal", among?: readonly string[]): Promise<string | null> {
  const candidates = await tx
    .select({ id: users.id })
    .from(users)
    // Only the people a rule names, when it names some (K5); a disabled one drops out.
    .where(and(isNull(users.disabledAt), eq(users.kind, "person"), among?.length ? inArray(users.id, [...among]) : undefined));
  if (candidates.length === 0) return null;

  const ids = candidates.map((u) => u.id);
  const counted =
    by === "lead"
      ? await tx
          .select({ ownerId: leads.ownerId, load: sql<number>`count(*)::int` })
          .from(leads)
          .where(and(notInArray(leads.status, [...OFF_LADDER_KEYS]), inArray(leads.ownerId, ids)))
          .groupBy(leads.ownerId)
      : await tx
          .select({ ownerId: deals.ownerId, load: sql<number>`count(*)::int` })
          .from(deals)
          .where(and(eq(deals.status, "open"), inArray(deals.ownerId, ids)))
          .groupBy(deals.ownerId);
  const byOwner = new Map(counted.map((r) => [r.ownerId, r.load]));

  // An owner with nothing open has no group, so absent = 0. Keep the candidate order, so ties break the same
  // way.
  const loads = candidates.map((u) => ({ id: u.id, load: byOwner.get(u.id) ?? 0 }));
  loads.sort((a, b) => a.load - b.load);
  return loads[0]?.id ?? null;
}

// Rule CRUD, shared by the Settings actions and the MCP tools. Validation lives here because
// `evaluateRules` trusts these shapes: an action missing a required field would throw in the worker, not
// at save time. The schemas mirror RuleAction and RuleConditions in schema/messaging.ts.

const ruleConditionsSchema = z
  .object({
    pipelineSlug: z.string().min(1).optional(),
    stageSlug: z.string().min(1).optional(),
    toStageSlug: z.string().min(1).optional(),
    stageRole: z.enum([...STAGE_ROLES, "won", "lost"]).optional(),
    toStageRole: z.enum([...STAGE_ROLES, "won", "lost"]).optional(),
    source: z.string().min(1).optional(),
    sources: z.array(z.string().min(1)).optional(),
    idleDaysAtLeast: z.number().int().nonnegative().optional(),
    warmthBelow: z.number().optional(),
    slaKind: z.string().min(1).optional(),
    dateField: z.string().min(1).optional(),
    daysAway: z.number().int().min(0).max(MAX_DAYS_AWAY).optional(),
  })
  .passthrough();

const ruleActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("create_task"),
    title: z.string().min(1),
    dueInBusinessDays: z.number().int().optional(),
    toOwner: z.boolean().optional(),
  }),
  z.object({ type: z.literal("send_email"), templateSlug: z.string().min(1) }),
  z.object({ type: z.literal("enroll_in_sequence"), sequenceSlug: z.string().min(1) }),
  z.object({ type: z.literal("stop_sequence"), reason: z.string().optional() }),
  z.object({
    type: z.literal("assign_owner"),
    mode: z.enum(["round_robin", "fixed"]),
    userId: z.string().optional(),
    userIds: z.array(z.string().min(1)).optional(),
  }),
  z.object({
    type: z.literal("notify"),
    message: z.string().min(1),
    // `owners` is still accepted so an older rule can be re-saved, but it is never stored again.
    audience: z.enum(["owner", "owners", "admins", "all"]).transform((v) =>
      v === "owners" ? ("admins" as const) : v,
    ),
  }),
  z.object({ type: z.literal("update_field"), field: z.string().min(1), value: z.unknown() }),
  // A kind of the deal's pipeline (list_paper_kinds); one it does not list prepares nothing.
  z.object({ type: z.literal("prepare_paper"), kind: z.string().regex(/^[a-z0-9][a-z0-9_]{0,39}$/, "an agreement kind's key, such as nda") }),
  z.object({ type: z.literal("prepare_quote_shell") }),
  z.object({ type: z.literal("create_kickoff_task") }),
  z.object({
    type: z.literal("propose_stage"),
    toStageSlug: z.string().min(1),
    minStageSlug: z.string().min(1).optional(),
  }),
]);

export const ruleInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    brandId: z.string().min(1).nullish(),
    trigger: z.enum(ruleTrigger.enumValues),
    conditions: ruleConditionsSchema.default({}),
    actions: z.array(ruleActionSchema).min(1, "At least one action is required"),
    enabled: z.boolean().optional(),
  })
  // The proposal's text says the SOW came back signed, which is true only when a signature fired it.
  .refine((rule) => rule.trigger === "sow_signed" || !rule.actions.some((a) => a.type === "propose_stage"), {
    message: "propose_stage only runs on the sow_signed trigger",
    path: ["actions"],
  })
  .refine((rule) => rule.trigger !== "deal_date_near" || (rule.conditions.dateField !== undefined && rule.conditions.daysAway !== undefined), {
    message: "deal_date_near needs dateField and daysAway in its conditions",
    path: ["conditions"],
  });

export class RuleError extends Error {}
async function checkRule(tx: DbOrTx, input: RuleInput): Promise<void> {
  const problem = await dateRuleProblem(tx, { trigger: input.trigger, conditions: input.conditions as RuleConditions });
  if (problem) throw new RuleError(problem);
}

type RuleInput = z.infer<typeof ruleInputSchema>;

export function listRules(tx: DbOrTx) {
  return tx.select().from(automationRules).orderBy(asc(automationRules.createdAt));
}

export async function createRule(tx: DbOrTx, input: RuleInput): Promise<string> {
  await checkRule(tx, input);
  const id = newId("rul");
  await tx.insert(automationRules).values({
    id,
    name: input.name,
    brandId: input.brandId ?? null,
    trigger: input.trigger,
    conditions: input.conditions as RuleConditions,
    actions: input.actions as RuleAction[],
    enabled: input.enabled ?? true,
  });
  await startDateRule(tx, { id, trigger: input.trigger, conditions: input.conditions as RuleConditions });
  return id;
}

/** Returns false when no rule has that id (nothing updated). */
export async function updateRule(tx: DbOrTx, id: string, input: RuleInput): Promise<boolean> {
  await checkRule(tx, input);
  const [was] = await tx.select().from(automationRules).where(eq(automationRules.id, id)).for("update");
  const rows = await tx
    .update(automationRules)
    .set({
      name: input.name,
      brandId: input.brandId ?? null,
      trigger: input.trigger,
      conditions: input.conditions as RuleConditions,
      actions: input.actions as RuleAction[],
      // `enabled` is owned by the toggle; only touch it when explicitly sent.
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
      updatedAt: new Date(),
    })
    .where(eq(automationRules.id, id))
    .returning();
  const now = rows[0];
  if (!was || !now) return false;
  const sameDates = was.trigger === now.trigger && was.conditions.dateField === now.conditions.dateField && was.conditions.daysAway === now.conditions.daysAway;
  if (!sameDates || (now.enabled && !was.enabled)) await startDateRule(tx, now);
  return true;
}

export async function setRuleEnabled(tx: DbOrTx, id: string, enabled: boolean): Promise<void> {
  const [rule] = await tx
    .update(automationRules)
    .set({ enabled, updatedAt: new Date() })
    .where(and(eq(automationRules.id, id), ne(automationRules.enabled, enabled)))
    .returning();
  if (rule && enabled) await startDateRule(tx, rule);
}

/** Returns false when no rule has that id (nothing deleted). */
export async function deleteRule(tx: DbOrTx, id: string): Promise<boolean> {
  const rows = await tx
    .delete(automationRules)
    .where(eq(automationRules.id, id))
    .returning({ id: automationRules.id });
  return rows.length > 0;
}

/** A refusal names the box it came from. */
export function ruleJson(raw: unknown, empty: string, box: "conditions" | "actions"): unknown {
  try {
    return JSON.parse(String(raw || empty));
  } catch (err) {
    const why = err instanceof Error ? err.message.replace(/^JSON\.parse: /, "").slice(0, 160) : "";
    throw new Error(`The ${box} are not valid JSON${why ? `: ${why}` : ""}. Check the commas, brackets and double quotes.`);
  }
}
