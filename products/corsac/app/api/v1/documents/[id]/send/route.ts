import type { z } from "zod/v3";
import { apiActor, requireApiKey, requireKeyDocument } from "@/lib/api/auth";
import { apiError } from "@/lib/api/errors";
import { withIdempotency } from "@/lib/api/idempotency";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { toApiDocument } from "@/lib/api/serialize";
import { mailIsOff } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { getDocumentDetail } from "@/lib/documents/queries";
import { sendDocument, updateSendSettings, type SendSettings } from "@/lib/documents/service";
import { sendDocumentBodySchema } from "./schemas";

/** POST /api/v1/documents/{id}/send — draft → pending, invites enqueued (spec §8). */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const rawBody = Buffer.from(await req.arrayBuffer());
  return withIdempotency(req, rawBody, key.id, async () => {
    let settings: SendSettings = {};
    const text = rawBody.toString("utf8").trim();
    if (text !== "") {
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return problem(422, "Validation failed", "The request body must be JSON");
      }
      const parsed = sendDocumentBodySchema.safeParse(json);
      if (!parsed.success) return zodProblem(parsed.error);
      const { expiresAt, ...rest }: z.infer<typeof sendDocumentBodySchema> = parsed.data;
      // A deadline already behind us would make the doc expired at send.
      if (typeof expiresAt === "string" && new Date(expiresAt).getTime() <= Date.now())
        return problem(422, "Validation failed", "expiresAt must be in the future");
      settings = {
        ...rest,
        ...(expiresAt !== undefined
          ? { expiresAt: expiresAt === null ? null : new Date(expiresAt) }
          : {}),
      };
    }
    // Templates are never sendable — sending would stamp lifecycle
    // timestamps on a template (spec §4: templates edit/delete freely).
    const doc = await requireKeyDocument(key, id, "document");
    if (doc instanceof Response) return doc;
    try {
      if (Object.keys(settings).length > 0) await updateSendSettings(db, id, settings);
      await sendDocument(db, id, apiActor(key));
    } catch (e) {
      return apiError(e);
    }
    const detail = (await getDocumentDetail(db, id))!;
    // `emailed`: whether the invitations leave by mail. On a box with no mail
    // backend they stop at the transport, so a caller must not say they went.
    return Response.json(
      { ...toApiDocument(detail.doc, detail.recipients, detail.fields), emailed: !mailIsOff() },
      { status: 202 },
    );
  });
}
