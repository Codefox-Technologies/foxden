import { getDb } from "@/lib/db/client";
import type { AreaJob } from "@/lib/jobs/area";
import { enqueueDecayOnBoot, runDecay } from "./decay";
import { enqueueFeedOnBoot, runFeed } from "./feed-job";
import { runPreview } from "./preview";
import { runScoringOfPast } from "./rescore";
import { enqueueFennecScoresOnBoot, runFennecScores } from "./fennec";

export const scoringJobs: readonly AreaJob[] = [
  { kind: "scoring.feed", run: async (_payload, job) => runFeed(job.id), boot: (db) => enqueueFeedOnBoot(db) },
  { kind: "scoring.decay", run: async (payload, job) => runDecay(job.id, payload), boot: (db) => enqueueDecayOnBoot(db) },
  { kind: "scoring.backfill", run: async (payload, job) => runScoringOfPast(getDb(), payload, new Date(), job) },
  { kind: "scoring.rescore", run: async (payload, job) => runScoringOfPast(getDb(), payload, new Date(), job) },
  { kind: "scoring.preview", run: async (payload) => runPreview(payload) },
  { kind: "scoring.fennec", run: async (_payload, job) => runFennecScores(job.id), boot: (db) => enqueueFennecScoresOnBoot(db) },
];
