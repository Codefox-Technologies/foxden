import type { AreaJob } from "@/lib/jobs/area";
import { getDb } from "@/lib/db/client";
import { enqueueGeoUpdateOnBoot, runGeoUpdate, runGeoUpdateJob } from "./geo-update";
import { enqueueDigestOnBoot, runDigestJob } from "./digest";
import { enqueueFoldMonthsOnBoot, runFoldMonthsJob } from "./months";
import { enqueueSharesEndOnBoot, runSharesEndJob } from "@/lib/results-share/shares";
import { enqueueTrafficAlertsOnBoot, runTrafficAlertsJob } from "./alerts";
import { enqueueReportsDueOnBoot, runReportSend, runReportsDueJob } from "@/lib/results-reports/send";

export const analyticsJobs: readonly AreaJob[] = [
  // A person's Try again (`{ now: true }`) is one run outside the chain.
  {
    kind: "analytics.geo_update",
    run: async (payload, job) => {
      if (payload.now === true) await runGeoUpdate(getDb());
      else await runGeoUpdateJob(job.id);
    },
    boot: (db) => enqueueGeoUpdateOnBoot(db),
  },
  { kind: "analytics.fold_months", run: async (_payload, job) => runFoldMonthsJob(job.id), boot: (db) => enqueueFoldMonthsOnBoot(db) },
  { kind: "analytics.digest", run: async (_payload, job) => runDigestJob(job.id), boot: (db) => enqueueDigestOnBoot(db) },
  { kind: "analytics.shares_end", run: async (_payload, job) => runSharesEndJob(job.id), boot: (db) => enqueueSharesEndOnBoot(db) },
  { kind: "analytics.traffic_alerts", run: async (_payload, job) => runTrafficAlertsJob(job.id), boot: (db) => enqueueTrafficAlertsOnBoot(db) },
  { kind: "results.reports_due", run: async (_payload, job) => runReportsDueJob(job.id), boot: (db) => enqueueReportsDueOnBoot(db) },
  // Claimed once, whatever retries or workers do.
  { kind: "results.report_send", run: async (payload) => runReportSend(payload) },
];
