import { z } from "zod/v3";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { NotFoundError } from "@/lib/ceremony/errors";
import { extractMeta } from "@/lib/ceremony/http";
import { codesCannotArrive } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { requestDirectLinkCode } from "@/lib/directlink/service";
import { OtpLockedError } from "@/lib/otp";
import { RateLimitedError } from "@/lib/rate-limit";
import { boundedJson } from "@codefox/shared/http/body";

/**
 * POST /api/s/{slug}/request-code — public identity capture for the §8
 * direct-link flow (no API key): validates name+email, then emails a
 * 6-digit code. Abuse-limited per IP and per slug inside the service.
 */

const bodySchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().email().max(320),
  })
  .strict();

export async function POST(
  req: Request,
  ctx: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await ctx.params;
  // No code can reach anyone with mail off: refuse rather than answer ok and
  // leave the visitor waiting.
  if (codesCannotArrive())
    return problem(503, "Mail is off", "This server does not send email yet, so no code can be sent. Ask the sender for the document instead.");
  const { ip } = extractMeta(req);
  let json: unknown;
  try {
    json = await boundedJson(req, 16384);
  } catch {
    return problem(422, "Validation failed", "The request body must be JSON");
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) return zodProblem(parsed.error);
  try {
    await requestDirectLinkCode(db, slug, { ...parsed.data, ip });
    return Response.json({ ok: true });
  } catch (e) {
    if (e instanceof NotFoundError) return problem(404, "Not found", "Unknown direct link");
    if (e instanceof RateLimitedError) return problem(429, "Too many requests", e.message);
    if (e instanceof OtpLockedError)
      return problem(429, "Too many attempts", `Locked until ${e.lockedUntil.toISOString()}`);
    throw e;
  }
}
