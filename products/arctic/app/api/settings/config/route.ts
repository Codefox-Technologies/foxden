import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { recordActivity } from "@/lib/activity";
import { installWideRefusal } from "@/lib/playground-limits";
import { configField, configLockIssue, configValueIssue } from "@/lib/app-config-core";
import { configStatus, setConfig } from "@/lib/app-config";

export const dynamic = "force-dynamic";

/**
 * Admin-only for reads as well: this is the install's credentials and capacity. What only the server's
 * environment decides (`SERVER_ONLY_KEYS`) is not listed, and saving one is refused with where it is set.
 */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Managers only" }, { status: 403 });
  }
  const installWide = installWideRefusal(ctx);
  if (installWide) return NextResponse.json({ error: installWide }, { status: 403 });
  return NextResponse.json({ fields: configStatus() });
}

/**
 * Four different requests:
 * - key absent: untouched
 * - a value: saved, overriding env
 * - "": explicitly off, still overriding env
 * - null: reset to whatever env says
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

  // The whole patch is validated before any of it is written: a half-applied save is a state the admin never
  // asked for.
  for (const [key, value] of entries) {
    // Refused whole, so a patch that also carries a locked key changes nothing. Asked before the catalogue, which
    // lists no server-only key.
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
