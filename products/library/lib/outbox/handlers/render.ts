/**
 * The renderer's refusal of a page is final; a renderer that does not answer throws, so the lane tries
 * again.
 */
import { failAbandoned, RENDER_PDF, runRender } from "@/lib/render/jobs";
import type { DeliveryHandlers } from "../jobs";

export const jobs: DeliveryHandlers["jobs"] = {
  [RENDER_PDF]: async (payload, ctx) => runRender(ctx.db, String(payload.renderId ?? ""), { lastAttempt: ctx.lastAttempt }),
};
export const periodic: DeliveryHandlers["periodic"] = [
  {
    name: "renders-abandoned",
    everyMs: 60_000,
    run: async (db) => {
      const failed = await failAbandoned(db);
      if (failed) console.error(`[deliver] renders-abandoned: ${failed} PDF(s) given up on`);
    },
  },
];
