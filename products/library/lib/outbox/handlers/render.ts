/**
 * PDFs (design §10) made by the renderer while `renderer()` is set, each saved as a new version with
 * its provenance (lib/render/jobs.ts). One kind, `library.deliver.render.pdf`, enqueued by a person's
 * export in the transaction that records it. The renderer's refusal of a page is final and recorded on
 * the render; a renderer that does not answer throws, so the lane tries again, and the last try records
 * that it never answered.
 */
import { RENDER_PDF, runRender } from "@/lib/render/jobs";
import type { DeliveryHandlers } from "../jobs";

export const jobs: DeliveryHandlers["jobs"] = {
  [RENDER_PDF]: async (payload, ctx) => runRender(ctx.db, String(payload.renderId ?? ""), { lastAttempt: ctx.lastAttempt }),
};
export const periodic: DeliveryHandlers["periodic"] = [];
