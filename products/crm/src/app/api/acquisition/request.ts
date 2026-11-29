import { NextResponse, type NextRequest } from "next/server";
import { verifyTimestampedHmacSignature } from "@/common/crypto";
import { env, features } from "@/config/env";

/**
 * Single source for mapping an acquisition-run domain error to an HTTP
 * status. Every run route (lease/heartbeat/complete/observations) shares
 * it, so a known code can never silently leak as a 500 the way
 * campaign_not_found did in the lease route. Anything unlisted is a real
 * 500 and gets logged.
 */
const RUN_ERROR_STATUS: Record<string, number> = {
  invalid_lease_token: 403,
  batches_pending: 409,
  campaign_not_found: 409,
  completion_conflict: 409,
  idempotency_conflict: 409,
  lease_expired: 409,
  lease_request_expired: 409,
  run_not_active: 409,
  run_not_found: 409,
  run_time_limit: 409,
};

export function mapAcquisitionRunError(error: unknown, context: string): NextResponse {
  const code = error instanceof Error ? error.message : "unexpected_error";
  const status = RUN_ERROR_STATUS[code];
  if (status) return NextResponse.json({ error: code }, { status });
  console.error(`[acquisition] ${context} failed`, error);
  return NextResponse.json({ error: "internal error" }, { status: 500 });
}

export async function readAuthenticatedAcquisitionRequest(
  req: NextRequest,
): Promise<{ rawBody: string; json: unknown } | { error: string; status: number }> {
  if (!features.acquisitionWorker()) {
    return { error: "acquisition worker not configured", status: 503 };
  }
  const maximumBytes = 1_048_576;
  const declaredLength = Number(req.headers.get("content-length") ?? 0);
  if (declaredLength > maximumBytes) {
    return { error: "request body too large", status: 413 };
  }
  const rawBody = await req.text();
  if (Buffer.byteLength(rawBody, "utf8") > maximumBytes) {
    return { error: "request body too large", status: 413 };
  }
  const timestamp = req.headers.get("x-codefox-timestamp");
  const signature = req.headers.get("x-codefox-acquisition-signature");
  if (
    !verifyTimestampedHmacSignature(
      env().ACQUISITION_WORKER_SECRET!,
      timestamp,
      rawBody,
      signature,
    )
  ) {
    return { error: "invalid signature", status: 401 };
  }
  try {
    return { rawBody, json: JSON.parse(rawBody) as unknown };
  } catch {
    return { error: "invalid JSON", status: 400 };
  }
}
