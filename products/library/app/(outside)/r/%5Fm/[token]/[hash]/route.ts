import { getDb } from "@/lib/db/client";
import { blobStore } from "@/lib/files/store";
import { serveMedia } from "@/lib/artifacts/media";

/**
 * GET /r/_m/<token>/<sha256>: an outsider's artifact media, on the rooms origin (lib/artifacts/media.ts).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ token: string; hash: string }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { token, hash } = await params;
  return serveMedia(getDb(), blobStore(), token, hash, "rooms", request);
}

export const HEAD = GET;
