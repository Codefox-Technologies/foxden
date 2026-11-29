"use client";
import { CalendarDays, CalendarPlus, Filter, List, Moon, Plus, Settings, Upload, Users, X } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { useEffect, useMemo, useState } from "react";
import { ProductRail, RAIL_ICON, type ProductRailGroup } from "@brand/react/ProductRail";
import type { RailSection, RailSlotState } from "@brand/react/Rail";
import { SuiteKeys, type PaletteCommand, type PaletteSource } from "@brand/react/CommandPalette";
import { Button, IconButton } from "@brand/react/controls";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@brand/react/Popover";
import { goToLetters, isMac } from "@brand/react/keys";
import { everywhere } from "@brand/react/shortcuts";
import { useKeydown } from "@brand/react/use-keydown";
import { toastError } from "@brand/react/Toaster";
import { AUTO_JOIN_RULES, AUTO_JOIN_RULE_META, type AutoJoinRule } from "@/lib/types";
import type { PersonSummary } from "@/lib/search";
import { api } from "@/lib/api";
import { findSection, settingsMenu } from "@/components/settings/sections";
import { ArcticLockup, ArcticMark, Byline } from "./Logo";
import { AttendeeAvatar } from "./ui/AttendeeAvatar";
import { formatRelativeTime } from "@codefox/shared/format";
import { cn } from "@/lib/utils";
import { useAccountFace, useBrand, useInstallWide, usePlayground, useSettingsHomes } from "./Providers";
import { PLAYGROUND_OFF_VIEWS } from "@/lib/playground-copy";
import { PlaygroundNotice } from "./PlaygroundNotice";
import { ArcticBell } from "./ArcticBell";
import { ThemeMenu } from "@brand/react/ThemeMenu";
import { withBasePath } from "@codefox/shared/http/base-path";
import { accountChip } from "@codefox/shared/access";
import { isPlaygroundGuestEmail, PLAYGROUND_SIGN_OUT_PATH } from "@codefox/shared/auth/playground-signout";

/**
 * Sign out everywhere else: a plain form POST to the suite sign-out route, which ends this app's session itself and,
 * for a session that came through Codefox Admin, sends the browser to Admin's end-session so the whole suite signs
 * out (the route reads Admin's `sid` from the session, which Auth.js's own `signOut` would have deleted first).
 */
function signOutOfSuite() {
  const form = document.createElement("form");
  form.method = "post";
  form.action = withBasePath("/api/auth/suite-signout");
  document.body.appendChild(form);
  form.submit();
}

/**
 * The playground's one sign-out: a POST to the issuer on this host (a path of its own, never under this app's
 * base path), which asks a guest to confirm, ends the issuer's session and every app's, and lands on the
 * playground's landing page. This app's own session ends on its next request, by the broadcast the issuer sets
 * (`SUITE_SIGNOUT_COOKIE`, lib/suite.ts), so nothing is cleared here first: a guest who cancels stays signed in.
 */
function signOutOfPlayground() {
  const form = document.createElement("form");
  form.method = "post";
  form.action = PLAYGROUND_SIGN_OUT_PATH;
  document.body.appendChild(form);
  form.submit();
}
import { themeConfig } from "@/lib/theme";
import { useTheme } from "@brand/react/use-theme";
import { Icon } from "@brand/react/icons";

/**
 * Arctic's column, on the suite's Rail (`packages/brand/react/Rail.tsx`). It
 * is navigation: the workspace's four pages (Meetings, Calendar, Contacts, Booking),
 * then every settings section, grouped as settings groups them. The meeting
 * list itself is a page (`components/MeetingsPage.tsx`), not the rail's.
 *
 * Above the nav: the new-meeting button, search, and the viewer's auto-join
 * rule, drawn as a control of its own so whether the notetaker joins on its
 * own is always one glance (and one click) away.
 *
 * ⌘K is the suite palette (`SuiteKeys`) with Arctic's full-text search as an
 * async source; ⌘N stays Arctic's own.
 */

