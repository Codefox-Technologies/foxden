"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { redirect, usePathname, useRouter } from "next/navigation";
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "@/packages/brand/react/Popover";
import { useLocale } from "@/packages/brand/react/locale";
import type { ThemePref } from "@/packages/brand/react/theme";
import { isPathActive } from "@/packages/brand/react/Rail";
import { ProductRail } from "@/packages/brand/react/ProductRail";
import { SuiteKeys, type PaletteCommand } from "@/packages/brand/react/CommandPalette";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { UpdateBanner } from "@/packages/brand/react/Updates";
import { goToLetters, isMac } from "@/packages/brand/react/keys";
import { everywhere, type ShortcutSection } from "@/packages/brand/react/shortcuts";
import { syncDen } from "../den";
import { helpFor } from "./help";
import Softphone from "./Softphone";
import { OwnContacts } from "../contacts/own-contacts";
import { SuiteBell, type SuiteBellSource } from "@/packages/brand/react/SuiteBell";
import { useWorklistCounts } from "../worklist/worklist-count";
import { waitingWords } from "../worklist/follow-words";
import { useCallbackCount } from "../worklist/callback-count";
import styles from "./OperatorShell.module.css";
import { copyText } from "@/packages/brand/react/copy";
import { toast } from "@/packages/brand/react/Toaster";
import { safeLocal } from "@/packages/brand/react/storage";
import type { ProductRole } from "@/lib/auth/roles";
import { roleWord } from "@/lib/role-words";

