import { config } from "@/lib/config";
import { getDatabase } from "@/lib/db/client";
import { resumeVisitorSession } from "@/lib/domain/visitor";
import { verifyLink } from "@/lib/email/links";
import { visitorCookies } from "@/lib/http/auth";

export const dynamic = "force-dynamic";

// The "View and reply" link in a reply email. A valid link signs this browser into the conversation and lands on the
// hosted chat; an expired or altered one lands on the same page, where the visitor can start again.
export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
  const { slug } = await params;
  const base = config().BASE_URL.replace(/\/$/, "");
  const chat = `${base}/chat/${encodeURIComponent(slug)}`;
  const token = new URL(request.url).searchParams.get("t") ?? "";
  const claims = verifyLink(config().APP_SECRET, token, "resume") ?? verifyLink(config().APP_SECRET, token, "door");
  let opened = false;
  const headers = new Headers({ "cache-control": "no-store", "referrer-policy": "no-referrer" });
  if (claims) {
    try {
      const session = await resumeVisitorSession(getDatabase(), { inboxSlug: slug, conversationId: claims.conversationId, contactId: claims.contactId });
      for (const [name, value] of visitorCookies(session.token, session.expiresAt, false)) headers.append(name, value);
      opened = true;
    } catch {
      // The conversation or inbox is gone: fall through to the plain chat.
    }
  }
  headers.set("location", claims ? (opened ? `${chat}?link=opened` : chat) : `${chat}?link=expired`);
  return new Response(null, { status: 303, headers });
}
