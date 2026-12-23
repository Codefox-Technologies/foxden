import { asc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { brands } from "@/db/schema";
import { env } from "@/config/env";
import { writeAudit } from "@/modules/activities/service";
import { formatSender } from "@/modules/messaging/layout";
import { mailTransport } from "@/modules/messaging/transport";
import { workspaceProfile } from "@/modules/access/workspace-profile";

export async function listBrands(db: DbOrTx) {
  return db.select().from(brands).orderBy(asc(brands.createdAt));
}

/**
 * The oldest brand takes the company's name from Admin when Admin is connected. `brands` must be oldest
 * first, as `listBrands` answers.
 */
export function withCompanyName<T extends { name: string }>(brands: T[], company: string | null): T[] {
  return company ? brands.map((b, i) => (i === 0 ? { ...b, name: company } : b)) : brands;
}

export async function getBrand(db: DbOrTx, id: string) {
  const rows = await db.select().from(brands).where(eq(brands.id, id)).limit(1);
  return rows[0] ?? null;
}

/**
 * The oldest brand's stored name is the installer's placeholder, so with Admin connected it takes Admin's
 * name, as the portal does (`lib/portal-brand.ts`). Every other brand keeps the name it was given, and a
 * sender label set on a brand still wins in `brandSender`.
 */
export async function getSendingBrand(db: DbOrTx, id: string) {
  const [brand, company] = await Promise.all([getBrand(db, id), workspaceProfile()]);
  if (!brand || !company) return brand;
  const [oldest] = await db.select({ id: brands.id }).from(brands).orderBy(asc(brands.createdAt)).limit(1);
  return oldest?.id === brand.id ? { ...brand, name: company.name } : brand;
}

interface BrandPatch {
  name?: string;
  fromEmail?: string | null;
  fromName?: string | null;
  /** Who signs contracts for this brand: the "us" party on prepared paper. */
  signatoryName?: string | null;
  signatoryTitle?: string | null;
  signatoryEmail?: string | null;
  /** An https link to the logo its quotes print (0150), or null for none. */
  logoUrl?: string | null;
}

/** Audited, because the name is what the partner portal and its invite mail call this company. */
export async function updateBrand(
  db: DbOrTx,
  id: string,
  patch: BrandPatch,
  actorUserId: string,
): Promise<void> {
  const before = await getBrand(db, id);
  if (!before) throw new Error("Brand not found");
  // Drizzle refuses an empty SET with a driver error, which `actionError` and the MCP handler hide behind a
  // generic sentence. Say it here instead.
  if (Object.values(patch).every((v) => v === undefined)) {
    throw new Error(
      "Name at least one field to change: name, fromEmail, fromName, signatoryName, signatoryTitle, signatoryEmail or logoUrl.",
    );
  }
  // Printed on a page a customer opens over https, where an http image is blocked as mixed content.
  if (patch.logoUrl && !/^https:\/\/[^\s"'<>]+$/.test(patch.logoUrl)) {
    throw new Error(`“${patch.logoUrl}” is not an https link to an image.`);
  }
  // Corsac binds the "us" role to this address, so a typo sends the invitation nowhere.
  if (patch.signatoryEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(patch.signatoryEmail)) {
    throw new Error(`“${patch.signatoryEmail}” is not an email address.`);
  }
  await db.update(brands).set(patch).where(eq(brands.id, id));
  await writeAudit(db, {
    actorUserId,
    action: "brand.updated",
    entityType: "brand",
    entityId: id,
    before: {
      name: before.name,
      fromEmail: before.fromEmail,
      fromName: before.fromName,
      signatoryName: before.signatoryName,
      signatoryTitle: before.signatoryTitle,
      signatoryEmail: before.signatoryEmail,
      logoUrl: before.logoUrl,
    },
    after: { ...patch },
  });
}

/**
 * Resend's onboarding sender only in development and tests: Resend delivers its mail to nobody but the
 * account's own address, and a business's own mail server would send that domain as a forgery.
 */
export function fallbackSenderEmail(transport = mailTransport()): string {
  const box = env().EMAIL_FROM?.trim();
  if (box) return /<([^>]+)>/.exec(box)?.[1]?.trim() ?? box;
  if (transport === "resend" && env().NODE_ENV !== "production") return "onboarding@resend.dev";
  return `no-reply@${new URL(env().APP_ORIGIN).hostname}`;
}

export function brandSender(
  brand: { name: string; fromEmail: string | null; fromName: string | null },
  transport = mailTransport(),
): string {
  return formatSender(brand.fromName ?? brand.name, brand.fromEmail ?? fallbackSenderEmail(transport));
}
