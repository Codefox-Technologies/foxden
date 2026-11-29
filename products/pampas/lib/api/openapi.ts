import { OpenApiGeneratorV31 } from "@asteasolutions/zod-to-openapi";
import { z } from "zod/v3";
import { extendV3ZodWithOpenApi, v3Registry } from "./zod-openapi";
import {
  addRecipientsBodySchema,
  addRecipientsResponseSchema,
  listDeliveriesResponseSchema,
  listDestinationsResponseSchema,
  listRecipientsResponseSchema,
  patchDestinationBodySchema,
  patchDestinationResponseSchema,
  sendRemindersResponseSchema,
} from "@/app/api/v1/forms/[id]/recipients/schemas";
import {
  createExportResponseSchema,
  deleteResponseResponseSchema,
  exportStatusResponseSchema,
  listResponsesResponseSchema,
  responseDetailSchema,
  summaryResponseSchema,
} from "@/app/api/v1/forms/[id]/responses/schemas";
import {
  createFormBodySchema,
  createFormResponseSchema,
  formDetailSchema,
  listFormsResponseSchema,
  publishFormBodySchema,
  publishFormResponseSchema,
  unpublishFormResponseSchema,
  updateDefinitionBodySchema,
  updateDefinitionResponseSchema,
} from "@/app/api/v1/forms/schemas";

/**
 * The generated OpenAPI 3.1 document for /api/v1, built from the SAME zod
 * objects the route handlers validate with (each route's colocated
 * schemas.ts) so the document cannot drift from the wire — Corsac's design
 * (products/corsac/lib/api/openapi.ts). Pure — no DB, no env; the route
 * supplies env().BASE_URL (§4: never the request Host). The contract test's
 * filesystem walk holds this inventory equal to app/api/v1/**\/route.ts.
 */

extendV3ZodWithOpenApi();

const registry = v3Registry();

registry.registerComponent("securitySchemes", "bearerAuth", {
  type: "http",
  scheme: "bearer",
  description: "API key: `Authorization: Bearer pfk_…`",
});
const security = [{ bearerAuth: [] }];

// ---------------------------------------------------------------- components

const Problem = registry.register(
  "Problem",
  z
    .object({
      type: z.string(),
      title: z.string(),
      status: z.number().int(),
      detail: z.string().optional(),
    })
    .openapi({
      description:
        "RFC 9457 problem details: the error shape of every /api/v1 4xx/5xx. Machine-readable problems carry a stable `code` extension member (e.g. `revision_conflict`, `retention_required`, `retention_invalid`, `definition_invalid`, `key_not_allowed`); definition problems add `issues` listing paths and codes (never definition content).",
    }),
);

// ------------------------------------------------------------------- helpers

const idParam = z.object({ id: z.string() });
const ridParam = z.object({ id: z.string(), rid: z.string() });
const didParam = z.object({ id: z.string(), did: z.string() });

const problemOf = (description: string) => ({
  description,
  content: { "application/problem+json": { schema: Problem } },
});
const r401 = problemOf("Missing or invalid API key");

