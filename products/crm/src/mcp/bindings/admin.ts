import type { CrmWriteLayer } from "../server";
import { typedStage, type WriteCaller } from "./kit";
import { db } from "@/db/client";
import { teamRoster } from "@/modules/access/roster";
import { writeAudit } from "@/modules/activities/service";
import { listPendingInvites } from "@/modules/auth/members";
import { listUsers } from "@/modules/auth/service";
import { paperReach, withPaperState } from "@/modules/automations/paper-rules";
import { createRule, deleteRule, listRules, ruleInputSchema, setRuleEnabled, updateRule } from "@/modules/automations/service";
import { listBrands, updateBrand } from "@/modules/brands/service";
import { addCompanyAlias, removeCompanyAlias } from "@/modules/contacts/service";
import { autoKeepReason, checkGmailStatus, direction, isResidue, listSyncedEmails } from "@/modules/integrations/google/residue";
import { getJob, listJobs } from "@/modules/jobs/read";
import { retryJob } from "@/modules/jobs/service";
import { fennecGatewayClient } from "@/modules/llm/gateway-node";
import { pushSubscriptionCounts } from "@/modules/notifications/service";
import { kindLine, paperKindLabel } from "@/modules/paper/kinds";
import { draftSubject, subjectSources } from "@/modules/paper/subject";
import { describePaperTemplate } from "@/modules/paper/templates";
import { listPartnerPortalAccounts } from "@/modules/partners/portal-accounts";
import { StageError, addStage, archivePipeline, archiveStage, createPipeline, duplicatePipeline, getStage, moveStage, removeStage, renamePipeline, renameStage, setPulseHandoffStage, setStageProbability, stageSlug, updateStage } from "@/modules/pipelines/service";
import { portalColour } from "@/modules/portal/accent";
import { createSequence, updateSequence } from "@/modules/sequences/service";
import { refuseUnreadableTemplates, setSetting } from "@/modules/settings/registry";
import { setCallTarget, setTarget } from "@/modules/targets/service";

