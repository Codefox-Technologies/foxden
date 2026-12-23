import type { AreaJob } from "@/lib/jobs/area";
import { getDb } from "@/lib/db/client";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { runSignupPosts } from "@/lib/forms/posts";
import { enqueuePageDomainChecksOnBoot, runDailyPageDomainChecks } from "./domains";
import { promoteClearLeaders } from "./tests";

const HOUR = 3_600_000;

export const pagesJobs: readonly AreaJob[] = [
  { kind: "page_domains.check_daily", run: async (_payload, job) => runDailyPageDomainChecks(job.id), boot: (db) => enqueuePageDomainChecksOnBoot(db) },
  {
    kind: "page_tests.promote_clear",
    run: async (_payload, job) => {
      const db = getDb();
      await enqueueNextRun(db, "page_tests.promote_clear", job.id, new Date(Date.now() + HOUR));
      await promoteClearLeaders(db);
    },
    boot: (db) => enqueueChainOnBoot(db, "page_tests.promote_clear", `page_tests.promote_clear:boot:${new Date().toISOString().slice(0, 16)}`),
  },
  { kind: "forms.signup_posts", run: async (payload) => runSignupPosts(getDb(), payload) },
];
