import type { ReactNode } from "react";
import { PageSwitch } from "../../page-switch";

/** "This page is switched off" in place of the import while an admin has Contacts off. */
export default function ContactsImportLayout({ children }: { children: ReactNode }) {
  return <PageSwitch page="contacts">{children}</PageSwitch>;
}
