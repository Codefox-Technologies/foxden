"use server";
import { seesTeam } from "@/modules/auth/sees-team";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { requireAdmin, requireUser } from "@/lib/session";
import {
  acceptProspect,
  assertProspectAccess,
  assignProspect,
  convertProspect,
  dismissProspect,
} from "@/modules/acquisition/lifecycle";
import {
  archiveCampaign,
  assertSourcesEnabled,
  createV2Campaign,
  deleteCampaignPermanently,
  setCampaignSignalPacks,
  updateV2Campaign,
} from "@/modules/acquisition/service";
import { currentCampaignRevision } from "@/modules/acquisition/repository";
import { acquisitionV2CampaignInputSchema } from "@/modules/acquisition/validation";
import { actionError, type ActionState } from "@codefox/shared/http/action";

function list(value: FormDataEntryValue | null): string[] {
  return String(value ?? "")
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** The packs editor's JSON; anything else is no packs, which the schema refuses in words. */
function jsonField(value: FormDataEntryValue | null): unknown {
  try {
    return JSON.parse(String(value ?? "[]"));
  } catch {
    return [];
  }
}

export async function saveCampaignAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireAdmin();
  const selectedSources = formData.getAll("sourceKeys").map(String);
  try {
    assertSourcesEnabled(selectedSources);
  } catch (error) {
    return actionError(error, "One or more selected source adapters are disabled.");
  }
  const parsed = acquisitionV2CampaignInputSchema.safeParse({
    name: formData.get("name"),
    description: formData.get("description") || undefined,
    brandId: formData.get("brandId"),
    targetPipelineId: formData.get("targetPipelineId"),
    defaultOwnerId: formData.get("defaultOwnerId") || undefined,
    acceptAs: formData.get("acceptAs") || undefined,
    market: {
      countries: list(formData.get("marketCountries")),
      regions: list(formData.get("marketRegions")),
      salesLanguage: formData.get("salesLanguage") || "en",
      timezones: list(formData.get("timezones")),
      minCompanySize: Number(formData.get("minCompanySize") || 1),
      maxCompanySize: Number(formData.get("maxCompanySize") || 20),
      segment: formData.get("segment") || "core",
    },
    // The ICP chips are gone (PART-02): nothing read them. The packs are what scores.
    icp: {},
    signalPacks: jsonField(formData.get("signalPacks")),
    sources: selectedSources.map((sourceType) => ({
      sourceType,
      enabled: true,
      perRunRequestLimit: Number(formData.get(`sourceRunBudget:${sourceType}`) || (sourceType === "linkedin_jobs" ? 20 : 50)),
      dailyRequestLimit: Number(formData.get(`sourceDailyBudget:${sourceType}`) || (sourceType === "linkedin_jobs" ? 200 : 500)),
    })),
    eligibility: {
      requiredGroups: [],
      anyGroups: [],
      excludedGroups: [],
      minimumIdentityConfidence: formData.get("minimumIdentityConfidence") || "corroborated",
      maximumEvidenceAgeDays: Number(formData.get("maximumEvidenceAgeDays") || 30),
    },
    scoring: {
      version: 2,
      weights: {
        accountFit: Number(formData.get("weightAccountFit") || 25),
        painIntent: Number(formData.get("weightPainIntent") || 30),
        timingMomentum: Number(formData.get("weightTimingMomentum") || 20),
        technicalFit: Number(formData.get("weightTechnicalFit") || 15),
        engagement: Number(formData.get("weightEngagement") || 10),
      },
    },
    decision: {
      readyThreshold: Number(formData.get("readyThreshold") || 80),
      reviewThreshold: Number(formData.get("reviewThreshold") || 60),
      dailyCap: Number(formData.get("dailyCap") || 10),
      reviewSampleRate: Number(formData.get("reviewSampleRate") || 0.1),
      dryRun: formData.get("dryRun") === "on",
    },
    cadenceMinutes: Number(formData.get("cadenceMinutes") || 360),
    enabled: formData.get("enabled") === "on",
  });
  if (!parsed.success) {
    const t = await getTranslations("acquisition.campaigns");
    const message = parsed.error.issues[0]?.message;
    const translated = {
      search_terms_required: t("validationSearchTerms"),
      locations_required: t("validationLocations"),
      query_budget_exceeded: t("validationQueryBudget"),
      list_item_too_long: t("validationListItemTooLong"),
      list_too_many_items: t("validationListTooManyItems"),
    }[message ?? ""];
    return { error: translated ?? message ?? "Invalid campaign" };
  }
  const campaignId = String(formData.get("campaignId") ?? "");
  try {
    await db.transaction(async (tx) => {
      if (campaignId) await updateV2Campaign(tx, campaignId, parsed.data, user.id);
      else await createV2Campaign(tx, parsed.data, user.id);
    });
  } catch (error) {
    return actionError(error, "Could not save campaign");
  }
  revalidatePath("/acquisition");
  revalidatePath("/acquisition/campaigns");
  redirect("/acquisition/campaigns");
}

