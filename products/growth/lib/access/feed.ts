import { rememberedFold } from "@codefox/shared/contracts/access-fold.ts";
import { productAccessFeed } from "@codefox/shared/contracts/feed-runtime.ts";
import { env } from "@/lib/config/env";

const { runtime, ...feed } = productAccessFeed("growth", env, { memory: rememberedFold(async () => (await import("@/lib/db/client")).pgClient()) });
export const lastAccessPoll = runtime.lastSuccessfulPoll;
export const { accessFeedConfigured, enforcementMode, decideAccess, accessCursor, refreshAccessNow, liveGrants } = feed;
