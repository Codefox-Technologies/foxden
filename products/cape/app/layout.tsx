import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import "./globals.css";
import { currentUser } from "@/lib/auth/cookies";
import { productRole } from "@/lib/auth/roles";
import { bugReportDestination } from "@/lib/config/env";
import { accountFace } from "@/lib/config/org";
import { suiteHome } from "@codefox/shared/apps/registry.ts";
import OperatorShell from "./console/OperatorShell";
import { DEN_SCRIPT } from "./den";
import { ConfirmProvider } from "@/packages/brand/react/Dialog";
import { Toaster } from "@/packages/brand/react/Toaster";

// One title shape for the whole suite: "<page> · <product>". Pages carry the
// page half only.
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
    // data-product names the species whose v9 tokens resolve; data-den is DEN_SCRIPT's to set (light only, app/den.ts),
    // before first paint, so neither a reload nor the OS switching scheme flashes the other look. data-den-rail keeps the
    // suite's dark v9 rail in both themes.
    <html lang="en" data-product="cape" data-den-rail="v9" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: DEN_SCRIPT }} /></head>
      {/* One confirm and one toast stack for the whole app, outliving every page that asks or posts. */}
      <body><ConfirmProvider><OperatorShell account={user && face ? { id: user.id, email: user.email, role: productRole(user), ...face } : null}
        bugReports={bugReportDestination() !== null} playground={suiteHome(process.env) !== null}>{children}</OperatorShell><Toaster placement="top" /></ConfirmProvider></body>
    </html>
  );
}
