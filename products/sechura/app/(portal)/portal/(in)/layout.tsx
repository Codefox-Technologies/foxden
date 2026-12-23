import type { ReactNode } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { initialsOf } from "@codefox/shared/format/index.ts";
import { Toaster } from "@/packages/brand/react/Toaster";
import { accentCss, accentTokens } from "@/lib/portal/auth/brand";
import { currentPortalBrand } from "@/lib/portal/auth/page";
import { portalInSentence, portalTitle } from "@/lib/portal/words";
import "../portal.css";
import { portalContext } from "../_ui/context";
import { IconBell, IconHome, IconPlus } from "../_ui/icons";
import { AccountMenu, NavLinks, type NavItem } from "../_ui/interactive";

export const dynamic = "force-dynamic";

/** The firm's portal: never the product's name in a title. */
export async function generateMetadata(): Promise<Metadata> {
  const brand = await currentPortalBrand();
  const firm = brand?.firm || portalTitle(brand?.settings.words);
  return { title: { template: `%s · ${firm}`, default: firm }, robots: { index: false, follow: false } };
}

/** No live stream: every page is read afresh per request through withPortalRead. */
export default async function PortalLayout({ children }: { children: ReactNode }) {
  const { brand, actor, accountName, shell } = await portalContext();
  const t = brand.look.accent ? accentTokens(brand.look.accent) : null;
  const requestBoard = shell.boards.find((b) => b.canRequest);
  const items: NavItem[] = [
    { href: "/portal", label: "Home", icon: <IconHome />, exact: true, badge: shell.awaiting },
    { href: "/portal/updates", label: "Updates", icon: <IconBell />, badge: shell.unread, badgeLabel: "new" },
    ...shell.boards.map((b) => ({ href: `/portal/b/${b.id}`, label: b.name })),
  ];
  return (
    <div className="px-root">
      {t && <style>{accentCss(t)}</style>}
      <header className="px-head">
        <div className="px-wrap">
          <div className="px-head-bar">
            <Link href="/portal" className="px-brand" aria-label={`${brand.firm}: home`}>
              {brand.look.logoUrl
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={brand.look.logoUrl} alt={brand.firm} />
                : <><span className="px-brand-mark" aria-hidden="true">{brand.firm.trim().charAt(0).toUpperCase() || "·"}</span>
                    <span><span className="px-brand-name">{brand.firm}</span><span className="px-brand-sub">{portalTitle(brand.settings.words)}</span></span></>}
            </Link>
            <NavLinks items={items} className="px-nav" />
            <div className="px-head-end">
              {requestBoard && <Link className="fx-btn fx-btn-primary fx-btn-sm px-cta" href={`/portal/b/${requestBoard.id}/new`}><IconPlus />Raise a request</Link>}
              <AccountMenu name={actor.name} email={actor.email} account={accountName} initials={initialsOf(actor.name) || "?"} />
            </div>
          </div>
          <NavLinks items={items} className="px-tabs" />
        </div>
      </header>
      <main tabIndex={-1} className="px-main">
        <div className="px-wrap">
          {children}
          <footer className="px-foot">
            <span>{brand.firm} {portalInSentence(brand.settings.words)} for {accountName}</span>
            <span>Signed in as {actor.email}</span>
          </footer>
        </div>
      </main>
      <Toaster />
    </div>
  );
}
