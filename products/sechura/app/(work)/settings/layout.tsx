import type { ReactNode } from "react";
import { requirePageActor } from "@/lib/auth/page";
import { settingsAccess } from "@/lib/in-admin";
import { SettingsAccessProvider } from "@/components/config/SettingsPage";
import { HouseRefusal } from "@/components/config/HouseRefusal";

export default async function SettingsLayout({ children }: { children: ReactNode }) {
  const actor = await requirePageActor("/settings/security");
  return (
    <SettingsAccessProvider access={await settingsAccess(actor.principal)}>
      <HouseRefusal />
      {children}
    </SettingsAccessProvider>
  );
}
