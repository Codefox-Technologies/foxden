import { readPreferencesChange } from "@codefox/shared/notifications/email.ts";
import { requireApiUser } from "@/lib/auth/require-api-user";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { preferences } from "@/lib/notifications/service";
import { TOPICS } from "@/lib/notifications/topics";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/** Whether this Pampas can send mail at all; the settings modal says so when it cannot. */
const mail = () => env().EMAIL_BACKEND !== "none";

const current = (userId: string) => preferences.preferencesOf(db, userId, TOPICS, { mail: mail() });

/**
 * GET /api/notifications/preferences: what reaches the signed-in person, per
 * topic, in the bell and by email (the suite's notification settings modal).
 * Session-scoped: always the caller's own choices.
 */
export async function GET(): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  return Response.json(await current(user.id), { headers: NO_STORE });
}

/**
 * PATCH /api/notifications/preferences `{ choices?, inbox? }`: change any of
 * them, answered with the new choices. Same origin only. Pampas sends no
 * per-person digest, so a `digest` is refused like any choice it does not offer.
 */
export async function PATCH(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const now = await current(user.id);
  const change = readPreferencesChange(await req.json().catch(() => null), now);
  if (!change) return Response.json({ error: "bad_body", message: "Send choices (topic to now or off) or inbox (topic to true or false)." }, { status: 400 });
  await db.transaction((tx) => preferences.apply(tx, user.id, TOPICS, change));
  return Response.json(await current(user.id), { headers: NO_STORE });
}
