import type { DbOrTx } from "@/lib/db/client";
import { outboundSuppressionHooks } from "@/lib/outbound/suppression-hooks";
import { outgoingEventsSuppressionHooks } from "@/lib/outgoing-events/suppression-hooks";
import type { SuppressionEntry } from "./suppressions";

/**
 * Each runs with the handle the addresses were put on with, so what it writes stands or falls with them, and is told
 * only the addresses newly put on.
 */
export interface SuppressionHooks {
  suppressed?(dbx: DbOrTx, entries: readonly SuppressionEntry[]): Promise<void>;
}

export const SUPPRESSION_HOOKS: Readonly<Record<"outbound" | "outgoing-events", SuppressionHooks>> = {
  outbound: outboundSuppressionHooks,
  "outgoing-events": outgoingEventsSuppressionHooks,
};

export async function suppressed(dbx: DbOrTx, entries: readonly SuppressionEntry[]): Promise<void> {
  if (entries.length === 0) return;
  for (const hooks of Object.values(SUPPRESSION_HOOKS)) await hooks.suppressed?.(dbx, entries);
}
