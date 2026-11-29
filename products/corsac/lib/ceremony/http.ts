import type { z } from "zod/v3";
import { clientIp } from "@/lib/auth/request-guard";
import { OtpLockedError } from "@/lib/otp";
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

/**
 * The ceremony route layer's plumbing: request-meta extraction, the
 * typed-error → HTTP status mapping, and JSON body parsing. Routes stay
 * thin — parse, call the action, map.
 */

/** Encoded-size cap enforced by zod BEFORE any base64 decode (200 KB decoded). */
export const MAX_SIGNATURE_BASE64_CHARS = Math.ceil(MAX_SIGNATURE_BYTES / 3) * 4;

/** The HttpOnly cookie that binds a verified OTP to this browser (0009). */
export const CEREMONY_COOKIE = "corsac_ceremony";

/**
 * The Set-Cookie value that binds a verified OTP to this browser.
 *
 * Standalone it is `SameSite=Lax`. Framed inside a host app on another site,
 * the browser treats the ceremony's own requests as third-party and a Lax
 * cookie is never sent back, so the signer would verify the code and then be
 * asked for it again. For an embedded session only, it becomes
 * `SameSite=None; Secure; Partitioned`: None so it is sent in the frame,
 * Secure because None requires it, Partitioned (CHIPS) so it is keyed to the
 * embedding site and cannot follow the signer to another host page. Over plain
 * http (local development) None would be rejected, so it stays Lax there.
 * HttpOnly and the one-hour life are unchanged; the value only proves an OTP
 * for one token, and every request is still gated by that token.
 */
export function ceremonyCookie(session: string, opts: { secure: boolean; embedded: boolean }): string {
  const base = `${CEREMONY_COOKIE}=${session}; HttpOnly; Path=/; Max-Age=3600`;
  if (!opts.secure) return `${base}; SameSite=Lax`;
  return opts.embedded ? `${base}; Secure; SameSite=None; Partitioned` : `${base}; Secure; SameSite=Lax`;
}

/** Read one cookie value from the request Cookie header (no next/headers dep). */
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

/** Client IP (clientIp — a Next Request has no socket address) + user-agent. */
export function extractMeta(req: Request): ActionMeta {
  return {
    ip: clientIp(req),
    userAgent: req.headers.get("user-agent") ?? undefined,
    otpSession: readCookie(req, CEREMONY_COOKIE),
  };
}

/** Parse a JSON body against a schema; any failure throws ValidationError (→ 422). */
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

/** Map a thrown ceremony error to its HTTP response. Body: { error: <human message> }. */
export function toResponse(e: unknown): Response {
  if (e instanceof NotFoundError) return errorJson(404, e.message);
  if (e instanceof TurnError) return errorJson(409, e.message);
  if (e instanceof InvalidStateError) return errorJson(409, e.message);
  if (e instanceof ConsentRequiredError) return errorJson(403, e.message);
  if (e instanceof OtpRequiredError) return errorJson(403, e.message);
  if (e instanceof ValidationError) return errorJson(422, e.message);
  if (e instanceof InvalidFieldError) return errorJson(422, e.message);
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
