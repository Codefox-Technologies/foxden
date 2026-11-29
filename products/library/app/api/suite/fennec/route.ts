import { verifyFennecToLibrary, type LibraryFennecError } from "@codefox/shared/contracts/library-fennec.ts";
import { fennecPeer } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { receiveFennec } from "@/lib/integrations/fennec/receive";

/**
 * POST /api/suite/fennec: everything Fennec sends (design §14), on `@codefox/shared/contracts/library-fennec.ts`.
 * Off until the pair is set (`fennecPeer()`). The signature covers `${timestamp}.${body}` as sent, so the
 * body is read as text and verified before anything parses it; `lib/integrations/fennec/receive.ts` does
 * the rest. A refusal is a code, never prose: it lands in Fennec's job log.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A move is a few hundred lines of JSON at most (200 versions); anything far past that is not Fennec's. */
const MAX_BODY_CHARS = 1_000_000;

const refuse = (error: LibraryFennecError, status: number) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request): Promise<Response> {
  const peer = fennecPeer();
  if (!peer) return refuse("not_configured", 503);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_CHARS) return refuse("invalid_body", 400);
  const raw = await request.text();
  if (raw.length > MAX_BODY_CHARS) return refuse("invalid_body", 400);
  const verified = verifyFennecToLibrary({ rawBody: raw, headers: request.headers, secret: peer.secret });
  if (!verified.ok) return refuse(verified.code, 401);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return refuse("invalid_body", 400);
  }
  const received = await receiveFennec(getDb(), body);
  if (!received.ok) return refuse(received.error, received.status);
  return Response.json(received.answer, { headers: { "cache-control": "no-store" } });
}
