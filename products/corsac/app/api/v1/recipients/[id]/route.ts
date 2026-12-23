import { apiActor, requireApiKey, requireKeyDocument } from "@/lib/api/auth";
import { apiError } from "@/lib/api/errors";
import { withIdempotency } from "@/lib/api/idempotency";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { toApiRecipient } from "@/lib/api/serialize";
import { db } from "@/lib/db/client";
import { emailBlockFor } from "@/lib/email/blocked";
import { editRecipient, getRecipient, setRecipientAccessCode } from "@/lib/documents/recipients";
import { editRecipientBodySchema } from "./schemas";

/**
 * The access code is never returned. The service enforces that a pending signer who has not viewed gets a
 * rotated token and a fresh invite, and that one who has viewed is immutable (409).
 */
export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const rawBody = Buffer.from(await req.arrayBuffer());
  return withIdempotency(req, rawBody, key.id, async () => {
    let json: unknown;
    try {
      json = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return problem(422, "Validation failed", "The request body must be JSON");
    }
    const parsed = editRecipientBodySchema.safeParse(json);
    if (!parsed.success) return zodProblem(parsed.error);
    // The document's owner decides; one this key cannot reach is reported as a missing recipient.
    const rcp = await getRecipient(db, id);
    const owned = rcp && (await requireKeyDocument(key, rcp.documentId));
    if (!rcp || owned instanceof Response)
      return problem(404, "Not found", `recipient not found: ${id}`);
    try {
      const { accessCode, ...contact } = parsed.data;
      // A code-only patch must not trip editRecipient's viewed refusal: a signer who lost the code after opening the
      // link needs a reset.
      let row =
        contact.name !== undefined || contact.email !== undefined
          ? await editRecipient(db, id, contact, apiActor(key))
          : rcp;
      if (accessCode !== undefined) row = await setRecipientAccessCode(db, id, accessCode);
      return Response.json({ ...toApiRecipient(row), emailBlocked: (await emailBlockFor(db, row.email)) ?? undefined });
    } catch (e) {
      return apiError(e);
    }
  });
}
