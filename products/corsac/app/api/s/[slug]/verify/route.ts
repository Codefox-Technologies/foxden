import { z } from "zod/v3";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { NotFoundError } from "@/lib/ceremony/errors";
import { extractMeta } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";
import { verifyAndCreate } from "@/lib/directlink/service";
import { InvalidStateError } from "@/lib/documents/service";
import { OTP_CODE_LENGTH } from "@/lib/otp";
import { rateLimit } from "@codefox/shared/http/rate-limit";
import { boundedJson } from "@codefox/shared/http/body";

/**
 * Public, no API key. A wrong code creates nothing. The OTP attempt budget guards the code; the per-IP budget
 * keeps a caller from grinding slugs and codes, and is checked before the body is read, so nothing reaches the
 * database.
 */

const bodySchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().email().max(320),
    code: z
      .string()
      .regex(new RegExp(`^\\d{${OTP_CODE_LENGTH}}$`), `The code is ${OTP_CODE_LENGTH} digits`),
  })
  .strict();

export async function POST(
  req: Request,
  ctx: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await ctx.params;
  const { ip, userAgent } = extractMeta(req);
  if (!rateLimit("dl-verify-ip", ip ?? "unknown", { max: 10, windowMs: 10 * 60_000 })) {
    return problem(429, "Too many requests", "Too many attempts. Try again later.");
  }
  let json: unknown;
  try {
    json = await boundedJson(req, 16384);
  } catch {
    return problem(422, "Validation failed", "The request body must be JSON");
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) return zodProblem(parsed.error);
  try {
    const result = await verifyAndCreate(db, slug, { ...parsed.data, ip, userAgent });
    return Response.json(result);
  } catch (e) {
    if (e instanceof NotFoundError) return problem(404, "Not found", "Unknown direct link");
    if (e instanceof InvalidStateError) return problem(409, "Conflict", e.message);
    throw e;
  }
}
