import { apiActor, requireApiKey, requireKeyDocument } from "@/lib/api/auth";
import { apiError } from "@/lib/api/errors";
import { withIdempotency } from "@/lib/api/idempotency";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { toApiRecipient } from "@/lib/api/serialize";
import { db } from "@/lib/db/client";
import { editRecipient, getRecipient, setRecipientAccessCode } from "@/lib/documents/recipients";
import { editRecipientBodySchema } from "./schemas";

/**
 * PATCH /api/v1/recipients/{id} — edit a recipient's contact details, or set
 * or reset their access code (the code is never returned). The
 * service enforces spec §5: pending-unviewed signers get a rotated token +
 * fresh invite; a recipient who has viewed is immutable (409).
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
    // A recipient is reachable only through its document, so the document's
    // owner decides — an unreachable one is reported as a missing recipient,
    // which is what it is from this key's side of the fence.
    const rcp = await getRecipient(db, id);
    const owned = rcp && (await requireKeyDocument(key, rcp.documentId));
    if (!rcp || owned instanceof Response)
      return problem(404, "Not found", `recipient not found: ${id}`);
    try {
      const { accessCode, ...contact } = parsed.data;
      // A code-only patch must not trip editRecipient's viewed refusal: a signer
      // who lost the code after opening the link is exactly who needs a reset.
      let row =
        contact.name !== undefined || contact.email !== undefined
          ? await editRecipient(db, id, contact, apiActor(key))
          : rcp;
      if (accessCode !== undefined) row = await setRecipientAccessCode(db, id, accessCode);
      return Response.json(toApiRecipient(row));
    } catch (e) {
      return apiError(e);
    }
  });
}
