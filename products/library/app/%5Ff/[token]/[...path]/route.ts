import { getDb } from "@/lib/db/client";
import { blobStore } from "@/lib/files/store";
import { serveFolderFile } from "@/lib/artifacts/folder";
import { serveFrame } from "@/lib/artifacts/serve";

/**
 * GET /_f/<token>/index.html: a member's artifact frame, as its folder's page (lib/artifacts/serve.ts), and
 * GET /_f/<token>/<path>: a picture, video or audio file of that folder, by name (lib/artifacts/folder.ts).
 * The folder is `%5Ff` because the App Router keeps a folder named `_f` private.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ token: string; path: string[] }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { token, path } = await params;
  if (path.length === 1 && path[0] === "index.html") return serveFrame(getDb(), blobStore(), token, "app", request, new Date(), true);
  return serveFolderFile(getDb(), blobStore(), token, path, "app", request);
}

export const HEAD = GET;
