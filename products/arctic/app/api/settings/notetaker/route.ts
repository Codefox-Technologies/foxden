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

/** Any member may read it; only an admin writes, because the name and face are what a customer sees in a call. */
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

/** An absent field is left alone; `null` or an empty string puts it back to the install default. */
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

  // A single-tenant install resolves a default org id with no sign-in, so the `organizations` row may not exist
  // yet: create it before the branding row.
  const domain = domainOf(ctx.email);
  // Not on the playground: its workspace has a domain of its own, and the email's would file a stray org.
  if (domain && !playgroundOn()) await ensureOrg(domain).catch(() => {});
  await setOrgBranding(ctx.orgId, patch, ctx.email);
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "notetaker.changed", subjectType: "organization", subjectId: ctx.orgId });

  const identity = await orgBotIdentity(ctx.orgId);
  return NextResponse.json({ ...identity, canEdit: true });
}
