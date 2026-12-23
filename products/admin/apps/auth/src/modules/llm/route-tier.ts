import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { Db } from "@/db/client";
import { routingEvaluationWarning } from "./evaluated";
import { upsertRoutingPolicy } from "./policy";

/**
 * The console's form and the MCP tool both come here. A pair whose answers reach customers unreviewed warns
 * before it moves to an unevaluated model, and saves only with `routeAnyway` (`evaluated.ts`).
 */
export async function routeChatTier(
  db: Db,
  input: { app: AppId; tier: "fast" | "best" | "realtime"; model: string; maxOutputTokens: number; routeAnyway: boolean; actorIdentityId: string },
): Promise<{ saved: true } | { saved: false; warning: string }> {
  if (!input.routeAnyway) {
    const warning = await routingEvaluationWarning(db, { app: input.app, tier: input.tier, model: input.model });
    if (warning) return { saved: false, warning };
  }
  await upsertRoutingPolicy(db, {
    app: input.app,
    tier: input.tier,
    model: input.model,
    maxOutputTokens: input.maxOutputTokens,
    actorIdentityId: input.actorIdentityId,
  });
  return { saved: true };
}
