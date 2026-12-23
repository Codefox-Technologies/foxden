import { contentDisposition } from "@codefox/shared/files/serve.ts";
import { clientIp } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { readImage } from "@/lib/design/images";
import { openShareLink, previewMayFetch } from "@/lib/social/share-links";
import { documentRow, documentStream } from "@/lib/social/documents";
import { videoResponse } from "@/lib/social/video-response";
import { videoRow } from "@/lib/social/videos";
import { getObject } from "@/lib/storage";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const HEADERS = { "cache-control": "private, no-store", "x-content-type-options": "nosniff", "x-robots-tag": "noindex, nofollow" } as const;
const missing = () => new Response("Not found", { status: 404, headers: HEADERS });

/** Only a file the post shows, and only while the link is on: turning the link off takes its files with it. */
export async function GET(req: Request, { params }: { params: Promise<{ token: string; kind: string; name: string }> }): Promise<Response> {
  const { token, kind, name } = await params;
  if (!previewMayFetch(clientIp(req) ?? null)) return new Response("Too many requests", { status: 429, headers: HEADERS });
  const db = getDb();
  const opened = await openShareLink(db, token);
  if (!opened) return missing();
  const { shown } = opened;
  if (kind === "picture") {
    const image = Object.values(shown.pictures).includes(name) ? await readImage(db, name) : null;
    return image ? new Response(new Uint8Array(image.bytes), { headers: { ...HEADERS, "content-type": image.mime, "content-length": String(image.bytes.length) } }) : missing();
  }
  if (kind === "card") {
    if (!/^[0-9a-f]{32}\.jpg$/.test(name) || !shown.accounts.some((a) => a.rendition.card?.image === `cards/${name}`)) return missing();
    try {
      return new Response(new Uint8Array(await getObject(`cards/${name}`)), { headers: { ...HEADERS, "content-type": "image/jpeg" } });
    } catch {
      return missing();
    }
  }
  if (kind === "video" && shown.accounts.some((a) => a.rendition.video?.videoId === name)) {
    const v = await videoRow(db, name);
    return v && v.state === "ready" ? videoResponse(req, v, "inline") : missing();
  }
  const pdf = kind === "document" ? shown.accounts.find((a) => a.rendition.document?.documentId === name)?.rendition.document : null;
  if (pdf) {
    const row = await documentRow(db, name);
    // An attachment that runs nothing, named by the title its readers will see, never by the file's own name.
    const title = pdf.title || "document";
    return row
      ? new Response(documentStream(row), {
          headers: {
            ...HEADERS,
            "content-type": "application/pdf",
            "content-length": String(row.bytes),
            "content-disposition": contentDisposition(`${title}.pdf`),
            "content-security-policy": "sandbox",
          },
        })
      : missing();
  }
  return missing();
}
