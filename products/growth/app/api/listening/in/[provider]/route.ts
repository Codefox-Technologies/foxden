import { readCapped } from "@codefox/shared/http/body.ts";
import { getDb } from "@/lib/db/client";
import { receivePush } from "@/lib/listening/sources/bought";
import { PROVIDER_LIMITS, SIGNATURE_HEADER } from "@/lib/listening/sources/provider";

/**
 * The provider's secret checks `X-Growth-Signature` before anything else, the door's limit included. A batch is
 * stored once per batch id. Nothing here answers a 500 for what a caller sent.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const answer = (status: number, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

export async function POST(req: Request, { params }: { params: Promise<{ provider: string }> }): Promise<Response> {
  const { provider } = await params;
  const length = Number(req.headers.get("content-length") ?? "0");
  if (length > PROVIDER_LIMITS.bodyBytes) return answer(413, { error: "A batch is at most 2 MB." });
  // Capped in bytes as it is read: a body with no content-length, or with characters wider than a byte, is never
  // read whole.
  const bytes = await readCapped(req, PROVIDER_LIMITS.bodyBytes);
  if (bytes === null) return answer(413, { error: "A batch is at most 2 MB." });
  const body = new TextDecoder().decode(bytes);
  const done = await receivePush(getDb(), provider, body, req.headers.get(SIGNATURE_HEADER));
  return answer(done.status, done.body, done.headers);
}
