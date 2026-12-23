import "server-only";
import { rememberedFold } from "@codefox/shared/contracts/access-fold.ts";
import { productAccessFeed, type ProductFeedEnv } from "@codefox/shared/contracts/feed-runtime.ts";

/** Keyed on Arctic's own user id, which the session carries. */
export const {
  accessFeedConfigured,
  enforcementMode,
  decideAccess,
  accessCursor,
  refreshAccessNow,
  liveGrants,
  removals,
  reportLink: reportIdentityLink,
} = productAccessFeed("recall", () => process.env as ProductFeedEnv, {
  memory: rememberedFold(async () => {
    const db = (await import("./db")).getDb();
    if (!db) throw new Error("no database");
    return db;
  }),
});