/** Admin-only surfaces, double-gated: buildServer registers them only for an admin key, and each binding refuses a member too. */
export function adminBindings({ actorUserId, adminOnly }: WriteCaller) {
  return {
    // --- Admin-only surfaces (double-gated: buildServer only registers
    //     these for an admin key; these bindings also refuse a non-admin). ---
    listTeamRoles: () =>
      adminOnly(() => teamRoster(db)),
    listBrands: () =>
      adminOnly(async () => {
        // The oldest brand is the portal's (PART-15): its colour, and whether the portal wears it.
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
    getJob: (input) =>
      adminOnly(() => getJob(db, input.id)),
    describePaperTemplate: (input) =>
      adminOnly(() => describePaperTemplate(input.templateId)),
    previewPaperSubject: async (input) =>
      adminOnly(async () => {
        const sources = await subjectSources(db, input.dealId);
        const result = await draftSubject(
          await kindLine(db, input.dealId, input.kind),
          sources,
          fennecGatewayClient(),
          undefined,
          await paperKindLabel(db, input.kind, input.dealId),
          actorUserId,
        );
        return {
          ...result,
          sources: sources.map((s) => ({ id: s.id, occurredAt: s.occurredAt, characters: s.text.length })),
        };
      }),
    pushReach: async () =>
      adminOnly(async () => {
        const [team, counts] = await Promise.all([listUsers(db), pushSubscriptionCounts(db)]);
        // The agent has no browser to subscribe, so it would only ever read
        // as somebody unreachable.
        return team
          .filter((u) => u.disabledAt === null && u.kind === "person")
          .map((u) => ({
            userId: u.id,
            name: u.name ?? u.email,
            devices: counts.get(u.id) ?? 0,
            reachable: (counts.get(u.id) ?? 0) > 0,
          }));
      }),
    listSyncedEmails: async (input) =>
      adminOnly(async () => {
        // The newest SYNCED_EMAIL_LIMIT rows, not the whole ledger — this read is
        // not exhaustive, and `check` fans out one Gmail call per row it returns.
        const { rows, total } = await listSyncedEmails(db);
        const status = input.check ? await checkGmailStatus(db, rows) : null;
        return rows.map((row) => ({
          ledgerId: row.ledgerId,
          contactId: row.contactId,
          contactName: row.contactName,
          mailbox: row.mailbox,
          subject: row.title,
          occurredAt: row.occurredAt.toISOString(),
          direction: direction(row),
          source: row.source,
          keepReason: autoKeepReason(row),
          provider: row.provider,
          gmail: status?.get(row.ledgerId) ?? null,
          // The same verdict the settings page's one-press select uses, so a
          // model reading this and a person reading that screen are looking at
          // one rule rather than each re-deriving it. Always false without
          // `check` — there is no Gmail answer to compose with.
          residue: isResidue(row, status?.get(row.ledgerId)),
          // Carried on every row so a model reading the result cannot mistake a
          // capped page for the whole ledger.
          ledgerTotal: total,
        }));
      }),
    retryJob: (input) =>
      adminOnly(async () => {
        return db.transaction(async (tx) => {
          const job = await retryJob(tx, input.id);
          const eventId = typeof job.payload.eventId === "string" ? job.payload.eventId : null;
          await writeAudit(tx, {
            actorUserId,
            // Kept as-is now that any kind can be retried: renaming it would split
            // this event across two action names in an append-only log.
            action: "pulse.job_retried",
            entityType: "job",
            entityId: job.id,
            after: { kind: job.kind, eventId },
          });
          return { ok: true as const, eventId };
        });
      }),
    setStageProbability: (input) =>
      adminOnly(async () => {
        // The audit row is written by the service, which is also where the
        // won/lost invariants live — so the tool and the settings form cannot
        // come to different conclusions about what a stage weight may be.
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
    // The same two writes Settings → Pipelines makes, with the same audit rows
    // (settings/actions.ts updateStageAction / addStageAction).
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
          // An open stage's role through the service that refuses a bad one (DEAL-15).
          if (input.role && input.role !== "won" && input.role !== "lost") await updateStage(tx, id, { role: input.role }, actorUserId);
          return { stageId: id, slug: added };
        });
      }),
    // The stage edit popup's colour and days (updateStageAction); the service
    // writes the audit row and every refusal.
    updateStage: async (input) =>
      adminOnly(async () => {
        await db.transaction((tx) =>
          updateStage(tx, input.stageId, { color: input.color, rottingDays: input.rottingDays, role: input.role, needsCompany: input.needsCompany }, actorUserId),
        );
        return { ok: true as const };
      }),
    // The ⋯ menu's two on Settings → Pipelines (moveStageAction /
    // removeStageAction). The service writes the audit row and every refusal,
    // except the wording for a name that is not there (`typedStage`).
    moveStage: async (input) =>
      adminOnly(async () => {
        const first = await db.transaction((tx) => moveStage(tx, input, actorUserId)).catch(typedStage(input));
        // Where every opportunity that names no stage now starts, said in the
        // result: the description is cached until the client reconnects.
        return first
          ? { ok: true as const, newFirstStage: { slug: first.slug, name: first.name } }
          : { ok: true as const };
      }),
    removeStage: async (input) =>
      adminOnly(async () => {
        await db.transaction((tx) => removeStage(tx, input, actorUserId)).catch(typedStage(input));
        return { ok: true as const };
      }),
    // Settings → Pipelines' archive dialog and its New pipeline, Duplicate and
    // Archive pipeline. The services write the audit rows and every refusal.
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
        // Corsac is asked about a paper template before the transaction opens, never inside it.
        await refuseUnreadableTemplates(db, input.key, input.value);
        await db.transaction((tx) => setSetting(tx, input.key, input.value, actorUserId));
        return { ok: true as const };
      }),
    addCompanyAlias: async (input) =>
      adminOnly(async () => {
        return db.transaction((tx) => addCompanyAlias(tx, input, actorUserId));
      }),
    removeCompanyAlias: async (input) =>
      adminOnly(async () => {
        await db.transaction((tx) => removeCompanyAlias(tx, input, actorUserId));
        return { ok: true as const };
      }),
    listAutomations: () =>
      adminOnly(async () => withPaperState(await listRules(db), paperReach())),
    createSequence: ({ brandId, ...input }) =>
      adminOnly(async () => {
        const { id, slug } = await db.transaction((tx) => createSequence(tx, actorUserId, { brandId, ...input }));
        return { sequenceId: id, slug };
      }),
    updateSequence: ({ id, ...input }) =>
      adminOnly(async () => {
        await db.transaction((tx) => updateSequence(tx, actorUserId, id, input));
        return { ok: true as const };
      }),
    createAutomation: (input) =>
      adminOnly(async () => {
        const parsed = ruleInputSchema.parse(input); // validate before opening a tx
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

