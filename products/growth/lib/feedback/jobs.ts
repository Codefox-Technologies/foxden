import type { AreaJob } from "@/lib/jobs/area";
import { getDb } from "@/lib/db/client";
import { runScorePosts } from "./posts";

export const feedbackJobs: readonly AreaJob[] = [
  // Summaries stopped: nothing is asked of the AI.
  { kind: "feedback.summarise", run: async () => {} },
  { kind: "feedback.score_posts", run: async (payload) => runScorePosts(getDb(), payload) },
];
