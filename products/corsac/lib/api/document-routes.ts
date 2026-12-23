import type { z } from "zod/v3";
import { apiActor, keyAgent, requireApiKey } from "@/lib/api/auth";
import { apiError } from "@/lib/api/errors";
import { withIdempotency } from "@/lib/api/idempotency";
import { encodeCursor, pageParams } from "@/lib/api/pagination";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { toApiDocument } from "@/lib/api/serialize";
import { db } from "@/lib/db/client";
import { getDocumentDetail, listDocumentsWithRecipients } from "@/lib/documents/queries";
import { createDocument } from "@/lib/documents/service";
import { sourceRefSchema } from "@/app/api/v1/templates/[id]/documents/schemas";

/*
 * The two halves /api/v1/documents and /api/v1/templates share, which is all of
 * them: a template is a document row of another `kind`. The route files keep
 * their own schema (templates' is strict) and
 * their own doc comment; the handling was the same fifty lines twice.
 */

type Kind = "document" | "template";

/** POST — create a draft of `kind` from a multipart PDF upload (spec §8). */
export async function createFromUpload(
  req: Request,
  kind: Kind,
  schema: z.ZodType<{ title: string; test_mode?: "true" | "false"; source_app?: string; source_kind?: string; source_id?: string }>,
): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  // Snapshot the raw bytes for the idempotency fingerprint BEFORE formData()
  // consumes the body (the clone taps the stream; the original stays readable).
  const rawBody = Buffer.from(await req.clone().arrayBuffer());
  return withIdempotency(req, rawBody, key.id, async () => {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return problem(422, "Validation failed", "A multipart/form-data body is required");
    }
    const file = form.get("file");
    if (!(file instanceof File))
      return problem(422, "Validation failed", "A `file` part carrying the PDF is required");
    const parsed = schema.safeParse({
      title: form.get("title") ?? undefined,
      test_mode: form.get("test_mode") ?? undefined,
      source_app: form.get("source_app") ?? undefined,
      source_kind: form.get("source_kind") ?? undefined,
      source_id: form.get("source_id") ?? undefined,
    });
    if (!parsed.success) return zodProblem(parsed.error);
    const { source_app: app, source_kind, source_id } = parsed.data;
    const source = app || source_kind || source_id ? sourceRefSchema.safeParse({ app, kind: source_kind, id: source_id }) : null;
    if (source && !source.success) return zodProblem(source.error);
    try {
      const { id } = await createDocument(db, {
        ownerId: key.createdBy,
        title: parsed.data.title,
        ...(kind === "template" ? { kind } : {}),
        testMode: parsed.data.test_mode === "true",
        ...(source ? { source: source.data } : {}),
        pdf: { bytes: Buffer.from(await file.arrayBuffer()), filename: file.name },
        actor: apiActor(key),
      });
      const detail = (await getDocumentDetail(db, id))!;
      return Response.json(toApiDocument(detail.doc, detail.recipients, detail.fields), {
        status: 201,
      });
    } catch (e) {
      return apiError(e);
    }
  });
}

/**
 * GET: keyset-paginated list of `kind`; test_mode hidden unless ?include_test=true.
 * A key lists its creator's rows; an agent's key also lists the templates the
 * organisation shares (the ladder's `org` rung, `requireUsableTemplate`'s rule).
 */
export async function listByKind(req: Request, kind: Kind): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const url = new URL(req.url);
  const { limit, cursor } = pageParams(url);
  if (cursor === "invalid") return problem(400, "Invalid cursor");
  const agent = kind === "template" ? await keyAgent(key) : null;
  const rows = await listDocumentsWithRecipients(db, {
    kind,
    // No email on the viewer: the share arm never widens what a key sees.
    ...(agent ? { viewer: { id: agent.id, role: agent.role } } : { ownerId: key.createdBy }),
    limit: limit + 1, // the extra row decides nextCursor
    before: cursor ?? undefined,
    includeTest: url.searchParams.get("include_test") === "true",
  });
  const page = rows.slice(0, limit);
  const nextCursor = rows.length > limit ? encodeCursor(page[page.length - 1]) : null;
  return Response.json({ data: page.map((d) => toApiDocument(d, d.recipients)), nextCursor });
}
