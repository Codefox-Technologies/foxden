import { eq } from "drizzle-orm";
import { env } from "@/config/env";
import type { Db } from "@/db/client";
import { orgs } from "@/db/schema";
import { getOrgBrand, logoUrl } from "@/modules/brand/service";
import { invitationMailer, type InvitationMailer } from "@/modules/email/send";

/** Null when this server has no mail sender. */
export async function invitationSenderFor(db: Db, inviter: { name: string | null; email: string }): Promise<InvitationMailer | null> {
  const origin = env().APP_ORIGIN.replace(/\/+$/, "");
  const [home] = await db.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, env().HOME_ORG_ID)).limit(1);
  const brand = await getOrgBrand(db, env().HOME_ORG_ID).catch(() => null);
  // A logo only from an https origin: a mail client fetches it, and would refuse or warn about anything else.
  const logo = brand?.logo && origin.startsWith("https://") ? logoUrl(brand.logo.sha256, origin) : null;
  return invitationMailer({
    inviter: inviter.name?.trim() || inviter.email,
    orgName: home?.name,
    brand: brand ? { accent: brand.accent, logoUrl: logo } : null,
  });
}
