import type { ReactNode } from "react";
import type { Metadata } from "next";
import { HEAD } from "@/lib/brand/head";
import { shareCard } from "@/packages/brand/react/suite-head";
import { ConfirmProvider } from "@/packages/brand/react/Dialog";
import { Toaster } from "@/packages/brand/react/Toaster";

/**
 * The outsider namespace (`/r/`, lib/outside/host.ts): room and share links, served on the rooms host
 * when there is one. Nothing under it reads a member's session (proxy.ts takes the cookie off before it
 * gets here), and none of it is the app's chrome. Its links carry their token in the path, so no page
 * is indexed and none sends a referrer that would hand the token to another site. A pasted link unfurls
 * into the generic Vulpes card, whatever the page's own title says: a room's name, an item's and its
 * organisation's are for the person holding the link, not for the channel it was pasted in
 * (lib/brand/head.ts). Only an open link share names its page, in its own generateMetadata. Nor does it wear
 * Vulpes' tab icon or manifest (app/icons, app/manifest.ts): a room wears its own look, not the product's.
 */
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer", icons: { icon: [] }, manifest: null, ...shareCard(HEAD) };

/**
 * A visitor's actions (joining, a gate's steps, a question) fail out loud too: the suite's one toast stack, as the
 * signed-in chrome mounts its own. And what asks a visitor first has somewhere to ask: an interactive page's link
 * out is opened only on their yes (components/artifacts/ArtifactFrame.tsx), which earlier had no
 * provider here, so the question was never put and the link never opened.
 */
export default function OutsideLayout({ children }: { children: ReactNode }) {
  return (
    <ConfirmProvider>
      {children}
      <Toaster />
    </ConfirmProvider>
  );
}
