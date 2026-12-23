import { contentDisposition } from "@codefox/shared/files/serve.ts";
import { portalFile } from "@/lib/portal/views";
import { objectStore } from "@/lib/storage";
import { portalCaller } from "../../_ui/routes";

export const dynamic = "force-dynamic";

const RASTER = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/**
 * `portalFile` reads the account's own copy as wl_portal; anything else, a card attachment or an unexposed
 * field's file included, is the same 404. Inline only for a raster image, never as anything a browser would
 * run.
 */
export async function GET(req: Request, { params }: { params: Promise<{ file: string }> }): Promise<Response> {
  const caller = await portalCaller(req, { post: false });
  if ("refuse" in caller) return caller.refuse.status === 401 ? new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } }) : caller.refuse;
  const id = (await params).file;
  const f = await portalFile(caller.actor, id);
  if (!f) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  const bytes = await objectStore().get(`files/${f.id}`);
  const inline = new URL(req.url).searchParams.get("inline") === "1" && !!f.contentType && RASTER.has(f.contentType);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": inline ? f.contentType! : "application/octet-stream",
      "content-disposition": contentDisposition(f.name, inline ? "inline" : "attachment"),
      "content-length": String(bytes.byteLength),
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "private, no-store",
    },
  });
}
