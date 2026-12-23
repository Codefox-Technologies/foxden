import { z } from "zod/v3";

export const sourceId = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);

/**
 * Informational: it only draws a link on the document page, built from the configured origin, so each pair is
 * fixed and `id` is a plain id, never an address.
 */
const sourceRefs = [
  z.object({ app: z.literal("fennec"), kind: z.literal("deal"), id: sourceId }).strict(),
  z.object({ app: z.literal("growth"), kind: z.literal("testimonial"), id: sourceId }).strict(),
  z.object({ app: z.literal("sechura"), kind: z.literal("record"), id: sourceId }).strict(),
];
export type SourceRef = (typeof sourceRefs)[number];
// The cast: z.union's type asks for two or more, and one kind of record is a list too.
export const sourceRefSchema = z.union(sourceRefs as unknown as [SourceRef, SourceRef]);

/**
 * Every placeholder role is bound to a real person. Prefill is keyed by the template's field ids. strict() at
 * every level.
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
