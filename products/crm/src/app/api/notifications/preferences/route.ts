import { NextResponse } from "next/server";
import { readPreferencesChange } from "@codefox/shared/notifications/email";
import { db } from "@/db/client";
import { getAllowedUser } from "@/lib/session";
import { applyPreferences, preferencesOf } from "@/modules/notifications/preferences";
import { getSettings } from "@/modules/settings/registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/notifications/preferences: the signed-in person's choices per topic
 * (leads, deals, tasks...), for the bell's notification settings. PATCH
 * `{ choices?: { <topic>: "now" | "off" }, inbox?: { <topic>: boolean } }`
 * changes any of them, answered with the new choices. Session-scoped like the
 * feed: no user id is ever taken from the caller. `mail` is false when the
 * instance has no mail provider, which hides the email choice. Admin's rules
 * still decide who a notice is for; a choice here only narrows it.
 */
export async function GET(): Promise<NextResponse> {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await preferencesOf(db, user.id, await getSettings(db)));
}

export async function PATCH(req: Request): Promise<NextResponse> {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const nouns = await getSettings(db);
  const change = readPreferencesChange(await req.json().catch(() => null), await preferencesOf(db, user.id, nouns));
  if (!change) {
    return NextResponse.json({ error: "choices maps a topic to now or off; inbox maps a topic to true or false" }, { status: 400 });
  }
  return NextResponse.json(
    await db.transaction(async (tx) => {
      await applyPreferences(tx, user.id, change);
      return preferencesOf(tx, user.id, nouns);
    }),
  );
}
