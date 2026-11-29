import { readFile } from "node:fs/promises";
import path from "node:path";
import { consoleUser } from "@/lib/agent/api";
import { logAccess } from "@/lib/admin/access-log";
import { recordingFile } from "@/lib/calls/query";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";

export const dynamic = "force-dynamic";

/** Human playback of an imported segment: signed-in, scoped like the call, never cached or indexed.
 * Every fetch is in the access log (M0.5; `03` §2.8 "every play and download is logged") —
 * a refused one too, and a served one before its bytes leave. */
export async function GET(req: Request, ctx: { params: Promise<{ segmentId: string }> }) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const { segmentId } = await ctx.params;
  if (!/^rsg_[A-Za-z0-9]{16}$/.test(segmentId)) return Response.json({ code: "invalid_request" }, { status: 400 });
  const key = await recordingFile(user, segmentId);
  const audit = (outcome: string) => logAccess(db, { userId: user.id, action: "recording.audio", subject: `recording:${segmentId}`, req, detail: { outcome } });
  if (!key) { await audit("not_found"); return Response.json({ code: "not_found" }, { status: 404 }); }
  const root = path.resolve(env().STORAGE_DIR), file = path.resolve(root, key);
  if (!file.startsWith(root + path.sep)) { await audit("not_found"); return Response.json({ code: "not_found" }, { status: 404 }); }
  const bytes = await readFile(file);
  await audit("served");
  // The stored file is the provider's original: WAV, or MP3 for a Telnyx call recording (browsers play both natively).
  const mp3 = path.extname(key) === ".mp3";
  return new Response(new Uint8Array(bytes), { headers: { "content-type": mp3 ? "audio/mpeg" : "audio/wav", "content-length": String(bytes.length),
    "cache-control": "private, no-store", "x-robots-tag": "noindex", "content-disposition": `inline; filename="${segmentId}.${mp3 ? "mp3" : "wav"}"` } });
}