/** The workspace's four pages. Each is a URL: `/`, `/?view=calendar`, `/?view=people`, `/?view=booking`. */
export type View = "list" | "calendar" | "people" | "booking";

/** One active app-level filter, rendered as a removable chip. Owned by the page. */
export interface ActiveFilter {
  key: string;
  label: string;
}

/** The URL of each workspace page. */
export const VIEW_HREF: Record<View, string> = {
  list: "/",
  calendar: "/?view=calendar",
  people: "/?view=people",
  booking: "/?view=booking",
};

interface Props {
  /** The workspace page on screen; `null` on a settings page. */
  current: View | null;
  onSelect: (id: string) => void;
  onNewMeeting: () => void;
  /** Opens the import dialog (existing recordings as past meetings). */
  onImport: () => void;
  /** Fired when a person is opened from the palette. */
  onOpenPerson?: (email: string) => void;
  /** Filters currently narrowing the list, so the palette can offer to clear them. */
  activeFilters?: ActiveFilter[];
  onClearFilters?: () => void;
  /** The palette's filter commands, in wire form (the archive shelf). */
  onFilterChange?: (filters: Record<string, string | undefined>) => void;
  /** The viewer's own auto-join rule. `null` = not loaded yet. */
  viewerRule?: AutoJoinRule | null;
  /** Fired after the rail saved a new rule, so the page's badges follow at once. */
  onViewerRuleChange?: (rule: AutoJoinRule) => void;
  /** False when no calendar is connected: the control points at Settings → Calendar. */
  calendarConnected?: boolean;
  /** Bumped by the parent on a realtime `people` event to re-pull the palette's people. */
  peopleReloadSignal?: number;
  /** True when this install is wired to Pulse (lib/bug-report.ts). */
  bugReports?: boolean;
}

const VIEWS = [
  { key: "list" as View, label: "Schedule", icon: List },
  { key: "calendar" as View, label: "Calendar", icon: CalendarDays },
  { key: "people" as View, label: "Contacts", icon: Users },
  // A person's booking links and who has booked with them (components/booking/BookingView.tsx).
  { key: "booking" as View, label: "Booking", icon: CalendarPlus },
];

const PEOPLE_LIMIT = 50;

/** Help's line for each screen: what it shows, in its own words. */
const ABOUT: Record<View | "settings", string> = {
  list: "Every meeting the notetaker joined or will join, newest first. Open one for its notes, transcript and recording.",
  calendar: "Your calendar, with the meetings the notetaker will join marked. Click a meeting to send the notetaker or skip it.",
  people: "Everyone you have met with, by company. Pick a person to see your meetings with them.",
  booking: "Your booking links and the meetings people have booked with you. Copy a link and send it; they pick a time that is free in your calendar.",
  settings: "Settings in three parts: You (your calendar, notifications and recap email), Workspace (people, company, sharing, branding and glossary) and Server (updates and the activity log). Pages for the people who manage Arctic are drawn only for them.",
};

const plain = (snippet: string) => snippet.replace(/<\/?mark>/g, "");

/**
 * Full-text search over meetings and people, as the palette's async source.
 * The server matches transcripts and notes, not just titles, so each row
 * carries the typed term in `search`: the palette ranks by fuzzy match, and a
 * hit found inside a transcript must not be ranked out for a title that does
 * not contain the words. Never logs the query.
 */
