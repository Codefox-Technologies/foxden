import { readFile } from "node:fs/promises";
import path from "node:path";
import { consoleUser } from "@/lib/agent/api";
import { logAccess } from "@/lib/admin/access-log";
import { recordingFile } from "@/lib/calls/query";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { readRecording } from "@/lib/recording/mp3";
import { computePeaks, encodePeaks, MAX_PEAK_BUCKETS, PeakCache, type Peaks } from "@/lib/recording/peaks";

export const dynamic = "force-dynamic";

/** Recently drawn recordings, by file and bucket count. In memory only: nothing on disk for retention to chase. A failed decode is not kept. */
const cache = new PeakCache<Promise<Peaks>>(32);

/** The waveform of an imported segment for call detail (design pass phase 5): the same viewers as its audio
 * (`recordingFile`), and every fetch in the access log as `recording.peaks` — the shape of a call's sound is
 * part of the recording. `{ channels, durationMs, buckets, peaks }`, `peaks` being base64 int8 [min, max]
 * per bucket, channel-major (`lib/recording/peaks.ts`). */
export async function GET(req: Request, ctx: { params: Promise<{ segmentId: string }> }) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const { segmentId } = await ctx.params;
  const asked = new URL(req.url).searchParams.get("buckets"), buckets = asked === null ? 1000 : Number(asked);
  if (!/^rsg_[A-Za-z0-9]{16}$/.test(segmentId) || !Number.isInteger(buckets) || buckets < 1 || buckets > MAX_PEAK_BUCKETS)
    return Response.json({ code: "invalid_request" }, { status: 400 });
  const key = await recordingFile(user, segmentId);
  const audit = (outcome: string) => logAccess(db, { userId: user.id, action: "recording.peaks", subject: `recording:${segmentId}`, req, detail: { outcome, buckets } });
  if (!key) { await audit("not_found"); return Response.json({ code: "not_found" }, { status: 404 }); }
  const root = path.resolve(env().STORAGE_DIR), file = path.resolve(root, key);
  if (!file.startsWith(root + path.sep)) { await audit("not_found"); return Response.json({ code: "not_found" }, { status: 404 }); }
  const cacheKey = `${key}#${buckets}`;
  let pending = cache.get(cacheKey);
  if (!pending) {
    pending = readFile(file).then(readRecording).then(audio => computePeaks(audio.pcm, audio.info, buckets));
    cache.set(cacheKey, pending);
  }
  let peaks: Peaks;
  try { peaks = await pending; } catch {
    cache.delete(cacheKey);
    await audit("unreadable");
    return Response.json({ code: "unreadable" }, { status: 422 });
  }
  await audit("served");
  return Response.json({ channels: peaks.channels, durationMs: peaks.durationMs, buckets: peaks.buckets, peaks: encodePeaks(peaks.peaks) },
    { headers: { "cache-control": "private, no-store", "x-robots-tag": "noindex" } });
}
