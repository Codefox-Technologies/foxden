import { readPreferencesChange } from "@codefox/shared/notifications/email.ts";
import { requireApiUser } from "@/lib/auth/require-api-user";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { mailIsOff } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { applyPreferences, preferencesOf } from "@/lib/notifications/topics";

/**
 * GET /api/notifications/preferences: the signed-in person's choices per
 * topic (signed, declined, completed), for the bell's notification settings.
 * PATCH `{ choices?: { <topic>: "now" | "off" }, inbox?: { <topic>: boolean } }`
 * changes any of them, answered with the new choices. Session-scoped like the
 * feed: no user id is ever taken from the caller. Dashboard chrome, not part
 * of the public /api/v1 surface.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

export async function GET(): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  return Response.json(await preferencesOf(db, user.id, !mailIsOff()), { headers: NO_STORE });
}

export async function PATCH(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const mail = !mailIsOff();
  const current = await preferencesOf(db, user.id, mail);
  const change = readPreferencesChange(await req.json().catch(() => null), current);
  if (!change) {
    return Response.json({ error: "choices maps a topic to now or off; inbox maps a topic to true or false" }, { status: 400 });
  }
  const next = await db.transaction(async (tx) => {
    await applyPreferences(tx, user.id, change);
    return preferencesOf(tx, user.id, mail);
  });
  return Response.json(next, { headers: NO_STORE });
}