function searchSource(onSelect: (id: string) => void, onOpenPerson: (email: string) => void): PaletteSource {
  return async (term, signal) => {
    if (term.length < 2) return [];
    const [found, people] = await Promise.all([
      api.search({ q: term }, { signal }),
      api.people({ q: term, limit: 5 }, { signal }),
    ]);
    return [
      ...found.results.slice(0, 8).map(
        ({ meeting, snippet }): PaletteCommand => ({
          id: `meeting:${meeting.id}`,
          group: "Meetings",
          label: meeting.title,
          hint: snippet ? plain(snippet) : formatRelativeTime(meeting.startedAt, { style: "narrow", dateAfterDays: 7 }),
          search: [term],
          run: () => onSelect(meeting.id),
        }),
      ),
      ...people.people.map((p) => personCommand(p, onOpenPerson, [term])),
    ];
  };
}

function personCommand(p: PersonSummary, onOpenPerson: (email: string) => void, search: string[] = []): PaletteCommand {
  return {
    id: `person:${p.email.toLowerCase()}`,
    group: "Contacts",
    label: p.displayName ?? p.email,
    hint: p.displayName ? p.email : undefined,
    search: [p.email, ...search],
    leading: (
      <AttendeeAvatar email={p.email} displayName={p.displayName} image={p.image} isOrgMember={p.isOrgMember} size={20} />
    ),
    run: () => onOpenPerson(p.email),
  };
}

/**
 * The viewer's auto-join rule, as the rail's own control: a row that says
 * On or Off and which meetings, opening a menu of the rules. Saves through the
 * same PATCH as Settings → Calendar.
 */
