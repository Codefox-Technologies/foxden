import { libraryLookupSchema, verifyLibraryToFennec, type FennecLibraryError } from "@codefox/shared/contracts/library-fennec.ts";
import { env, features } from "@/config/env";
import { db } from "@/db/client";
import { answerLookup } from "@/modules/library/lookups";
import { libraryOrgId } from "@/modules/library/pair";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/suite/library: a Library room's lookups (phase 2's deal rooms), on
 * `@codefox/shared/contracts/library-fennec.ts`, answered in the request: a
 * deal's facts, its own document's state (re-checked in Corsac first, so a void
 * Fennec never heard of still closes the room), its company's brand kit, and
 * the signing link's outsider-delivery decision (`library.outsider.delivery`,
 * decided by `decideOutsiderDelivery`).
 *
 * Off (503) until the pair is set. The signature covers `${timestamp}.${body}`
 * as sent, so the body is read as text and verified before anything parses it,
 * inside the suite's 300 s window. A lookup for another organisation than this
 * instance's is refused. A refusal is a code, never prose.
 */

const MAX_BODY_CHARS = 64_000;

const refuse = (error: FennecLibraryError, status: number) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request): Promise<Response> {
  const secret = env().LIBRARY_FENNEC_SECRET;
  if (!features.libraryPair() || !secret) return refuse("not_configured", 503);
  const raw = await request.text();
  if (raw.length > MAX_BODY_CHARS) return refuse("invalid_body", 400);
  const verified = verifyLibraryToFennec({ rawBody: raw, headers: request.headers, secret });
  if (!verified.ok) return refuse(verified.code, 401);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return refuse("invalid_body", 400);
  }
  const parsed = libraryLookupSchema.safeParse(body);
  if (!parsed.success) return refuse("invalid_body", 400);
  if (parsed.data.orgId !== libraryOrgId()) return refuse("unknown_org", 403);
  return Response.json(await answerLookup(db, parsed.data), { headers: { "cache-control": "no-store" } });
}
