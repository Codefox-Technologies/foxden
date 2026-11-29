import { config } from "@/lib/config";
import { getDatabase } from "@/lib/db/client";
import { stopReplyEmails } from "@/lib/domain/visitor";
import { verifyLink } from "@/lib/email/links";

export const dynamic = "force-dynamic";

// Turns reply emails off. The signed link is the whole authority, and there is deliberately no origin check: mail
// clients' one-click unsubscribe (RFC 8058) posts here from no page at all. A GET never changes anything, so a link
// scanner that fetches every URL in an email cannot unsubscribe anyone.
export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
  const { slug } = await params;
  const token = new URL(request.url).searchParams.get("t") ?? "";
  const claims = verifyLink(config().APP_SECRET, token, "unsubscribe");
  if (!claims) return new Response("This link has expired.", { status: 400, headers: { "cache-control": "no-store" } });
  await stopReplyEmails(getDatabase(), claims);
  const page = `${config().BASE_URL.replace(/\/$/, "")}/chat/${encodeURIComponent(slug)}/email-updates?t=${encodeURIComponent(token)}&done=1`;
  return new Response(null, { status: 303, headers: { location: page, "cache-control": "no-store" } });
}
