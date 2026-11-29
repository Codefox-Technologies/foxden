import { ToolInputError } from "../errors";
import type { CrmWriteLayer } from "../server";
import { acquisitionOn, type WriteCaller } from "./kit";
import { parseBusinessInstant } from "@/common/business-days";
import { db } from "@/db/client";
import { peopleChangeRefusal } from "@/modules/access/people-from-admin";
import { archiveCampaign, deleteCampaignPermanently, setCampaignSignalPacks } from "@/modules/acquisition/service";
import { writeAudit } from "@/modules/activities/service";
import { MembershipError, revokeInvite } from "@/modules/auth/members";
import { setUserDisabled } from "@/modules/auth/service";
import { CompanyError, deleteCompany, mergeCompanies } from "@/modules/companies/service";
import { archiveContact, unarchiveContact } from "@/modules/contacts/service";
import { setCustomValues } from "@/modules/custom-fields/service";
import { deleteDeal } from "@/modules/deals/service";
import { deleteConnection } from "@/modules/integrations/google/connection";
import { deleteConnection as deleteMicrosoftConnection } from "@/modules/integrations/microsoft/connection";
import { invalidateCachePrefix } from "@/modules/integrations/google/signals";
import { importPhotosFromConnected } from "@/modules/integrations/panels";
import { revokeApiKey } from "@/modules/mcp-keys/service";
import { markOpportunityMilestone, voidRow } from "@/modules/milestones/service";
import { newLeadAlertsFor, setMyNewLeadAlerts } from "@/modules/notifications/service";
import { advancePartnerLeadStatus, disqualifyPartnerLead, updatePartnerLead } from "@/modules/partner-leads/service";
import { setPortalAccountDisabled } from "@/modules/partners/portal-accounts";
import { updatePartner } from "@/modules/partners/service";
import { setTestRecord } from "@/modules/test-records/service";

