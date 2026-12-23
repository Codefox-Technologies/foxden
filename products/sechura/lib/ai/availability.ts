import type { Actor } from "@/lib/access/actor";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { withReadSnapshot } from "@/lib/db/tx";
import { aiMode } from "./mode";
import { admissionRefusal, loadAiSettings } from "./settings";
import { gatewayBlocked } from "./status";

/**
 * `assistant` (its switch and caps, ai_setting) is what drafting a template from a description runs on.
 * Sechura has no chat of its own.
 */

/**
 * Longer than the shared client's 60 s default: a best-tier draft of a large change set can take longer,
 * and a timed-out draft is lost work.
 */
export const DRAFT_TIMEOUT_MS = 180_000;

/** Members and guests only, never clients or the portal. */
export function mayUseAssistant(actor: Actor): boolean {
  const p = actor.principal;
  return (p.kind === "member" || p.kind === "guest") && !p.deactivatedAt;
}

/** Availability only: Admin's usage, models and limits stay on the manager's page. */
export async function workspaceAiAvailability(actor: Actor) {
  const settings = await withReadSnapshot((tx) => loadAiSettings(tx, actor.principal.workspaceId));
  const mode = aiMode();
  const blocked = async (feature: "column" | "step") => {
    const local = admissionRefusal(settings, feature, mode)?.message;
    if (local) return { fast: local, best: local };
    return { fast: await gatewayBlocked("fast"), best: await gatewayBlocked("best") };
  };
  const available = mayUseAssistant(actor) && !admissionRefusal(settings, "assistant", mode) && !(await gatewayBlocked("best"));
  return {
    assistant: { available, canPropose: mayUseAssistant(actor) && capabilitiesOf(actor).has("config.propose") },
    column: await blocked("column"),
    step: await blocked("step"),
  };
}
