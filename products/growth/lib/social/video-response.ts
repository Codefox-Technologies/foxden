import { videoStream, type VideoRow } from "./videos";

/** Whole, or one `Range` answered 206. */
export function videoResponse(req: Request, v: VideoRow, disposition: string): Response {
  const headers: Record<string, string> = { "content-type": "video/mp4", "accept-ranges": "bytes", "cache-control": "private, no-store", "content-disposition": disposition };
  const range = req.headers.get("range");
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (range && !m) return new Response(null, { status: 416, headers: { "content-range": `bytes */${v.bytes}` } });
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(0, v.bytes - Number(m[2]));
    let end = m[1] && m[2] ? Number(m[2]) : v.bytes - 1;
    end = Math.min(end, v.bytes - 1);
    if (start > end || start >= v.bytes) return new Response(null, { status: 416, headers: { "content-range": `bytes */${v.bytes}` } });
    start = Math.max(0, start);
    return new Response(videoStream(v, start, end), { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${v.bytes}`, "content-length": String(end - start + 1) } });
  }
  return new Response(videoStream(v), { status: 200, headers: { ...headers, "content-length": String(v.bytes) } });
}
