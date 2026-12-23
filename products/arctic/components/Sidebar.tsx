"use client";
import { CalendarPlus, Filter, List, LockKeyhole, Moon, Plus, Settings, Upload, X } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { useEffect, useMemo, useState } from "react";
import { PlaceLockup } from "@brand/react/Lockup";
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
import { placeName } from "@codefox/shared/apps/places.ts";
import { BRAND } from "@/lib/brand";
import { useAccountFace, useBrand, useInstallWide, usePlayground, useSettingsHomes } from "./Providers";
import { PLAYGROUND_OFF_VIEWS } from "@/lib/playground-copy";
import { PlaygroundNotice } from "./PlaygroundNotice";
import { SuiteBell, type SuiteBellSource } from "@brand/react/SuiteBell";
import { ThemeMenu } from "@brand/react/ThemeMenu";
import { withBasePath } from "@codefox/shared/http/base-path";
import { accountChip } from "@codefox/shared/access";
import { isPlaygroundGuestEmail, PLAYGROUND_SIGN_OUT_PATH } from "@codefox/shared/auth/playground-signout";

/**
 * A form POST to the suite sign-out route, never Auth.js's own `signOut`: the route needs Admin's `sid` from
 * the session, which `signOut` would have deleted first.
 */
function signOutOfSuite() {
  const form = document.createElement("form");
  form.method = "post";
  form.action = withBasePath("/api/auth/suite-signout");
  document.body.appendChild(form);
  form.submit();
}

/**
 * Nothing is cleared here first: the issuer asks a guest to confirm, and one who cancels stays signed in. This
 * app's session ends on its next request (`SUITE_SIGNOUT_COOKIE`, lib/suite.ts).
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

export type View = "list" | "booking";

export const VIEW_HREF: Record<View, string> = {
  list: "/",
  booking: "/?view=booking",
};

interface Props {
  /** null on a settings page. */
  current: View | null;
  onSelect: (id: string) => void;
  onNewMeeting: () => void;
  onImport: () => void;
  onOpenPerson?: (email: string) => void;
  onClearFilters?: () => void;
  /** In wire form. */
  onFilterChange?: (filters: { archived: string }) => void;
  /** null: not loaded yet. */
  viewerRule?: AutoJoinRule | null;
  onViewerRuleChange?: (rule: AutoJoinRule) => void;
  /** False when no calendar is connected. */
  calendarConnected?: boolean;
  /** Bumped on a realtime `people` event. */
  peopleReloadSignal?: number;
  bugReports?: boolean;
  /** None until GET /api/config answers. */
  inboxSource?: SuiteBellSource;
}

const VIEWS = [
  { key: "list" as View, label: "Meetings", icon: List },
  { key: "booking" as View, label: "Booking", icon: CalendarPlus },
];

const PEOPLE_LIMIT = 50;

const ABOUT: Record<View | "settings", string> = {
  list: "Every meeting the notetaker joined or will join, newest first. Open one for its notes, transcript and recording, or narrow the list to one person.",
  booking: "Your booking links and the meetings people have booked with you. Copy a link and send it; they pick a time that is free in your calendar.",
  settings: "Settings in three parts: You (your calendar, notifications and recap email), Workspace (people, company and glossary) and Server (the notetaker, updates and the activity log). Pages for the people who manage Arctic are drawn only for them.",
};

const plain = (snippet: string) => snippet.replace(/<\/?mark>/g, "");

/**
 * Each row carries the typed term in `search`: the palette ranks by fuzzy match, and a hit inside a transcript
 * would be ranked out for a title without the words. Never log the query.
 */
