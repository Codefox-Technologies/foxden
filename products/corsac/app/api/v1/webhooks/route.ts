import { requireApiKey } from "@/lib/api/auth";
import { apiError } from "@/lib/api/errors";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { toApiWebhook } from "@/lib/api/serialize";
import { db } from "@/lib/db/client";
import { createWebhook, getWebhook, listWebhooks } from "@/lib/webhooks/service";
import { createWebhookBodySchema } from "./schemas";

/**
 * POST /api/v1/webhooks — register a webhook (spec §8). The signing secret
 * is returned ONCE, here. Deliberately NOT wrapped in withIdempotency: the
 * replay store persists 2xx bodies as plaintext jsonb, which would put the
 * secret at rest unencrypted — the one posture the webhook service forbids.
 */
export async function POST(req: Request): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return problem(422, "Validation failed", "The request body must be JSON");
  }
  const parsed = createWebhookBodySchema.safeParse(json);
  if (!parsed.success) return zodProblem(parsed.error);
  try {
    // The SSRF guard runs inside createWebhook; apiError maps SsrfError → 422.
    const { id, secret } = await createWebhook(db, { ...parsed.data, createdBy: key.createdBy });
    const row = (await getWebhook(db, id))!;
    return Response.json({ ...toApiWebhook(row), secret }, { status: 201 });
  } catch (e) {
    return apiError(e);
  }
}

/** GET /api/v1/webhooks — the webhooks this key's creator registered, newest first, secretless. */
export async function GET(req: Request): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const rows = (await listWebhooks(db)).filter((w) => w.createdBy === key.createdBy);
  return Response.json({ data: rows.map(toApiWebhook) });
}
