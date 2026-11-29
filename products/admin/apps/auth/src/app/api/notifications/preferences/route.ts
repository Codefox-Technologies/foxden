import { NextResponse } from "next/server";
import { readPreferencesChange } from "@codefox/shared/notifications/email.ts";
import { db } from "@/db/client";
import { getCurrentAdmin } from "@/lib/session";
import { NO_STORE, sameOrigin } from "@/modules/notifications/http";
import { applyPreferences, preferencesOf } from "@/modules/notifications/topics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/notifications/preferences: the signed-in person's choice per topic, for the bell's settings modal (the
 * one place a person's notification settings are edited). PATCH `{ inbox?: { <topic>: boolean } }` changes them and
 * answers with the new choices. Admin sends no notification mail (`mail: false`), so an email choice is refused.
 * Session-scoped like the feed: no identity id is ever taken from the caller.
 */
export async function GET(): Promise<Response> {
  const admin = await getCurrentAdmin();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(await preferencesOf(db, admin.identityId), { headers: NO_STORE });
}

export async function PATCH(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Bad origin" }, { status: 403 });
  const admin = await getCurrentAdmin();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const current = await preferencesOf(db, admin.identityId);
  const change = readPreferencesChange(await req.json().catch(() => null), current);
  if (!change) return NextResponse.json({ error: "inbox maps a topic to true or false" }, { status: 400 });
  const next = await db.transaction(async (tx) => {
    await applyPreferences(tx, admin.identityId, change);
    return preferencesOf(tx, admin.identityId);
  });
  return NextResponse.json(next, { headers: NO_STORE });
}
