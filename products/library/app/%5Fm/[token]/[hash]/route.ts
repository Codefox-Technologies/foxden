import { getDb } from "@/lib/db/client";
import { blobStore } from "@/lib/files/store";
import { serveMedia } from "@/lib/artifacts/media";

/**
 * GET /_m/<token>/<sha256>: a member's artifact media (lib/artifacts/media.ts). The folder is `%5Fm` because the
 * App Router keeps a folder named `_m` private.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ token: string; hash: string }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { token, hash } = await params;
  return serveMedia(getDb(), blobStore(), token, hash, "app", request);
}

export const HEAD = GET;
