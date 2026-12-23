import { and, eq, inArray } from "drizzle-orm";
import { createJobOutbox } from "@codefox/shared/jobs/outbox.ts";
import type { DbOrTx } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { JOURNEYS_JOB_KINDS, type JourneysChainKind } from "@/lib/journeys/job-kinds";
import { PAGES_JOB_KINDS, type PagesChainKind } from "@/lib/pages/job-kinds";
import { SOCIAL_JOB_KINDS, type SocialChainKind } from "@/lib/social/job-kinds";
import { STUDIO_JOB_KINDS, type StudioChainKind } from "@/lib/studio/job-kinds";
import { LISTENING_JOB_KINDS, type ListeningChainKind } from "@/lib/listening/job-kinds";
import { REVENUE_JOB_KINDS, type RevenueChainKind } from "@/lib/revenue/job-kinds";
import { BLOG_JOB_KINDS, type BlogChainKind } from "@/lib/blog/job-kinds";
import { PAID_JOB_KINDS, type PaidChainKind } from "@/lib/paid/job-kinds";
import { DELIVERY_JOB_KINDS, type DeliveryChainKind } from "@/lib/delivery/job-kinds";
import { ANALYTICS_JOB_KINDS, type AnalyticsChainKind } from "@/lib/analytics/job-kinds";
import { SCORING_JOB_KINDS, type ScoringChainKind } from "@/lib/scoring/job-kinds";
import { OUTBOUND_JOB_KINDS, type OutboundChainKind } from "@/lib/outbound/job-kinds";
import { FEEDBACK_JOB_KINDS, type FeedbackChainKind } from "@/lib/feedback/job-kinds";
import { SUITE_EVENTS_JOB_KINDS, type SuiteEventsChainKind } from "@/lib/suite-events/job-kinds";

/**
 * Growth's job kinds. A core feature adds its kind to `CORE_KINDS` and its handler in `./register.ts`; an area adds
 * its kinds in `lib/<area>/job-kinds.ts` and its handlers in `lib/<area>/jobs.ts`, never here. The `sender` worker
 * alone runs `campaign.send_batch`.
 */
const CORE_KINDS = [
  "people.sync_from_admin",
  "import.run",
  "imports.sweep",
  "contacts.change",
  "segments.refresh_counts",
  "domains.check_daily",
  "campaign.start",
  "campaign.send_batch",
  "campaigns.tick",
  "tracking.sweep_daily",
  "forms.confirm_mail",
  "forms.sweep",
  "forms.pampas_sync",
  "forms.pampas_sync_now",
  // A referrer's invitation to one friend `{ inviteId, name }`: none is queued any more, and one that waits sends nothing.
  "referrals.invite_mail",
  "fennec.mirror",
  "fennec.report",
  "housekeeping.daily",
  "destinations.send",
  "destinations.tick",
] as const;
export const JOB_KINDS = [
  ...CORE_KINDS,
  ...JOURNEYS_JOB_KINDS,
  ...PAGES_JOB_KINDS,
  ...STUDIO_JOB_KINDS,
  ...SOCIAL_JOB_KINDS,
  ...LISTENING_JOB_KINDS,
  ...REVENUE_JOB_KINDS,
  ...BLOG_JOB_KINDS,
  ...PAID_JOB_KINDS,
  ...DELIVERY_JOB_KINDS,
  ...ANALYTICS_JOB_KINDS,
  ...SCORING_JOB_KINDS,
  ...OUTBOUND_JOB_KINDS,
  ...FEEDBACK_JOB_KINDS,
  ...SUITE_EVENTS_JOB_KINDS,
] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export const SENDING_KINDS: readonly JobKind[] = ["campaign.send_batch"];
/**
 * The kinds the video lane runs and the main worker leaves to it: an upload may take many minutes, which no other job
 * waits behind.
 */
export const VIDEO_KINDS: readonly JobKind[] = ["post.publish_video"];
/** Each lane runs one, so two posts' uploads at the same time share it. */
export const VIDEO_LANES = 2;
/** Everything else, for the main worker. */
export const MAIN_KINDS: readonly JobKind[] = JOB_KINDS.filter((k) => !SENDING_KINDS.includes(k) && !VIDEO_KINDS.includes(k));

export type { JobRow } from "@codefox/shared/jobs/outbox.ts";

const outbox = createJobOutbox<DbOrTx, JobKind, typeof jobOutbox>({
  table: jobOutbox,
  newJobId: () => newId("job"),
});

export const { enqueueJob, leaseJobs, completeJob, failJob, reapStuckJobs, retryJob, listJobs } = outbox;

export const jobOutboxQueue = outbox;

export type ChainKind =
  | JourneysChainKind
  | PagesChainKind
  | StudioChainKind
  | SocialChainKind
  | ListeningChainKind
  | RevenueChainKind
  | BlogChainKind
  | PaidChainKind
  | DeliveryChainKind
  | AnalyticsChainKind
  | ScoringChainKind
  | OutboundChainKind
  | FeedbackChainKind
  | SuiteEventsChainKind
  | "people.sync_from_admin"
  | "imports.sweep"
  | "segments.refresh_counts"
  | "domains.check_daily"
  | "campaigns.tick"
  | "tracking.sweep_daily"
  | "forms.sweep"
  | "forms.pampas_sync"
  | "fennec.mirror"
  | "fennec.report"
  | "housekeeping.daily"
  | "destinations.tick";

export async function enqueueChainOnBoot(dbx: DbOrTx, kind: ChainKind, idempotencyKey: string): Promise<void> {
  const [live] = await dbx
    .select({ id: jobOutbox.id })
    .from(jobOutbox)
    .where(and(eq(jobOutbox.kind, kind), inArray(jobOutbox.status, ["pending", "failed", "running"])))
    .limit(1);
  if (live) return;
  await enqueueJob(dbx, kind, {}, { idempotencyKey });
}

/** An area's are its own `<Area>ChainKind`. */
export async function enqueueNextRun(dbx: DbOrTx, kind: ChainKind, jobId: string, runAt: Date): Promise<void> {
  await enqueueJob(dbx, kind, {}, { runAt, idempotencyKey: `${kind}:after:${jobId}` });
}
