import { requirePageUser } from "@/lib/auth/require-page-user";
import { redirect } from "next/navigation";
import { canLead } from "@/lib/auth/roles";
import { anyFennecLink } from "@/lib/fennec/settings";
import ContactsList from "./ContactsList";

export const metadata = { title: "Contacts" };
export default async function ContactsPage() {
  const user = await requirePageUser();
  // One address book: with a client linked to Fennec the people are Fennec's, and this page is not shown.
  // Cape alone keeps it. The names saved before the link still name callers, and a manager offers them to Fennec once
  // (Settings, Recording and AI).
  if (await anyFennecLink()) redirect("/calls");
  return <ContactsList canArchive={canLead(user)} />;
}
