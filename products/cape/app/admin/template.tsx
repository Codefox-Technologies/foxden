import type { ReactNode } from "react";
import { InAdminProvider } from "./InAdmin";
import { SettingsFrame } from "./AdminPage";
import { settingsInAdmin } from "@/lib/config/in-admin";
import { currentUser } from "@/lib/auth/cookies";
import { accountFace } from "@/lib/config/org";

/**
 * A template rather than the layout: the browser checks bundle the layout, and it must not pull the server's configuration
 * in with it.
 */
export default async function AdminTemplate({ children }: { children: ReactNode }) {
  // Only the suite's Owner is offered the Server row into Admin's console.
  const user = await currentUser();
  const owner = user ? (await accountFace({ email: user.email, name: user.name })).owner === true : false;
  return <InAdminProvider value={settingsInAdmin()}><SettingsFrame opensAdmin={owner}>{children}</SettingsFrame></InAdminProvider>;
}
