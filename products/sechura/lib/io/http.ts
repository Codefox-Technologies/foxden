import { contentDisposition } from "@codefox/shared/files/serve.ts";
import { readJson } from "@codefox/shared/http/body.ts";
import type { Actor } from "@/lib/access/actor";
import { currentActor, isSameOrigin } from "@/lib/auth/cookies";
import { isDomainError, type DomainErrorCode } from "@/lib/core/errors";

/** The session-cookie surface (the UI's). REST and MCP call the same lib/io functions with their own actor. */
const STATUS: Partial<Record<DomainErrorCode, number>> = {
  not_found: 404, forbidden: 403, validation: 422, required_field: 422, unique_violation: 409,
  reauth_required: 401, rate_limited: 429, field_converting: 409,
};

export function errorResponse(e: unknown): Response {
  if (!isDomainError(e)) throw e;
  return Response.json({ error: { code: e.code, message: e.message } }, { status: STATUS[e.code] ?? 400 });
}

/** For a POST, a same-origin request too; else the refusal to return. */
export async function sessionActor(req: Request): Promise<Actor | Response> {
  if (req.method !== "GET" && !isSameOrigin(req)) return Response.json({ error: { code: "forbidden", message: "Bad origin." } }, { status: 403 });
  const actor = await currentActor();
  return actor ?? Response.json({ error: { code: "unauthenticated", message: "Sign in first." } }, { status: 401 });
}

export async function jsonBody(req: Request, maxBytes = 256 * 1024): Promise<unknown | Response> {
  const r = await readJson(req, maxBytes);
  return r.ok ? r.value : Response.json({ error: { code: r.error, message: "Send a JSON body." } }, { status: r.error === "payload_too_large" ? 413 : 400 });
}

/** RFC 5987 file name, never sniffed, never cached. */
export function attachment(body: Buffer, fileName: string, contentType: string): Response {
  return new Response(new Uint8Array(body), {
    headers: {
      "content-type": contentType,
      "content-disposition": contentDisposition(fileName),
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}
