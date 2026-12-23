import type { AreaJob } from "@/lib/jobs/area";
import { enqueueCreditOnBoot, runCredit, runCreditAll } from "./credit-jobs";
import { enqueueDealsReadOnBoot, runDealsRead } from "./deals";
import { enqueueReportTouchesOnBoot, runReportTouches } from "./fennec-report";
import { enqueueSiteHealthOnBoot, runSiteHealth } from "./health";
import { enqueueVisitsCloseOnBoot, runVisitsClose } from "./visits-close";

export const revenueJobs: readonly AreaJob[] = [
  { kind: "revenue.deals_read", run: async (_payload, job) => runDealsRead(job.id), boot: (db) => enqueueDealsReadOnBoot(db) },
  { kind: "revenue.credit", run: async (_payload, job) => runCredit(job.id), boot: (db) => enqueueCreditOnBoot(db) },
  // Nightly: every won deal is due, so nothing drifts (a keeping period that ran out, a contact linked to Fennec late).
  { kind: "revenue.credit_all", run: async (_payload, job) => runCreditAll(job.id) },
  { kind: "revenue.report_touches", run: async (_payload, job) => runReportTouches(job.id), boot: (db) => enqueueReportTouchesOnBoot(db) },
  { kind: "revenue.visits_close", run: async (_payload, job) => runVisitsClose(job.id), boot: (db) => enqueueVisitsCloseOnBoot(db) },
  { kind: "revenue.site_health", run: async (_payload, job) => runSiteHealth(job.id), boot: (db) => enqueueSiteHealthOnBoot(db) },
];
