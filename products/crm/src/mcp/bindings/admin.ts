import type { CrmWriteLayer } from "../server";
import { typedStage, type WriteCaller } from "./kit";
import { db } from "@/db/client";
import { writeAudit } from "@/modules/activities/service";
import { teamRoster } from "@/modules/access/roster";
import { listPendingInvites } from "@/modules/auth/members";
import { withRuleState } from "@/modules/automations/rule-state";
import { createRule, deleteRule, listRules, ruleInputSchema, setRuleEnabled, updateRule } from "@/modules/automations/service";
import { listBrands, updateBrand } from "@/modules/brands/service";
import { listJobs } from "@/modules/jobs/read";
import { retryJob } from "@/modules/jobs/service";
import { describePaperTemplate } from "@/modules/paper/templates";
import { listPartnerPortalAccounts } from "@/modules/partners/portal-accounts";
import { StageError, addStage, archivePipeline, archiveStage, createPipeline, duplicatePipeline, getStage, moveStage, removeStage, renamePipeline, renameStage, setPulseHandoffStage, setStageProbability, stageSlug, updateStage } from "@/modules/pipelines/service";
import { portalColour } from "@/modules/portal/accent";
import { refuseUnreadableTemplates, setSetting } from "@/modules/settings/registry";
import { setCallTarget, setTarget } from "@/modules/targets/service";

