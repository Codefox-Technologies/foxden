import { clientIp } from "@/lib/auth/request-guard";
import { backTo, doesNotWork, READER_HEADERS, tooMany } from "@/lib/campaigns/reader-http";
import { getDb } from "@/lib/db/client";
import { readStopForm, stopByToken, stopMayAsk } from "@/lib/results-reports/stop";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * RFC 8058: a one-click stop has no cookie and no Origin. A body over 1 KB is refused unread; a second stop
 * changes nothing.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  if (!stopMayAsk(clientIp(req) ?? null)) return tooMany();
  const form = await readStopForm(req);
  if (form === null) return doesNotWork();
  const done = await stopByToken(getDb(), token);
  if (done === "unknown") return doesNotWork();
  if (form.get("from") === "page") return backTo(`/r/stop/${token}`);
  return new Response("These emails are stopped.", { status: 200, headers: READER_HEADERS });
}
