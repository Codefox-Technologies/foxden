import { claimedFilingSource, verifyLibraryFiling, type LibraryFilingError } from "@codefox/shared/contracts/library-filing.ts";
import { filingPeer } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { receiveFiling } from "@/lib/integrations/suite/filing";

/**
 * POST /api/suite/documents: every product's documents, filed here, on
 * `@codefox/shared/contracts/library-filing.ts`. The request names its product in a header, which picks the
 * pair's secret; the signature over `${timestamp}.${body}` proves it, before anything parses the body, and the
 * body must name the same product. Off for a product until its pair is set (`filingPeer`).
 * `lib/integrations/suite/filing.ts` does the rest. A refusal is a code, never prose: it lands in the product's
 * job log.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A filing is a reference and a few lines of facts; anything far past that is not a product's. */
const MAX_BODY_CHARS = 64_000;

const refuse = (error: LibraryFilingError, status: number) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request): Promise<Response> {
  const source = claimedFilingSource(request.headers);
  const peer = source ? filingPeer(source) : null;
  if (!source || !peer) return refuse("not_configured", 503);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_CHARS) return refuse("invalid_body", 400);
  const raw = await request.text();
  if (raw.length > MAX_BODY_CHARS) return refuse("invalid_body", 400);
  const verified = verifyLibraryFiling({ rawBody: raw, headers: request.headers, secret: peer.secret });
  if (!verified.ok) return refuse(verified.code, 401);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return refuse("invalid_body", 400);
  }
  // Signed by this product's pair, so it may only file as itself.
  if ((body as { source?: unknown } | null)?.source !== source) return refuse("invalid_body", 400);
  const received = await receiveFiling(getDb(), body);
  if (!received.ok) return refuse(received.error, received.status);
  return Response.json(received.answer, { headers: { "cache-control": "no-store" } });
}
