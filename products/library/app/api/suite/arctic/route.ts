import { SIGNATURE_HEADER, verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { arcticSecret } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { receiveArctic, type ArcticRefusal } from "@/lib/brain/listen/receive";

/**
 * POST /api/suite/arctic: the brain's listener (B2). Arctic sends the suite's own `meeting.enhanced`
 * and `meeting.deleted` here, as it sends them to Fennec, signed over the body with the pair's secret
 * (`LIBRARY_ARCTIC_SECRET`, the same on both boxes). Off until that secret is set: an apex alone never brings a call
 * in. The body is read as text and verified before anything parses it; lib/brain/listen/receive.ts does the rest. A
 * refusal is a code, never prose: it lands in Arctic's outbox log, which retries anything but a 4xx.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A meeting's transcript is capped at 200,000 characters; a body far past that is not Arctic's. */
const MAX_BODY_CHARS = 2_000_000;

type RouteError = ArcticRefusal | "not_configured" | "bad_signature";
const refuse = (error: RouteError, status: number) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request): Promise<Response> {
  const secret = arcticSecret();
  if (!secret) return refuse("not_configured", 503);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_CHARS) return refuse("invalid_body", 400);
  const raw = await request.text();
  if (raw.length > MAX_BODY_CHARS) return refuse("invalid_body", 400);
  if (!verifySignature(raw, secret, request.headers.get(SIGNATURE_HEADER))) return refuse("bad_signature", 401);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return refuse("invalid_body", 400);
  }
  const received = await receiveArctic(getDb(), body);
  if (!received.ok) return refuse(received.error, received.status);
  return Response.json({ outcome: received.outcome }, { headers: { "cache-control": "no-store" } });
}