/** Lifecycle: each binding calls what the UI action calls, behind the same guard. */
export function lifecycleBindings({ actorUserId, adminOnly, callerRole }: WriteCaller) {
  return {
    // --- Lifecycle: each binding calls what the UI action calls, behind the same guard ---
    // People managed in Codefox Admin: both refuse with the screen's sentence; the two lists still answer.
    setUserDisabled: (input) =>
      adminOnly(async () => {
        const managed = peopleChangeRefusal();
        if (managed) throw new ToolInputError(managed);
        try {
          await setUserDisabled(db, actorUserId, input.userId, input.disabled);
        } catch (e) {
          // The UI shows the refusal as a sentence; an agent gets the reason.
          if (e instanceof MembershipError) return { ok: false, error: e.reason };
          throw e;
        }
        return { ok: true };
      }),
    revokeInvite: (input) =>
      adminOnly(async () => {
        const managed = peopleChangeRefusal();
        if (managed) throw new ToolInputError(managed);
        await revokeInvite(db, actorUserId, input.inviteId);
        return { ok: true as const };
      }),
    // Own keys only: revokeApiKey matches on the caller's user id, as the UI does.
    revokeMcpKey: (input) =>
      db.transaction(async (tx) => {
        const revoked = await revokeApiKey(tx, actorUserId, input.keyId);
        if (revoked) {
          await writeAudit(tx, {
            actorUserId,
            action: "mcp_key.revoked",
            entityType: "mcp_api_key",
            entityId: input.keyId,
          });
        }
        return { ok: revoked };
      }),
    archiveContact: async (input) => {
      await db.transaction((tx) => archiveContact(tx, input.contactId, actorUserId));
      return { ok: true as const };
    },
    unarchiveContact: async (input) => {
      await db.transaction((tx) => unarchiveContact(tx, input.contactId, actorUserId));
      return { ok: true as const };
    },
    setMyAlerts: async ({ newLeads }) =>
      newLeads === undefined
        ? newLeadAlertsFor(db, actorUserId)
        : db.transaction((tx) => setMyNewLeadAlerts(tx, actorUserId, newLeads)),
    archiveCampaign: (input) =>
      adminOnly(async () => {
        await db.transaction((tx) => archiveCampaign(tx, input.campaignId, actorUserId));
        return { ok: true as const };
      }),
    setCampaignSignalPacks: ({ campaignId, signalPacks, acceptAs }) =>
      adminOnly(async () => {
        acquisitionOn();
        if (!signalPacks && !acceptAs) throw new ToolInputError("Send signalPacks, acceptAs or both; nothing was changed.");
        return db.transaction((tx) => setCampaignSignalPacks(tx, campaignId, signalPacks, actorUserId, acceptAs));
      }),
    deleteCampaign: (input) =>
      adminOnly(async () => {
        try {
          const summary = await db.transaction((tx) =>
            deleteCampaignPermanently(tx, input.campaignId, actorUserId),
          );
          return { ok: true, summary };
        } catch (error) {
          const code = error instanceof Error ? error.message : "";
          if (code === "campaign_not_found" || code === "campaign_has_active_run") {
            return { ok: false, error: code };
          }
          throw error;
        }
      }),
    updatePartnerLead: async (input) => {
      const { partnerLeadId, customFields, ...patch } = input;
      await db.transaction(async (tx) => {
        if (!customFields || Object.values(patch).some((v) => v !== undefined)) await updatePartnerLead(tx, partnerLeadId, patch, actorUserId);
        if (customFields) await setCustomValues(tx, { entity: "partner_lead", recordId: partnerLeadId, values: customFields, actorUserId });
      });
      return { ok: true as const };
    },
    advancePartnerLeadStatus: async (input) => {
      await db.transaction((tx) => advancePartnerLeadStatus(tx, { ...input, actorUserId }));
      return { ok: true as const };
    },
    disqualifyPartnerLead: async (input) => {
      await db.transaction((tx) =>
        disqualifyPartnerLead(tx, {
          partnerLeadId: input.partnerLeadId,
          reason: input.reason ?? null,
          actorUserId,
        }),
      );
      return { ok: true as const };
    },
    removePartnerAgreementFile: async (input) => {
      await db.transaction((tx) =>
        updatePartner(
          tx,
          input.partnerId,
          {
            agreementFileName: null,
            agreementStoredName: null,
            agreementContentType: null,
            agreementSizeBytes: null,
          },
          actorUserId,
        ),
      );
      return { ok: true as const };
    },
    // The service refuses a non-admin itself; adminOnly is the registration's twin.
    setPortalAccountDisabled: (input) =>
      adminOnly(() =>
        db.transaction((tx) => setPortalAccountDisabled(tx, input, { userId: actorUserId, role: callerRole })),
      ),
    disconnectGoogle: async () => {
      await db.transaction((tx) => deleteConnection(tx, actorUserId));
      invalidateCachePrefix(`signals:${actorUserId}:`);
      return { ok: true as const };
    },
    disconnectMicrosoft: async () => {
      await db.transaction((tx) => deleteMicrosoftConnection(tx, actorUserId));
      invalidateCachePrefix(`ms-signals:${actorUserId}:`);
      return { ok: true as const };
    },
    fillContactPhotos: () => importPhotosFromConnected(actorUserId),
    // Admin-only, like the other bindings from the same settings page
    // (set_setting company_match_threshold / addCompanyAlias / removeCompanyAlias) and like
    // the screen itself. It repoints six tables and then DELETEs the folded
    // company rows; its own description says it cannot be undone. It once shipped
    // in the all-user block by mistake, which made it the one destructive admin
    // operation in Fennec reachable with a member's key — and any member can
    // mint one, since createMcpKeyAction is requireUser.
    mergeCompanies: (input) =>
      adminOnly(() =>
        db
          .transaction((tx) => mergeCompanies(tx, input, actorUserId))
          // A refused merge's message is the answer: which company to keep, or
          // that they cannot be merged. Returned as { ok: false } like before.
          .catch((e: unknown) => {
            if (e instanceof CompanyError) return { ok: false, error: e.message };
            throw e;
          }),
      ),
    // Admin-only, like the toggle on the three record pages (requireAdmin): the
    // flag takes a record out of every number, so a member's key cannot hide one.
    setTestRecord: (input) => adminOnly(() => db.transaction((tx) => setTestRecord(tx, input, actorUserId))),
    // Admin-only, like the opportunity page's Delete (requireAdmin).
    deleteDeal: ({ dealId }) =>
      adminOnly(async () => ({
        ok: true as const,
        ...(await db.transaction((tx) => deleteDeal(tx, { dealId, actorUserId }))),
      })),
    // Admin-only, like the company page's Delete (requireAdmin). A refusal is the
    // service's sentence, so the agent learns what still stands on the company.
    deleteCompany: ({ companyId }) =>
      adminOnly(async () => {
        try {
          await db.transaction((tx) => deleteCompany(tx, { companyId, actorUserId }));
        } catch (e) {
          if (e instanceof CompanyError) throw new ToolInputError(e.message);
          throw e;
        }
        return { ok: true as const };
      }),
    // Anyone who can edit the opportunity, like the Milestones box's buttons.
    markOpportunityMilestone: ({ dealId, step, happenedAt }) => {
      const at = parseBusinessInstant(happenedAt, "start");
      if (!at) {
        throw new ToolInputError(`"${happenedAt}" is not a date: send YYYY-MM-DD, YYYY-MM-DDTHH:MM or an ISO timestamp with an offset.`);
      }
      return db.transaction((tx) => markOpportunityMilestone(tx, { dealId, step, happenedAt: at }, actorUserId));
    },
    // Admin-only, like the Void action on the company page: a voided row stops
    // counting in every number.
    voidMilestone: ({ milestoneId, reason }) =>
      adminOnly(() => db.transaction((tx) => voidRow(tx, { id: milestoneId, reason }, actorUserId))),
  } satisfies Partial<CrmWriteLayer>;
}

