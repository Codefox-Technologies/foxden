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
