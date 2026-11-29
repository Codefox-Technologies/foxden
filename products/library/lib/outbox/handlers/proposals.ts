/**
 * Proposals' work on a schedule: once an hour, a closed proposal's text is removed past
 * `LIBRARY_CLOSED_PROPOSAL_DAYS` (lib/proposals/sweep.ts). It delivers nothing: a proposal's notices are the
 * notice lane's (./notices.ts).
 */
import { removeClosedText } from "@/lib/proposals/sweep";
import type { DeliveryHandlers } from "../jobs";

export const jobs: DeliveryHandlers["jobs"] = {};

export const periodic: DeliveryHandlers["periodic"] = [
  {
    name: "proposals-closed-text",
    everyMs: 60 * 60 * 1000,
    run: async (db) => {
      const removed = await removeClosedText(db);
      if (removed) console.log(`[deliver] proposals-closed-text: removed the text of ${removed} closed proposal(s)`);
    },
  },
];
