import type { z } from "zod/v3";
import { apiActor, requireApiKey, requireKeyDocument } from "@/lib/api/auth";
import { apiError } from "@/lib/api/errors";
import { withIdempotency } from "@/lib/api/idempotency";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { toApiDocument, toApiRecipient } from "@/lib/api/serialize";
import { mailIsOff } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { emailBlocks } from "@/lib/email/blocked";
import { getDocumentDetail } from "@/lib/documents/queries";
import { sendDocument, updateSendSettings, type SendSettings } from "@/lib/documents/service";
import { sendDocumentBodySchema } from "./schemas";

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
    // Templates are never sendable: sending would stamp lifecycle timestamps on one.
    const doc = await requireKeyDocument(key, id, "document");
    if (doc instanceof Response) return doc;
    try {
      if (Object.keys(settings).length > 0) await updateSendSettings(db, id, settings);
      await sendDocument(db, id, apiActor(key));
    } catch (e) {
      return apiError(e);
    }
    const detail = (await getDocumentDetail(db, id))!;
    // With no mail backend the invitations stop at the transport, and a blocked address gets nothing, so a caller
    // must not say they went.
    const blocks = await emailBlocks(db, detail.recipients.map((r) => r.email));
    const blockOf = (r: { email: string }) => blocks.get(r.email.toLowerCase());
    const document = toApiDocument(detail.doc, detail.recipients, detail.fields);
    return Response.json(
      {
        ...document,
        recipients: detail.recipients.map((r) => ({ ...toApiRecipient(r), emailBlocked: blockOf(r) })),
        emailed: !mailIsOff() && detail.recipients.some((r) => r.sentAt && !blockOf(r)),
      },
      { status: 202 },
    );
  });
}
