import "server-only";
import { isFeatureEnabled } from "@/lib/feature-schema";
import { isSidecarEnabled } from "../config";

/** Agent Assist exists only where Sidecar does, and only on explicit opt-in. */
export function isAgentAssistEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return isSidecarEnabled(env) && isFeatureEnabled("agent-assist", env);
}

/**
 * agent-assist-jev: Jev decision passes, call types and the "I need help"
 * button. List-only (`ARCTIC_FEATURES=…,agent-assist-jev` — there is no legacy
 * flag) and never a managed default; off wherever Agent Assist is. It owns no
 * schema: its columns live in Agent Assist's tables.
 */
export function isAgentAssistJevEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return isAgentAssistEnabled(env) && isFeatureEnabled("agent-assist-jev", env);
}
