import { aiMode } from "@/lib/ai/client";
import { listeningAiRuns } from "@/lib/db/schema";
import { PRACTICE_MODEL } from "@/lib/ai/practice";
import type { SeedCtx } from "./ctx";

/**
 * Read by the practice AI (`AI_FAKE_DIR`), the runs cost nothing; through a gateway they carry Admin's
 * own figure. Fixed ids, so a second run changes nothing.
 */
export async function seedListeningAi({ db, now }: SeedCtx): Promise<void> {
  const practice = aiMode() === "practice";
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const span = Math.max(now.getTime() - monthStart - 60 * 60_000, 60_000);
  // 49 runs of 25 and one of 15: 1,240 mentions; 6,200 micro-USD each through a gateway, nothing in
  // practice.
  const runs = Array.from({ length: 50 }, (_, i) => ({
    id: `ljr_demo${String(i).padStart(4, "0")}`,
    at: new Date(monthStart + Math.floor(((i + 0.5) / 50) * span)),
    mentions: i === 49 ? 15 : 25,
    state: "read" as const,
    costMicro: practice ? 0 : 6_200,
    estimateMicro: practice ? 0 : 6_400,
    inputTokens: 4_300,
    outputTokens: 420,
    ...(practice ? { model: PRACTICE_MODEL } : {}),
  }));
  await db.insert(listeningAiRuns).values(runs).onConflictDoNothing();
}
