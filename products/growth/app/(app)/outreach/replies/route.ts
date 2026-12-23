import { env } from "@/lib/config/env";

export const dynamic = "force-dynamic";

/** Replies live in the one Inbox; this old address leads there. */
export function GET(): Response {
  return new Response(null, { status: 308, headers: { location: `${env().BASE_URL}/inbox?queue=outreach` } });
}
