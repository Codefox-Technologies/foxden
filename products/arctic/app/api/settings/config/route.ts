import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { recordActivity } from "@/lib/activity";
import { installWideRefusal } from "@/lib/playground-limits";
import { configField, configLockIssue, configValueIssue } from "@/lib/app-config-core";
import { configStatus, setConfig } from "@/lib/app-config";

export const dynamic = "force-dynamic";

/**
 * Install configuration: the notetaker's accounts and switches, the sign-in
 * screen's copy, the assistant.
 *
 * Admin-only for READ as well as write, unlike the notetaker settings next
 * door: those describe what a member's meetings look like, while this is the
 * install's credentials and capacity. Even the non-secret half is operator
 * information a member has no reason to enumerate, and `source` would tell
 * them exactly which values a .env still controls.
 *
 * What the server's environment alone decides (who may sign in, the mail
 * transport: `SERVER_ONLY_KEYS`) is not listed here, and a save of one is
 * refused with where it is set.
 */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Managers only" }, { status: 403 });
  }
  // The playground (lib/playground.ts): a workspace admin is not the box's.
  const installWide = installWideRefusal(ctx);
  if (installWide) return NextResponse.json({ error: installWide }, { status: 403 });
  return NextResponse.json({ fields: configStatus() });
}

/**
 * Save one or more values.
 *
 * Three distinct requests, because "leave it alone", "clear it" and "reset it"
 * are three different intents and collapsing any two loses one:
 *   - key absent         → untouched
 *   - key: "some value"  → saved, overriding env
 *   - key: ""            → explicitly OFF, still overriding env
 *   - key: null          → reset, falls back to whatever env says
 */
export async function PATCH(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.role !== "admin") {
    return NextResponse.json(
      { error: "Only a manager can change install settings." },
      { status: 403 },
    );
  }
  // The playground (lib/playground.ts): a workspace admin is not the box's.
  const installWide = installWideRefusal(ctx);
  if (installWide) return NextResponse.json({ error: installWide }, { status: 403 });

  let body: Record<string, unknown> = {};
  try {
    const parsed = await req.json();
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    /* falls through to the "nothing to change" 400 */
  }

  const entries = Object.entries(body);
  if (entries.length === 0) {
    return NextResponse.json({ error: "Send at least one field to change" }, { status: 400 });
  }

  // Validate the WHOLE patch before writing any of it — a half-applied save
  // leaves the install in a state the admin never asked for and cannot see.
  for (const [key, value] of entries) {
    // Set on the server, or managed elsewhere (ARCTIC_SIGN_IN_MANAGED_BY):
    // refused whole, so a patch that also carries a locked key changes
    // nothing. Asked before the catalogue, which lists no server-only key.
    const locked = configLockIssue(key, process.env);
    if (locked) return NextResponse.json({ error: locked }, { status: 409 });
    const field = configField(key);
    if (!field) {
      return NextResponse.json({ error: `Unknown setting: ${key}` }, { status: 400 });
    }
    if (value !== null && typeof value !== "string") {
      return NextResponse.json(
        { error: `${field.label} must be text, or null to reset it` },
        { status: 400 },
      );
    }
    if (field.options && typeof value === "string" && !field.options.includes(value.trim())) {
      return NextResponse.json(
        { error: `${field.label} must be one of: ${field.options.filter(Boolean).join(", ")}` },
        { status: 400 },
      );
    }
    const issue = configValueIssue(key, typeof value === "string" ? value.trim() : null);
    if (issue) return NextResponse.json({ error: issue }, { status: 400 });
  }

  for (const [key, value] of entries) {
    await setConfig(key, value === null ? null : (value as string).trim());
  }
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "server.settings_changed", subjectType: "server", subjectId: null });

  return NextResponse.json({ fields: configStatus() });
}