function AutoJoinControl({
  rule,
  onChange,
  connected,
  collapsed,
}: {
  rule: AutoJoinRule | null;
  onChange?: (rule: AutoJoinRule) => void;
  connected: boolean;
  collapsed: boolean;
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const on = rule !== null && rule !== "none";
  const summary = !connected
    ? "No calendar connected for you"
    : rule === null
      ? "Loading…"
      : on
        ? AUTO_JOIN_RULE_META[rule].label
        : "Off, you pick each meeting";
  const name = `Auto-join: ${on ? "on" : "off"}, ${summary}`;

  const pick = async (next: AutoJoinRule) => {
    if (next === rule || saving) return;
    setSaving(true);
    try {
      await api.setAutoJoinRule(next);
      onChange?.(next);
    } catch (err) {
      toastError("Couldn't change auto-join", err);
    } finally {
      setSaving(false);
    }
  };

  const trigger = collapsed ? (
    <IconButton variant={on ? "secondary" : "ghost"} aria-label={name} title={name} className={cn(on && "text-accent-ink")}>
      <Icon name="bot" className="h-4 w-4" />
    </IconButton>
  ) : (
    // A foot row like Help beside it: the rail's quiet ghost control, the
    // state at its end (a dot and the rule), the menu holding the choice.
    <button type="button" aria-label={name} disabled={saving} className="fx-btn fx-btn-ghost fx-btn-sm fx-rail-icon-btn w-full justify-start">
      <Icon name="bot" className={cn("h-4 w-4 shrink-0", on && "text-accent-ink")} aria-hidden="true" />
      <span>Auto-join</span>
      <span className="ml-auto flex min-w-0 items-center gap-1.5 text-muted-foreground">
        {connected && rule !== null && (
          <span aria-hidden="true" className={cn("h-1.5 w-1.5 shrink-0 rounded-full", on ? "bg-accent" : "bg-muted")} />
        )}
        <span className="truncate">{!connected ? "Not connected" : rule === null ? "…" : on ? AUTO_JOIN_RULE_META[rule].label : "Off"}</span>
      </span>
    </button>
  );

  return (
    <Menu>
      <MenuTrigger asChild>{trigger}</MenuTrigger>
      <MenuContent align="start" side={collapsed ? "right" : "top"} aria-label="Auto-join" className="w-72">
        {connected ? (
          <>
            <MenuLabel>Which meetings the notetaker joins on its own</MenuLabel>
            <MenuRadioGroup value={rule ?? undefined} onValueChange={(v) => void pick(v as AutoJoinRule)}>
              {AUTO_JOIN_RULES.map((r) => (
                <MenuRadioItem key={r} value={r} textValue={AUTO_JOIN_RULE_META[r].label} disabled={saving || rule === null}>
                  <span className="flex flex-col">
                    <span>{r === "none" ? "Off" : AUTO_JOIN_RULE_META[r].label}</span>
                    <span className="text-xs leading-snug text-muted-foreground">{AUTO_JOIN_RULE_META[r].description}</span>
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
            <MenuSeparator />
          </>
        ) : (
          <MenuLabel>Connect a calendar so the notetaker can join your meetings on its own.</MenuLabel>
        )}
        <MenuItem onSelect={() => router.push("/settings/calendar")}>
          <Settings className="h-4 w-4" aria-hidden="true" />
          {connected ? "Calendar settings" : "Connect a calendar"}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

export function Sidebar({
  current,
  onSelect,
  onNewMeeting,
  onImport,
  onOpenPerson,
  activeFilters = [],
  onClearFilters,
  onFilterChange,
  viewerRule = null,
  onViewerRuleChange,
  calendarConnected = true,
  peopleReloadSignal = 0,
  bugReports = false,
}: Props) {
  const brand = useBrand();
  const playground = usePlayground();
  const installWide = useInstallWide();
  const router = useRouter();
  const pathname = usePathname();
  const [people, setPeople] = useState<PersonSummary[]>([]);
  const { data: session, status } = useSession();
  const face = useAccountFace();
  // The bug-report dialog cannot read Arctic's `.dark` class, so it is told.
  const { pref: themePref, resolved: theme, setPref: setTheme } = useTheme(themeConfig);
  // Middleware gates this route, so the viewer IS signed in while the client
  // session resolves: fall back to an empty identity rather than blinking the
  // account control out. `unauthenticated` (a no-SSO install) hides it.
  const user = session?.user;
  const showAccount = status !== "unauthenticated";
  const isAdmin = session?.user?.role === "admin";
  // The settings menu in the suite's three parts (You, Workspace, Server); a
  // page this viewer may not open is not drawn, and a part left empty is not
  // either. `member` while the session loads is the fail-closed reading.
  const settingsHomes = useSettingsHomes();
  const settingsGroups = settingsMenu(
    { role: isAdmin ? "admin" : "member", installWide, playground: Boolean(playground) },
    settingsHomes,
  );
  // Pages that cannot work on the playground are not drawn there (lib/playground-copy.ts).
  const views = VIEWS.filter((v) => !(playground && PLAYGROUND_OFF_VIEWS.includes(v.key)));
  const activeSlug = pathname.startsWith("/settings") ? findSection(pathname.split("/").pop())?.slug : undefined;

  useEffect(() => {
    api
      .people({ limit: PEOPLE_LIMIT })
      .then((r) => setPeople(r.people))
      .catch(() => setPeople([]));
  }, [peopleReloadSignal]);

  // ⌘N / Ctrl+N: Arctic's own, beside the suite's ⌘K. useKeydown stands
  // down while a dialog owns focus.
  useKeydown((e) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "n") {
      e.preventDefault();
      onNewMeeting();
    }
  });

  const [helpOpen, setHelpOpen] = useState(false);
  // Read after mount: the server cannot know the platform, and a label that
  // differs between the two renders is a hydration mismatch.
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(isMac()), []);
  const newKey = mac ? "⌘N" : "Ctrl N";
  const newTitle = `New meeting (${newKey})`;

  // Start a meeting now, as the product's own block above the pages. Whether
  // the notetaker joins on its own sits at the rail's foot, above the account.
  const notetaker: RailSection = {
    id: "notetaker",
    section: ({ collapsed, closeDrawer }: RailSlotState) =>
      collapsed ? (
        <div className="flex flex-col items-center gap-1 pb-2">
          <IconButton variant="primary" aria-label="New meeting" title={newTitle} onClick={onNewMeeting}>
            <Plus className="h-4 w-4" />
          </IconButton>
        </div>
      ) : (
        <div className="flex flex-col gap-2 px-1 pb-3">
          <Button
            variant="primary"
            className="w-full"
            title={newTitle}
            onClick={() => {
              onNewMeeting();
              closeDrawer();
            }}
          >
            <Plus className="h-4 w-4" />
            New meeting
          </Button>
        </div>
      ),
  };

  const viewItems = views.map(({ key, label, icon: Icon }) => ({
    href: VIEW_HREF[key],
    label,
    icon: <Icon size={RAIL_ICON} aria-hidden="true" />,
    active: current === key,
  }));
  // Import is a row among the pages, not a page: its link opens the import dialog over whatever is showing
  // (app/page.tsx reads `?import=`). No `g` letter and no palette Pages entry: "Import recordings" is an action there.
  // Not drawn on the playground, which refuses imports.
  const importRow = {
    href: "/?import=upload",
    label: "Import",
    icon: <Upload size={RAIL_ICON} aria-hidden="true" />,
    active: false,
    key: false as const,
  };
  const pages: ProductRailGroup = { items: playground ? viewItems : [...viewItems, importRow] };
  // One rail group a part, headed with the suite's word for it. A row that
  // leads to Codefox Admin (People while Admin manages people, Server setup)
  // claims no `g` letter: it leaves Arctic. Connect keeps none, as before.
  const settings: ProductRailGroup[] = settingsGroups.map((group) => ({
    id: `settings-${group.id}`,
    label: group.label,
    collapsible: true,
    items: group.rows.map(({ id, href, label, icon: RowIcon, inAdmin }) => ({
      href,
      label,
      icon: <RowIcon size={RAIL_ICON} aria-hidden="true" />,
      active: id === "connect" ? pathname === "/connect" : !inAdmin && activeSlug === id,
      ...(inAdmin || id === "connect" ? { key: false as const } : {}),
    })),
  }));

  const destinations = [...viewItems, ...settings.flatMap((group) => group.items)];
  // One list for the rail, the palette and Help, so a page's letter is the
  // same everywhere it is drawn.
  const shortcuts = useMemo(
    () => [
      everywhere(goToLetters(destinations), { mac }),
      { title: "Meetings", rows: [{ keys: [newKey], label: "New meeting" }] },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [destinations.map((d) => d.href).join(), mac, newKey],
  );

  // The palette: Arctic's actions and filters as commands, the people already
  // loaded as instant local rows, and full-text search as the async source.
  const openPerson = (email: string) => onOpenPerson?.(email);
  const filter = (id: string, label: string, patch: Record<string, string>, search: string[]): PaletteCommand => ({
    id: `filter:${id}`,
    group: "Filters",
    label,
    icon: <Filter className="h-4 w-4" />,
    search: ["filter show only", ...search],
    run: () => (onFilterChange ? onFilterChange(patch) : router.push(`/?${new URLSearchParams(patch)}`)),
  });
  const commands: PaletteCommand[] = [
    {
      id: "meeting:new",
      group: "Actions",
      label: "New meeting",
      icon: <Plus className="h-4 w-4" />,
      keys: [newKey],
      search: ["start send bot record join"],
      run: onNewMeeting,
    },
    ...(playground
      ? []
      : [
          {
            id: "meeting:import",
            group: "Actions",
            label: "Import recordings",
            icon: <Upload className="h-4 w-4" />,
            search: ["upload audio video voice memo drive youtube link past meeting record"],
            run: onImport,
          },
        ]),
    {
      id: "theme:toggle",
      group: "Actions",
      label: theme === "dark" ? "Switch to light theme" : "Switch to dark theme",
      icon: <Moon className="h-4 w-4" />,
      search: ["appearance dark light mode"],
      run: () => setTheme(theme === "dark" ? "light" : "dark"),
    },
    filter("archived", "Archived meetings", { archived: "1" }, ["archive shelf"]),
    ...(activeFilters.length
      ? [{ id: "filter:clear", group: "Filters", label: "Clear filters", icon: <X className="h-4 w-4" />, run: () => onClearFilters?.() }]
      : []),
    // Meetings come only from the server search: a local row with the same id
    // would win the palette's de-duplication and then be ranked out on its
    // title alone, hiding a transcript hit.
    ...people.map((p) => personCommand(p, openPerson)),
  ];

  const screen = current ? VIEWS.find((v) => v.key === current)!.label : (findSection(activeSlug)?.label ?? "Settings");

  return (
    <>
      <ProductRail
        app="recall"
        home="/"
        // A white-labelled install draws its own name and logo, never ours.
        brand={{
          name: brand.name,
          lockup: (
            <span className="fx-rail-lockup min-w-0">
              <ArcticLockup height={20} ground="dark" className="min-w-0" />
              <Byline className="fx-rail-byline hidden" />
            </span>
          ),
          lockupOnLight: <ArcticLockup height={20} />,
          mark: <ArcticMark size={22} />,
          topbarMark: <ArcticMark size={24} />,
        }}
        groups={[notetaker, pages, ...settings]}
        // Kept from before the shared rail, so a saved width and collapse survive.
        storageKey="recall-sidebar"
        // The suite's bell, in the rail head and the phone bar (components/ArcticBell.tsx).
        bell={(placement) => <ArcticBell placement={placement} onOpenMeeting={onSelect} />}
        search="Search meetings, people"
        bugReport={bugReports ? { route: screen } : undefined}
        help={{
          about: <p>{ABOUT[current ?? "settings"]}</p>,
          shortcuts,
          docs: null,
          // A hosted playground has no operator to "add a docs site": Help says nothing about one.
          ...(playground ? { noDocs: false as const } : {}),
          open: helpOpen,
          onOpenChange: setHelpOpen,
        }}
        // The account block is the rail's own, as in every other product: the
        // person, their role, and Sign out on the rail itself. Sign out goes
        // through the suite sign-out route: /signin as before, unless this
        // install is in a suite (lib/suite.ts), where it signs out of that too.
        account={
          showAccount
            ? {
                email: user?.email ?? "",
                name: face?.name ?? user?.name,
                image: face?.image ?? user?.image ?? null,
                profileHref: face?.profileHref ?? null,
                role: accountChip(isAdmin ? "admin" : "member", face?.owner === true),
                // Only a guest of the per-person playground signs out through its issuer; the connected suite's
                // demo visitor came through Admin, and its own route sends them to Admin's end-session.
                signOutAction: playground && isPlaygroundGuestEmail(user?.email) ? signOutOfPlayground : signOutOfSuite,
                controls: <ThemeMenu value={themePref} onValueChange={setTheme} />,
              }
            : undefined
        }
        footerExtra={({ collapsed }) => (
          <>
            {playground && <PlaygroundNotice playground={playground} compact={collapsed} />}
            <AutoJoinControl rule={viewerRule} onChange={onViewerRuleChange} connected={calendarConnected} collapsed={collapsed} />
          </>
        )}
      />
      {/* Once, beside the rail: the palette's `g` letters and Pages group are
          the rail's own rows. */}
      <SuiteKeys
        destinations={destinations}
        commands={commands}
        sources={[searchSource(onSelect, openPerson)]}
        groups={["Actions", "Meetings", "Filters"]}
        idleHidden={["Contacts"]}
        scopes={[
          { prefix: "@", label: "Contacts", groups: ["Contacts"] },
          { prefix: "#", label: "Meetings", groups: ["Meetings"] },
        ]}
        recentKey="recall-palette-recent"
        placeholder="Search meetings, people, or run a command…"
        navigate={(href) => router.push(href)}
        onHelp={() => setHelpOpen(true)}
      />
    </>
  );
}
