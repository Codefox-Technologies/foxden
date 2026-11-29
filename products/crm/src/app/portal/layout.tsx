import type { Metadata } from "next";
import { portalOwnerAccent } from "@/lib/portal-brand";
import { portalAccentCss } from "@/modules/portal/accent";

/**
 * The Partner Portal's outermost frame (PRD P-6).
 *
 * Everything under `/portal` lives here and nowhere else: it does not import
 * the CRM sidebar, it does not appear in it, and it shares nothing with
 * `(crm)/layout.tsx` but the design primitives. A partner is a guest in one
 * room, not a user of Fennec with fewer menu items.
 *
 * The title template is overridden deliberately. The root layout stamps
 * "· Fennec" onto every tab, which is our internal product name and means
 * nothing to a partner.
 *
 * What replaces it names the room and not a company. Metadata is a static
 * export — it is resolved before any request has a database in hand — and the
 * only way to put the client's name here would be to turn the portal's
 * outermost frame into a `generateMetadata` that opens a connection on every
 * response, including the 404s and the errors it also covers. The client's name
 * is on the page itself, in `PortalWordmark`, which is where a company's name
 * belongs; a tab that says "Partner portal" is correct on every instance and
 * wrong on none.
 *
 * `Cache-Control: no-store` is set for `/portal/:path*` in `next.config.ts`
 * rather than here, because a response header has to cover redirects and error
 * responses too, not only the pages a layout wraps.
 */
export const metadata: Metadata = {
  title: { default: "Partner portal", template: "%s · Partner portal" },
  // Overridden for the same reason as the title: the root layout's description
  // names the product and the company that built it, and it would otherwise be
  // the one sentence describing this page to anyone who ever sees it out of
  // context.
  description: "Track the introductions you have made, and what has been paid to you.",
  // And the favicon, for the same reason the title is overridden. `app/icon.svg`
  // is the fennec head, and Next's file-convention icon at the root segment
  // reaches every page below it unless a segment sets `metadata.icons` — so a
  // partner who has never heard of the vendor was looking at the vendor's mark
  // in their browser tab on every page of the portal. The tab carries the
  // client's own mark instead, from the brand kit of the company behind the
  // instance's mail domain (`mark/route.ts`); where there is none, that route
  // answers 404 and the tab shows the browser's blank icon, never ours.
  icons: { icon: "/portal/mark" },
  robots: { index: false, follow: false },
};

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  // The client's own colour, where it reads well (PART-15): the accent's three
  // tokens, from which every accent role and ramp stop is derived. A checked
  // hex, so it is safe in a style tag. No database (the error page), no colour.
  const accent = await portalOwnerAccent().catch(() => null);
  return (
    <div className="min-h-dvh text-foreground">
      {accent ? <style>{portalAccentCss(accent)}</style> : null}
      {children}
    </div>
  );
}
