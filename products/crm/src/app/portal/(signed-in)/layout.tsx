import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { LogOut, Plus } from "lucide-react";
import { Avatar } from "@brand/react/Avatar";
import { PortalWordmark } from "@/components/brand";
import { Button, LinkButton } from "@/components/ui";
import { db } from "@/db/client";
import { portalOwnerName } from "@/lib/portal-brand";
import { partnerIntakeEnabled } from "@/modules/portal/intake";
import { requirePartner } from "@/lib/portal-session";
import { portalSignOutAction } from "../actions";
import { PortalNav, type PortalNavItem } from "./portal-nav";
import { Toaster } from "@brand/react/Toaster";

/**
 * `requirePartner()` runs here rather than in each page, so a screen added to this group is guarded by
 * existing; `/portal/login` sits outside it. The header names the client running this instance, never the
 * vendor, and carries no route into the CRM. Upload a lead appears only where a partner referral form is
 * configured.
 */
export default async function PortalSignedInLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await requirePartner();
  const [t, ownerName, canUpload] = await Promise.all([
    getTranslations("portal"),
    portalOwnerName(),
    partnerIntakeEnabled(db),
  ]);
  const items: PortalNavItem[] = [
    { href: "/portal", label: t("navHome"), icon: "home" },
    { href: "/portal/referrals", label: t("navReferrals"), icon: "referrals" },
    { href: "/portal/earnings", label: t("navEarnings"), icon: "earnings" },
    { href: "/portal/account", label: t("navAccount"), icon: "account" },
  ];
  const upload: PortalNavItem | null = canUpload
    ? { href: "/portal/leads/new", label: t("navUploadShort"), icon: "upload" }
    : null;

  return (
    <div className="flex min-h-dvh flex-col pb-20 sm:pb-0">
      <header className="sticky top-0 z-20 border-b border-border bg-[var(--fx-surface)]">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center gap-4 px-4 sm:px-6">
          <Link href="/portal" className="flex min-w-0 items-center gap-3">
            <PortalWordmark name={ownerName} className="truncate text-sm" />
            <span className="hidden border-l border-border pl-3 text-sm text-muted-foreground md:inline">
              {t("partnerPortal")}
            </span>
          </Link>
          <div className="ms-2 hidden flex-1 sm:block">
            <PortalNav shape="pills" label={t("partnerPortal")} items={items} upload={upload} />
          </div>
          <div className="ms-auto flex items-center gap-2 sm:ms-0">
            {canUpload ? (
              <LinkButton
                href="/portal/leads/new"
                variant="primary"
                size="sm"
                className="hidden sm:inline-flex"
                aria-label={t("navUploadLead")}
              >
                <Plus className="size-4" aria-hidden />
                <span className="hidden lg:inline">{t("navUploadLead")}</span>
              </LinkButton>
            ) : null}
            <Link
              href="/portal/account"
              className="flex items-center gap-2 rounded-full py-1 pe-1 ps-1 hover:bg-[var(--fx-surface-tint)] md:pe-3"
              title={session.name}
            >
              <Avatar name={session.name} size="sm" />
              <span className="hidden max-w-40 truncate text-sm font-medium md:inline">{session.name}</span>
            </Link>
            <form action={portalSignOutAction}>
              <Button type="submit" variant="ghost" size="sm" aria-label={t("signOut")} title={t("signOut")}>
                <LogOut className="size-4" aria-hidden />
                <span className="hidden md:inline">{t("signOut")}</span>
              </Button>
            </form>
          </div>
        </div>
      </header>
      <PortalNav shape="tabs" label={t("partnerPortal")} items={items} upload={upload} />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pt-6 sm:px-6 sm:pt-8">{children}</main>
      <footer className="mx-auto mt-12 w-full max-w-6xl border-t border-border px-4 py-5 text-xs text-muted-foreground sm:px-6">
        {t("footerNote")}
      </footer>
      <Toaster placement="top" />
    </div>
  );
}
