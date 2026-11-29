import { extendV3ZodWithOpenApi } from "@/lib/api/zod-openapi";
import { z } from "zod/v3";

/**
 * Wire schemas for the response-facing /api/v1 endpoints of a form (plan 9
 * Task 5): responses list/detail/delete, summary, exports. Corsac's
 * convention: snake_case query params, camelCase response bodies. The
 * `.openapi()` calls are metadata only (names + descriptions for
 * lib/api/openapi.ts) — they never change what parses. The filter query
 * schema stays bare: its `.catch()` coercion is outside the generator's
 * vocabulary, so lib/api/openapi.ts declares those parameters itself.
 */

extendV3ZodWithOpenApi();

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

/** `lib/responses/admin.ts` ResponseListRow with dates as ISO strings. */
export const responseListRowSchema = z
  .object({
    id: z.string(),
    status: z.enum(["submitted", "edited"]),
    submittedAt: z.string().nullable(),
    testMode: z.boolean(),
    suspectedSpam: z.boolean(),
    spamReasons: z.array(z.string()),
    versionNumber: z.number().int(),
    verifiedEmail: z.string().nullable(),
    deletedAt: z.string().nullable(),
    recipientEmail: z.string().nullable(),
  })
  .openapi("ResponseListRow", { description: "A response as the list serves it." });

export const listResponsesResponseSchema = z.object({
  data: z.array(responseListRowSchema),
  nextCursor: z.string().nullable().openapi({
    description:
      "Pass as `cursor` for the next page; null on the last page, and always null on the `q` search path (no cursor on search).",
  }),
});

/** file_upload answers only — signed, expiring URLs; storage keys never serialize. */
export const responseFileSchema = z.object({
  fileId: z.string(),
  name: z.string(),
  size: z.number().int(),
  expired: z.boolean(),
  url: z.string().nullable().openapi({
    description: "A signed, expiring download URL; null once the file's retention has expired.",
  }),
});

export const responseAnswerSchema = z.object({
  fieldKey: z.string(),
  label: z.string(),
  pageId: z.string(),
  text: z.string().nullable(),
  files: z.array(responseFileSchema).optional(),
});

/** `getResponseDetail` minus the definition (GET /forms/{id} carries that). */
export const responseDetailSchema = z.object({
  response: z.object({
    id: z.string(),
    status: z.string(),
    submittedAt: z.string().nullable(),
    editedAt: z.string().nullable(),
    durationMs: z.number().nullable(),
    testMode: z.boolean(),
    suspectedSpam: z.boolean(),
    spamReasons: z.array(z.string()),
    versionNumber: z.number().int(),
    verifiedEmail: z.string().nullable(),
    hidden: z.record(z.string(), z.string()),
    utm: z.record(z.string(), z.string()),
    deletedAt: z.string().nullable(),
  }),
  answers: z.array(responseAnswerSchema),
  revisions: z.array(z.object({
    id: z.string(),
    editedAt: z.string(),
    answers: z.array(z.object({ fieldKey: z.string(), label: z.string(), text: z.string() })),
  })),
  recipient: z.object({
    email: z.string().nullable(),
    authMode: z.string(),
    status: z.string(),
  }).nullable(),
}).openapi("ResponseDetail", {
  description:
    "A response in full: answers labelled from the pinned version, files as signed expiring URLs, edit revisions, and the recipient (null for open links). The definition itself rides on GET /forms/{id}.",
});

export const deleteResponseResponseSchema = z.object({
  ok: z.literal(true),
  alreadyDeleted: z.boolean().openapi({
    description: "True when the response was already tombstoned; the delete is idempotent.",
  }),
});

/** `lib/summary/aggregate.ts` QuestionSeries, JSON-serialized as-is. */
export const questionSeriesSchema = z.object({
  fieldKey: z.string(),
  type: z.string(),
  label: z.string(),
  chart: z.string(),
  versionNumbers: z.array(z.number().int()),
  retyped: z.boolean(),
  answered: z.number().int(),
  buckets: z.array(z.object({
    id: z.string(),
    label: z.string(),
    row: z.string().optional().openapi({ description: "Matrix (heat) buckets only: the structured row label." }),
    column: z.string().optional().openapi({ description: "Matrix (heat) buckets only: the structured column label." }),
    count: z.number(),
    removed: z.boolean().optional(),
  })),
  numeric: z.object({ mean: z.number(), median: z.number(), min: z.number(), max: z.number() }).optional(),
  samples: z.array(z.string()).optional(),
  totalBytes: z.number().optional(),
});

/** `lib/summary/stats.ts` SummaryStats. */
export const summaryStatsSchema = z.object({
  submitted: z.number().int(),
  drafts: z.number().int(),
  completionRate: z.number().nullable(),
  medianDurationMs: z.number().nullable(),
  dropOff: z.array(z.object({
    pageId: z.string(),
    title: z.string().nullable(),
    drafts: z.number().int(),
  })),
  draftRetentionDays: z.number().int(),
});

export const summaryResponseSchema = z
  .object({
    questions: z.array(questionSeriesSchema),
    stats: summaryStatsSchema,
  })
  .openapi("Summary", { description: "The dashboard summary's numbers, exactly." });

export const createExportResponseSchema = z.object({
  id: z.string(),
  status: z.literal("pending").openapi({
    description: "Always `pending`: the export is an async job; poll GET /api/v1/exports/{id}.",
  }),
});

export const exportStatusResponseSchema = z
  .object({
    id: z.string(),
    status: z.enum(["pending", "done", "failed"]),
    url: z.string().nullable().openapi({
      description:
        "A signed capability URL (`exp`/`sig`) that downloads the CSV without a bearer key; null until done. It expires with the CSV's retention, so it can never outlive the file.",
    }),
    expiresAt: z.string().nullable(),
  })
  .openapi("ExportStatus", { description: "An export job's status." });
