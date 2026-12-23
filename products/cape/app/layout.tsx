import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import "./globals.css";
import { currentUser } from "@/lib/auth/cookies";
import { productRole } from "@/lib/auth/roles";
import { bugReportDestination } from "@/lib/config/env";
import { anyFennecLink } from "@/lib/fennec/settings";
import { accountFace } from "@/lib/config/org";
import { suiteHome } from "@codefox/shared/apps/registry.ts";
import { inboxSourceFromEnv } from "@codefox/shared/notifications/inbox-http.ts";
import OperatorShell from "./console/OperatorShell";
import { DEN_SCRIPT } from "./den";
import { ConfirmProvider } from "@/packages/brand/react/Dialog";
import { Toaster } from "@/packages/brand/react/Toaster";

// Pages carry the page half only.
export const metadata: Metadata = {
  title: { default: "Cape Calls", template: "%s · Cape Calls" },
  icons: { icon: "/brand/cape.svg", apple: "/apple-touch-icon.png" },
  description: "Inbound call centre and outbound dialler.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await currentUser();
  const face = user ? await accountFace({ email: user.email, name: user.name }) : null;
  return (
    // `data-den` is `DEN_SCRIPT`'s to set, before first paint, so neither a reload nor the OS switching scheme flashes
    // the other look.
    <html lang="en" data-product="cape" data-den-rail="v9" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: DEN_SCRIPT }} /></head>
      <body><ConfirmProvider><OperatorShell account={user && face ? { id: user.id, email: user.email, role: productRole(user), ...face } : null}
        bellSource={inboxSourceFromEnv(process.env, "/api/notifications")} bugReports={bugReportDestination() !== null} playground={suiteHome(process.env) !== null} ownContacts={!user || !await anyFennecLink()}>{children}</OperatorShell><Toaster placement="top" /></ConfirmProvider></body>
    </html>
  );
}
