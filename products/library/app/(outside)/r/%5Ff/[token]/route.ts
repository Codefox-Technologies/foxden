import { getDb } from "@/lib/db/client";
import { blobStore } from "@/lib/files/store";
import { serveFrame } from "@/lib/artifacts/serve";

/** GET /r/_f/<token>: an outsider's artifact frame, on the rooms origin (lib/artifacts/serve.ts). */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  return serveFrame(getDb(), blobStore(), (await params).token, "rooms", request);
}
