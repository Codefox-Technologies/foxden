import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { recordActivity } from "@/lib/activity";
import { PLAYGROUND_NOTETAKER_REFUSAL, playgroundOn } from "@/lib/playground";
import { brand } from "@/lib/brand";
import { domainOf, ensureOrg } from "@/lib/tenancy";
import {
  ORG_BYLINE_MAX,
  ORG_MARK_IMAGE_MAX_BYTES,
  ORG_MARK_IMAGE_TYPES,
  ORG_PRODUCT_NAME_MAX,
  getOrgBranding,
  resolveOrgWorkspace,
  setOrgBranding,
  validateMarkImage,
  validateOrgByline,
  validateProductName,
} from "@/lib/org-brand";

export const dynamic = "force-dynamic";

/**
 * The org's workspace identity — the name, the logo and the attribution its
 * own people see in the app, in the tab title and on every share email.
 *
 * Same read/write split as the notetaker endpoint next door, for the same
 * reason: a member needs to be able to look up what their workspace is called,
 * while changing it decides what everybody's looks like. What differs is the
 * audience — the notetaker is what a customer on a call sees, this is what the
 * org sees about itself.
 */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const row = await getOrgBranding(ctx.orgId);
  return NextResponse.json({
    ...resolveOrgWorkspace(row, brand()),
    updatedAt: row?.updatedAt ?? null,
    updatedBy: row?.updatedBy ?? null,
    canEdit: ctx.role === "admin" && !playgroundOn(),
    limits: {
      nameMax: ORG_PRODUCT_NAME_MAX,
      bylineMax: ORG_BYLINE_MAX,
      imageMaxBytes: ORG_MARK_IMAGE_MAX_BYTES,
      imageTypes: ORG_MARK_IMAGE_TYPES,
    },
  });
}

/**
 * Set the name, the logo, the attribution, or any combination. A field that is
 * absent is left alone; an explicit `null` (or empty string) puts it back to
 * the install default — the two are different requests, which is exactly why
 * `setOrgBranding` distinguishes them.
 *
 * `byline` carries a third state: the literal "none" hides attribution
 * entirely, the same word `BRAND_BYLINE` uses at the env layer. The form sends
 * it; nobody types it.
 */
export async function PATCH(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (playgroundOn()) return NextResponse.json({ error: PLAYGROUND_NOTETAKER_REFUSAL }, { status: 403 });
  if (ctx.role !== "admin") {
    return NextResponse.json(
      { error: "Only a manager can change the workspace branding." },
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

  const fields = [
    ["productName", validateProductName],
    ["markImage", validateMarkImage],
    ["byline", validateOrgByline],
  ] as const;

  const patch: { productName?: string | null; markImage?: string | null; byline?: string | null } = {};
  let sets = false;
  for (const [key, validate] of fields) {
    if (body[key] === undefined) continue;
    const result = validate(body[key]);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
    patch[key] = result.value;
    sets = true;
  }
  if (!sets) {
    return NextResponse.json(
      { error: "Send productName, markImage, byline, or any combination" },
      { status: 400 }
    );
  }

  // The org row may not exist yet: a single-tenant install resolves a default
  // org id without ever signing anyone in, and `organizations` is written at
  // sign-in. Create it before the branding row so the two can't disagree about
  // which orgs exist.
  const domain = domainOf(ctx.email);
  // Not on the playground (lib/playground.ts): its workspace was made at
  // sign-in under a domain of its own, and the email's would file a stray org.
  if (domain && !playgroundOn()) await ensureOrg(domain).catch(() => {});
  const row = await setOrgBranding(ctx.orgId, patch, ctx.email);
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "brand.changed", subjectType: "organization", subjectId: ctx.orgId });

  return NextResponse.json({ ...resolveOrgWorkspace(row, brand()), canEdit: true });
}
