import { z } from "zod/v3";

/**
 * The record in another suite app a document was made for (`source: { app: "fennec", kind: "deal", id }`).
 * Informational: it only draws an "Open in Fennec" link on the document page, built from the configured origin,
 * so `app` and `kind` are small enums and `id` a plain id, never an address.
 */
export const sourceRefSchema = z
  .object({
    app: z.enum(["fennec"]),
    kind: z.enum(["deal"]),
    id: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/),
  })
  .strict();

/**
 * POST /api/v1/templates/{id}/documents body — instantiate: bind every
 * placeholder role to a real person, optionally prefill text/checkbox
 * fields (keyed by the TEMPLATE's field ids) with a per-field readOnly
 * lock (spec §8). strict() at every level: unknown keys are a loud 422.
 */
export const instantiateBodySchema = z
  .object({
    title: z.string().min(1).optional(),
    bindings: z
      .array(
        z
          .object({
            roleName: z.string().min(1),
            name: z.string().min(1),
            email: z.string().email(),
            authMethod: z.enum(["email_link", "email_link_otp"]).optional(),
          })
          .strict(),
      )
      .min(1),
    source: sourceRefSchema.optional(),
    prefill: z
      .record(
        z.string(),
        z
          .object({
            value: z.string(),
            readOnly: z.boolean().optional(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();
