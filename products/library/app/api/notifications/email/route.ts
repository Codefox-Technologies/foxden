import { readPreferencesChange } from "@codefox/shared/notifications/email.ts";
import { routeUser, viewerOf } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { email as mailConfig } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { unauthorized } from "@/lib/files/http";
import { emailPreferencesOf, setEmailPreferences } from "@/lib/notifications/email-preferences";

/**
 * GET /api/notifications/email: what reaches the signed-in person, per topic, in the inbox and by email, and how
 * often their digest goes (the suite's notification settings modal). PATCH `{ choices?, inbox?, digest? }`: change
 * any of them, answered with the new choices. The digest's hour and zone and the rest stay on Settings, Notifications.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

export async function GET(): Promise<Response> {
  const user = await routeUser();
  if (!user) return unauthorized();
  return Response.json(await emailPreferencesOf(getDb(), viewerOf(user), mailConfig() !== null), { headers: NO_STORE });
}

export async function PATCH(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return new Response("Bad origin", { status: 403 });
  const user = await routeUser();
  if (!user) return unauthorized();
  const db = getDb();
  const viewer = viewerOf(user);
  const current = await emailPreferencesOf(db, viewer, mailConfig() !== null);
  const change = readPreferencesChange(await request.json().catch(() => null), current);
  if (!change) return Response.json({ error: "send choices (topic to now, digest or off), inbox (topic to true or false) or digest" }, { status: 400 });
  const next = await db.transaction((tx) => setEmailPreferences(tx, viewer, current, change));
  return Response.json(next, { headers: NO_STORE });
}
