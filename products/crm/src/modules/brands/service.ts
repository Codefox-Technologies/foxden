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
 * The brands as a screen names them. The oldest, the one the installer made from the sending address's domain
 * until the company is named, takes the company's name from Codefox Admin when Admin is connected (null leaves
 * every brand as stored). `brands` must be oldest first, as `listBrands` answers.
 */
export function withCompanyName<T extends { name: string }>(brands: T[], company: string | null): T[] {
  return company ? brands.map((b, i) => (i === 0 ? { ...b, name: company } : b)) : brands;
}

/** `listBrands`, named for display (`withCompanyName`). Edit forms and writes keep reading `listBrands`. */
export async function listBrandsAsShown(db: DbOrTx) {
  const [list, company] = await Promise.all([listBrands(db), workspaceProfile()]);
  return withCompanyName(list, company?.name ?? null);
}

export async function getBrand(db: DbOrTx, id: string) {
  const rows = await db.select().from(brands).where(eq(brands.id, id)).limit(1);
  return rows[0] ?? null;
}

/**
 * A brand as a mail speaks for it: its From name (`brandSender`) and the company its prose names. The brand the
 * instance was set up with, the oldest, is named by the installer from SEED_ORG_NAME, a placeholder until the
 * company is named in Codefox Admin; with Admin connected it takes Admin's name, as the portal does
 * (`lib/portal-brand.ts`). Every other brand keeps the name it was given, and a sender label set on a brand
 * still wins in `brandSender`.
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
  /** Who signs contracts for this brand — the "us" party on prepared paper. */
  signatoryName?: string | null;
  signatoryTitle?: string | null;
  signatoryEmail?: string | null;
  /** An https link to the logo its quotes print (0150), or null for none. */
  logoUrl?: string | null;
}

/**
 * Audited, because a brand's `name` stopped being an internal label. It is what
 * the partner portal calls this company — on the screen an outside company signs
 * in to, and in the invite mail that gets them there. A rename changes what a
 * third party reads, so it belongs in the same log as everything else that does.
 */
export async function updateBrand(
  db: DbOrTx,
  id: string,
  patch: BrandPatch,
  actorUserId: string,
): Promise<void> {
  const before = await getBrand(db, id);
  if (!before) throw new Error("Brand not found");
  // Drizzle refuses an empty SET with a driver error, which `actionError`
  // correctly hides behind a generic sentence and an MCP handler scrubs to
  // "Tool update_brand failed." — so the one caller who can reach it, an agent
  // sending only a `brandId`, would learn nothing. Say it instead.
  if (Object.values(patch).every((v) => v === undefined)) {
    throw new Error(
      "Name at least one field to change: name, fromEmail, fromName, signatoryName, signatoryTitle, signatoryEmail or logoUrl.",
    );
  }
  // Printed on a document a customer opens over https, so an http link would be
  // blocked as mixed content and a quote would print with a hole in it.
  if (patch.logoUrl && !/^https:\/\/[^\s"'<>]+$/.test(patch.logoUrl)) {
    throw new Error(`“${patch.logoUrl}” is not an https link to an image.`);
  }
  // The signatory's address is what Corsac binds the "us" role to — a typo
  // there is an NDA whose invitation goes nowhere, found out on the call.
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
 * The address a brand with no sender of its own sends as: the box's EMAIL_FROM (what `foxden email set --from`
 * writes) when there is one, else `no-reply@` this instance's host. Resend's onboarding sender only in development
 * and tests: Resend delivers its mail to nobody but the Resend account's own address, so a production box that fell
 * back to it looked as if it sent and reached no customer (FL-25). On the box's own mail server (SMTP_URL) it was
 * never used, since a business's server would send Resend's domain as a forgery.
 */
export function fallbackSenderEmail(transport = mailTransport()): string {
  const box = env().EMAIL_FROM?.trim();
  if (box) return /<([^>]+)>/.exec(box)?.[1]?.trim() ?? box;
  if (transport === "resend" && env().NODE_ENV !== "production") return "onboarding@resend.dev";
  return `no-reply@${new URL(env().APP_ORIGIN).hostname}`;
}

/** Sender identity for outbound email: the brand's own address, else `fallbackSenderEmail`. */
export function brandSender(
  brand: { name: string; fromEmail: string | null; fromName: string | null },
  transport = mailTransport(),
): string {
  return formatSender(brand.fromName ?? brand.name, brand.fromEmail ?? fallbackSenderEmail(transport));
}
