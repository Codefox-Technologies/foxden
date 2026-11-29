import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import { decideAccess } from "@/lib/access/feed";
import { currentUser } from "@/lib/auth/cookies";
import { viewerOf } from "@/lib/auth/require";
import { collabTokenFor } from "@/lib/collab/page-token";
import { getDb } from "@/lib/db/client";

export const dynamic = "force-dynamic";

const reply = (status: number, body: unknown) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/**
 * `GET /api/collab/token?page=<id>`: a fresh collab token for the signed-in person on that page
 * (`collabTokenFor`), which the page's `CollabProvider` asks for before every (re)connection. A page
 * that is missing, unreadable or not a doc is one 404.
 */
export async function GET(req: Request): Promise<Response> {
  const user = await currentUser();
  if (!user || !logAccessDecision(user.id, await decideAccess(user.id))) return reply(401, { error: "signed_out" });
  const token = await collabTokenFor(getDb(), viewerOf(user), new URL(req.url).searchParams.get("page") ?? "");
  return token ? reply(200, { token }) : reply(404, { error: "not_found" });
}