const jsonOf = (schema: z.ZodTypeAny, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

const jsonBody = (schema: z.ZodTypeAny, opts: { required: boolean; description: string }) => ({
  ...opts,
  content: { "application/json": { schema } },
});

const listQuery = z.object({
  limit: z.number().int().min(1).max(100).optional().openapi({
    description: "Page size; default 25, clamped to [1, 100].",
  }),
  cursor: z.string().optional().openapi({
    description: "Keyset cursor: the `nextCursor` of the previous page.",
  }),
});

/**
 * The response filter, documented by hand: the runtime schema
 * (responseFilterQuerySchema) coerces unknown values to the default via
 * `.catch()`, which the generator has no vocabulary for.
 */
const responseFilterQuery = z.object({
  filter: z.enum(["all", "spam", "deleted"]).optional().openapi({
    description: "Row set; default `all` (the submitted set). Unknown values coerce to the default, never a 422.",
  }),
  verified: z.enum(["yes", "no"]).optional().openapi({
    description: "Only responses with (or without) a verified email.",
  }),
  recipient_id: z.string().optional().openapi({
    description: "Only responses from this recipient.",
  }),
});

// --------------------------------------------------------------------- forms

registry.registerPath({
  method: "get",
  path: "/api/v1/forms",
  summary: "List forms",
  security,
  request: { query: listQuery },
  responses: {
    200: jsonOf(listFormsResponseSchema, "One page of forms, newest first."),
    400: problemOf("Invalid cursor"),
    401: r401,
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/forms",
  summary: "Create a form",
  description:
    "An inline `definition` runs through the importer (unknown constructs are stripped and reported in `stripped`); no `definition` creates an empty draft. `key` derives from `name` when omitted.",
  security,
  request: {
    body: jsonBody(createFormBodySchema, { required: true, description: "The form." }),
  },
  responses: {
    201: jsonOf(createFormResponseSchema, "The created form."),
    401: r401,
    409: problemOf("That form key is already in use"),
    413: problemOf("The request body exceeds 2 MB"),
    422: problemOf("Validation failed: unknown keys are rejected; an invalid definition is `definition_invalid`"),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/forms/{id}",
  summary: "Get a form with its working definition",
  security,
  request: { params: idParam },
  responses: {
    200: jsonOf(formDetailSchema, "The form."),
    401: r401,
    404: problemOf("Form not found"),
  },
});

registry.registerPath({
  method: "put",
  path: "/api/v1/forms/{id}/definition",
  summary: "Save the working definition",
  description:
    "Optimistic concurrency: `revision` must be the `definitionRevision` last read; a stale value is a 409 with `code: revision_conflict`.",
  security,
  request: {
    params: idParam,
    body: jsonBody(updateDefinitionBodySchema, { required: true, description: "The definition and its base revision." }),
  },
  responses: {
    200: jsonOf(updateDefinitionResponseSchema, "The new revision, plus what the CSS sanitizer dropped."),
    401: r401,
    404: problemOf("Form not found"),
    409: problemOf("The working definition changed since this revision was read (`revision_conflict`)"),
    413: problemOf("The request body exceeds 2 MB"),
    422: problemOf("The definition is invalid (`definition_invalid`; paths and codes, never content)"),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/forms/{id}/publish",
  summary: "Publish the working definition as a version",
  description:
    "Snapshots the working definition. Retention must be explicit (§7): pass `retention` here or have one saved; publishing without any choice is a 422 `retention_required`.",
  security,
  request: {
    params: idParam,
    body: jsonBody(publishFormBodySchema, {
      required: false,
      description: "Optional retention choice; an empty body publishes with the saved settings.",
    }),
  },
  responses: {
    200: jsonOf(publishFormResponseSchema, "The published version."),
    401: r401,
    404: problemOf("Form not found"),
    422: problemOf("`retention_required`, `retention_invalid`, or `definition_invalid`"),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/forms/{id}/unpublish",
  summary: "Close the form to new responses",
  description: "Counted against the destructive rate bucket (shared with response deletes).",
  security,
  request: { params: idParam },
  responses: {
    200: jsonOf(unpublishFormResponseSchema, "The form is closed."),
    401: r401,
    404: problemOf("Form not found"),
  },
});

// ----------------------------------------------------------------- responses

registry.registerPath({
  method: "get",
  path: "/api/v1/forms/{id}/responses",
  summary: "List responses",
  description:
    "Keyset-paginated, newest first. Does not filter test-mode rows (dashboard-list parity; the summary is the side that filters). With `q`, the bounded search replaces pagination entirely.",
  security,
  request: {
    params: idParam,
    query: listQuery.extend(responseFilterQuery.shape).extend({
      q: z.string().optional().openapi({
        description:
          "Bounded substring search over answer text (escaped ILIKE): the trimmed query must be 2–200 chars (else no hits), capped at 50 hits newest-first, and `nextCursor` is always null; there is no cursor on search.",
      }),
    }),
  },
  responses: {
    200: jsonOf(listResponsesResponseSchema, "One page of responses, or up to 50 search hits when `q` is passed."),
    400: problemOf("Invalid cursor"),
    401: r401,
    404: problemOf("Form not found"),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/forms/{id}/responses/{rid}",
  summary: "Get a response",
  security,
  request: { params: ridParam },
  responses: {
    200: jsonOf(responseDetailSchema, "The response."),
    401: r401,
    404: problemOf("Response not found"),
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/forms/{id}/responses/{rid}",
  summary: "Delete a response",
  description:
    "An operator tombstone, audited under the API key. Idempotent; a second call answers `alreadyDeleted: true`. Counted against the destructive rate bucket.",
  security,
  request: { params: ridParam },
  responses: {
    200: jsonOf(deleteResponseResponseSchema, "The response is tombstoned."),
    401: r401,
    404: problemOf("Response not found"),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/forms/{id}/summary",
  summary: "Get the response summary",
  description:
    "The dashboard summary's numbers exactly (dashboard parity): a test-mode form counts its test rows; a live form excludes them. Note the responses LIST does not filter test-mode rows; the summary is the side that does.",
  security,
  request: { params: idParam, query: responseFilterQuery },
  responses: {
    200: jsonOf(summaryResponseSchema, "Per-question aggregates and the headline stats."),
    401: r401,
    404: problemOf("Form not found"),
  },
});

// ------------------------------------------------------------------- exports

registry.registerPath({
  method: "post",
  path: "/api/v1/forms/{id}/exports",
  summary: "Start a CSV export",
  description:
    "An async job (read scope; exporting is a read): answers 202 with `status: \"pending\"`; poll GET /api/v1/exports/{id} for the download URL. The CSV excludes test rows and includes suspected spam.",
  security,
  request: { params: idParam },
  responses: {
    202: jsonOf(createExportResponseSchema, "The enqueued job."),
    401: r401,
    404: problemOf("Form not found"),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/exports/{id}",
  summary: "Get an export's status, or download its CSV",
  description:
    "Two modes on one path. Without `exp`/`sig`: bearer-authed status JSON. With them (the reserved query params from the status body's `url`): capability-URL download mode; the signature is the whole authorization, no bearer needed, and every failure is a uniform 404. The URL expires with the CSV's 7-day retention; an expired-but-unswept export may briefly still report `done` with a dead URL.",
  security,
  request: {
    params: idParam,
    query: z.object({
      exp: z.string().optional().openapi({
        description: "Reserved; set by the signed download URL; its presence selects download mode.",
      }),
      sig: z.string().optional().openapi({
        description: "Reserved; set by the signed download URL; its presence selects download mode.",
      }),
    }),
  },
  responses: {
    200: {
      description: "The job's status JSON; or, in download mode, the CSV stream.",
      content: {
        "application/json": { schema: exportStatusResponseSchema },
        "text/csv": { schema: z.string().openapi({ format: "binary" }) },
      },
    },
    401: r401,
    404: problemOf("Export not found; in download mode also a bad or expired signature"),
  },
});

// ---------------------------------------------------------------- recipients

registry.registerPath({
  method: "get",
  path: "/api/v1/forms/{id}/recipients",
  summary: "List recipients",
  security,
  request: { params: idParam },
  responses: {
    200: jsonOf(listRecipientsResponseSchema, "Every recipient; tokens and prefill values never serialize."),
    401: r401,
    404: problemOf("Form not found"),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/forms/{id}/recipients",
  summary: "Add recipients",
  description:
    "Batch add. Bad email addresses count into `invalid` and addresses the form already has into `duplicates`; never a 422 for the batch (dashboard parity).",
  security,
  request: {
    params: idParam,
    body: jsonBody(addRecipientsBodySchema, { required: true, description: "The batch." }),
  },
  responses: {
    200: jsonOf(addRecipientsResponseSchema, "How many were created, how many addresses were invalid, and how many the form already had."),
    401: r401,
    404: problemOf("Form not found"),
    422: problemOf("Validation failed"),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/forms/{id}/reminders",
  summary: "Send invites and reminders now",
  description:
    "Invites every not-yet-invited recipient, then reminds the unsubmitted; honouring per-recipient stops, expiry, and caps, ignoring only the cadence timing. Works regardless of form status (dashboard parity; the explicit send is the escape hatch).",
  security,
  request: { params: idParam },
  responses: {
    200: jsonOf(sendRemindersResponseSchema, "How many were invited, reminded, and skipped."),
    401: r401,
    404: problemOf("Form not found"),
  },
});

// -------------------------------------------------------------- destinations

registry.registerPath({
  method: "get",
  path: "/api/v1/forms/{id}/destinations",
  summary: "List destinations",
  security,
  request: { params: idParam },
  responses: {
    200: jsonOf(
      listDestinationsResponseSchema,
      "Every destination, config redacted: webhook URLs as host + path, secrets never.",
    ),
    401: r401,
    404: problemOf("Form not found"),
  },
});

registry.registerPath({
  method: "patch",
  path: "/api/v1/forms/{id}/destinations/{did}",
  summary: "Enable, disable, or remap a destination",
  description:
    "Patches `enabled` and/or `mapping` ONLY; everything else (URL, secret, pairing) is dashboard-only, and any other key is a 422 naming it (`key_not_allowed`) before anything applies.",
  security,
  request: {
    params: didParam,
    body: jsonBody(patchDestinationBodySchema, { required: true, description: "The patch." }),
  },
  responses: {
    200: jsonOf(patchDestinationResponseSchema, "The patch is applied."),
    401: r401,
    404: problemOf("Destination not found"),
    422: problemOf("A key other than `enabled`/`mapping` (`key_not_allowed`), or an invalid mapping"),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/forms/{id}/deliveries",
  summary: "List the delivery log",
  security,
  request: { params: idParam, query: listQuery },
  responses: {
    200: jsonOf(
      listDeliveriesResponseSchema,
      "One page of deliveries with their attempts, newest first, across all the form's destinations.",
    ),
    400: problemOf("Invalid cursor"),
    401: r401,
    404: problemOf("Form not found"),
  },
});

// ------------------------------------------------------------------ document

registry.registerPath({
  method: "get",
  path: "/api/v1/openapi.json",
  summary: "This document",
  security,
  responses: {
    200: jsonOf(
      z.record(z.string(), z.unknown()).openapi({ description: "The OpenAPI 3.1 document." }),
      "The OpenAPI 3.1 document.",
    ),
    401: r401,
  },
});

// ----------------------------------------------------------------- generator

/** The full document. Pure: `baseUrl` is env().BASE_URL in the serving route. */
export function buildOpenApiDocument(baseUrl: string) {
  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: "3.1.0",
    info: {
      title: "Pampas Forms API",
      version: "1.0.0",
      description:
        "Bearer-authenticated REST surface over forms, responses, recipients, and destinations. Errors are RFC 9457 problem+json.",
    },
    servers: [{ url: baseUrl }],
  });
}
