import { clientIp } from "@/lib/auth/request-guard";
import { backTo, doesNotWork, formOf, READER_HEADERS, tooMany } from "@/lib/campaigns/reader-http";
import { getDb } from "@/lib/db/client";
import { stopInvites } from "@/lib/feedback/referral-links";
import { readInviteStopToken } from "@/lib/feedback/tokens";
import { limitAfterVerify, publicToken } from "@/lib/public/guard";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * An invited friend's stop link: one-click (RFC 8058) from a mail app, with no Origin, or the stop page's own
 * button. No invitation goes out any more, but links already sent must still work.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const raw = (await params).token;
  const stop = publicToken(raw);
  const email = stop ? readInviteStopToken(stop) : null;
  if (!limitAfterVerify("invite-stops", { valid: email !== null, ip: clientIp(req) ?? null, token: stop ?? raw })) return tooMany();
  if (!email || !stop) return doesNotWork();
  await stopInvites(getDb(), email);
  if ((await formOf(req)).get("from") === "page") return backTo(`/i/${encodeURIComponent(stop)}?stopped=1`);
  return new Response("You will not be emailed again.", { status: 200, headers: READER_HEADERS });
}