export default function OperatorShell({ account, bellSource, bugReports = false, playground = false, ownContacts = true, children }: {
  account: { id?: string; email: string; role: ProductRole; name?: string | null; image?: string | null; profileHref?: string | null; owner?: boolean } | null;
  /** Where the bell reads (`inboxSourceFromEnv`, decided on the server): the suite's inbox in Admin, or Cape's own. */
  bellSource: SuiteBellSource;
  /** The relay route refuses regardless, but a button that 503s is worse than no button. */
  bugReports?: boolean;
  playground?: boolean;
  ownContacts?: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [role, setRole] = useState<ProductRole | null>(null);
  useEffect(() => {
    if (!account) return;
    const controller = new AbortController();
    fetch("/api/me", { cache: "no-store", signal: controller.signal })
      .then(async response => { if (!response.ok) return null; return response.json(); })
      .then(user => { if (!controller.signal.aborted) setRole(user?.role ?? null); })
      .catch(() => { if (!controller.signal.aborted) setRole(null); });
    return () => controller.abort();
  }, [account?.email, account?.role]);
  // The <html> attributes (data-theme, and data-den while Cape draws light) are syncDen's, set before first paint by the
  // root layout; this state only drives the select.
  const [theme, setTheme] = useState("system");
  useEffect(() => {
    const saved = safeLocal.get("cape-theme"); if (saved === "light" || saved === "dark") setTheme(saved);
  }, []);
  // Both are aria-hidden: the status pill and the worklist itself say these in words.
  const [callState, setCallState] = useState<"live" | "held" | null>(null);
  const onCallState = useCallback((state: "live" | "held" | null) => setCallState(state), []);
  const openByKind = useWorklistCounts();
  const openItems = openByKind && openByKind.missed + openByKind.voicemail;
  const dueCallbacks = useCallbackCount();
  const waitingBack = (openItems ?? 0) + (dueCallbacks ?? 0);
  const waitingTitle = waitingWords(openByKind?.missed ?? 0, openByKind?.voicemail ?? 0, dueCallbacks ?? 0);
  const router = useRouter();
  const [helpOpen, setHelpOpen] = useState(false);
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(isMac()), []);
  // One list for the rail, the palette and the g letters, so a page's letter is the same everywhere it is drawn.
  const pages = useMemo(() => RAIL_GROUPS.flatMap(group => RAIL.filter(row => row.group === group.id && sees(role, row.who) && (ownContacts || row.href !== "/contacts")))
    .map(row => ({ ...row, active: isPathActive(pathname, row.href) })), [pathname, role, ownContacts]);
  const letters = useMemo(() => goToLetters(pages), [pages]);
  const shortcuts = useMemo<ShortcutSection[]>(() => [everywhere(letters, { mac }), CONSOLE_KEYS], [letters, mac]);
  const railWords = useLocale().messages.rail;
  const themeNames: Record<ThemePref, string> = { system: railWords.themeSystem, light: railWords.themeLight, dark: railWords.themeDark };
  const chooseTheme = useCallback((next: string) => {
    setTheme(next);
    safeLocal.set("cape-theme", next);
    syncDen();
  }, []);
  const commands = useMemo<PaletteCommand[]>(() => [
    { id: "general:copy-page", group: "General", label: "Copy link to this page", icon: <Icon name="link" />, search: ["share url clipboard"],
      run: () => void copyText(location.href).then(ok => ok ? toast("Link copied", { tone: "success" })
        : toast("Link not copied", { tone: "danger", description: "This browser didn’t allow it. Copy the address from the address bar." })) },
    ...(["light", "dark", "system"] as const).filter(t => t !== theme).map(t => ({ id: `general:theme-${t}`, group: "General",
      label: t === "system" ? "Follow the system theme" : `Switch to the ${t} theme`, icon: <Icon name={t === "dark" ? "moon" : t === "light" ? "sun" : "monitor"} />,
      search: ["theme appearance colour mode"], run: () => chooseTheme(t) })),
    ...(bugReports ? [{ id: "general:bug", group: "General", label: "Report a bug", icon: <Icon name="bug" />, search: ["feedback problem issue broken"],
      run: () => document.querySelector<HTMLButtonElement>(".fxbug-trigger")?.click() }] : []),
  ], [bugReports, chooseTheme, theme]);
  if (account && pathname === "/") redirect("/console");
  // Fennec's "Call with Cape" window is under /console for its URL only: it must never mount a second softphone (a
  // second claim would end the console's session); it hands the number to the console and closes.
  if (!account || pathname === "/console/dial" || !SHELL_PATHS.some(href => isPathActive(pathname, href))) return children;
  const screen = pages.find(page => page.active)?.label ?? null;
  return <OwnContacts value={ownContacts}><div className={`fx-shell ${styles.shell}`} data-theme={theme}>
    {/* The storage key stays Cape's own, so a rail someone collapsed stays collapsed. */}
    <ProductRail app="cape" home="/console" storageKey="cape-rail"
      bell={placement => { const inRail = placement === "rail"; return <SuiteBell source={bellSource} app="cape" product="Cape" onNavigate={href => router.push(href)}
        side={inRail ? "right" : "bottom"} align={inRail ? "start" : "end"} triggerClassName={`cape-bell ${inRail ? "fx-rail-icon-btn" : "fx-menu-btn"}`}
        emptyHint="Missed calls and voicemails to return, callbacks due or given to you, and alerts about people on your call lists land here." />; }}
      help={{ about: helpFor(pathname), shortcuts, open: helpOpen, onOpenChange: setHelpOpen }}
      bugReport={bugReports ? { route: screen } : undefined}
      groups={RAIL_GROUPS.map(group => ({ id: group.id, label: group.label, items: pages.filter(page => page.group === group.id).map(page => ({ href: page.href, label: page.label, active: page.active, icon: page.icon,
        trailing: page.href === "/console" ? (callState && !page.active ? <span className={styles.railLive} data-held={callState === "held" || undefined} aria-hidden title={callState === "held" ? "Call on hold" : "On a call"}><i /><i /><i /><i /></span> : null)
          : page.href === "/worklist" && waitingBack ? <span className={styles.railCount} aria-hidden title={waitingTitle} data-due={dueCallbacks ? true : undefined}>{waitingBack > 99 ? "99+" : waitingBack}</span> : null })) })).filter(group => group.items.length)}
      footerExtra={({ collapsed }) => <>
        <Menu>
          <MenuTrigger className="fxbug fxbug-trigger fx-help-row" data-fxbug-compact={collapsed || undefined}
            aria-label={railWords.theme(themeNames[theme as ThemePref])} title={collapsed ? railWords.theme(themeNames[theme as ThemePref]) : undefined}>
            <span className="fxbug-trigger-mark"><Icon name={THEME_GLYPH[theme as ThemePref]} size={14} /></span>
            <span className="fxbug-trigger-label">Theme</span>
            {!collapsed && <span className={styles.footValue}>{themeNames[theme as ThemePref]}</span>}
          </MenuTrigger>
          <MenuContent side="top" align="start" aria-label={railWords.appearance}>
            <MenuRadioGroup value={theme} onValueChange={chooseTheme}>
              {(["system", "light", "dark"] as const).map(choice => <MenuRadioItem key={choice} value={choice}>
                <Icon name={THEME_GLYPH[choice]} size={16} /><span>{themeNames[choice]}</span>
              </MenuRadioItem>)}
            </MenuRadioGroup>
          </MenuContent>
        </Menu>
      </>}
      account={{ ...account, role: roleWord(role ?? account.role), signOutAction: "/api/auth/logout" }} />
    <div className="fx-shell-main"><Softphone key={account.id ?? account.email} userId={account.id ?? account.email} visible={isPathActive(pathname, "/console")}
      worklistPage={isPathActive(pathname, "/worklist")} onCallState={onCallState} settings={role === "admin"} playground={playground} />{children}</div>
    <UpdateBanner product="cape" app="cape" />
    <SuiteKeys app="cape" destinations={pages.map(page => ({ href: page.href, label: page.label, active: page.active, icon: <Icon name={page.icon} /> }))}
      commands={commands} shortcuts={[CONSOLE_KEYS]} navigate={href => router.push(href)} onHelp={() => setHelpOpen(true)} recentKey="cape-palette-recent" />
  </div></OwnContacts>;
}

