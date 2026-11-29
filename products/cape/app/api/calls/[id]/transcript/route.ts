import { consoleUser } from "@/lib/agent/api";
import { logAccess } from "@/lib/admin/access-log";
import { transcriptFor } from "@/lib/calls/transcript";
import { db } from "@/lib/db/client";

export const dynamic = "force-dynamic";

/**
 * Plan 05 A4: a call's transcript in two lanes and its AI summary (`CallTranscript`), under call detail's scope.
 * Not yours, not found and no transcript look the same (404). Every read is access-logged `call.transcript_view`
 * (`03` §4), before the text is served.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  if (!/^int_[A-Za-z0-9]{16}$/.test(id)) return Response.json({ code: "invalid_request" }, { status: 400 });
  const transcript = await transcriptFor(user, id);
  if (!transcript) return Response.json({ code: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
  await logAccess(db, { userId: user.id, action: "call.transcript_view", subject: `call:${id}`, req, detail: { transcriptId: transcript.transcript.id } });
  return Response.json(transcript, { headers: { "cache-control": "no-store" } });
}
