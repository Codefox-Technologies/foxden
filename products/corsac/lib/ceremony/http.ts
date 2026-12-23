import type { z } from "zod/v3";
import { clientIp } from "@/lib/auth/request-guard";
import { OtpLockedError } from "@/lib/otp";
import { RateLimitedError } from "@/lib/rate-limit";
import { MAX_SIGNATURE_BYTES, type ActionMeta } from "./actions";
import {
  ConsentRequiredError,
  InvalidFieldError,
  InvalidStateError,
  NotFoundError,
  OtpRequiredError,
  TurnError,
  ValidationError,
} from "./errors";

/** Enforced by zod before any base64 decode (200 KB decoded). */
export const MAX_SIGNATURE_BASE64_CHARS = Math.ceil(MAX_SIGNATURE_BYTES / 3) * 4;

/** Binds a verified OTP to this browser. */
export const CEREMONY_COOKIE = "corsac_ceremony";

/**
 * `SameSite=Lax` standalone. In a host app's frame a Lax cookie is never sent back and the signer would be
 * asked for the code again, so an embedded session gets `SameSite=None; Secure; Partitioned`: Partitioned keys
 * it to the embedding site, so it cannot follow the signer to another host page. Over plain http None would be
 * rejected, so it stays Lax. The value only proves an OTP for one token, and every request is still gated by
 * that token.
 */
export function ceremonyCookie(session: string, opts: { secure: boolean; embedded: boolean }): string {
  const base = `${CEREMONY_COOKIE}=${session}; HttpOnly; Path=/; Max-Age=3600`;
  if (!opts.secure) return `${base}; SameSite=Lax`;
  return opts.embedded ? `${base}; Secure; SameSite=None; Partitioned` : `${base}; Secure; SameSite=Lax`;
}

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || undefined;
  }
  return undefined;
}

export function extractMeta(req: Request): ActionMeta {
  return {
    ip: clientIp(req),
    userAgent: req.headers.get("user-agent") ?? undefined,
    otpSession: readCookie(req, CEREMONY_COOKIE),
  };
}

/** Any failure is a ValidationError (422). */
export async function parseBody<S extends z.ZodTypeAny>(
  req: Request,
  schema: S,
): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new ValidationError("A JSON body is required");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue.path.join(".");
    throw new ValidationError(path ? `${path}: ${issue.message}` : issue.message);
  }
  return parsed.data;
}

export function toResponse(e: unknown): Response {
  if (e instanceof NotFoundError) return errorJson(404, e.message);
  if (e instanceof TurnError) return errorJson(409, e.message);
  if (e instanceof InvalidStateError) return errorJson(409, e.message);
  if (e instanceof ConsentRequiredError) return errorJson(403, e.message);
  if (e instanceof OtpRequiredError) return errorJson(403, e.message);
  if (e instanceof ValidationError) return errorJson(422, e.message);
  if (e instanceof InvalidFieldError) return errorJson(422, e.message);
  if (e instanceof RateLimitedError) return errorJson(429, e.message);
  if (e instanceof OtpLockedError) {
    return Response.json(
      {
        error: `Too many attempts. Try again in ${Math.max(1, Math.ceil((e.lockedUntil.getTime() - Date.now()) / 60_000))} minutes.`,
        lockedUntil: e.lockedUntil.toISOString(),
      },
      { status: 429 },
    );
  }
  console.error("unhandled ceremony error", e);
  return errorJson(500, "Something went wrong");
}

function errorJson(status: number, message: string): Response {
  return Response.json({ error: message }, { status });
}
