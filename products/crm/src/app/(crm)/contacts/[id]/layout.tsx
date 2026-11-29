import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { db } from "@/db/client";
import { dealsForContact } from "@/modules/contacts/repository";
import { leadsForContact } from "@/modules/leads/repository";
import { PageSwitch, hiddenNow } from "../../page-switch";

/**
 * With Contacts switched off (Bastian's workspace), a person's name still links
 * here from imports, capture, timelines and the palette: those links land on the
 * person's newest lead, else their newest opportunity, rather than on "This page
 * is switched off". Somebody with neither still gets that page.
 */
export default async function ContactLayout({ children, params }: { children: ReactNode; params: Promise<{ id: string }> }) {
  const hidden = await hiddenNow();
  if (hidden.has("contacts")) {
    const { id } = await params;
    if (!hidden.has("leads")) {
      const [lead] = await leadsForContact(db, id);
      if (lead) redirect(`/leads/${lead.id}`);
    }
    if (!hidden.has("deals")) {
      const [deal] = await dealsForContact(db, id, { limit: 1 });
      if (deal) redirect(`/deals/${deal.id}`);
    }
  }
  return <PageSwitch page="contacts">{children}</PageSwitch>;
}