function searchSource(onSelect: (id: string) => void, onOpenPerson: (email: string) => void): PaletteSource {
  return async (term, signal) => {
    if (term.length < 2) return [];
    const [found, people] = await Promise.all([
      api.search(term, { signal }),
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
    group: "People",
    label: p.displayName ?? p.email,
    hint: p.displayName ? p.email : undefined,
    search: [p.email, ...search],
    leading: (
      <AttendeeAvatar email={p.email} displayName={p.displayName} image={p.image} isOrgMember={p.isOrgMember} size={20} />
    ),
    run: () => onOpenPerson(p.email),
  };
}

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
  onClearFilters,
  onFilterChange,
  viewerRule = null,
  onViewerRuleChange,
  calendarConnected = true,
  peopleReloadSignal = 0,
  bugReports = false,
  inboxSource,
}: Props) {
  const brand = useBrand();
  // An install that names itself keeps that name.
  const renamed = brand.name !== BRAND.product.name;
  const railName = renamed ? [brand.name, brand.descriptor].filter(Boolean).join(" ") : placeName("recall", brand.name);
  const playground = usePlayground();
  const installWide = useInstallWide();
  const router = useRouter();
  const pathname = usePathname();
  const [people, setPeople] = useState<PersonSummary[]>([]);
  const { data: session, status } = useSession();
  const face = useAccountFace();
  // The bug-report dialog cannot read Arctic's `.dark` class, so it is told.
  const { pref: themePref, resolved: theme, setPref: setTheme } = useTheme(themeConfig);
  // The proxy guards this route, so the person is signed in while the client session loads: draw an empty
  // identity meanwhile. `unauthenticated` is an install with no sign-in, which hides the control.
  const user = session?.user;
  const showAccount = status !== "unauthenticated";
  const isAdmin = session?.user?.role === "admin";
  // A page this viewer may not open is not drawn. `member` while the session loads fails closed.
  const settingsHomes = useSettingsHomes();
  // The Server row into Admin is the suite's Owner's, read from the account face.
  const settingsGroups = settingsMenu(
    { role: isAdmin ? "admin" : "member", installWide, playground: Boolean(playground) },
    { ...settingsHomes, opensAdmin: face?.owner === true },
  );
  const views = VIEWS.filter((v) => !(playground && PLAYGROUND_OFF_VIEWS.includes(v.key)));
  const activeSlug = pathname.startsWith("/settings") ? findSection(pathname.split("/").pop())?.slug : undefined;

  useEffect(() => {
    api
      .people({ limit: PEOPLE_LIMIT })
      .then((r) => setPeople(r.people))
      .catch(() => setPeople([]));
  }, [peopleReloadSignal]);

  // useKeydown stands down while a dialog owns focus.
  useKeydown((e) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "n") {
      e.preventDefault();
      onNewMeeting();
    }
  });

  const [helpOpen, setHelpOpen] = useState(false);
  // Read after mount: the server cannot know the platform, and a different label would be a hydration mismatch.
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(isMac()), []);
  const newKey = mac ? "⌘N" : "Ctrl N";
  const newTitle = `New meeting (${newKey})`;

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
  const secretRow = {
    href: "/encrypted",
    label: "Encrypted meetings",
    icon: <LockKeyhole size={RAIL_ICON} aria-hidden="true" />,
    active: pathname.startsWith("/encrypted"),
    key: false as const,
  };
  const pages: ProductRailGroup = { items: playground ? viewItems : [...viewItems, secretRow] };
  // A row that leads to Codefox Admin claims no `g` letter.
  const settings: ProductRailGroup[] = settingsGroups.map((group) => ({
    id: `settings-${group.id}`,
    label: group.label,
    collapsible: true,
    items: group.rows.map(({ id, href, label, icon: RowIcon, inAdmin }) => ({
      href,
      label,
      icon: <RowIcon size={RAIL_ICON} aria-hidden="true" />,
      active: !inAdmin && activeSlug === id,
      ...(inAdmin || id === "connect" ? { key: false as const } : {}),
    })),
  }));

  const destinations = [...viewItems, ...settings.flatMap((group) => group.items)];
  // One list for the rail, the palette and Help, so a page's letter is the same everywhere.
  const shortcuts = useMemo(
    () => [
      everywhere(goToLetters(destinations), { mac }),
      { title: "Meetings", rows: [{ keys: [newKey], label: "New meeting" }] },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [destinations.map((d) => d.href).join(), mac, newKey],
  );

  const openPerson = (email: string) => onOpenPerson?.(email);
  const commands: PaletteCommand[] = [
    {
      id: "meeting:new",
      group: "Actions",
      label: "New meeting",
      icon: <Plus className="h-4 w-4" />,
      keys: [newKey],
      search: ["start send bot record join transcribe browser tab"],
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
            search: ["upload audio video voice memo past meeting record"],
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
    {
      id: "filter:archived",
      group: "Filters",
      label: "Archived meetings",
      icon: <Filter className="h-4 w-4" />,
      search: ["filter show only archive shelf"],
      run: () => (onFilterChange ? onFilterChange({ archived: "1" }) : router.push("/?archived=1")),
    },
    ...(onClearFilters
      ? [{ id: "filter:clear", group: "Filters", label: "Clear filters", icon: <X className="h-4 w-4" />, run: onClearFilters }]
      : []),
    // Meetings come only from the server search: a local row with the same id would win the palette's
    // de-duplication and hide a transcript hit.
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
          name: railName,
          lockup: (
            <span className="fx-rail-lockup min-w-0">
              {renamed ? <ArcticLockup height={20} ground="dark" className="min-w-0" /> : <PlaceLockup mark={<ArcticMark size={26} />} name={railName} />}
              <Byline className="fx-rail-byline hidden" />
            </span>
          ),
          lockupOnLight: renamed ? <ArcticLockup height={20} /> : <PlaceLockup mark={<ArcticMark size={26} />} name={railName} />,
          mark: <ArcticMark size={22} />,
          topbarMark: <ArcticMark size={24} />,
        }}
        groups={[notetaker, pages, ...settings]}
        // The old key, so a saved width and collapse survive.
        storageKey="recall-sidebar"
        bell={(placement) =>
          inboxSource ? (
            <SuiteBell
              source={inboxSource}
              app={renamed ? undefined : "recall"}
              product="Arctic"
              onNavigate={(href) => {
                const meeting = new URLSearchParams(href.split("?")[1]).get("meeting");
                if (meeting) onSelect(meeting);
                else router.push(href);
              }}
              placement={placement}
              emptyHint="A notetaker that cannot get in, meetings shared with you, and notes as they are written land here."
            />
          ) : null
        }
        search="Search meetings, people"
        bugReport={bugReports ? { route: screen } : undefined}
        help={{
          about: <p>{ABOUT[current ?? "settings"]}</p>,
          shortcuts,
          docs: null,
          // A playground has no operator to add a docs site.
          ...(playground ? { noDocs: false as const } : {}),
          open: helpOpen,
          onOpenChange: setHelpOpen,
        }}
        account={
          showAccount
            ? {
                email: user?.email ?? "",
                name: face?.name ?? user?.name,
                image: face?.image ?? user?.image ?? null,
                profileHref: face?.profileHref ?? null,
                role: accountChip(isAdmin ? "admin" : "member", face?.owner === true),
                // Only a guest of the per-person playground signs out through its issuer. The demo visitor came through Admin.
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
      {/* Once, beside the rail: it registers the rail's own `g` letters. */}
      <SuiteKeys
        destinations={destinations}
        commands={commands}
        sources={[searchSource(onSelect, openPerson)]}
        groups={["Actions", "Meetings", "Filters"]}
        idleHidden={["People"]}
        scopes={[
          { prefix: "@", label: "People", groups: ["People"] },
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
