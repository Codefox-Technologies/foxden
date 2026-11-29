import { OpenApiGeneratorV31 } from "@asteasolutions/zod-to-openapi";
import { z } from "zod/v3";
import { extendV3ZodWithOpenApi, v3Registry } from "./zod-openapi";
import { addFieldBodySchema } from "@/app/api/v1/documents/[id]/fields/schemas";
import { addRecipientBodySchema } from "@/app/api/v1/documents/[id]/recipients/schemas";
import { sendDocumentBodySchema } from "@/app/api/v1/documents/[id]/send/schemas";
import { templatizeBodySchema } from "@/app/api/v1/documents/[id]/templatize/schemas";
import { voidDocumentBodySchema } from "@/app/api/v1/documents/[id]/void/schemas";
import {
  apiDocumentSchema,
  apiFieldSchema,
  apiRecipientSchema,
  createDocumentFieldsSchema,
  listDocumentsResponseSchema,
} from "@/app/api/v1/documents/schemas";
import { meResponseSchema } from "@/app/api/v1/me/schemas";
import { editRecipientBodySchema } from "@/app/api/v1/recipients/[id]/schemas";
import { directLinkSchema } from "@/app/api/v1/templates/[id]/direct-link/schemas";
import { bulkBatchSchema, bulkSendBodySchema } from "@/app/api/v1/templates/[id]/bulk-send/schemas";
import { instantiateBodySchema } from "@/app/api/v1/templates/[id]/documents/schemas";
import { patchTemplateBodySchema } from "@/app/api/v1/templates/[id]/schemas";
import {
  createTemplateFieldsSchema,
  listTemplatesResponseSchema,
} from "@/app/api/v1/templates/schemas";
import {
  createdWebhookSchema,
  createWebhookBodySchema,
  listDeliveriesResponseSchema,
  listWebhooksResponseSchema,
  rotatedSecretSchema,
  webhookSchema,
} from "@/app/api/v1/webhooks/schemas";

/**
 * The generated OpenAPI 3.1 document for /api/v1 (spec §8), built from the
 * SAME zod objects the route handlers validate with (each route's colocated
 * schemas.ts) so the document cannot drift from the wire. Pure — no DB, no
 * env; the route supplies BASE_URL. Task 7 adds the webhook paths here.
 */

extendV3ZodWithOpenApi();

const registry = v3Registry();

registry.registerComponent("securitySchemes", "bearerAuth", {
  type: "http",
  scheme: "bearer",
  description:
    "API key: `Authorization: Bearer csk_…`. A key acts as the person or agent who owns it, and stops working (401) while that owner is switched off.",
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
      description: "RFC 9457 problem details: the error shape of every /api/v1 4xx/5xx.",
    }),
);

const Document = registry.register(
  "Document",
  apiDocumentSchema.openapi({
    description:
      "A document. `recipients` and `fields` are present on detail responses, absent on lists.",
  }),
);
// What a send answers: the document, and whether its invitations went by mail.
const SentDocument = registry.register(
  "SentDocument",
  apiDocumentSchema
    .extend({
      // Optional in the description so a client written before it still reads a send; Corsac always sends it.
      emailed: z.boolean().optional().openapi({
        description: "False when this Corsac sends no mail: the signers were not emailed, so share each signing link yourself.",
      }),
    })
    .openapi({ description: "The now-pending document, and whether its invitations went by mail." }),
);
const Recipient = registry.register("Recipient", apiRecipientSchema);
const Field = registry.register("Field", apiFieldSchema);
// Templates ARE the document shape (same tables, kind "template"); recipients
// are credential-free role placeholders (`roleName`) until instantiation.
const Template = registry.register(
  "Template",
  apiDocumentSchema.openapi({
    description:
      'A template: the document shape with kind "template"; its recipients are credential-free role placeholders (`roleName`) bound at instantiation.',
  }),
);
const BulkBatch = registry.register(
  "BulkBatch",
  bulkBatchSchema.openapi({
    description:
      "A bulk send. `sent` and `completed` count documents; `pending` is rows still queued; `failed` rows carry their reason in `failures`.",
  }),
);
const Webhook = registry.register(
  "Webhook",
  webhookSchema.openapi({
    description:
      "A webhook subscription. The signing secret is NOT part of this shape: it egresses once, from create and rotate-secret.",
  }),
);

