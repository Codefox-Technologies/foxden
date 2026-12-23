import { backTo, doesNotWork, READER_HEADERS } from "@/lib/campaigns/reader-http";
import { clientIp } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { addOutsideComment, sharePath } from "@/lib/social/share-links";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** In bytes: a name and 2,000 characters fit many times over. */
const BODY_LIMIT = 32 * 1024;

/** Taken only from the page itself (another site's post is refused unread), limited by address and by link. */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) return doesNotWork();
  const site = req.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") return new Response("Send your comment from the page itself.", { status: 403, headers: READER_HEADERS });
  const length = Number(req.headers.get("content-length") ?? Number.NaN);
  if (!Number.isFinite(length) || length > BODY_LIMIT) return new Response("That is too long.", { status: 413, headers: READER_HEADERS });
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return doesNotWork();
  }
  const result = await addOutsideComment(getDb(), token, { name: form.get("name"), words: form.get("words"), seen: form.get("seen") }, clientIp(req) ?? null);
  return backTo(`${sharePath(token)}?${result === "added" ? "sent=1" : `problem=${result}`}`);
}