export async function archiveCampaignAction(campaignId: string): Promise<void> {
  const user = await requireAdmin();
  await db.transaction((tx) => archiveCampaign(tx, campaignId, user.id));
  revalidatePath("/acquisition/campaigns");
}

/**
 * The campaign card's one-click fix for a campaign whose job posts source has nothing to search (`searchesNoJobPosts`):
 * that pack's "The job posts source searches for this pack's terms", saved as a new revision as the form would.
 */
export async function searchJobPostsForPackAction(campaignId: string, packKey: string): Promise<void> {
  const user = await requireAdmin();
  await db.transaction(async (tx) => {
    const revision = await currentCampaignRevision(tx, campaignId);
    const packs = (revision?.signalPacks ?? []).filter((pack) => typeof pack === "object");
    if (!packs.some((pack) => pack.key === packKey)) throw new Error("Signal pack not found");
    await setCampaignSignalPacks(tx, campaignId, packs.map((pack) => (pack.key === packKey ? { ...pack, searchesJobs: true } : pack)), user.id);
  });
  revalidatePath("/acquisition/campaigns");
}

/**
 * Bound to the campaign by the card's ⋯ menu. The refusal comes back as the
 * sentence the menu's toast shows, so it is translated here.
 */
export async function deleteCampaignAction(campaignId: string): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    await db.transaction((tx) => deleteCampaignPermanently(tx, campaignId, user.id));
  } catch (error) {
    const code = error instanceof Error ? error.message : "campaign_delete_failed";
    const t = await getTranslations("acquisition.campaigns");
    if (code === "campaign_not_found") return { error: t("deleteNotFound") };
    if (code === "campaign_has_active_run") return { error: t("deleteActiveRun") };
    console.error("[acquisition] campaign delete failed", error);
    return { error: t("deleteFailed") };
  }
  revalidatePath("/acquisition");
  revalidatePath("/acquisition/campaigns");
  return {};
}

export async function acceptProspectAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const campaignProspectId = String(formData.get("campaignProspectId"));
  await db.transaction(async (tx) => {
    await assertProspectAccess(tx, campaignProspectId, user);
    await acceptProspect(tx, {
      campaignProspectId,
      actorUserId: user.id,
      selectedCompanyId: String(formData.get("selectedCompanyId") || "") || null,
      // An admin or a manager gives it to anyone; a member keeps it.
      ownerId:
        seesTeam(user)
          ? String(formData.get("ownerId") || "") || null
          : user.id,
      rejectionOverrideReason:
        String(formData.get("rejectionOverrideReason") || "") || undefined,
    });
  });
  revalidatePath(`/acquisition/${campaignProspectId}`);
  revalidatePath("/acquisition");
  revalidatePath("/tasks");
}

export async function dismissProspectAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const campaignProspectId = String(formData.get("campaignProspectId"));
  const reason = String(formData.get("reason") ?? "").trim();
  const category = String(formData.get("category") ?? "");
  if (!category) return;
  await db.transaction(async (tx) => {
    await assertProspectAccess(tx, campaignProspectId, user);
    await dismissProspect(tx, campaignProspectId, user.id, category, reason);
  });
  revalidatePath(`/acquisition/${campaignProspectId}`);
  revalidatePath("/acquisition");
}

/** Bound to the prospect by the page's owner menu; an empty id is nobody. */
export async function assignProspectAction(campaignProspectId: string, owner: string): Promise<{ error?: string }> {
  const user = await requireAdmin();
  const ownerId = owner || null;
  await db.transaction((tx) => assignProspect(tx, campaignProspectId, ownerId, user.id));
  revalidatePath(`/acquisition/${campaignProspectId}`);
  revalidatePath("/acquisition");
  return {};
}

export async function convertProspectAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const campaignProspectId = String(formData.get("campaignProspectId"));
  const contactId = String(formData.get("contactId") || "");
  if (!contactId) return;
  const converted = await db.transaction(async (tx) => {
    await assertProspectAccess(tx, campaignProspectId, user);
    return convertProspect(tx, { campaignProspectId, contactId, actorUserId: user.id });
  });
  redirect(converted.kind === "lead" ? `/leads/${converted.id}` : `/deals/${converted.id}`);
}
