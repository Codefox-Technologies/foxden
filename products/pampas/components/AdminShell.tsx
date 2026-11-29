"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { isPathActive } from "@/packages/brand/react/Rail";
import { ProductRail, type ProductRailGroup, type ProductRailItem } from "@/packages/brand/react/ProductRail";
import { levelChip } from "@codefox/shared/access";
import type { AccountFace } from "@codefox/shared/contracts/people-profile.ts";
import { SuiteKeys } from "@/packages/brand/react/CommandPalette";
import { TopBar, type BreadcrumbItem } from "@/packages/brand/react/Frame";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { goToLetters, isMac } from "@/packages/brand/react/keys";
import { everywhere } from "@/packages/brand/react/shortcuts";
import { FormStatus } from "@/components/FormStatus";
import { useCurrentForm } from "@/components/shell/current-form";
import { NotificationBell } from "@/components/shell/NotificationBell";
import { searchPaletteForms } from "@/components/shell/palette-forms";
import { helpFor } from "@/lib/help";

/**
 * The operator shell (den canon v9, 4.1 and 7.8): the suite's `ProductRail`,
 * drawn as every den product draws it (lockup and switcher, search, the bell
 * in the rail head and the phone bar, Report a bug and Help in the foot), the
 * top bar's trail and the form's status, and the suite keys. What is Pampas'
 * here is the destinations. Inside a form the rail gains a group named
 * for it, one row per screen of the form, so a form's screens are one press
 * apart (G then U for its summary) rather than a trip back through the list.
 */

const PAGES: [href: string, label: string, icon: IconName, key: string][] = [
  ["/forms", "Forms", "file-text", "f"],
  ["/activity", "Activity", "activity", "a"],
];
const SETTINGS: [string, string, IconName, string] = ["/settings", "Settings", "settings", "s"];

// A form's screens, in the order the forms list's row menu names them, each with
// the letter the canon's Pampas screen gives it.
const FORM_SCREENS: [path: string, label: string, icon: IconName, key: string][] = [
  ["build", "Build", "hammer", "b"],
  ["logic", "Logic", "split", "l"],
  ["responses", "Responses", "inbox", "r"],
  ["summary", "Summary", "chart-column", "u"],
  ["share", "Share", "share-2", "h"],
  ["destinations", "Destinations", "send", "d"],
  ["versions", "Versions", "history", "v"],
];

// What the palette offers under each form it finds. Export's `#export` keeps it apart from Responses, whose page it is on.
const PALETTE_SCREENS: [path: string, label: string, icon: IconName, words: string[]][] = [
  ["responses", "Responses", "inbox", []],
  ["summary", "Summary", "chart-column", []],
  ["share", "Share", "share-2", ["link", "embed", "invite"]],
  ["logic", "Logic", "split", []],
  ["responses#export", "Export responses as CSV", "download", ["export", "csv", "download", "spreadsheet"]],
];

