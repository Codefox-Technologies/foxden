import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { Db } from "@/db/client";
import { routingEvaluationWarning } from "./evaluated";
import { upsertRoutingPolicy } from "./policy";

/**
 * Route one chat tier (`fast`, `best`, `realtime`, `decide`) of an app to a model, the console's form and Admin's MCP
 * tool alike. A pair whose answers reach a product's customers unreviewed warns before it moves to a model nobody
 * marked evaluated for it, and saves only with `routeAnyway` (`evaluated.ts` says why that is a warning and not a
 * refusal). The writer's own refusals (`RoutingPolicyRefused`) pass through.
 */
export async function routeChatTier(
  db: Db,
  input: { app: AppId; tier: "fast" | "best" | "realtime" | "decide"; model: string; maxOutputTokens: number; routeAnyway: boolean; actorIdentityId: string },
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
