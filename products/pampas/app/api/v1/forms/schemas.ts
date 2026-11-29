import { extendV3ZodWithOpenApi } from "@/lib/api/zod-openapi";
import { z } from "zod/v3";
import { FORM_KEY } from "@/lib/forms/keys";

/**
 * Wire schemas for /api/v1/forms (plan 9 Task 4). Corsac's convention:
 * snake_case query/body params, camelCase response bodies. The `.openapi()`
 * calls are metadata only (names + descriptions for lib/api/openapi.ts) —
 * they never change what parses.
 *
 * `definition` is `z.unknown()` at the wire on purpose: `importDefinition` /
 * `updateWorkingDefinition` are the validators — the API never duplicates
 * definition validation.
 */

extendV3ZodWithOpenApi();


export const formSummarySchema = z
  .object({
    id: z.string(),
    key: z.string(),
    name: z.string(),
    status: z.enum(["draft", "published", "closed"]),
    testMode: z.boolean(),
    publishedVersion: z.number().int().nullable().openapi({
      description: "The published version number; null while the form is draft or closed-before-publish.",
    }),
    createdAt: z.string(),
  })
  .openapi("FormSummary", { description: "A form as the list serves it." });

export const listFormsResponseSchema = z.object({
  data: z.array(formSummarySchema),
  nextCursor: z.string().nullable().openapi({
    description: "Pass as `cursor` for the next page; null on the last page.",
  }),
});

export const createFormBodySchema = z
  .object({
    name: z.string().min(1),
    key: z.string().regex(FORM_KEY).optional().openapi({
      description: "`^[a-z][a-z0-9_]*$`; derived from `name` (the dashboard's slug rule) when omitted.",
    }),
    test_mode: z.boolean().optional().openapi({
      description: "Create the form in test mode (default false).",
    }),
    definition: z.unknown().optional().openapi({
      description:
        "Optional inline definition, run through the importer: unknown constructs are stripped and reported back in `stripped`.",
    }),
  })
  .strict();

export const createFormResponseSchema = z.object({
  id: z.string(),
  key: z.string(),
  stripped: z.array(z.string()).openapi({
    description: "What the definition importer stripped; empty when no `definition` was passed.",
  }),
});

export const formDetailSchema = formSummarySchema
  .extend({
    workingDefinition: z.unknown(),
    definitionRevision: z.number().int().openapi({
      description: "Echo back as `revision` when saving the definition (optimistic concurrency).",
    }),
  })
  .openapi("FormDetail", {
    description: "A form with its working definition and the revision that guards saves.",
  });

export const updateDefinitionBodySchema = z
  .object({
    definition: z.unknown().openapi({ description: "The full working definition (validated server-side)." }),
    revision: z.number().int().min(1).max(2_147_483_647).openapi({
      description: "The `definitionRevision` this save was based on; a stale value is a 409 `revision_conflict`.",
    }),
  })
  .strict();

export const updateDefinitionResponseSchema = z.object({
  revision: z.number().int().openapi({ description: "The new revision after this save." }),
  cssReport: z.array(z.object({ at: z.string(), reason: z.string() })).openapi({
    description: "Custom-CSS constructs the sanitizer dropped, and why.",
  }),
});

/** §10 bounds live in publishForm's validateRetention — shape only at the wire. */
export const retentionChoiceSchema = z
  .object({
    responseDays: z.number().nullable().openapi({
      description: "Days to keep responses; null keeps them indefinitely.",
    }),
    fileDays: z.number().nullable().optional().openapi({
      description: "Days to keep uploaded files; defaults to the response choice's bound.",
    }),
  })
  .strict()
  .openapi({ description: "An explicit retention choice (§10 bounds are validated server-side)." });

export const publishFormBodySchema = z
  .object({
    retention: retentionChoiceSchema.optional().openapi({
      description:
        "Required (as a body field or a previously saved setting); publishing without any retention choice is a 422 `retention_required`.",
    }),
    revision: z.number().int().optional().openapi({
      description:
        "Optional. The `definitionRevision` you reviewed (from GET the form, or `revision` in the publish preview). When given and the draft has been saved since, nothing is published and the answer is a 409 `draft_changed`.",
    }),
  })
  .strict();

export const publishFormResponseSchema = z.object({
  versionId: z.string(),
  number: z.number().int().openapi({ description: "The published version number." }),
});

export const unpublishFormResponseSchema = z.object({ ok: z.literal(true) });
