import { getDb } from "@/lib/db/client";
import { blobStore } from "@/lib/files/store";
import { serveFrame } from "@/lib/artifacts/serve";

/**
 * GET /_f/<token>: a member's artifact frame (lib/artifacts/serve.ts). The folder is `%5Ff` because the
 * App Router keeps a folder named `_f` private.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  return serveFrame(getDb(), blobStore(), (await params).token, "app", request);
}
