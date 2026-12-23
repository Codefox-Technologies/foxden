import type { AreaJob } from "@/lib/jobs/area";
import { postJobs } from "./post-jobs";
import { guideJobs } from "@/lib/guides/jobs";
import { siteJobs } from "@/lib/sites/jobs";

export const blogJobs: readonly AreaJob[] = [...postJobs, ...guideJobs, ...siteJobs];
