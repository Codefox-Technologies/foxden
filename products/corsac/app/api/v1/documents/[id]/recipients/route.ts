import { requireApiKey, requireKeyDocument } from "@/lib/api/auth";
import { apiError } from "@/lib/api/errors";
import { withIdempotency } from "@/lib/api/idempotency";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { toApiRecipient } from "@/lib/api/serialize";
import { db } from "@/lib/db/client";
import { addRecipient } from "@/lib/documents/recipients";
import { addRecipientBodySchema } from "./schemas";

/** POST /api/v1/documents/{id}/recipients — add a recipient to a draft (spec §5/§8). */
export async function POST(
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
    const parsed = addRecipientBodySchema.safeParse(json);
    if (!parsed.success) return zodProblem(parsed.error);
    const owned = await requireKeyDocument(key, id);
    if (owned instanceof Response) return owned;
    try {
      const row = await addRecipient(db, id, parsed.data);
      return Response.json(toApiRecipient(row), { status: 201 });
    } catch (e) {
      return apiError(e);
    }
  });
}
