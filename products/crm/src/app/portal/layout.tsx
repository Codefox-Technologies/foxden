import type { Metadata } from "next";
import { portalOwnerAccent } from "@/lib/portal-brand";
import { portalAccentCss } from "@/modules/portal/accent";

/**
 * The title template is overridden: the root layout's product name means nothing to a partner. The
 * client's name is not here because metadata must not open a database on every response; it is in
 * `PortalWordmark`. `Cache-Control: no-store` for `/portal/:path*` is set in `next.config.ts`, so it
 * covers redirects and errors too.
 */
export const metadata: Metadata = {
  title: { default: "Partner portal", template: "%s · Partner portal" },
  // Overridden for the same reason as the title.
  description: "Track the introductions you have made, and what has been paid to you.",
  // The root icon reaches every page unless a segment sets its own, and it is the vendor's mark. This one is
  // the client's (`mark/route.ts`), or a 404 and the browser's blank icon, never ours.
  icons: { icon: "/portal/mark" },
  robots: { index: false, follow: false },
};

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  // The client's own colour, where it reads well. A checked hex, so it is safe in a style tag. No database,
  // no colour.
  const accent = await portalOwnerAccent().catch(() => null);
  return (
    <div className="min-h-dvh text-foreground">
      {accent ? <style>{portalAccentCss(accent)}</style> : null}
      {children}
    </div>
  );
}
