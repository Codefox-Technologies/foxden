import { cache } from "react";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { currentPortalBrand, currentPortalContact } from "@/lib/portal/auth/page";
import { portalLoginPath } from "@/lib/portal/auth/routes";
import { isPortalId, portalRecordPage, portalShell } from "@/lib/portal/views";

/**
 * One read per request, shared by the layout and its page through React's cache. 404 while the portal is off
 * or on an unknown host.
 */
export const portalContext = cache(async () => {
  const brand = await currentPortalBrand();
  if (!brand) notFound();
  const contact = await currentPortalContact();
  if (!contact) redirect(portalLoginPath((await headers()).get("x-portal-path")));
  const shell = await portalShell(contact.actor);
  return { brand, actor: contact.actor, accountName: contact.accountName, shell };
});

export const recordPageOf = cache(async (record: string) => {
  const { actor } = await portalContext();
  return isPortalId(record) ? portalRecordPage(actor, record) : null;
});
