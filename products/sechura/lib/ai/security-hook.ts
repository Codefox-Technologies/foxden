import type { Tx } from "@/lib/db/tx";
import { recordSecurityEvent, type SecurityEventInput, type SecurityEventKind } from "@/lib/audit/security";

/**
 * Security events for AI acts, written in the act's own transaction.
 * Not here: the AI switch (`recordAiSwitch`), and an agent created, deactivated or given a key (their own
 * commands record it). A run's refusal is run history, not an act.
 */
export const AI_SECURITY_EVENT_KINDS = [
  "principal.capabilities_changed",
  "ai_external_send.enabled", "ai_external_send.disabled", "ai_external_send.withdrawn",
  "ai_email.sent", "ai_email.discarded",
  "ai_column.recomputed",
  "agent_webhook.saved", "agent_webhook.paused", "agent_webhook.resumed", "agent_webhook.removed",
  "ai.enabled", "ai.disabled",
] as const satisfies readonly SecurityEventKind[];

export type AiSecurityEventKind = (typeof AI_SECURITY_EVENT_KINDS)[number];

/** Ids, keys, codes and small flat facts; never content, a URL or a secret. */
export type AiSecurityEvent = SecurityEventInput & { kind: AiSecurityEventKind };

export async function aiSecurityEvent(tx: Tx, e: AiSecurityEvent): Promise<void> {
  await recordSecurityEvent(tx, e);
}
