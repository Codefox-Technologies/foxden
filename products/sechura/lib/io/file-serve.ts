import { contentDisposition } from "@codefox/shared/files/serve.ts";
import type { Actor } from "@/lib/access/actor";
import { baseSecurityHeaders } from "@codefox/shared/http/security-headers.mjs";
import { isUuid } from "@/lib/ids";
import { signFileLink, openFileLink, type FileLinkUse } from "@/lib/core/files/links";
import type { Id } from "@/lib/core/types";
import { sessionActor } from "./http";

/**
 * A stable link redirects to a short-lived URL for this session's principal, and the redirect reveals
 * nothing about whether the file exists. The final request rechecks both the identity and current record
 * access; an expired or a colleague's link is only swapped for this person's own.
 */
export async function fileReader(req: Request, fileId: Id, use: FileLinkUse): Promise<Actor | Response> {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  if (!isUuid(fileId)) return fileNotFound();
  const t = new URL(req.url).searchParams.get("t");
  if (t !== null && openFileLink(t, fileId, use) === actor.principal.id) return actor;
  const { token } = signFileLink(fileId, actor.principal.id, use);
  const location = `/api/files/${fileId}${use === "view" ? "/view" : ""}?t=${encodeURIComponent(token)}`;
  return new Response(null, { status: 307, headers: { location, "cache-control": "private, no-store" } });
}

export const fileNotFound = () =>
  Response.json({ error: { code: "not_found", message: "That file doesn't exist or you can't see it." } }, { status: 404, headers: { "cache-control": "no-store" } });

/**
 * As the type their signature says, never sniffed, never cached, with byte ranges (Safari plays nothing
 * without them). `frame` lets this origin's own pages frame the answer; everything else may not be framed
 * and runs nothing if opened on its own.
 */
export function inline(req: Request, bytes: Buffer, name: string, type: string, frame: boolean): Response {
  const headers: Record<string, string> = {
    "content-type": type,
    "content-disposition": contentDisposition(name, "inline"),
    ...Object.fromEntries(baseSecurityHeaders({ framing: frame ? "sameorigin" : "deny", referrer: "no-referrer", hsts: false }).map(({ key, value }) => [key, value])),
    "cache-control": "private, no-store",
    "accept-ranges": "bytes",
  };
  const total = bytes.byteLength;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range")?.trim() ?? "");
  if (!m || (!m[1] && !m[2])) return new Response(new Uint8Array(bytes), { headers: { ...headers, "content-length": String(total) } });
  let start: number, end: number;
  if (!m[1]) { start = Math.max(0, total - Number(m[2])); end = total - 1; }
  else { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1; }
  if (!(start <= end) || start >= total) return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${total}` } });
  return new Response(new Uint8Array(bytes.subarray(start, end + 1)), {
    status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${total}`, "content-length": String(end - start + 1) },
  });
}
