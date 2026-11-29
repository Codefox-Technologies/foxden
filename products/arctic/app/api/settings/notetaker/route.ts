import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { recordActivity } from "@/lib/activity";
import { PLAYGROUND_NOTETAKER_REFUSAL, playgroundOn } from "@/lib/playground";
import { domainOf, ensureOrg } from "@/lib/tenancy";
import {
  ORG_BOT_IMAGE_MAX_BYTES,
  ORG_BOT_IMAGE_TYPES,
  ORG_BOT_NAME_MAX,
  getOrgBranding,
  orgBotIdentity,
  setOrgBranding,
  validateBotImage,
  validateBotName,
} from "@/lib/org-brand";

export const dynamic = "force-dynamic";

/**
 * The org's notetaker identity — what the bot is called in a call and the
 * picture on its camera tile.
 *
 * Anyone in the org may READ it (Settings shows every member what joins their
 * meetings), but only an admin may write: the name and face are what a
 * customer on the other side of a call sees, so changing them is an org-level
 * act, not a personal preference.
 */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const identity = await orgBotIdentity(ctx.orgId);
  const row = await getOrgBranding(ctx.orgId);
  return NextResponse.json({
    ...identity,
    updatedAt: row?.updatedAt ?? null,
    updatedBy: row?.updatedBy ?? null,
    canEdit: ctx.role === "admin" && !playgroundOn(),
    limits: {
      nameMax: ORG_BOT_NAME_MAX,
      imageMaxBytes: ORG_BOT_IMAGE_MAX_BYTES,
      imageTypes: ORG_BOT_IMAGE_TYPES,
    },
  });
}

/**
 * Set the name, the image, or both. A field that is absent is left alone; an
 * explicit `null` (or empty string) clears it back to the install default —
 * see `setOrgBranding` for why those two are not the same request.
 */
export async function PATCH(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (playgroundOn()) return NextResponse.json({ error: PLAYGROUND_NOTETAKER_REFUSAL }, { status: 403 });
  if (ctx.role !== "admin") {
    return NextResponse.json(
      { error: "Only a manager can change the notetaker." },
      { status: 403 }
    );
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed = await req.json();
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    /* falls through to the "nothing to change" 400 */
  }
  const setsName = body.botName !== undefined;
  const setsImage = body.botImage !== undefined;
  if (!setsName && !setsImage) {
    return NextResponse.json({ error: "Send botName, botImage, or both" }, { status: 400 });
  }

  const patch: { botName?: string | null; botImage?: string | null } = {};
  if (setsName) {
    const name = validateBotName(body.botName);
    if (!name.ok) return NextResponse.json({ error: name.error }, { status: 400 });
    patch.botName = name.value;
  }
  if (setsImage) {
    const image = validateBotImage(body.botImage);
    if (!image.ok) return NextResponse.json({ error: image.error }, { status: 400 });
    patch.botImage = image.value;
  }

  // The org row may not exist yet: a single-tenant install resolves a default
  // org id without ever signing anyone in, and `organizations` is written at
  // sign-in. Create it before the branding row so the two can't disagree about
  // which orgs exist.
  const domain = domainOf(ctx.email);
  // Not on the playground (lib/playground.ts): its workspace was made at
  // sign-in under a domain of its own, and the email's would file a stray org.
  if (domain && !playgroundOn()) await ensureOrg(domain).catch(() => {});
  await setOrgBranding(ctx.orgId, patch, ctx.email);
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "notetaker.changed", subjectType: "organization", subjectId: ctx.orgId });

  const identity = await orgBotIdentity(ctx.orgId);
  return NextResponse.json({ ...identity, canEdit: true });
}
