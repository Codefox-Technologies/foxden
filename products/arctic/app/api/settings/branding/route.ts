import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { recordActivity } from "@/lib/activity";
import { PLAYGROUND_NOTETAKER_REFUSAL, playgroundOn } from "@/lib/playground";
import { brand } from "@/lib/brand";
import { domainOf, ensureOrg } from "@/lib/tenancy";
import { companyAdminUrl, companyBrand } from "@/lib/workspace-profile";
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

/** Every member may read the workspace identity; only an admin changes it. */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const row = await getOrgBranding(ctx.orgId);
  return NextResponse.json({
    ...resolveOrgWorkspace(row, brand(), companyBrand(ctx.orgId)),
    updatedAt: row?.updatedAt ?? null,
    updatedBy: row?.updatedBy ?? null,
    canEdit: ctx.role === "admin" && !playgroundOn(),
    companyAdminUrl: companyAdminUrl(ctx.orgId),
    limits: {
      nameMax: ORG_PRODUCT_NAME_MAX,
      bylineMax: ORG_BYLINE_MAX,
      imageMaxBytes: ORG_MARK_IMAGE_MAX_BYTES,
      imageTypes: ORG_MARK_IMAGE_TYPES,
    },
  });
}

/**
 * An absent field is left alone; `null` or an empty string puts it back to the install default. `byline:
 * "none"` hides the attribution, the word `BRAND_BYLINE` uses.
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

  // A single-tenant install resolves a default org id with no sign-in, so the `organizations` row may not exist
  // yet: create it before the branding row.
  const domain = domainOf(ctx.email);
  // Not on the playground: its workspace has a domain of its own, and the email's would file a stray org.
  if (domain && !playgroundOn()) await ensureOrg(domain).catch(() => {});
  const row = await setOrgBranding(ctx.orgId, patch, ctx.email);
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "brand.changed", subjectType: "organization", subjectId: ctx.orgId });

  return NextResponse.json({ ...resolveOrgWorkspace(row, brand(), companyBrand(ctx.orgId)), canEdit: true });
}
