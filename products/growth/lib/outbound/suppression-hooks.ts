import type { SuppressionHooks } from "@/lib/audience/suppression-hooks";
import { stopFor } from "./engine/stop";

/**
 * In the transaction that put the address on the list, whoever put it there. A bounce stops as a bounce; anything
 * else as the list.
 */
export const outboundSuppressionHooks: SuppressionHooks = {
  async suppressed(dbx, entries) {
    const at = new Date();
    for (const entry of entries) {
      await stopFor(dbx, { address: entry.normalizedEmail }, entry.reason === "bounced" ? "bounced" : "suppressed", { userId: null, via: "system" }, { at });
    }
  },
};
