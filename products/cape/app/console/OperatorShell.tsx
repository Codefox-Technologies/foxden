"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { redirect, usePathname, useRouter } from "next/navigation";
import { Switch } from "@/packages/brand/react/Choice";
import { ThemeMenu } from "@/packages/brand/react/ThemeMenu";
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
import CapeBell from "./CapeBell";
import { useWorklistCount } from "../worklist/worklist-count";
import { useCallbackCount } from "../worklist/callback-count";
import styles from "./OperatorShell.module.css";
import { copyText } from "@/packages/brand/react/copy";
import { safeLocal } from "@/packages/brand/react/storage";
import type { ProductRole } from "@/lib/auth/roles";
import { roleWord } from "@/lib/role-words";

export default function OperatorShell({ account, bugReports = false, playground = false, children }: {
  /** `owner`: the suite's Owner (Admin's people profile), whom the rail calls "Owner" in every product. */
  account: { id?: string; email: string; role: ProductRole; name?: string | null; image?: string | null; profileHref?: string | null; owner?: boolean } | null;
  /** True when this instance is wired to Pulse (`bugReportDestination`): the relay route refuses regardless, but a
   *  button that 503s is worse than no button. */
  bugReports?: boolean;
  /** Part of the Foxden playground (`suiteHome`): the softphone skips the no-carrier notice on arrival. */
  playground?: boolean;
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
  // Calm display (EC Phase 1): meters at 2 Hz, no peak tick, no slide-ins, the hold dial steps by the second.
  // Per viewer, off by default; `prefers-reduced-motion` does the same on its own.
  const [calm, setCalm] = useState(false);
  useEffect(() => {
    setCalm(safeLocal.get("cape-calm") === "1");
  }, []);
  useEffect(() => {
    if (calm) document.documentElement.dataset.calm = ""; else delete document.documentElement.dataset.calm;
    return () => { delete document.documentElement.dataset.calm; };
  }, [calm]);
  // Design pass Phase 7: the rail's own readings — a four-bar glyph on Console while a call is live and the console is
  // out of sight (state only: flat while held), and the open worklist items. Both aria-hidden: the status pill and the
  // worklist itself say these in words; the links keep their names.
  const [callState, setCallState] = useState<"live" | "held" | null>(null);
  const onCallState = useCallback((state: "live" | "held" | null) => setCallState(state), []);
  const openItems = useWorklistCount();
  // Plan 03 P5: one number on the Worklist link — open items plus the callbacks due for her — because the link leads to one
  // page holding both tabs, and a collapsed 72 px rail can't carry two badges. Its title says the split; each tab its own.
  const dueCallbacks = useCallbackCount();
  const waitingBack = (openItems ?? 0) + (dueCallbacks ?? 0);
  const waitingTitle = [openItems ? `${openItems} open` : null, dueCallbacks ? `${dueCallbacks} ${dueCallbacks === 1 ? "callback" : "callbacks"} due` : null].filter(Boolean).join(" · ");
  const router = useRouter();
  const [helpOpen, setHelpOpen] = useState(false);
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(isMac()), []);
  const seesTeam = ["lead", "admin"].includes(role ?? "");
  // One list for the rail, the palette and the g letters (SuiteKeys and Help read the same rows), so a page's letter
  // is the same everywhere it is drawn.
  // Dialer (Bastian, #cape-calls) sits under Console — the console's dial pad on its own page.
  const pages = useMemo(() => ([["/console", "Console", "headset"], ["/dialer", "Dialer", "phone-call"], ["/calls", "Calls", "phone"], ["/worklist", "Worklist", "list-checks"],
    ...(seesTeam ? [["/lead", "Team", "users"], ["/reports", "Reports", "chart-column"]] : []),
    ...(role === "admin" ? [["/admin", "Settings", "settings"]] : [])] as [string, string, IconName][])
    .map(([href, label, icon]) => ({ href, label, icon, active: isPathActive(pathname, href) })), [pathname, role, seesTeam]);
  const letters = useMemo(() => goToLetters(pages), [pages]);
  const shortcuts = useMemo<ShortcutSection[]>(() => [everywhere(letters, { mac }), CONSOLE_KEYS], [letters, mac]);
  const chooseTheme = useCallback((next: string) => {
    setTheme(next);
    safeLocal.set("cape-theme", next);
    syncDen();
  }, []);
  const commands = useMemo<PaletteCommand[]>(() => [
    { id: "general:copy-page", group: "General", label: "Copy link to this page", icon: <Icon name="link" />, search: ["share url clipboard"],
      run: () => void copyText(location.href) },
    ...(["light", "dark", "system"] as const).filter(t => t !== theme).map(t => ({ id: `general:theme-${t}`, group: "General",
      label: t === "system" ? "Follow the system theme" : `Switch to the ${t} theme`, icon: <Icon name={t === "dark" ? "moon" : t === "light" ? "sun" : "monitor"} />,
      search: ["theme appearance colour mode"], run: () => chooseTheme(t) })),
    { id: "general:calm", group: "General", label: calm ? "Turn calm display off" : "Turn calm display on", icon: <Icon name="activity" />,
      search: ["calm motion meters reduce"], run: () => { setCalm(!calm); safeLocal.set("cape-calm", calm ? "0" : "1"); } },
    ...(bugReports ? [{ id: "general:bug", group: "General", label: "Report a bug", icon: <Icon name="bug" />, search: ["feedback problem issue broken"],
      run: () => document.querySelector<HTMLButtonElement>(".fxbug-trigger")?.click() }] : []),
  ], [bugReports, calm, chooseTheme, theme]);
  if (account && pathname === "/") redirect("/console");
  // Plan 06 P4: Fennec's "Call with Cape" window is under /console for its URL only — it must never mount a second
  // softphone (a second claim would end the console's session); it hands the number to the console and closes.
  if (!account || pathname === "/console/dial" || !(isPathActive(pathname, "/console") || isPathActive(pathname, "/dialer") || isPathActive(pathname, "/calls") || isPathActive(pathname, "/worklist") || isPathActive(pathname, "/admin") || isPathActive(pathname, "/lead") || isPathActive(pathname, "/reports"))) return children;
  // The bug report's screen, in the rail's own words — a page URL says where in a URL, not which screen it was.
  const screen = pages.find(page => page.active)?.label ?? null;
  return <div className={`fx-shell ${styles.shell}`} data-theme={theme}>
    {/* The suite's one rail (ProductRail): Help sits in its foot, after Report a bug, as in every den product.
        The storage key stays Cape's own, so a rail someone collapsed stays collapsed. */}
    <ProductRail app="cape" home="/console" storageKey="cape-rail"
      bell={placement => <CapeBell placement={placement === "rail" ? "rail" : undefined} />}
      help={{ about: helpFor(pathname), shortcuts, open: helpOpen, onOpenChange: setHelpOpen }}
      bugReport={bugReports ? { route: screen } : undefined}
      groups={[{ items: pages.map(page => ({ href: page.href, label: page.label, active: page.active, icon: page.icon,
        trailing: page.href === "/console" ? (callState && !page.active ? <span className={styles.railLive} data-held={callState === "held" || undefined} aria-hidden title={callState === "held" ? "Call on hold" : "On a call"}><i /><i /><i /><i /></span> : null)
          : page.href === "/worklist" && waitingBack ? <span className={styles.railCount} aria-hidden title={waitingTitle} data-due={dueCallbacks ? true : undefined}>{waitingBack > 99 ? "99+" : waitingBack}</span> : null })) }]}
      footerExtra={({ collapsed }) => <><div className={styles.prefs}>
        {/* The suite's appearance control, which fits the 72px column as it fits the full rail; collapsed, the calm
            switch keeps its name for a screen reader and a tooltip, as the rows' icons do, and drops the words. */}
        <ThemeMenu value={theme as ThemePref} onValueChange={chooseTheme} />
        <Switch className={styles.calm} label={collapsed ? undefined : "Calm display"} aria-label={collapsed ? "Calm display" : undefined} title="Calm display" checked={calm} onCheckedChange={next => {
          setCalm(next);
          safeLocal.set("cape-calm", next ? "1" : "0");
        }} /></div></>}
      account={{ ...account, role: roleWord(role ?? account.role), signOutAction: "/api/auth/logout" }} />
    <div className="fx-shell-main"><Softphone key={account.id ?? account.email} userId={account.id ?? account.email} visible={isPathActive(pathname, "/console")} calm={calm}
      worklistPage={isPathActive(pathname, "/worklist")} onCallState={onCallState} settings={role === "admin"} playground={playground} />{children}</div>
    {/* This shell only draws for a signed-in account (the early return above), so the notice has nothing to wait for. Cape's
        readiness route is /api/healthz. */}
    <UpdateBanner product="cape" app="cape" healthUrl="/api/healthz" />
    <SuiteKeys app="cape" destinations={pages.map(page => ({ href: page.href, label: page.label, active: page.active, icon: <Icon name={page.icon} /> }))}
      commands={commands} shortcuts={[CONSOLE_KEYS]} navigate={href => router.push(href)} onHelp={() => setHelpOpen(true)} recentKey="cape-palette-recent" />
  </div>;
}

/** The console's own single keys (Softphone's key handler), for Help and the shortcut sheet. */
const CONSOLE_KEYS: ShortcutSection = { title: "On the console", rows: [
  { keys: ["a"], label: "Accept the first waiting caller" }, { keys: ["m"], label: "Mute or unmute" }, { keys: ["p"], label: "Hold or resume" },
  { keys: ["t"], label: "Transfer" }, { keys: ["c"], label: "Consult a colleague" }, { keys: ["r"], label: "Pause or resume recording" },
  { keys: ["h"], label: "Hang up" }, { keys: ["1–5"], label: "Choose a wrap-up outcome" }, { keys: ["Esc"], label: "Dismiss" },
] };
