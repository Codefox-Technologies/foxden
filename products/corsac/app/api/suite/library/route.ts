import {
  libraryToCorsacSchema,
  verifyLibraryToCorsac,
  type CorsacLibraryError,
} from "@codefox/shared/contracts/library-corsac.ts";
import { libraryCorsacSecret } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { decideLibraryDelivery, firstSighting } from "@/lib/library/delivery";
import { instanceOrgId } from "@/lib/suite/notify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/suite/library: Vulpes Library's door (Library phase 4, rooms by
 * reference, `@codefox/shared/contracts/library-corsac.ts`). One message,
 * `library.outsider.delivery`: may this visitor of a Library room see this
 * signed document? Decided by `decideLibraryDelivery`, answered in the request
 * with the shared outsider-delivery contract.
 *
 * Off (503) until LIBRARY_CORSAC_SECRET is set. The signature covers
 * `${timestamp}.${body}` as sent, so the body is read as text and verified
 * before anything parses it, inside the suite's 300 s window; a message id the
 * door has already answered is a replay, refused as `stale_request` (the
 * contract's closed list has no other word for it). A message for another
 * organisation than this instance's is refused. A refusal is a code, never
 * prose.
 *
 * This is the signed product-to-product link phase 8 asks for, and Library's
 * only way to a signed document. Library's signing still runs on the service
 * identity's key until phase 8 moves it here.
 */

const MAX_BODY_CHARS = 64_000;

const refuse = (error: CorsacLibraryError, status: number) =>
  Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request): Promise<Response> {
  const secret = libraryCorsacSecret();
  if (!secret) return refuse("not_configured", 503);
  const raw = await request.text();
  if (raw.length > MAX_BODY_CHARS) return refuse("invalid_body", 400);
  const verified = verifyLibraryToCorsac({ rawBody: raw, headers: request.headers, secret });
  if (!verified.ok) return refuse(verified.code, 401);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return refuse("invalid_body", 400);
  }
  const parsed = libraryToCorsacSchema.safeParse(body);
  if (!parsed.success) return refuse("invalid_body", 400);
  if (parsed.data.orgId !== instanceOrgId()) return refuse("unknown_org", 403);
  if (!(await firstSighting(db, parsed.data.id))) return refuse("stale_request", 401);
  return Response.json(await decideLibraryDelivery(db, parsed.data.delivery), {
    headers: { "cache-control": "no-store" },
  });
}
