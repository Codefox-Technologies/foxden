import { getDb } from "@/lib/db/client";
import { blobStore } from "@/lib/files/store";
import { serveFolderFile } from "@/lib/artifacts/folder";
import { serveFrame } from "@/lib/artifacts/serve";

/**
 * GET /r/_f/<token>/index.html: an outsider's artifact frame, as its folder's page, on the rooms origin
 * (lib/artifacts/serve.ts), and GET /r/_f/<token>/<path>: a picture, video or audio file of that folder, by name
 * (lib/artifacts/folder.ts).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ token: string; path: string[] }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { token, path } = await params;
  if (path.length === 1 && path[0] === "index.html") return serveFrame(getDb(), blobStore(), token, "rooms", request, new Date(), true);
  return serveFolderFile(getDb(), blobStore(), token, path, "rooms", request);
}

export const HEAD = GET;
