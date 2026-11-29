import { z } from "zod/v3";

/** POST /api/v1/templates/{id}/direct-link response — the public slug + URL. */
export const directLinkSchema = z.object({
  slug: z.string(),
  url: z.string(),
});