export default function AdminShell({
  user,
  bugReports = false,
  face,
  children,
}: {
  user: { email: string; name?: string | null; role: string };
  /** Their name, photo and profile link as Codefox Admin holds them (`accountFace`); the own name when absent. */
  face?: AccountFace;
  /** True when this instance is wired to Pulse; see `bugReportDestination`. */
  bugReports?: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const form = useCurrentForm();
  const [helpOpen, setHelpOpen] = useState(false);
  // The sheet's chord is labelled for this machine, after hydration so the server's first paint agrees.
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(isMac()), []);
  // The form's id is in the URL, so its rows draw on the server's first paint;
  // the name, count and version follow with the form's layout.
  const formId = /^\/forms\/([^/]+)\//.exec(pathname)?.[1] ?? null;

  const groups = useMemo<ProductRailGroup[]>(() => {
    const row = ([href, label, icon, key]: [string, string, IconName, string]): ProductRailItem => ({
      href, label, key, icon, active: isPathActive(pathname, href),
    });
    const main: ProductRailGroup = { items: [...PAGES, ...(user.role === "admin" ? [SETTINGS] : [])].map(row) };
    // On a form's screen the list is not where you are: the form's group is.
    if (formId) main.items[0] = { ...main.items[0]!, active: false };
    if (!formId) return [main];
    const known = form?.id === formId ? form : null;
    return [main, {
      id: "form",
      label: known?.name ?? "This form",
      items: FORM_SCREENS.map(([path, label, icon, key]) => ({
        ...row([`/forms/${formId}/${path}`, label, icon, key]),
        badge: !known ? undefined
          : path === "responses" ? known.responseCount || undefined
          : path === "versions" && known.publishedVersion ? `v${known.publishedVersion}`
          : undefined,
      })),
    }];
  }, [form, formId, pathname, user.role]);

  const rows = groups.flatMap((group) => group.items);
  const letters = useMemo(() => goToLetters(rows), [rows]);
  const shortcuts = useMemo(() => [everywhere(letters, { mac })], [letters, mac]);
  // The product's own name for the screen, for the bug report and the trail.
  const screen = rows.find((item) => item.active) ?? null;

  const crumbs: BreadcrumbItem[] = formId
    ? [
        { label: "Forms", href: "/forms" },
        { label: form?.id === formId ? form.name : "This form", href: `/forms/${formId}/build` },
        ...(/\/responses\/[^/]+/.test(pathname)
          ? [{ label: "Responses", href: `/forms/${formId}/responses` }, { label: "Response" }]
          : [{ label: screen?.label ?? "Form" }]),
      ]
    : [{ label: screen?.label ?? "Pampas Forms" }];

  return (
    <div className="fx-shell">
      <ProductRail
        app="pampas"
        home="/forms"
        // The rail's saved width and collapse, kept under the key it always had.
        storageKey="pampas:sidebar"
        skipTo="#pampas-content"
        groups={groups}
        account={{ email: user.email, name: face?.name ?? user.name ?? undefined, image: face?.image ?? null, profileHref: face?.profileHref ?? null, role: levelChip(user.role), owner: face?.owner === true, signOutAction: "/api/auth/logout" }}
        bell={(placement) => <NotificationBell placement={placement} />}
        search="Search forms"
        help={{ about: <p>{helpFor(pathname)}</p>, shortcuts, docs: null, open: helpOpen, onOpenChange: setHelpOpen }}
        // Only when this instance is wired to Pulse: the relay route refuses
        // regardless, but a button that 503s is worse than no button.
        bugReport={bugReports ? { route: screen?.label ?? null } : undefined}
      />
      <main className="fx-shell-main" id="pampas-content" tabIndex={-1}>
        <TopBar
          crumbs={crumbs}
          status={formId && form?.id === formId ? <FormStatus status={form.status} version={form.publishedVersion} /> : undefined}
        />
        {children}
      </main>
      <SuiteKeys
        app="pampas"
        destinations={rows.map((item) => ({ href: item.href, label: item.label, key: item.key, icon: <Icon name={item.icon as IconName} size={20} />, active: item.active }))}
        recentKey="pampas:palette-recent"
        groups={["Actions", "Forms", "Form screens"]}
        commands={[{ id: "new-form", group: "Actions", label: "New form", search: ["create", "template", "import", "prompt"], icon: <Icon name="plus" />, href: "/forms?new=1" }]}
        sources={[
          async (term) => (await searchPaletteForms(term)).flatMap((found) => [
            {
              id: `form:${found.id}`,
              group: "Forms",
              label: found.name,
              hint: found.key,
              exact: [found.key],
              href: `/forms/${found.id}/build`,
            },
            // Each found form's screens, and its CSV export, which lives on Responses.
            ...PALETTE_SCREENS.map(([path, label, icon, words]) => ({
              id: `form:${found.id}:${label}`,
              group: "Form screens",
              label,
              // The key too: two forms may share a name, never a key.
              hint: `${found.name} · ${found.key}`,
              search: [found.name, found.key, ...words],
              icon: <Icon name={icon} />,
              href: `/forms/${found.id}/${path}`,
            })),
          ]),
        ]}
        navigate={(href) => router.push(href)}
        onHelp={() => setHelpOpen(true)}
      />
    </div>
  );
}