const THEME_GLYPH = { system: "monitor", light: "sun", dark: "moon" } as const;
const RAIL_GROUPS: { id: RailGroupId; label?: string }[] = [{ id: "day" }, { id: "work", label: "Work" }, { id: "team", label: "Team" }, { id: "setup" }];
type RailGroupId = "day" | "work" | "team" | "setup";
type RailRow = { href: string; label: string; icon: IconName; group: RailGroupId; who?: "lead" | "admin" };
const RAIL: RailRow[] = [
  { href: "/console", label: "Phone", icon: "headset", group: "day" },
  { href: "/calls", label: "Calls", icon: "phone", group: "day" },
  { href: "/contacts", label: "Contacts", icon: "contact-round", group: "day" },
  { href: "/worklist", label: "Follow-ups", icon: "list-checks", group: "work" },
  { href: "/outreach", label: "Call lists", icon: "list", group: "work" },
  { href: "/lead", label: "Team", icon: "users", group: "team", who: "lead" },
  { href: "/reports", label: "Statistics", icon: "chart-column", group: "work" },
  { href: "/admin", label: "Settings", icon: "settings", group: "setup", who: "admin" },
];
const sees = (role: ProductRole | null, who: RailRow["who"]) => !who || role === "admin" || (who === "lead" && role === "lead");
const SHELL_PATHS = RAIL.map(row => row.href);

const CONSOLE_KEYS: ShortcutSection = { title: "On the Phone page", rows: [
  { keys: ["a"], label: "Answer the first waiting caller" }, { keys: ["m"], label: "Mute or unmute" }, { keys: ["p"], label: "Hold or resume" },
  { keys: ["t"], label: "Transfer" }, { keys: ["c"], label: "Ask a colleague" }, { keys: ["r"], label: "Pause or resume recording" },
  { keys: ["h"], label: "Hang up" }, { keys: ["1–9"], label: "Choose an outcome after the call" }, { keys: ["Esc"], label: "Dismiss" },
] };
