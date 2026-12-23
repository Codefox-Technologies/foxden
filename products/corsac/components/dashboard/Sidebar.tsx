"use client";

import { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { pickActive } from "@/packages/brand/react/Rail";
import { ProductRail } from "@/packages/brand/react/ProductRail";
import { PlaygroundNote } from "@/packages/brand/react/PlaygroundNote";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { goToLetters, isMac } from "@/packages/brand/react/keys";
import { everywhere } from "@/packages/brand/react/shortcuts";
import { SuiteBell, type SuiteBellSource } from "@/packages/brand/react/SuiteBell";
import styles from "./dashboard.module.css";
import CorsacKeys from "./CorsacKeys";
import { helpFor } from "./help";
import { withoutPlaygroundSettings } from "@/lib/playground-settings";
import { settingsMenu, type SettingsMenuPage } from "@/packages/brand/react/settings-menu";
import { isGuestAddress, personLabel } from "@/lib/guest-label";
import type { Role, SettingsGroupId } from "@codefox/shared/access";
import { withBasePath } from "@codefox/shared/http/base-path.ts";
import { isPlaygroundGuestEmail, PLAYGROUND_SIGN_OUT_PATH } from "@codefox/shared/auth/playground-signout.ts";
import type { AccountFace } from "@codefox/shared/contracts/people-profile.ts";
import {
  SETTINGS_GROUPS,
  SETTINGS_IN_PRODUCT,
  SETTINGS_PAGE_NAMES,
  levelChip,
  type SettingsInAdmin,
} from "@codefox/shared/access";

type NavItem = { href: string; label: string; icon: IconName; part?: SettingsGroupId };

const IconDoc = "file-text";
const IconTemplate = "layout-template";
const IconUsers = "users";
const IconBuilding = "building-2";
const IconKey = "key-round";
const IconHome = "home";
const IconRefresh = "refresh";
const IconServer = "server";

// Both resolve to /documents and differ only in `?kind=`, so the active state reads the query, not just the
// path.
const LIBRARY: NavItem[] = [
  { href: "/documents", label: "Documents", icon: IconDoc },
  { href: "/documents?kind=template", label: "Templates", icon: IconTemplate },
];

type SettingsItem = NavItem & { part: SettingsGroupId };

/**
 * While Admin manages people and holds the company, People, Company and Updates lead to Admin, for the suite's
 * Owner only (`opensAdmin`).
 */
export function settingsItems({ role, inAdmin = SETTINGS_IN_PRODUCT, serverUrl = null, opensAdmin = false, sandbox = false }: {
  role: Role;
  inAdmin?: SettingsInAdmin;
  serverUrl?: string | null;
  opensAdmin?: boolean;
  sandbox?: boolean;
}): SettingsItem[] {
  const all: (SettingsMenuPage & { icon: IconName })[] = [
    { id: "signing", group: "workspace", href: "/settings", label: "Signing", blurb: "", icon: IconHome, manage: true },
    { id: "people", group: "workspace", href: "/settings/people", label: SETTINGS_PAGE_NAMES.people, blurb: "", icon: IconUsers, manage: true, adminHolds: "people" },
    ...(inAdmin.company
      ? [{ id: "organization", group: "workspace", href: inAdmin.company, label: SETTINGS_PAGE_NAMES.company, blurb: "", icon: IconBuilding, manage: true, adminHolds: "company" } as const]
      : []),
    { id: "api-keys", group: "server", href: "/settings/api-keys", label: "API and webhooks", blurb: "", icon: IconKey, manage: true },
    { id: "updates", group: "server", href: "/settings/updates", label: SETTINGS_PAGE_NAMES.updates, blurb: "", icon: IconRefresh, manage: true, alone: true },
  ];
  const icons = new Map<string, IconName>(all.map((page): [string, IconName] => [page.id, page.icon]));
  icons.set("server", IconServer);
  const items = settingsMenu({ pages: all, manage: role === "admin", inAdmin, serverUrl, opensAdmin }).flatMap((group) =>
    group.items.map((item) => ({ href: item.href, label: item.label, icon: icons.get(item["data-page"])!, part: group.id as SettingsGroupId })),
  );
  return withoutPlaygroundSettings(items, sandbox);
}

/**
 * These addresses only redirect to Admin, so the palette leaves them out and keeps the rail's own rows. Empty
 * for a Corsac running alone.
 */
export function pagesInAdmin({ inAdmin, serverUrl }: { inAdmin: SettingsInAdmin; serverUrl: string | null }): string[] {
  return [
    ...(inAdmin.people ? ["/settings/people"] : []),
    ...(serverUrl ? ["/settings/updates"] : []),
  ];
}

/** Derived from the path, so a new route needs no second registration; an unmatched path reports no screen. */
function sectionLabel(pathname: string): string | null {
  const match = [...LIBRARY, ...settingsItems({ role: "admin" })].find(
    (item) => pathname === item.href.split("?")[0] || pathname.startsWith(`${item.href.split("?")[0]}/`),
  );
  return match?.label ?? null;
}

export default function Sidebar({
  user,
  bugReports = false,
  inAdmin = SETTINGS_IN_PRODUCT,
  serverUrl = null,
  playground = null,
  sandbox = false,
  face,
  inbox,
}: {
  user: { email: string; name?: string | null; role: Role };
  /** The playground: no level chip, no docs line, and the settings that cannot work are not drawn. */
  sandbox?: boolean;
  face?: AccountFace;
  inbox: SuiteBellSource;
  /** What Admin holds for this Corsac, so the menu leads there. */
  inAdmin?: SettingsInAdmin;
  /** Admin's page for the whole server while Admin is connected, else null. */
  serverUrl?: string | null;
  playground?: { notice: string; detail: string } | null;
  bugReports?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const settings = settingsItems({ role: user.role, inAdmin, serverUrl, opensAdmin: face?.owner === true, sandbox });
  // Both library items share one path, so the `kind` query decides their active row, not pickActive.
  const activeSettingsHref = pickActive(
    pathname,
    settings.map((i) => i.href),
  );

  // Templates is lit only when the query says so; everything else under /documents belongs to Documents.
  const inLibrary = pathname === "/documents" || pathname.startsWith("/documents/");
  const onTemplates = inLibrary && searchParams.get("kind") === "template";
  const isLibraryActive = (href: string) =>
    inLibrary && (href.includes("kind=template") ? onTemplates : !onTemplates);

  const [helpOpen, setHelpOpen] = useState(false);
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(isMac()), []);
  const groups = [
    { items: LIBRARY.map((item) => ({ ...item, active: isLibraryActive(item.href) })) },
    ...SETTINGS_GROUPS.map((part) => ({
      label: part.label,
      collapsible: true,
      items: settings.filter((item) => item.part === part.id).map(({ part: _part, ...item }) => ({ ...item, active: item.href === activeSettingsHref })),
    })).filter((group) => group.items.length > 0),
  ];

  const destinations = groups.flatMap((group) => group.items);
  const shortcuts = useMemo(() => [everywhere(goToLetters(destinations), { mac })], [destinations, mac]);

  return (
    <>
    <ProductRail
      app="corsac"
      home="/documents"
      groups={groups}
      homeHref={withBasePath("/documents")}
      // A guest's synthetic address is never drawn, not even as the tooltip. A playground guest signs out through
      // the issuer, which asks first (their workspace is not reachable again) and then ends every app. The issuer's
      // path is the host's, so no base path.
      account={{
        email: isGuestAddress(user.email) ? "" : user.email,
        name: personLabel(face?.name ?? user.name, user.email),
        image: face?.image ?? null,
        profileHref: face?.profileHref ?? null,
        role: sandbox ? "" : levelChip(user.role),
        owner: face?.owner === true,
        signOutAction: isPlaygroundGuestEmail(user.email) ? PLAYGROUND_SIGN_OUT_PATH : withBasePath("/api/auth/logout"),
      }}
      // Changing this key loses people's saved width and collapse.
      storageKey="corsac:sidebar"
      bell={(placement) => (
        <SuiteBell
          source={inbox}
          app="corsac"
          product="Corsac Sign"
          onNavigate={(href) => router.push(href)}
          placement={placement}
          className={placement === "rail" ? styles.bellRail : styles.bellRoot}
          emptyHint="Signatures, declines, completed and expired documents land here."
        />
      )}
      footerExtra={
        playground
          ? ({ collapsed }) => (
              <PlaygroundNote compact={collapsed} name={`${playground.notice} ${playground.detail}`} detail={playground.detail} data-testid="playground-notice">
                {playground.notice}
              </PlaygroundNote>
            )
          : undefined
      }
      bugReport={bugReports ? { route: sectionLabel(pathname) } : undefined}
      help={{
        about: <p>{helpFor(pathname, searchParams.get("kind"))}</p>,
        shortcuts,
        docs: sandbox ? false : null,
        open: helpOpen,
        onOpenChange: setHelpOpen,
      }}
    />
    <CorsacKeys destinations={destinations.map((d) => ({ ...d, icon: <Icon name={d.icon} size={16} /> }))} hidePages={pagesInAdmin({ inAdmin, serverUrl })} onHelp={() => setHelpOpen(true)} />
    </>
  );
}
