import type { ReactNode } from "react";
import type { Metadata } from "next";
import { HEAD } from "@/lib/brand/head";
import { shareCard } from "@/packages/brand/react/suite-head";
import { ConfirmProvider } from "@/packages/brand/react/Dialog";
import { Toaster } from "@/packages/brand/react/Toaster";

/**
 * Nothing under `/r/` reads a member's session (proxy.ts takes the cookie off). Links carry their token in
 * the path, so no page is indexed and none sends a referrer. A room wears its own look, never Vulpes' icon
 * or manifest.
 */
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer", icons: { icon: [] }, manifest: null, ...shareCard(HEAD) };

/**
 * Visitors need the toasts and the confirm dialog too: an interactive page's link out opens only on their
 * yes.
 */
export default function OutsideLayout({ children }: { children: ReactNode }) {
  return (
    <ConfirmProvider>
      {children}
      <Toaster />
    </ConfirmProvider>
  );
}
