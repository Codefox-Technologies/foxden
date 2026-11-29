import { serveLibraryWebhook } from "@/lib/library-pairing";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/webhooks/library: what Library asks of Arctic while the two are paired (which calls it wants, and a page
 * of past calls), signed with LIBRARY_ARCTIC_SECRET. `lib/library-pairing.ts` is the whole of it; it answers 503 and
 * writes nothing while Library is not paired.
 */
export function POST(req: Request) {
  return serveLibraryWebhook(req);
}
