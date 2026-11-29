import { consoleUser } from "@/lib/agent/api";
import { json } from "@/lib/admin/http";
import { db } from "@/lib/db/client";
import { applyPreferences, preferencesOf, readChange } from "@/lib/notifications/topics";

export const dynamic = "force-dynamic";

/**
 * GET /api/notifications/email: the signed-in person's choices per topic (worklist, callbacks,
 * alerts), for the bell's notification settings. PATCH `{ inbox: { <topic>: boolean } }` changes
 * them, answered with the new choices. Session-scoped like the feed: no user id is ever taken from
 * the caller. Console chrome, not an MCP tool.
 *
 * The path is the suite's (the bell's settings read one route for every choice); Cape sends no
 * email and offers no email choice. An older page's `choices` is answered 200 with the choices as
 * they stand and nothing is stored (`readChange`).
 */
export async function GET(req: Request): Promise<Response> {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  return json(await preferencesOf(db, user.id));
}

export async function PATCH(req: Request): Promise<Response> {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const current = await preferencesOf(db, user.id);
  const change = readChange(await req.json().catch(() => null), current);
  if (!change) {
    return json({ error: "inbox maps a topic to true or false" }, 400);
  }
  if (change === "nothing") return json(current);
  const next = await db.transaction(async (tx) => {
    await applyPreferences(tx, user.id, change);
    return preferencesOf(tx, user.id);
  });
  return json(next);
}