// ------------------------------------------------------------------- helpers

const idParam = z.object({ id: z.string() });

const problemOf = (description: string) => ({
  description,
  content: { "application/problem+json": { schema: Problem } },
});
const r401 = problemOf("Missing or invalid API key, or its owner is switched off");

const jsonOf = (schema: z.ZodTypeAny, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

const pdfOf = (description: string) => ({
  description,
  content: { "application/pdf": { schema: z.string().openapi({ format: "binary" }) } },
});

const jsonBody = (schema: z.ZodTypeAny, opts: { required: boolean; description: string }) => ({
  ...opts,
  content: { "application/json": { schema } },
});

/** Multipart upload: the route's text-field schema plus the `file` PDF part. */
const uploadBody = (fields: z.AnyZodObject) => ({
  required: true,
  content: {
    "multipart/form-data": {
      schema: fields.extend({
        file: z.string().openapi({ format: "binary", description: "The PDF." }),
      }),
    },
  },
});

/** §8: Idempotency-Key honored on create/send calls (withIdempotency routes). */
const idempotencyHeader = z.object({
  "Idempotency-Key": z.string().optional().openapi({
    description:
      "Replaying the same key with an identical request returns the stored 2xx; reusing it with a different request is a 422. Only 2xx responses are stored.",
  }),
});

const listQuery = z.object({
  limit: z.number().int().min(1).max(100).optional().openapi({
    description: "Page size: default 25, clamped to [1, 100].",
  }),
  cursor: z.string().optional().openapi({
    description: "Keyset cursor: the `nextCursor` of the previous page.",
  }),
  include_test: z.enum(["true", "false"]).optional().openapi({
    description: "Include test-mode items (hidden by default).",
  }),
});

// ----------------------------------------------------------------- documents

registry.registerPath({
  method: "get",
  path: "/documents",
  summary: "List documents",
  security,
  request: { query: listQuery },
  responses: {
    200: jsonOf(listDocumentsResponseSchema, "One page of documents, newest first."),
    400: problemOf("Invalid cursor"),
    401: r401,
  },
});

registry.registerPath({
  method: "post",
  path: "/documents",
  summary: "Create a draft from a PDF upload",
  security,
  request: { headers: idempotencyHeader, body: uploadBody(createDocumentFieldsSchema) },
  responses: {
    201: jsonOf(Document, "The created draft."),
    401: r401,
    422: problemOf("Missing `file` part, invalid PDF, or invalid fields"),
  },
});

registry.registerPath({
  method: "get",
  path: "/documents/{id}",
  summary: "Get a document with recipients and fields",
  security,
  request: { params: idParam },
  responses: {
    200: jsonOf(Document, "The document."),
    401: r401,
    404: problemOf("Document not found"),
  },
});

registry.registerPath({
  method: "delete",
  path: "/documents/{id}",
  summary: "Delete a draft",
  security,
  request: { params: idParam },
  responses: {
    204: { description: "Draft deleted." },
    401: r401,
    404: problemOf("Document not found"),
    409: problemOf("Only draft documents can be deleted"),
  },
});

registry.registerPath({
  method: "post",
  path: "/documents/{id}/send",
  summary: "Send a draft for signing",
  description:
    "Draft → pending: applies the optional send-time settings, then enqueues invites.",
  security,
  request: {
    params: idParam,
    headers: idempotencyHeader,
    body: jsonBody(sendDocumentBodySchema, {
      required: false,
      description: "Optional send-time settings; an empty body sends with the draft's settings.",
    }),
  },
  responses: {
    202: jsonOf(SentDocument, "The now-pending document; invites are enqueued."),
    401: r401,
    404: problemOf("Document not found"),
    409: problemOf("Document is not a sendable draft"),
    422: problemOf("Validation failed: unknown keys are rejected"),
  },
});

registry.registerPath({
  method: "post",
  path: "/documents/{id}/void",
  summary: "Void a live document",
  security,
  request: {
    params: idParam,
    body: jsonBody(voidDocumentBodySchema, {
      required: false,
      description: "Optional reason, recorded in the audit trail.",
    }),
  },
  responses: {
    202: jsonOf(Document, "The voided document; the seal pipeline runs."),
    401: r401,
    404: problemOf("Document not found"),
    409: problemOf("Document is not voidable in its current state"),
    422: problemOf("Validation failed: unknown keys are rejected"),
  },
});

registry.registerPath({
  method: "get",
  path: "/documents/{id}/download",
  summary: "Download the sealed PDF",
  description:
    "The latest sealed revision (each revision is a strict byte extension of the last). Every download is access-logged.",
  security,
  request: { params: idParam },
  responses: {
    200: pdfOf("The sealed PDF."),
    401: r401,
    404: problemOf("Document not found"),
    409: problemOf("Document is not yet sealed"),
  },
});

registry.registerPath({
  method: "get",
  path: "/documents/{id}/certificate",
  summary: "Download the certificate of completion",
  security,
  request: { params: idParam },
  responses: {
    200: pdfOf("The certificate of completion PDF."),
    401: r401,
    404: problemOf("Document not found"),
    409: problemOf("Document is not yet sealed"),
  },
});

/** Mirrors ChainExport (lib/seal/verify.ts) — the §7 machine-verifiable export. */
const chainExportSchema = z
  .object({
    documentId: z.string(),
    genesisHash: z.string(),
    sourceSha256: z
      .string()
      .nullable()
      .openapi({ description: "Source PDF SHA-256: the first half of every presented-state hash." }),
    digestRecipe: z.string(),
    chainOk: z.boolean(),
    presentedStateOk: z.boolean(),
    events: z.array(
      z.object({
        seq: z.number().int(),
        type: z.string(),
        ts: z.string(),
        actorName: z.string().nullable(),
        actorEmail: z.string().nullable(),
        canonicalBytes: z.string().openapi({ description: "base64: the exact hashed bytes." }),
        prevHash: z.string(),
        eventHash: z.string(),
      }),
    ),
    anchors: z.array(
      z.object({
        seq: z.number().int(),
        headHash: z.string(),
        tsaUrl: z.string(),
        tst: z.string().openapi({ description: "base64 RFC 3161 timestamp token." }),
        createdAt: z.string(),
      }),
    ),
  })
  .openapi({
    description:
      "The hash-chain export: every event's exact canonical bytes plus the chain and RFC 3161 anchors, recomputable by a third party with no access to this system.",
  });

// Compile-time tie: chainExportSchema is the one doc shape not derived from a
// runtime schema, so drift from ChainExport must break typecheck (both ways).
const _chainExportTie: z.infer<typeof chainExportSchema> =
  {} as import("@/lib/seal/verify").ChainExport;
const _chainExportTieBack: import("@/lib/seal/verify").ChainExport =
  {} as z.infer<typeof chainExportSchema>;
void _chainExportTie;
void _chainExportTieBack;

registry.registerPath({
  method: "get",
  path: "/documents/{id}/audit-log",
  summary: "Export the machine-verifiable audit chain",
  security,
  request: { params: idParam },
  responses: {
    200: jsonOf(chainExportSchema, "The chain export. Access-logged like every evidence egress."),
    401: r401,
    404: problemOf("Document not found"),
  },
});

registry.registerPath({
  method: "post",
  path: "/documents/{id}/recipients",
  summary: "Add a recipient to a draft",
  description:
    "role: signer fills fields and signs; approver has no fields and approves or declines; viewer has no fields and must acknowledge having read the document; cc only receives the sealed copy. Signers, approvers and viewers take their turn in a sequential document and all must finish before it completes. Fields cannot be assigned to an approver or viewer. `accessCode` (4 to 32 characters) makes a signer, approver or viewer enter a code the sender shares out of band before the document is shown (`authMethod` becomes `email_link_code`). It is stored as a hash and never returned.",
  security,
  request: {
    params: idParam,
    headers: idempotencyHeader,
    body: jsonBody(addRecipientBodySchema, { required: true, description: "The recipient." }),
  },
  responses: {
    201: jsonOf(Recipient, "The created recipient."),
    401: r401,
    404: problemOf("Document not found"),
    409: problemOf("Recipients can only be added to drafts"),
    422: problemOf("Validation failed: unknown keys are rejected"),
  },
});

registry.registerPath({
  method: "post",
  path: "/documents/{id}/fields",
  summary: "Place a field on a draft",
  security,
  request: {
    params: idParam,
    headers: idempotencyHeader,
    body: jsonBody(addFieldBodySchema, { required: true, description: "The field." }),
  },
  responses: {
    201: jsonOf(Field, "The created field."),
    401: r401,
    404: problemOf("Document or recipient not found"),
    409: problemOf("Fields can only be placed on drafts"),
    422: problemOf("Validation failed: unknown keys and invalid geometry are rejected"),
  },
});

registry.registerPath({
  method: "post",
  path: "/documents/{id}/templatize",
  summary: "Save a document as a template",
  description:
    "Deep-copies the document (any status) into a fresh template whose recipients become credential-free role placeholders.",
  security,
  request: {
    params: idParam,
    headers: idempotencyHeader,
    body: jsonBody(templatizeBodySchema, {
      required: false,
      description: "Optional title for the new template.",
    }),
  },
  responses: {
    201: jsonOf(Template, "The created template."),
    401: r401,
    404: problemOf("Document not found"),
    422: problemOf("Validation failed: unknown keys are rejected"),
  },
});

// ---------------------------------------------------------------- recipients

registry.registerPath({
  method: "patch",
  path: "/recipients/{id}",
  summary: "Edit a recipient's contact details or access code",
  description:
    "Pending-unviewed signers get a rotated signing token and a fresh invite; a recipient who has viewed is immutable (void and reissue instead). `accessCode` sets or resets the code the sender shares with the signer out of band (4 to 32 characters; stored as a hash, never returned) and works on any unfinished signer of a draft or pending document, viewed or not.",
  security,
  request: {
    params: idParam,
    headers: idempotencyHeader,
    body: jsonBody(editRecipientBodySchema, { required: true, description: "The edits." }),
  },
  responses: {
    200: jsonOf(Recipient, "The updated recipient."),
    401: r401,
    404: problemOf("Recipient not found"),
    409: problemOf("This recipient has viewed the document"),
    422: problemOf("Validation failed: unknown keys are rejected"),
  },
});

registry.registerPath({
  method: "get",
  path: "/recipients/{id}/signing-url",
  summary: "Fetch a recipient's ceremony URL",
  description:
    "The one sanctioned egress for a signing link: for senders who distribute links out-of-band. CC recipients have no ceremony; signers, approvers and viewers each have one. Add embed=true and return_origin for a link to frame in your own app (see Embedding the signing page).",
  security,
  request: {
    params: idParam,
    query: z.object({
      embed: z
        .enum(["true", "false"])
        .optional()
        .describe(
          "true returns a link meant for an iframe in your own app. Requires return_origin, which must be on the instance's embedding allowlist.",
        ),
      return_origin: z
        .string()
        .optional()
        .describe(
          "Origin of the page that will frame the ceremony, e.g. https://app.example.com. The ceremony posts its events to this origin only.",
        ),
    }),
  },
  responses: {
    200: jsonOf(z.object({ url: z.string() }), "The live signing URL."),
    401: r401,
    403: problemOf("embed=true with a return_origin that is not an allowed embedding origin"),
    404: problemOf("Recipient not found, or the recipient is a CC"),
    409: problemOf("Signing links are live only while the document is pending"),
    422: problemOf("embed=true without a valid return_origin"),
  },
});

// ----------------------------------------------------------------- templates

registry.registerPath({
  method: "get",
  path: "/templates",
  summary: "List templates",
  description:
    "The key owner's templates. An agent's key (an organization service identity, `kind: \"agent\"` on /me) also lists the templates shared with the whole organization.",
  security,
  request: { query: listQuery },
  responses: {
    200: jsonOf(listTemplatesResponseSchema, "One page of templates, newest first."),
    400: problemOf("Invalid cursor"),
    401: r401,
  },
});

registry.registerPath({
  method: "post",
  path: "/templates",
  summary: "Create an empty template from a PDF upload",
  security,
  request: { headers: idempotencyHeader, body: uploadBody(createTemplateFieldsSchema) },
  responses: {
    201: jsonOf(Template, "The created template."),
    401: r401,
    422: problemOf("Missing `file` part, invalid PDF, or invalid fields"),
  },
});

registry.registerPath({
  method: "get",
  path: "/templates/{id}",
  summary: "Get a template with placeholder recipients and fields",
  description:
    "The key owner's template, or, for an agent's key, one shared with the whole organization. Editing, deleting, bulk send and direct links stay the owner's.",
  security,
  request: { params: idParam },
  responses: {
    200: jsonOf(Template, "The template."),
    401: r401,
    404: problemOf("Template not found"),
  },
});

registry.registerPath({
  method: "patch",
  path: "/templates/{id}",
  summary: "Edit template metadata",
  security,
  request: {
    params: idParam,
    headers: idempotencyHeader,
    body: jsonBody(patchTemplateBodySchema, { required: true, description: "The edits." }),
  },
  responses: {
    200: jsonOf(Template, "The updated template."),
    401: r401,
    404: problemOf("Template not found"),
    422: problemOf("Validation failed: unknown keys are rejected"),
  },
});

registry.registerPath({
  method: "delete",
  path: "/templates/{id}",
  summary: "Delete a template",
  security,
  request: { params: idParam },
  responses: {
    204: { description: "Template deleted." },
    401: r401,
    404: problemOf("Template not found"),
  },
});

registry.registerPath({
  method: "post",
  path: "/templates/{id}/documents",
  summary: "Instantiate a template into a draft",
  description:
    "One transaction deep-copies the template into a fresh draft: every placeholder role bound to a real person, fresh signing tokens, prefill applied (prefill is keyed by the TEMPLATE's field ids). An agent's key may instantiate a template shared with the whole organization; the draft belongs to the key's owner either way.",
  security,
  request: {
    params: idParam,
    headers: idempotencyHeader,
    body: jsonBody(instantiateBodySchema, { required: true, description: "Role bindings and optional prefill." }),
  },
  responses: {
    201: jsonOf(Document, "The instantiated draft."),
    401: r401,
    404: problemOf("Template not found"),
    422: problemOf("Validation failed: every placeholder role must be bound exactly once"),
  },
});

registry.registerPath({
  method: "post",
  path: "/templates/{id}/bulk-send",
  summary: "Send a template to many people, one document each",
  description:
    "Up to 500 rows, each a create-from-template body (every placeholder role bound once, prefill keyed by the TEMPLATE's field ids). Every row is validated first and nothing is queued unless all are clean (a 422 lists each bad row with its reasons). The batch is then queued on the durable job outbox and the documents are created and sent one by one by the worker, through the same paths a single send uses; poll GET /bulk-batches/{id} for progress.",
  security,
  request: {
    params: idParam,
    headers: idempotencyHeader,
    body: jsonBody(bulkSendBodySchema, { required: true, description: "The rows to send." }),
  },
  responses: {
    202: jsonOf(BulkBatch, "The queued batch."),
    401: r401,
    404: problemOf("Template not found"),
    422: problemOf("Validation failed. `rows` lists each bad row (1-based) with its reasons"),
  },
});

registry.registerPath({
  method: "get",
  path: "/bulk-batches/{id}",
  summary: "Get a bulk send's progress",
  security,
  request: { params: idParam },
  responses: {
    200: jsonOf(BulkBatch, "The batch: total, sent, completed, failed and pending counts, and each failed row's reason."),
    401: r401,
    404: problemOf("Batch not found"),
  },
});

registry.registerPath({
  method: "post",
  path: "/templates/{id}/direct-link",
  summary: "Mint the template's public direct link",
  description:
    "Naturally idempotent: no Idempotency-Key needed: the mint is a guarded UPDATE that fills an empty slug slot, so replays and concurrent calls converge on the one minted slug. v1 restriction: templates with exactly one signer role.",
  security,
  request: { params: idParam },
  responses: {
    200: jsonOf(directLinkSchema, "The public slug and URL (idempotent: replays return the same slug)."),
    401: r401,
    404: problemOf("Template not found"),
    422: problemOf("Direct links require a template with exactly one signer role (v1)"),
  },
});

registry.registerPath({
  method: "delete",
  path: "/templates/{id}/direct-link",
  summary: "Revoke the template's public direct link",
  security,
  request: { params: idParam },
  responses: {
    204: { description: "Slug cleared; the public URL is dead." },
    401: r401,
    404: problemOf("Template not found"),
  },
});

// ------------------------------------------------------------------ webhooks

registry.registerPath({
  method: "get",
  path: "/webhooks",
  summary: "List webhooks",
  security,
  responses: {
    200: jsonOf(listWebhooksResponseSchema, "Every registered webhook, newest first: no secrets."),
    401: r401,
  },
});

registry.registerPath({
  method: "post",
  path: "/webhooks",
  summary: "Register a webhook",
  description:
    "Deliveries are JSON POSTs signed `X-Corsac-Signature: sha256=<hex>`, an HMAC-SHA256 of the raw body with the returned secret. Payloads carry `{ event, timestamp, documentId, title, test_mode? }`; `recipient.*` events add `{ recipientId, name, email }`; `document.sealed` adds `{ status, signedPdfUrl, certificateUrl }`, the sealed terminal outcome plus the public verify capability URLs. The URL must be public http(s): private, loopback, and link-local destinations are rejected at registration and again at every delivery. Idempotency-Key is not honored here: the response carries the one-time secret, which must never enter the replay store, a retry mints a new webhook.",
  security,
  request: {
    body: jsonBody(createWebhookBodySchema, { required: true, description: "The subscription." }),
  },
  responses: {
    201: jsonOf(
      createdWebhookSchema,
      "The webhook plus its signing secret: shown ONCE, never retrievable again.",
    ),
    401: r401,
    422: problemOf("Validation failed: unknown event names, or a non-public URL"),
  },
});

registry.registerPath({
  method: "get",
  path: "/webhooks/{id}",
  summary: "Get a webhook",
  security,
  request: { params: idParam },
  responses: {
    200: jsonOf(Webhook, "The webhook: no secret."),
    401: r401,
    404: problemOf("Webhook not found"),
  },
});

registry.registerPath({
  method: "delete",
  path: "/webhooks/{id}",
  summary: "Delete a webhook",
  security,
  request: { params: idParam },
  responses: {
    204: { description: "Webhook deleted; its delivery history goes with it." },
    401: r401,
    404: problemOf("Webhook not found"),
  },
});

registry.registerPath({
  method: "post",
  path: "/webhooks/{id}/rotate-secret",
  summary: "Rotate the signing secret",
  security,
  request: { params: idParam },
  responses: {
    200: jsonOf(
      rotatedSecretSchema,
      "The fresh secret: shown ONCE; signatures under the old secret stop verifying immediately.",
    ),
    401: r401,
    404: problemOf("Webhook not found"),
  },
});

registry.registerPath({
  method: "get",
  path: "/webhooks/{id}/deliveries",
  summary: "List delivery attempts",
  security,
  request: { params: idParam, query: listQuery.omit({ include_test: true }) },
  responses: {
    200: jsonOf(
      listDeliveriesResponseSchema,
      "One page of delivery attempts, newest first. `deliveredAt` is null on failed attempts.",
    ),
    400: problemOf("Invalid cursor"),
    401: r401,
    404: problemOf("Webhook not found"),
  },
});

// ------------------------------------------------------------------------ me

registry.registerPath({
  method: "get",
  path: "/me",
  summary: "Whose key this is",
  description:
    "The key's owner: the person or agent every other call acts as. A read-scope key may call it. `kind` is `agent` for an organization service identity's key.",
  security,
  responses: {
    200: jsonOf(meResponseSchema, "The key's owner."),
    401: r401,
  },
});

// ----------------------------------------------------------------- generator

/** The full document. Pure: `baseUrl` is env().BASE_URL in the serving route. */
export function buildOpenApiDocument(baseUrl: string) {
  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: "3.1.0",
    info: {
      title: "Corsac Sign API",
      version: "1.0.0",
      description:
        "Bearer-authenticated REST surface over documents, templates, and signing ceremonies (spec §8). Errors are RFC 9457 problem+json.",
    },
    servers: [{ url: `${baseUrl}/api/v1` }],
  });
}