/** Double-gated: buildServer registers them only for an admin key, and each binding refuses a member too. */
export function adminBindings({ actorUserId, adminOnly }: WriteCaller) {
  return {
    listTeamRoles: () =>
      adminOnly(() => teamRoster(db)),
    listBrands: () =>
      adminOnly(async () => {
        const rows = await listBrands(db);
        const colour = await portalColour(rows[0]);
        return rows.map((row, i) => (i === 0 ? { ...row, portalColour: colour } : row));
      }),
    updateBrand: async (input) =>
      adminOnly(async () => {
        const { brandId, ...patch } = input;
        await db.transaction((tx) => updateBrand(tx, brandId, patch, actorUserId));
        return { ok: true as const };
      }),
    listPartnerPortalAccounts: (input) =>
      adminOnly(() => listPartnerPortalAccounts(db, input.partnerId)),
    listPendingInvites: () => adminOnly(() => listPendingInvites(db)),
    listJobs: (input) =>
      adminOnly(() =>
        listJobs(db, {
          status: input.status as never,
          limit: input.limit,
          offset: input.offset,
        }),
      ),
    retryJob: (input) =>
      adminOnly(async () => {
        return db.transaction(async (tx) => {
          const job = await retryJob(tx, input.id);
          const eventId = typeof job.payload.eventId === "string" ? job.payload.eventId : null;
          await writeAudit(tx, {
            actorUserId,
            // Kept though any kind can be retried: renaming would split this event across two action names in an
            // append-only log.
            action: "pulse.job_retried",
            entityType: "job",
            entityId: job.id,
            after: { kind: job.kind, eventId },
          });
          return { ok: true as const, eventId };
        });
      }),
    describePaperTemplate: (input) =>
      adminOnly(() => describePaperTemplate(input.templateId)),
    setStageProbability: (input) =>
      adminOnly(async () => {
        // The service writes the audit row, so none is written here.
        return db.transaction(async (tx) => {
          await setStageProbability(tx, input.stageId, input.probability, actorUserId);
          return { ok: true as const };
        });
      }),
    renamePipeline: async (input) =>
      adminOnly(async () => {
        // The service writes the audit row and refuses a blank or unknown one.
        return db.transaction(async (tx) => {
          await renamePipeline(tx, input.pipelineId, input.name, actorUserId);
          return { ok: true as const };
        });
      }),
    renameStage: async (input) =>
      adminOnly(async () => {
        return db.transaction(async (tx) => {
          if (!(await getStage(tx, input.stageId))) throw new StageError("That stage no longer exists.");
          await renameStage(tx, input.stageId, input.name);
          await writeAudit(tx, {
            actorUserId,
            action: "stage.renamed",
            entityType: "pipeline_stage",
            entityId: input.stageId,
            after: { name: input.name },
          });
          return { ok: true as const };
        });
      }),
    addStage: async (input) =>
      adminOnly(async () => {
        const slug = stageSlug(input.name);
        if (!slug) throw new StageError("A stage name needs at least one letter or digit.");
        return db.transaction(async (tx) => {
          const id = await addStage(tx, input.pipelineId, { name: input.name, slug, isWon: input.role === "won", isLost: input.role === "lost" });
          // `addStage` suffixes a slug the pipeline already has ("negotiation-2").
          const added = (await getStage(tx, id))?.slug ?? slug;
          await writeAudit(tx, {
            actorUserId,
            action: "stage.added",
            entityType: "pipeline_stage",
            entityId: id,
            after: { name: input.name, slug: added, pipelineId: input.pipelineId },
          });
          // An open stage's role goes through the service that refuses a bad one.
          if (input.role && input.role !== "won" && input.role !== "lost") await updateStage(tx, id, { role: input.role }, actorUserId);
          return { stageId: id, slug: added };
        });
      }),
    // The service writes the audit row and every refusal.
    updateStage: async (input) =>
      adminOnly(async () => {
        await db.transaction((tx) =>
          updateStage(tx, input.stageId, { color: input.color, rottingDays: input.rottingDays, role: input.role, needsCompany: input.needsCompany }, actorUserId),
        );
        return { ok: true as const };
      }),
    // The service writes the audit row and every refusal, except the wording for a name that is not there
    // (`typedStage`).
    moveStage: async (input) =>
      adminOnly(async () => {
        const first = await db.transaction((tx) => moveStage(tx, input, actorUserId)).catch(typedStage(input));
        // Where every opportunity that names no stage now starts, said in the result: the description is cached
        // until the client reconnects.
        return first
          ? { ok: true as const, newFirstStage: { slug: first.slug, name: first.name } }
          : { ok: true as const };
      }),
    removeStage: async (input) =>
      adminOnly(async () => {
        await db.transaction((tx) => removeStage(tx, input, actorUserId)).catch(typedStage(input));
        return { ok: true as const };
      }),
    // The services write the audit rows and every refusal.
    archiveStage: async (input) =>
      adminOnly(async () => {
        const { moved } = await db
          .transaction((tx) => archiveStage(tx, input, actorUserId))
          .catch(typedStage(input));
        return { ok: true as const, moved };
      }),
    createPipeline: async (input) =>
      adminOnly(async () => {
        const pipeline = await db.transaction((tx) => createPipeline(tx, input, actorUserId));
        return { pipelineId: pipeline.id, slug: pipeline.slug };
      }),
    duplicatePipeline: async (input) =>
      adminOnly(async () => {
        const pipeline = await db.transaction((tx) => duplicatePipeline(tx, input, actorUserId));
        return { pipelineId: pipeline.id, slug: pipeline.slug };
      }),
    archivePipeline: async (input) =>
      adminOnly(async () => {
        await db.transaction((tx) => archivePipeline(tx, input.pipelineId, actorUserId));
        return { ok: true as const };
      }),
    setPulseHandoffStage: (input) =>
      adminOnly(async () => {
        return db.transaction(async (tx) => {
          await setPulseHandoffStage(tx, input.pipelineId, input.stageId);
          await writeAudit(tx, {
            actorUserId,
            action: "pipeline.pulse_handoff_stage_changed",
            entityType: "pipeline",
            entityId: input.pipelineId,
            after: { stageId: input.stageId },
          });
          return { ok: true as const };
        });
      }),
    setSetting: async (input) =>
      adminOnly(async () => {
        // Corsac is asked before the transaction opens, never inside it.
        await refuseUnreadableTemplates(db, input.key, input.value);
        await db.transaction((tx) => setSetting(tx, input.key, input.value, actorUserId));
        return { ok: true as const };
      }),
    listAutomations: () =>
      adminOnly(async () => withRuleState(db, await listRules(db))),
    createAutomation: (input) =>
      adminOnly(async () => {
        const parsed = ruleInputSchema.parse(input); // Validate before opening a transaction.
        return db.transaction(async (tx) => {
          const ruleId = await createRule(tx, parsed);
          await writeAudit(tx, {
            actorUserId,
            action: "rule.created",
            entityType: "automation_rule",
            entityId: ruleId,
            after: { name: parsed.name, trigger: parsed.trigger },
          });
          return { ruleId };
        });
      }),
    updateAutomation: (input) =>
      adminOnly(async () => {
        const { id, ...rest } = input;
        const parsed = ruleInputSchema.parse(rest);
        return db.transaction(async (tx) => {
          const ok = await updateRule(tx, id, parsed);
          if (ok)
            await writeAudit(tx, {
              actorUserId,
              action: "rule.updated",
              entityType: "automation_rule",
              entityId: id,
              after: { name: parsed.name, trigger: parsed.trigger },
            });
          return { ok };
        });
      }),
    setAutomationEnabled: (input) =>
      adminOnly(async () => {
        return db.transaction(async (tx) => {
          await setRuleEnabled(tx, input.id, input.enabled);
          await writeAudit(tx, {
            actorUserId,
            action: "rule.updated",
            entityType: "automation_rule",
            entityId: input.id,
            after: { enabled: input.enabled },
          });
          return { ok: true as const };
        });
      }),
    deleteAutomation: (input) =>
      adminOnly(async () => {
        return db.transaction(async (tx) => {
          const ok = await deleteRule(tx, input.id);
          if (ok)
            await writeAudit(tx, {
              actorUserId,
              action: "rule.deleted",
              entityType: "automation_rule",
              entityId: input.id,
            });
          return { ok };
        });
      }),
    setCallTarget: (input) =>
      adminOnly(() =>
        db.transaction(async (tx) => {
          const r = await setCallTarget(tx, input);
          await writeAudit(tx, {
            actorUserId,
            action: "call_target.set",
            entityType: "call_target",
            entityId: r.targetId,
            after: { ownerId: input.ownerId ?? null, period: input.period, calls: input.calls },
          });
          return r;
        }),
      ),
    setTarget: (input) =>
      adminOnly(async () => {
        return db.transaction(async (tx) => {
          const r = await setTarget(tx, input);
          await writeAudit(tx, {
            actorUserId,
            action: "target.set",
            entityType: "sales_target",
            entityId: r.targetId,
            after: {
              ownerId: input.ownerId ?? null,
              period: input.period,
              periodStart: input.periodStart,
              targetValueCentimes: input.targetValueCentimes,
              currency: input.currency,
              ...(input.measure !== undefined ? { measure: input.measure, targetValue: input.targetValue } : {}),
            },
          });
          return r;
        });
      }),
  } satisfies Partial<CrmWriteLayer>;
}

