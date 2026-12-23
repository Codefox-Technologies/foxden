import { runPeopleSync } from "@/lib/access/people-from-admin";
import { runCampaignStart } from "@/lib/campaigns/fanout";
import { runSendBatch } from "@/lib/campaigns/send";
import { runCampaignTick } from "@/lib/campaigns/tick";
import { getDb } from "@/lib/db/client";
import { runContactChange } from "@/lib/audience/bulk";
import { failImport, runImportPage, runImportSweep } from "@/lib/audience/imports";
import { runSegmentCounts } from "@/lib/audience/segments";
import { runDailyDomainChecks } from "@/lib/mail/domains";
import { runTrackingSweep } from "@/lib/tracking/sweep";
import { runConfirmMail, runSignupSweep } from "@/lib/forms/mail";
import { runPampasSyncJob } from "@/lib/forms/pampas-make";
import { dropInvite } from "@/lib/feedback/referral-links";
import { runFennecMirror, runFennecReport } from "@/lib/fennec/link";
import { runHousekeeping } from "@/lib/ops/housekeeping";
import { runDestinationsTick, sendDuePosts } from "@/lib/destinations/posts";
import type { Area } from "@/lib/areas";
import { journeysJobs } from "@/lib/journeys/jobs";
import { pagesJobs } from "@/lib/pages/jobs";
import { socialJobs } from "@/lib/social/jobs";
import { studioJobs } from "@/lib/studio/jobs";
import { listeningJobs } from "@/lib/listening/jobs";
import { revenueJobs } from "@/lib/revenue/jobs";
import { blogJobs } from "@/lib/blog/jobs";
import { paidJobs } from "@/lib/paid/jobs";
import { deliveryJobs } from "@/lib/delivery/jobs";
import { analyticsJobs } from "@/lib/analytics/jobs";
import { scoringJobs } from "@/lib/scoring/jobs";
import { outboundJobs } from "@/lib/outbound/jobs";
import { feedbackJobs } from "@/lib/feedback/jobs";
import { suiteEventsJobs } from "@/lib/suite-events/jobs";
import { languagesJobs } from "@/lib/languages/jobs";
import type { AreaJob } from "./area";
import { registerHandler } from "./handlers";

export const AREA_JOBS: Readonly<Record<Exclude<Area, "compliance" | "reports" | "plans">, readonly AreaJob[]>> = {
  journeys: journeysJobs,
  pages: pagesJobs,
  studio: studioJobs,
  social: socialJobs,
  listening: listeningJobs,
  revenue: revenueJobs,
  blog: blogJobs,
  paid: paidJobs,
  emails: [],
  delivery: deliveryJobs,
  analytics: analyticsJobs,
  scoring: scoringJobs,
  outbound: outboundJobs,
  feedback: feedbackJobs,
  languages: languagesJobs,
};
export const PIECE_JOBS: readonly AreaJob[] = [...suiteEventsJobs];
const areaJobs = (): AreaJob[] => [...Object.values(AREA_JOBS).flat(), ...PIECE_JOBS];

/** Registers every job handler Growth knows. Called once by the worker at boot, never at import time. */
export function registerAllHandlers(): void {
  registerHandler("people.sync_from_admin", async (_payload, job) => {
    await runPeopleSync(job.id);
  });
  registerHandler("import.run", async (payload, job) => {
    const importId = String(payload.importId);
    try {
      await runImportPage(importId, Number(payload.from));
    } catch (err) {
      if (job.attempts >= job.maxAttempts) await failImport(importId);
      throw err;
    }
  });
  // A page that throws is retried from the same row; on its last attempt the import is marked failed, and what it had
  // written stays.
  registerHandler("contacts.change", async (payload) => {
    await runContactChange(String(payload.changeId));
  });
  registerHandler("imports.sweep", async (_payload, job) => {
    await runImportSweep(getDb(), job.id);
  });
  registerHandler("segments.refresh_counts", async (_payload, job) => {
    await runSegmentCounts(job.id);
  });
  registerHandler("domains.check_daily", async (_payload, job) => {
    await runDailyDomainChecks(job.id);
  });
  registerHandler("campaign.start", async (payload) => {
    await runCampaignStart(getDb(), String(payload.campaignId));
  });
  // A send whose chain of jobs died is started again.
  registerHandler("campaigns.tick", async (_payload, job) => {
    await runCampaignTick(getDb(), job.id);
  });
  registerHandler("tracking.sweep_daily", async (_payload, job) => {
    await runTrackingSweep(getDb(), job.id);
  });
  registerHandler("forms.confirm_mail", async (payload) => {
    await runConfirmMail(getDb(), String(payload.signupId));
  });
  registerHandler("forms.sweep", async (_payload, job) => {
    await runSignupSweep(getDb(), job.id);
  });
  registerHandler("forms.pampas_sync", async (_payload, job) => {
    await runPampasSyncJob(getDb(), job.id, true);
  });
  registerHandler("forms.pampas_sync_now", async (_payload, job) => {
    await runPampasSyncJob(getDb(), job.id, false);
  });
  // Asked for before invitations stopped: never sent, and its address not kept.
  registerHandler("referrals.invite_mail", async (payload) => {
    await dropInvite(getDb(), String(payload.inviteId));
  });
  registerHandler("fennec.mirror", async (payload, job) => {
    await runFennecMirror(job, payload.once === true);
  });
  registerHandler("fennec.report", async (payload, job) => {
    await runFennecReport(job, payload.once === true);
  });
  registerHandler("housekeeping.daily", async (_payload, job) => {
    await runHousekeeping(getDb(), job.id);
  });
  registerHandler("destinations.send", async (payload) => {
    await sendDuePosts(String(payload.destinationId));
  });
  registerHandler("destinations.tick", async (_payload, job) => {
    await runDestinationsTick(job.id);
  });
  registerSendingHandlers();
  for (const job of areaJobs()) registerHandler(job.kind, (payload, row) => job.run(payload, row));
}

export async function bootAreaJobs(): Promise<void> {
  for (const job of areaJobs()) await job.boot?.(getDb());
}

export function registerSendingHandlers(): void {
  registerHandler("campaign.send_batch", async (payload, job) => {
    await runSendBatch(getDb(), { campaignId: String(payload.campaignId), chain: Number(payload.chain) }, job.id);
  });
}
