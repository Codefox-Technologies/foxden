import { NextResponse } from "next/server";
import { readPreferencesChange } from "@codefox/shared/notifications/email.ts";
import { getSessionCtx } from "@/lib/auth";
import { applyPreferences, preferencesOf } from "@/lib/notifications";

/**
 * GET /api/notifications/preferences: the person's choice per topic (the
 * notetaker, shared with you, notes ready), for the bell's settings. PATCH
 * `{ inbox: { <topic>: boolean } }` changes them, answered with the new
 * choices. Arctic offers no email choice (`mail: false`, lib/notifications.ts),
 * so a body carrying `choices` is refused rather than stored.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(await preferencesOf(ctx.userId), { headers: NO_STORE });
}

export async function PATCH(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const change = readPreferencesChange(await req.json().catch(() => null), await preferencesOf(ctx.userId));
  if (!change || Object.keys(change.email).length > 0) return NextResponse.json({ error: "inbox maps a topic to true or false" }, { status: 400 });
  await applyPreferences(ctx.userId, change);
  return NextResponse.json(await preferencesOf(ctx.userId), { headers: NO_STORE });
}
