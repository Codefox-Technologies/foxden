import { z } from "zod/v3";

/**
 * Wire schemas for the response-facing /api/v1 endpoints of a form (plan 9
 * Task 5): responses list/detail/delete, summary, exports. Corsac's
 * convention: snake_case query params, camelCase response bodies.
 */

/**
 * The list/summary filter, parsed the way the dashboard parses its search
 * params (app/(admin)/forms/[id]/responses/page.tsx:60-62): unknown values
 * coerce to the default, never 422.
 */
export const responseFilterQuerySchema = z.object({
  filter: z.enum(["all", "spam", "deleted"]).catch("all").default("all"),
  verified: z.enum(["yes", "no"]).optional().catch(undefined),
  recipient_id: z.string().min(1).optional().catch(undefined),
});
