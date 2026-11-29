"use client";

import { useEffect, useMemo, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { pickActive } from "@/packages/brand/react/Rail";
import { ProductRail } from "@/packages/brand/react/ProductRail";
import { PlaygroundNote } from "@/packages/brand/react/PlaygroundNote";
import type { IconName } from "@/packages/brand/react/icons";
import { goToLetters, isMac } from "@/packages/brand/react/keys";
import { everywhere } from "@/packages/brand/react/shortcuts";
import NotificationBell from "./NotificationBell";
import CorsacKeys from "./CorsacKeys";
import { helpFor } from "./help";
import { withoutPlaygroundSettings } from "@/lib/playground-settings";
import { isGuestAddress, personLabel } from "@/lib/guest-label";
import type { AccessSection, Role, SettingsGroupId } from "@codefox/shared/access";
import { withBasePath } from "@codefox/shared/http/base-path.ts";
import { isPlaygroundGuestEmail, PLAYGROUND_SIGN_OUT_PATH } from "@codefox/shared/auth/playground-signout.ts";
import type { AccountFace } from "@codefox/shared/contracts/people-profile.ts";
import {
  ACCESS_SETTINGS_IA,
  SETTINGS_GROUPS,
  SETTINGS_IN_PRODUCT,
  SETTINGS_PAGE_NAMES,
  levelChip,
  type SettingsInAdmin,
} from "@codefox/shared/access";

/**
 * The dashboard's primary navigation. A vertical rail rather than a top bar,
 * because Settings alone opens onto eight surfaces (Signing, People, Company,
 * Sharing, API keys, Webhooks, Jobs, Updates): the old top bar hid all
 * of them behind one "Settings" tab and a horizontally-scrolling sub-rail.
 * Promoted here they read as the app's real shape, under the suite's parts
 * (`SETTINGS_GROUPS`): Workspace, how signing is set up for the team, and
 * Server, what belongs to the installation.
 *
 * The chrome (rail, lockup, switcher, search, bell, Help, collapse, drawer,
 * account block) is the suite's `ProductRail`, drawn the same in every den
 * product; what is Corsac's here is the destinations and their marks, named
 * from the library's one icon set so a page's mark is the mark it has in the
 * palette and in Help.
 */

type NavItem = { href: string; label: string; icon: IconName; part?: SettingsGroupId };

const IconDoc = "file-text";
const IconTemplate = "layout-template";
const IconUsers = "users";
const IconBuilding = "building-2";
const IconEye = "eye";
const IconKey = "key-round";
const IconWebhook = "webhook";
const IconStack = "layers";
const IconHome = "home";
const IconRefresh = "refresh";

// Settings icons keyed by the shared IA slug — the label and order come from
// the shared list, only the mark is chosen here. Typed on the slug union so
// a future slug in shared/access forces this map to name its icon (a build
// error is a better prompt than a silent fallback).
const SECTION_ICON: Record<AccessSection["slug"], IconName> = {
  people: IconUsers,
  organization: IconBuilding,
  sharing: IconEye,
};

// The library: the two kinds of paper the app keeps, each its own destination.
// This is the switch that used to be a three-tab rail on the Documents page
// ("All / Documents / Templates") — promoted to the sidebar so the kind you
// are looking at is chosen where every other section is chosen, and the page
// stops repeating its own name as a heading and a tab. Both resolve to
// /documents; the `?kind=` param is the only thing that differs, so the active
// state below reads the query, not just the path.
const LIBRARY: NavItem[] = [
  { href: "/documents", label: "Documents", icon: IconDoc },
  { href: "/documents?kind=template", label: "Templates", icon: IconTemplate },
];

// Corsac's settings, each in its part. Workspace: how signing is set up, then
// the shared access sections with the suite's names. Server: what belongs to
// the installation, for the people who manage Corsac.
function settingsItems(role: Role, inAdmin: SettingsInAdmin = SETTINGS_IN_PRODUCT, updatesInAdmin = false, sandbox = false): NavItem[] {
  const isAdmin = role === "admin";
  const items: NavItem[] = [];
  if (isAdmin) items.push({ href: "/settings", label: "Signing", icon: IconHome, part: "workspace" });
  for (const s of ACCESS_SETTINGS_IA) {
    if (s.adminOnly && !isAdmin) continue;
    items.push({
      // While Admin manages people, People is Admin's page: Corsac draws none of its own.
      href: s.slug === "people" && inAdmin.people ? inAdmin.people : `/settings/${s.slug}`,
      label: s.label,
      icon: SECTION_ICON[s.slug],
      part: "workspace",
    });
  }
  if (isAdmin) {
    items.push({ href: "/settings/api-keys", label: "API keys", icon: IconKey, part: "server" });
    items.push({ href: "/settings/webhooks", label: "Webhooks", icon: IconWebhook, part: "server" });
    items.push({ href: "/settings/jobs", label: "Jobs", icon: IconStack, part: "server" });
    // Connected to Admin, updates for every product are shown there: Corsac draws no row of its own.
    if (!updatesInAdmin)
      items.push({ href: "/settings/updates", label: SETTINGS_PAGE_NAMES.updates, icon: IconRefresh, part: "server" });
  }
  return withoutPlaygroundSettings(items, sandbox);
}

/**
 * The product's own name for the screen, for a bug report's context.
 *
 * A page URL says where in a URL space you were; this says where in the
 * product, which is the half a triager can act on. Derived from the path rather
 * than passed down, so a new route needs no second registration — an unmatched
 * path simply reports no screen, which is honest.
 */
function sectionLabel(pathname: string): string | null {
  const match = [...LIBRARY, ...settingsItems("admin")].find(
    (item) => pathname === item.href.split("?")[0] || pathname.startsWith(`${item.href.split("?")[0]}/`),
  );
  return match?.label ?? null;
}

export default function Sidebar({
  user,
  bugReports = false,
  inAdmin = SETTINGS_IN_PRODUCT,
  updatesInAdmin = false,
  playground = null,
  sandbox = false,
  face,
}: {
  user: { email: string; name?: string | null; role: Role };
  /** The public playground: no level chip, no docs line, and the settings that cannot work are not drawn. */
  sandbox?: boolean;
  /** Their name, photo and profile link as Codefox Admin holds them (`accountFace`). */
  face?: AccountFace;
  /** What Codefox Admin holds for this Corsac, so the menu leads there instead of to a page of its own. */
  inAdmin?: SettingsInAdmin;
  /** True while Codefox Admin is connected: it shows every product's updates, so the Updates row is not drawn. */
  updatesInAdmin?: boolean;
  /** The Foxden playground's standing note (lib/playground.ts), in the rail's foot; null on every other install. */
  playground?: { notice: string; detail: string } | null;
  /** True when this instance is wired to Pulse; see `bugReportDestination`. */
  bugReports?: boolean;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const settings = settingsItems(user.role, inAdmin, updatesInAdmin, sandbox);
  // Settings' active row is the longest path match. The library lives on one
  // path (/documents) for both items, so it can't ride pickActive — its
  // active row is decided by the `kind` query below instead.
  const activeSettingsHref = pickActive(
    pathname,
    settings.map((i) => i.href),
  );

  // Anywhere under /documents is the library. Templates is lit only when the
  // query says so; everything else there (the list, /documents/new, a document
  // detail) belongs to Documents.
  const inLibrary = pathname === "/documents" || pathname.startsWith("/documents/");
  const onTemplates = inLibrary && searchParams.get("kind") === "template";
  const isLibraryActive = (href: string) =>
    inLibrary && (href.includes("kind=template") ? onTemplates : !onTemplates);

  const [helpOpen, setHelpOpen] = useState(false);
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(isMac()), []);
  const groups = [
    { items: LIBRARY.map((item) => ({ ...item, active: isLibraryActive(item.href) })) },
    // One group a part, in the suite's order; a part with nothing for this person is not drawn.
    ...SETTINGS_GROUPS.map((part) => ({
      label: part.label,
      collapsible: true,
      items: settings.filter((item) => item.part === part.id).map(({ part: _part, ...item }) => ({ ...item, active: item.href === activeSettingsHref })),
    })).filter((group) => group.items.length > 0),
  ];

  const destinations = groups.flatMap((group) => group.items);
  // One list for the rail, the palette and Help, so a page's letter is the
  // same everywhere it is drawn.
  const shortcuts = useMemo(() => [everywhere(goToLetters(destinations), { mac })], [destinations, mac]);

  return (
    <>
    <ProductRail
      app="corsac"
      home="/documents"
      groups={groups}
      homeHref={withBasePath("/documents")}
      // A guest is "Guest" and their synthetic address is never drawn (not even as the tooltip); a level means
      // nothing in a one-person sandbox. A playground guest signs out through the issuer, which asks them first
      // (their workspace is not reachable again) and then ends every app. Everybody else: this app's own sign-out,
      // which sends the browser on to the issuer's end-session. The issuer's path is the host's, so no base path.
      // The name and photo are Admin's profile when connected (`face`), the face leading to that one profile page.
      account={{
        email: isGuestAddress(user.email) ? "" : user.email,
        name: personLabel(face?.name ?? user.name, user.email),
        image: face?.image ?? null,
        profileHref: face?.profileHref ?? null,
        role: sandbox ? "" : levelChip(user.role),
        // The suite's Owner reads "Owner" here as in every other product (the rail draws it over the level).
        owner: face?.owner === true,
        signOutAction: isPlaygroundGuestEmail(user.email) ? PLAYGROUND_SIGN_OUT_PATH : withBasePath("/api/auth/logout"),
      }}
      // Kept from before the shared rail, so a saved width and collapse survive.
      storageKey="corsac:sidebar"
      bell={(placement) => <NotificationBell placement={placement} />}
      // The playground's note: a rail's foot is where a standing "you are in a sandbox" belongs, as in Arctic.
      footerExtra={
        playground
          ? ({ collapsed }) => (
              <PlaygroundNote compact={collapsed} name={`${playground.notice} ${playground.detail}`} detail={playground.detail} data-testid="playground-notice">
                {playground.notice}
              </PlaygroundNote>
            )
          : undefined
      }
      // Only when this instance is wired to Pulse; the route refuses regardless.
      bugReport={bugReports ? { route: sectionLabel(pathname) } : undefined}
      // Help, and the "?" key (canon 7.8): what this page shows, the shortcuts with the G letters, and the docs, honestly unset.
      help={{
        about: <p>{helpFor(pathname, searchParams.get("kind"))}</p>,
        shortcuts,
        docs: sandbox ? false : null,
        open: helpOpen,
        onOpenChange: setHelpOpen,
      }}
    />
      {/* Once, beside the rail: the palette's `g` letters and Pages group are
          the rail's own rows. */}
    <CorsacKeys destinations={destinations} onHelp={() => setHelpOpen(true)} />
    </>
  );
}
