"use client";
import { Skeleton } from "@brand/react/Skeleton";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, CalendarX, Lock } from "lucide-react";
import { Sidebar, VIEW_HREF, type ActiveFilter, type View } from "@/components/Sidebar";
import { MeetingsPage } from "@/components/MeetingsPage";
import { MeetingNotFound } from "@/components/MeetingNotFound";
import { useOpenMeetingLeft } from "@/lib/use-open-meeting-left";
import { MeetingView, type BotAction } from "@/components/MeetingView";
import { CalendarView } from "@/components/CalendarView";
import { BookingView } from "@/components/booking/BookingView";
import { NewMeetingDialog } from "@/components/NewMeetingDialog";
import { ImportDialog, type ImportTab } from "@/components/ImportDialog";
import { PersonPopover } from "@/components/PersonPopover";
import { ArcticMark } from "@/components/Logo";
import { Button, buttonClass } from "@brand/react/controls";
import { toast, toastError } from "@brand/react/Toaster";
import { useAppConfig } from "@/components/settings/config";
import { useMeetingViewExtensions } from "@/features/registry.client";
import { useCalendarEvents } from "@/hooks/useCalendarEvents";
import { api, isNotFound } from "@/lib/api";
import { openLiveStream } from "@/lib/live-stream";
import { isSourceFilter, matchesSourceFilter, type SourceFilter } from "@/lib/import/origin";
import type { CalendarEvent } from "@/lib/calendar";
import {
  AUTO_JOIN_RULES,
  AUTO_SHARE_RULES,
  AUTO_SHARE_RULE_META,
  CALENDAR_PROVIDERS,
  isActive,
  visibilityOf,
  type AutoJoinOverride,
  type AutoJoinRule,
  type AutoShareRule,
  type CalendarProvider,
  type Meeting,
  type MeetingVisibility,
  joinablePlatformsText,
  type Platform,
} from "@/lib/types";
import { cn, idFromSlug, orgLabelFrom, slugForMeeting } from "@/lib/utils";
import { useBrand, useInstallWide, usePlayground } from "@/components/Providers";
import { withBasePath, withoutBasePath } from "@codefox/shared/http/base-path";

const NO_FEATURES: readonly string[] = [];

/**
 * Fields the user edits locally. Preserved from the local copy during a
 * background refetch ONLY while this tab has an unsaved edit for that meeting
 * (see `pendingEdits`) — so a keystroke mid-flight is never clobbered, yet a
 * tab that isn't editing accepts another tab's/teammate's edits live.
 */
const USER_FIELDS: (keyof Meeting)[] = [
  "title",
  "rawNotes",
  "summary",
  "speakerNames",
  "visibility",
  "invitedAttendees",
];

/** Heavy fields the list endpoint omits; the detail fetch fills them in. */
const HEAVY_FIELDS: (keyof Meeting)[] = ["transcript", "enhancedNotes"];

function isEmptyHeavy(v: unknown): boolean {
  return v == null || (Array.isArray(v) && v.length === 0);
}

/**
 * Read the meeting id from either URL form we accept:
 *   - New: `/m/<title-slug>-<id-suffix>` — the human-friendly share URL.
 *   - Legacy: `/?meeting=<id>` — still works so old chat messages the bot
 *     already posted don't break, and so anyone with a bookmark keeps it.
 * The pathname is tried first because `/m/<slug>` is the canonical form.
 */
function meetingIdFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  const path = withoutBasePath(window.location.pathname);
  if (path.startsWith("/m/")) {
    const fromSlug = idFromSlug(path.slice("/m/".length));
    if (fromSlug) return fromSlug;
  }
  return new URLSearchParams(window.location.search).get("meeting");
}

/**
 * Rewrite the URL to point at whatever meeting is currently open. Writes the
 * nice `/m/<slug>` form when we have a title (which is always, once the list
 * has loaded); falls back to `?meeting=<id>` for the pre-load moment and for
 * clearing to `/`. Uses `replaceState` so navigation stays SPA-flat — no
 * browser-history entry per meeting click.
 */
function setMeetingIdInUrl(id: string | null, m?: Pick<Meeting, "id" | "title">): void {
  if (typeof window === "undefined") return;
  if (!id) {
    window.history.replaceState(null, "", withBasePath("/"));
    return;
  }
  // Preserve the fragment. This rewrite fires as soon as a meeting is selected,
  // so dropping it silently destroyed any `#t=<turn>` transcript deep link
  // before the pane had a chance to read it — the shared link would open the
  // right meeting at the wrong place. Only while the URL still names this
  // meeting, though: a moment (`#t=`, `#at=`) belongs to the meeting it was
  // shared with, and carried on to the next one opened it would open that one
  // on its transcript, pointing at nothing.
  const hash = meetingIdFromUrl() === id ? window.location.hash : "";
  const path = m ? `/m/${slugForMeeting(m)}` : `/?meeting=${id}`;
  window.history.replaceState(null, "", `${withBasePath(path)}${hash}`);
}

/**
 * URL-mirrored filter state. Every filter (?q, ?person, ?from, ?to,
 * ?topic) plus the existing `?meeting=<id>` shareable-link key flows through
 * `window.location.search` + `history.replaceState`. Same pattern the meeting
 * handler uses — avoids Next 15's Suspense-boundary requirement for
 * `useSearchParams` on client-first pages, and keeps read/write in one place.
 */
interface AppFilters {
  q: string;
  /** Lower-cased email match against `invitedAttendees[].email`. */
  person: string;
  /** user id match against `createdBy` (the schedule's Owner facet). */
  owner: string;
  platform: Platform | "";
  /** Notetaker, any import, or one kind of import (`lib/import/origin.ts`). */
  source: SourceFilter | "";
  /** ISO timestamp lower bound (inclusive) for `startedAt`. Legacy links only. */
  from: string;
  /** ISO timestamp upper bound (inclusive) for `startedAt`. Legacy links only. */
  to: string;
  /** Lower-cased topic-string match against `summary.topics[]`. */
  topic: string;
  /** "1" while the schedule shows its archive shelf instead of the live list. */
  archived: string;
}

const EMPTY_FILTERS: AppFilters = {
  q: "",
  person: "",
  owner: "",
  platform: "",
  source: "",
  from: "",
  to: "",
  topic: "",
  archived: "",
};

const PLATFORMS: Platform[] = ["google_meet", "zoom", "teams", "unknown"];

function filtersFromSearch(search: string): AppFilters {
  const p = new URLSearchParams(search);
  const platform = p.get("platform") ?? "";
  const source = p.get("source");
  return {
    q: p.get("q") ?? "",
    person: (p.get("person") ?? "").toLowerCase(),
    owner: p.get("owner") ?? "",
    platform: (PLATFORMS as string[]).includes(platform) ? (platform as Platform) : "",
    source: isSourceFilter(source) ? source : "",
    from: p.get("from") ?? "",
    to: p.get("to") ?? "",
    topic: (p.get("topic") ?? "").toLowerCase(),
    archived: p.get("archived") === "1" ? "1" : "",
  };
}

/**
 * Merge a partial patch into the current URL — preserving unrelated params
 * (notably `?meeting=<id>`). Empty-string / undefined patch values delete the
 * key. Uses `replaceState` so filter tweaks don't spam the browser history.
 */
function patchFilterUrl(patch: Partial<Record<keyof AppFilters, string>>): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  for (const [k, v] of Object.entries(patch)) {
    if (v == null || v === "") url.searchParams.delete(k);
    else url.searchParams.set(k, v);
  }
  window.history.replaceState(null, "", url);
}

/**
 * Apply the URL filters to a meetings array client-side. The list route
 * already returns everything for the org (visibility-scoped server-side); a
 * cheap in-memory filter is the right shim until "large corpus needs
 * server-side search" becomes a real problem.
 */
function applyFilters(meetings: Meeting[], f: AppFilters, now: Date = new Date()): Meeting[] {
  const q = f.q.trim().toLowerCase();
  const fromMs = f.from ? new Date(f.from).getTime() : NaN;
  const toMs = f.to ? new Date(f.to).getTime() : NaN;
  return meetings.filter((m) => {
    if (f.person) {
      const invited = m.invitedAttendees ?? [];
      const hit = invited.some((a) => a.email.toLowerCase() === f.person);
      if (!hit) return false;
    }
    if (f.owner && m.createdBy !== f.owner) return false;
    if (f.platform && m.platform !== f.platform) return false;
    if (f.source && !matchesSourceFilter(m, f.source)) return false;
    const startMs = new Date(m.startedAt).getTime();
    if (Number.isFinite(fromMs)) {
      if (startMs < fromMs) return false;
    }
    if (Number.isFinite(toMs)) {
      if (startMs > toMs) return false;
    }
    if (f.topic) {
      const topics = m.summary?.topics ?? [];
      if (!topics.some((t) => t.toLowerCase() === f.topic)) return false;
    }
    if (q) {
      const hay = [
        m.title,
        m.participants.join(" "),
        m.rawNotes,
        m.summary?.tldr ?? "",
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/**
 * The connection-level answers this page has to know about — all four served by
 * the single `GET /api/calendar` that was already firing on mount, so none of
 * this costs a round trip.
 *
 *   • `authConfigured` — whether per-user sign-in exists at all. This is the
 *     one source every gated surface below reads. It is deliberately a server
 *     fact rather than an inference from `useSession()`: an empty client
 *     session is also what a signed-out tab and a mid-hydration tab look like,
 *     and a control that appears or vanishes on that timing is not a gate.
 *   • `connected` — whether a calendar is attached; there is nothing to decide
 *     the audience of until meetings start arriving from one.
 *   • `autoJoinRule` — drives the will/won't-join badges. `null` = not known
 *     yet, and the badges stay hidden rather than guess.
 *   • `autoShareRule` — `null` until the user has answered who their imported
 *     meetings are for. That null is an answer-state, not a missing value: it
 *     is exactly what puts the one-time card on screen, and any answer at all
 *     (including "Nothing") takes it away permanently.
 */
interface CalendarPrefs {
  authConfigured: boolean;
  connected: boolean;
  autoJoinRule: AutoJoinRule | null;
  autoShareRule: AutoShareRule | null;
  /** Which calendar providers this deployment can offer — read by the calendar
   *  view's Connect CTA so it renders one button per provider. `null` when the
   *  payload didn't carry the field (a tab open across a rolling deploy), which
   *  the CTA reads as "Google only", the shape every such image had. */
  providers: Record<CalendarProvider, boolean> | null;
}

/**
 * Decode the status payload defensively — an unrecognized enum value reads as
 * "not answered" rather than being trusted through to a picker, matching the
 * fail-closed decode the DB layer does on the way out.
 */
function parseCalendarPrefs(body: unknown): CalendarPrefs | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const inSet = <T extends string>(list: readonly T[], v: unknown): T | null =>
    typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : null;
  const providersOf = (v: unknown): Record<CalendarProvider, boolean> | null => {
    if (!v || typeof v !== "object") return null;
    const raw = v as Record<string, unknown>;
    return Object.fromEntries(
      CALENDAR_PROVIDERS.map((p) => [p, raw[p] === true]),
    ) as Record<CalendarProvider, boolean>;
  };
  return {
    authConfigured: b.authConfigured === true,
    connected: b.connected === true,
    autoJoinRule: inSet(AUTO_JOIN_RULES, b.autoJoinRule),
    autoShareRule: inSet(AUTO_SHARE_RULES, b.autoShareRule),
    providers: providersOf(b.providers),
  };
}

/**
 * Union two transcripts by segment id, ordered by timestamp.
 *
 * Never replace one with the other. The two sources are both partial and
 * neither dominates: the cursor-driven delta path reads the child table only,
 * while a detail fetch can additionally carry segments that still live inline in
 * a legacy `data.transcript` doc (the migration deliberately leaves docs it
 * can't safely strip). Replacing in either direction drops real utterances —
 * and because the cursor has already advanced past them, nothing re-sends them.
 *
 * Safe because segments are immutable once written: the only DB write is
 * `insert or ignore`, there is no update path, so a given id always means the
 * same utterance and "whichever we saw last" is never wrong.
 */
function mergeTranscripts(
  local: Meeting["transcript"],
  incoming: Meeting["transcript"],
): Meeting["transcript"] {
  if (!incoming.length) return local;
  // Sort even on the first fill. `incoming` may come from the delta endpoint,
  // which orders by seq (arrival order) so it can cursor — and STT retries
  // land segments out of `t` order. Returning it as-is froze that order for the
  // session, because the `added === 0` short-circuit below then kept it: a
  // finished meeting gets no further appends to trigger a re-sort. That is what
  // rendered transcripts as 02:42, 02:49, 02:51, 02:45.
  if (!local.length) return [...incoming].sort((a, b) => a.t - b.t);
  const byId = new Map(local.map((s) => [s.id, s]));
  let added = 0;
  for (const s of incoming) if (!byId.has(s.id)) { byId.set(s.id, s); added++; }
  // Preserve identity when nothing was actually new, so a redundant fetch can't
  // invalidate the transcript memos and re-render the pane for no reason.
  if (added === 0) return local;
  return [...byId.values()].sort((a, b) => a.t - b.t);
}

/**
 * Fold a server list item into our local copy. The list omits transcript +
 * enhanced notes, so keep whatever we've already loaded for those; and for the
 * meeting the user is viewing, keep their in-progress edits.
 */
function mergeFromList(local: Meeting, server: Meeting, keepLocalEdits: boolean): Meeting {
  const merged: Meeting = { ...server };
  for (const f of HEAVY_FIELDS) {
    if (isEmptyHeavy(server[f]) && !isEmptyHeavy(local[f])) {
      (merged as unknown as Record<string, unknown>)[f] = local[f];
    }
  }
  if (keepLocalEdits) {
    for (const f of USER_FIELDS) (merged as unknown as Record<string, unknown>)[f] = local[f];
  }
  return merged;
}

export default function Page() {
  const appConfig = useAppConfig();
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** A meeting address that names nothing this viewer can open (deleted, never shared, mistyped). */
  const [missingMeeting, setMissingMeeting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [newOpen, setNewOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importStart, setImportStart] = useState<ImportStart>({ tab: "upload" });
  const [view, setView] = useState<View>("list");
  // Per-meeting autosave state, driven by the debounced PATCH round-trip in
  // scheduleSave. Passed down so the meeting header can show a truthful
  // saving/saved/error indicator — the previous UI-only timer flipped to
  // "saved" at the moment the request STARTED, so a network failure looked
  // like success.
  const [saveState, setSaveState] = useState<
    Record<string, "idle" | "saving" | "saved" | "error">
  >({});
  // Render the dashboard only after mount so server + first client render match
  // (and stay matched even when browser extensions like DarkReader mutate the DOM).
  const [mounted, setMounted] = useState(false);

  // URL-mirrored filter state. Source of truth is the URL — read on mount and
  // whenever the browser fires `popstate` (back/forward). Writes route through
  // `patchFilterUrl` + the local setter to keep both in sync.
  const [filters, setFiltersState] = useState<AppFilters>(EMPTY_FILTERS);

  // PersonPopover state. Anchor is a mutable ref because it's set at click time
  // from the AttendeeAvatar's `currentTarget`, then read by the Popover on mount
  // for positioning. `null` anchor means "open from a surface without a
  // concrete DOM node" (e.g. the Sidebar palette) — the Popover clamps to the
  // viewport so a mid-screen fallback anchor still renders sensibly.
  const [openPersonEmail, setOpenPersonEmail] = useState<string | null>(null);
  const personAnchorRef = useRef<HTMLElement | null>(null);
  const bodyAnchorRef = useRef<HTMLElement | null>(null);

  // The calendar's consent screen returns to the Booking page with how it went
  // (app/api/calendar/callback, `/?view=booking&calendar=...`): say so once, and
  // drop the flag so a reload does not say it again. The page itself is the URL's.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get("calendar");
    if (params.get("view") !== "booking" || !outcome) return;
    window.history.replaceState(null, "", withBasePath("/?view=booking"));
    if (outcome === "connected") toast("Your calendar can take bookings now", { tone: "success" });
    else toast("The calendar permission was not granted", { tone: "danger", description: "Booking links need it. You can try again from here." });
  }, []);

  // The Connect page redirects here with ?bot-connected=1 after a successful
  // bot sign-in; confirm it with a toast and drop the flag from the URL.
  // Read via window.location (not useSearchParams) to avoid a Suspense boundary.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("bot-connected") !== "1") return;
    window.history.replaceState(null, "", withBasePath("/"));
    toast("Bot account connected", {
      tone: "success",
      description: "The notetaker now joins meetings signed in.",
    });
  }, []);

  // Calendar navigation state is LIFTED to the page so `useCalendarEvents` can
  // key on it (debounced + aborted fetches on cursor change). CalendarView reads
  // both as controlled props and calls back on user navigation.
  const [calCursor, setCalCursor] = useState<Date>(() => new Date());
  const [calMode, setCalMode] = useState<"month" | "week">("month");
  const {
    events: calendarEvents,
    connected: calendarConnected,
    oauthConfigured: calendarOauthConfigured,
    lastSyncedAt: calendarLastSyncedAt,
    error: calendarError,
    reconnectUrl: calendarReconnectUrl,
    refetch: refetchCalendarEvents,
  } = useCalendarEvents(calCursor, calMode);

  // Session user id — gates the calendar popover's record switch to the
  // meeting owner (same ownership check MeetingView uses).
  const { data: session } = useSession();
  const currentUserId = session?.user?.id;
  // The setup check is the box's, kept for the playground's operators (lib/playground.ts).
  const installWide = useInstallWide();

  // One GET /api/calendar on mount, cached here, read by everything below that
  // needs a connection-level answer — the will/won't-join badges, the gate on
  // every who-can-see-this control, and the one-time sharing card. Re-fetched
  // when Settings closes and on every `calendar` realtime signal, since both
  // rule pickers live in Settings and a second tab may have answered.
  const [calPrefs, setCalPrefs] = useState<CalendarPrefs | null>(null);
  const refreshCalendarPrefs = useCallback(() => {
    fetch("/api/calendar", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        const prefs = parseCalendarPrefs(body);
        if (prefs) setCalPrefs(prefs);
      })
      .catch(() => {
        /* transient — gated surfaces stay hidden until a later refresh lands */
      });
  }, []);
  useEffect(() => {
    refreshCalendarPrefs();
  }, [refreshCalendarPrefs]);

  // `null` = not yet known, so the calendar badges hide rather than guess — a
  // rule-"none" user must never see a false "Will join" flash.
  const viewerRule = calPrefs?.autoJoinRule ?? null;
  // Fail closed while the answer is in flight: until the server has said there
  // are other people, every surface behaves as if there is only this one.
  const authConfigured = calPrefs?.authConfigured ?? false;
  // The name every "Everyone at …" line uses, computed once here so the header,
  // the share sheet, the new-meeting dialog and Settings cannot end up calling
  // the same org three different things.
  const orgName = useBrand().orgName;
  const inPlayground = Boolean(usePlayground());
  const orgLabel = useMemo(
    () => orgLabelFrom(session?.user?.email, session?.user?.orgId, orgName, inPlayground),
    [session?.user?.email, session?.user?.orgId, orgName, inPlayground],
  );

  // Bumped on a `people` realtime event so the Sidebar re-pulls avatars/names
  // (e.g. right after a photo import lands).
  const [peopleReloadSignal, setPeopleReloadSignal] = useState(0);
  // Feature read models stay out of the ordinary meeting payload. The shared
  // realtime stream carries only a namespace + meeting id; an enabled feature
  // can use its counter to refetch through its own authorized route.
  const [extensionSignals, setExtensionSignals] = useState<Record<string, number>>({});
  const enabledFeatures = appConfig?.features ?? NO_FEATURES;
  const enabledFeaturesRef = useRef(enabledFeatures);
  enabledFeaturesRef.current = enabledFeatures;

  // Meetings this tab has an unsaved local edit for (a debounced save pending
  // OR an in-flight PATCH). A background refetch keeps this tab's USER_FIELDS
  // only for these — so live cross-tab sync updates every OTHER meeting, and
  // even this one the moment the save confirms, without ever eating a keystroke.
  const pendingEdits = useRef(new Set<string>());

  // Per-meeting transcript cursor: the highest segment row this tab has already
  // pulled. Drives the delta fetch in `syncTranscript` — a live append costs one
  // small request instead of a full re-read of the transcript-so-far. A meeting
  // absent from the map has never been synced and starts from zero.
  const transcriptCursors = useRef(new Map<string, number>());

  const saveTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedId;

  const selected = meetings.find((m) => m.id === selectedId) || null;

  const meetingExtensions = useMeetingViewExtensions({
    meeting: selected,
    enabledFeatures,
    signals: extensionSignals,
  });

  const filteredMeetings = useMemo(
    () => applyFilters(meetings, filters),
    [meetings, filters],
  );

  /**
   * The one-time sharing card, and the only place this product asks instead of
   * assuming. It is on screen exactly while `autoShareRule` is null, which is
   * the whole dismissal mechanism: any answer writes the column, the column
   * stops being null, and the card is gone for good — across tabs, devices and
   * reinstalls, with nothing in localStorage to lose or to go stale.
   *
   * Deliberately not shown in a single-tenant install (there is no audience to
   * choose between) or without a calendar (nothing is being imported to decide
   * about), and not at all until the status read lands.
   */
  const showShareSetup = !!(
    calPrefs &&
    calPrefs.authConfigured &&
    calPrefs.connected &&
    calPrefs.autoShareRule === null
  );

  // How many meetings only this reader can see. The list is already scoped
  // server-side to what they may read, so anything unshared in it is theirs.
  const unsharedCount = useMemo(
    () => meetings.filter((m) => visibilityOf(m) === "private").length,
    [meetings],
  );

  const answerShareRule = useCallback(async (rule: AutoShareRule) => {
    await api.setAutoShareRule(rule);
    setCalPrefs((p) => (p ? { ...p, autoShareRule: rule } : p));
  }, []);

  useEffect(() => setMounted(true), []);

  // Keep the URL slug in sync with the current selection + title. Handles:
  //   • initial load — the mount effect uses `?meeting=<id>` (title unknown);
  //     once the meeting arrives from the list, this rewrites to `/m/<slug>`
  //   • title edits — the header input updates `meeting.title`, this reflects
  //     the new slug in the address bar so any share link the user copies now
  //     matches what the meeting is actually called.
  useEffect(() => {
    if (!mounted || !selected) return;
    setMeetingIdInUrl(selected.id, selected);
  }, [mounted, selected?.id, selected?.title]);

  // Hydrate filter state from the URL on mount, and re-hydrate on back/forward.
  // Runs after `mounted` flips so the hydration skeleton isn't racing this.
  useEffect(() => {
    if (!mounted) return;
    setFiltersState(filtersFromSearch(window.location.search));
    const onPop = () => setFiltersState(filtersFromSearch(window.location.search));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [mounted]);

  // The rail's pages are URLs (`/`, `/?view=calendar`, `/?view=people`, `/?view=booking`), so the
  // page follows the address: a rail click, back and forward all land here.
  // `/` naming no meeting is the meetings page, so whatever was open closes.
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const urlView = searchParams.get("view");
  const urlMeeting = searchParams.get("meeting");
  useEffect(() => {
    if (!mounted) return;
    setView(urlView === "calendar" || urlView === "people" || urlView === "booking" ? urlView : "list");
    if (withoutBasePath(pathname) === "/" && !urlMeeting) setSelectedId(null);
  }, [mounted, pathname, urlView, urlMeeting]);

  /** Go to one of the workspace pages, keeping the filters the URL carries. */
  const goView = useCallback(
    (next: View) => {
      const params = new URLSearchParams(window.location.search);
      params.delete("meeting");
      if (next === "list") params.delete("view");
      else params.set("view", next);
      const qs = params.toString();
      router.push(qs ? `/?${qs}` : VIEW_HREF.list);
    },
    [router],
  );

  /** Close the open meeting and show the list it was opened from. */
  const backToList = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    params.delete("meeting");
    params.delete("view");
    const qs = params.toString();
    window.history.replaceState(null, "", `${withBasePath("/")}${qs ? `?${qs}` : ""}`);
    setSelectedId(null);
    setMissingMeeting(false);
    setView("list");
  }, []);

  // The not-found notice belongs to the address it came from: any other page or meeting ends it.
  useEffect(() => {
    if (selectedId || urlView) setMissingMeeting(false);
  }, [selectedId, urlView]);

  // Once mounted, expose a stable ref to <body> so a PersonPopover opened from a
  // surface without a concrete anchor (e.g. Sidebar palette result row that has
  // closed by the time the popover opens) can still position against the
  // viewport. The Popover clamps to the viewport gutter so a body anchor reads
  // as "roughly top-left" which is fine as a fallback.
  useEffect(() => {
    if (typeof document !== "undefined") {
      bodyAnchorRef.current = document.body;
    }
  }, []);

  // Initial load. The list is lightweight (no transcripts); the selected
  // meeting's full detail is fetched by the effect below.
  useEffect(() => {
    api
      .list()
      .then((all) => {
        setMeetings(all);
        if (all.length) {
          // Only a meeting the URL names opens: `/` is the meetings page now,
          // not the newest meeting.
          const wanted = meetingIdFromUrl();
          if (wanted && all.some((m) => m.id === wanted)) setSelectedId(wanted);
          else if (wanted) setMissingMeeting(true);
        } else if (meetingIdFromUrl()) setMissingMeeting(true);
      })
      .finally(() => setLoading(false));
  }, []);

  /**
   * Pull only the transcript segments this tab hasn't seen yet.
   *
   * A live call appends every ~15s. Before this, each append forced a re-read
   * of the entire transcript-so-far, so the cost of one utterance grew with the
   * length of the meeting — the thing that made hour two feel far worse than
   * minute five. Here we hold a monotonic row cursor per meeting and ask only
   * for what is newer, so an append costs the same at minute 60 as at minute 1.
   *
   * Append-only and idempotent: segments are merged by id, so a redelivered or
   * overlapping page can never duplicate a line. `reset` re-reads from zero and
   * is used when opening a meeting, so a cursor left over from an earlier visit
   * can't hide the segments in between.
   *
   * A dropped realtime signal is covered by the 30s reconciliation poll, which
   * calls this from the stored cursor — the delta is cheap enough that the poll
   * is a real safety net rather than a token one.
   */
  const syncTranscript = useCallback(async (id: string, reset = false) => {
    if (reset) transcriptCursors.current.delete(id);
    let cursor = transcriptCursors.current.get(id) ?? 0;
    try {
      // Drain: the endpoint pages, so a tab returning from sleep catches up
      // fully instead of stopping one page short.
      for (let guard = 0; guard < 50; guard++) {
        const { segments, lastSeq, complete } = await api.transcriptSince(id, cursor);
        if (segments.length) {
          transcriptCursors.current.set(id, lastSeq);
          cursor = lastSeq;
          setMeetings((prev) =>
            prev.map((m) => {
              if (m.id !== id) return m;
              // Merge by id, so a redelivered segment can never duplicate a line.
              // mergeTranscripts returns the same array when nothing was new, so
              // a no-op sync doesn't invalidate the pane's memos.
              const merged = mergeTranscripts(m.transcript, segments);
              return merged === m.transcript ? m : { ...m, transcript: merged };
            })
          );
        } else if (lastSeq > cursor) {
          // Nothing visible to us past the cursor, but the server has moved on
          // — advance so we don't re-ask for the same empty window forever.
          transcriptCursors.current.set(id, lastSeq);
          cursor = lastSeq;
        }
        if (complete) break;
      }
    } catch {
      /* transient — the next event or the reconciliation poll retries */
    }
  }, []);

  /**
   * The open meeting is not this person's to see (any meeting route answers
   * 404 for that, never 403, so its existence is not confirmed): drop the row
   * and show the not-found notice on this address.
   */
  const meetingGone = useCallback((id: string) => {
    setMeetings((prev) => prev.filter((m) => m.id !== id));
    setMissingMeeting(true);
  }, []);

  // The same notice when the open meeting leaves this person's list from any
  // other writer: without it the address that names the meeting fell through
  // to the Schedule, or to the welcome screen when it was their only one.
  useOpenMeetingLeft(selectedId, selected !== null, () => setMissingMeeting(true));

  // Load the selected meeting's full detail (transcript + enhanced notes), which
  // the list omits. Authoritative for the heavy fields; keeps unsaved edits.
  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    api
      .get(selectedId)
      .then((full) => {
        if (cancelled) return;
        setMeetings((prev) =>
          // Opened from outside the list (the bell, the palette, an address it
          // had not loaded yet): the detail read is the authority, so it joins.
          !prev.some((m) => m.id === full.id) ? [full, ...prev] : prev.map((m) => {
            if (m.id !== full.id) return m;
            const merged: Meeting = {
              ...full,
              // UNION, not replace. This response is a snapshot from when the
              // request went out, and `syncTranscript` runs concurrently below —
              // taking `full.transcript` wholesale would drop any segment the
              // delta path applied while this was in flight, permanently, since
              // the cursor has already moved past it.
              transcript: mergeTranscripts(m.transcript, full.transcript),
            };
            for (const f of USER_FIELDS) (merged as unknown as Record<string, unknown>)[f] = m[f];
            return merged;
          })
        );
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        // The server's answer for a meeting this person cannot see (made
        // private, unshared, deleted, or never theirs) is a 404 on every
        // meeting route. Say so on this address rather than leaving a stale
        // row open or the Schedule standing in for it. Anything else (a
        // dropped connection) keeps what is on screen; the poll retries.
        if (isNotFound(e)) meetingGone(selectedId);
      });
    // Establish this meeting's transcript cursor. `reset` because the user may
    // be re-opening a meeting whose cursor is stale from an earlier visit.
    void syncTranscript(selectedId, true);
    return () => {
      cancelled = true;
    };
  }, [selectedId, syncTranscript, meetingGone]);

  // Refetch the selected meeting's full detail and fold it in, keeping the
  // user's in-progress edits. Shared by the SSE push (below) and the poll.
  //
  // Deliberately does NOT take the server's transcript: that field is owned by
  // the cursor-driven `syncTranscript` below. Overwriting it here would throw
  // away segments the delta path has already appended and reset us to whatever
  // this response happened to contain.
  const refreshSelected = useCallback(async () => {
    const sel = selectedRef.current;
    if (!sel) return;
    const full = await api.get(sel).catch((e: unknown) => {
      // Made private or deleted while open: the same answer as opening it.
      if (isNotFound(e) && selectedRef.current === sel) meetingGone(sel);
      return null;
    });
    if (!full) return;
    setMeetings((prev) =>
      prev.map((m) => {
        if (m.id !== full.id) return m;
        const merged: Meeting = {
          ...full,
          // Union for the same reason as the initial fetch: this snapshot may
          // predate segments the delta path already applied, and may also be the
          // only source for a legacy inline transcript the child table lacks.
          transcript: mergeTranscripts(m.transcript, full.transcript),
        };
        // Keep this tab's in-progress edits ONLY while a save is unconfirmed —
        // otherwise take the server's copy so another tab's edit shows live.
        if (pendingEdits.current.has(full.id)) {
          for (const f of USER_FIELDS) (merged as unknown as Record<string, unknown>)[f] = m[f];
        }
        return merged;
      })
    );
  }, [meetingGone]);

  // Full list refresh, preserving local edits (USER_FIELDS on the open row via
  // mergeFromList) and heavy-field caches. Shared by the realtime handler and
  // the reconciliation poll.
  const reloadList = useCallback(async () => {
    try {
      const server = await api.list();
      setMeetings((prev) => {
        const byId = new Map(prev.map((m) => [m.id, m]));
        return server.map((s) => {
          const local = byId.get(s.id);
          return local ? mergeFromList(local, s, pendingEdits.current.has(s.id)) : s;
        });
      });
    } catch {
      /* transient — the next event or poll retries */
    }
  }, []);

  // One org-wide realtime stream for the whole session — the PRIMARY sync path.
  // Every server-side mutation (bot events, calendar sync, teammate edits, live
  // Arctic chat commands) publishes a payload-light `{topic,id?}` signal (see
  // lib/live.ts) and we refetch only the affected slice through the authz'd
  // GETs, so a private meeting only ever reaches its owner and the merge logic
  // isn't duplicated. Per-topic trailing debounce means a burst (a transcript
  // segment lands ~1/s) can never storm the refetch. `openLiveStream` reopens a
  // stream the browser gave up on (lib/live-stream.ts); `onOpen` resyncs
  // everything so a dropped-then-restored stream can't leave the UI stale, and
  // it doubles as the post-mount initial refresh. The refetchers are read
  // through a ref so the stream opens once per page, not again (with a full
  // resync) every time one of them changes identity.
  const live = { reloadList, refreshSelected, syncTranscript, refetchCalendarEvents, refreshCalendarPrefs };
  const liveRef = useRef(live);
  liveRef.current = live;
  useEffect(() => {
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const debounced = (key: string, fn: () => void, ms = 250) => {
      const prev = timers.get(key);
      if (prev) clearTimeout(prev);
      timers.set(key, setTimeout(fn, ms));
    };
    const onMessage = (e: MessageEvent) => {
      const { reloadList, refreshSelected, syncTranscript, refetchCalendarEvents, refreshCalendarPrefs } =
        liveRef.current;
      let evt: { topic?: string; extension?: string; id?: string };
      try {
        evt = JSON.parse(e.data);
      } catch {
        return;
      }
      switch (evt.topic) {
        case "meeting":
          // A single meeting changed: the list carries its status/title, and if
          // it's the open one we also refetch the heavy detail (notes). This no
          // longer fires per utterance — transcript growth has its own topic
          // below — so it's back to being the rare event it reads as.
          debounced("list", () => void reloadList());
          if (evt.id && evt.id === selectedRef.current) {
            debounced("detail", () => void refreshSelected());
          }
          break;
        case "transcript":
          // The hot path during a live call. Deliberately does NOT touch the
          // list: a growing transcript changes nothing the sidebar renders, and
          // reloading it here is what made one org-mate's meeting re-render
          // every other viewer's open transcript once per burst.
          if (evt.id && evt.id === selectedRef.current) {
            debounced("transcript", () => void syncTranscript(evt.id!));
          }
          break;
        case "meetings":
          debounced("list", () => void reloadList());
          break;
        case "calendar":
          debounced("calendar", () => {
            refetchCalendarEvents();
            refreshCalendarPrefs();
          });
          break;
        case "people":
          debounced("people", () => setPeopleReloadSignal((n) => n + 1));
          break;
        case "extension":
          if (
            evt.extension &&
            enabledFeaturesRef.current.includes(evt.extension) &&
            evt.id &&
            evt.id === selectedRef.current
          ) {
            const extension = evt.extension;
            debounced(`extension:${extension}`, () => {
              setExtensionSignals((current) => ({
                ...current,
                [extension]: (current[extension] ?? 0) + 1,
              }));
            });
          }
          break;
      }
    };
    const onOpen = () => {
      const { reloadList, refreshSelected, syncTranscript, refetchCalendarEvents, refreshCalendarPrefs } =
        liveRef.current;
      void reloadList();
      void refreshSelected();
      // Catch up on anything said while the stream was down. The cursor makes
      // this cheap — we ask for what we missed, not for the whole transcript.
      if (selectedRef.current) void syncTranscript(selectedRef.current);
      refetchCalendarEvents();
      refreshCalendarPrefs();
      setPeopleReloadSignal((n) => n + 1);
      setExtensionSignals((current) => {
        if (enabledFeaturesRef.current.length === 0) return current;
        const next = { ...current };
        for (const extension of enabledFeaturesRef.current) {
          next[extension] = (next[extension] ?? 0) + 1;
        }
        return next;
      });
    };
    const close = openLiveStream({ url: "/api/events", onMessage, onOpen });
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      close();
    };
  }, []);

  // Reconciliation fallback. With realtime pushing every mutation this only has
  // to catch the rare gap (a missed publish, a stream wedged mid-reconnect, a
  // background reconciliation sweep that doesn't publish), so 30s is plenty. It
  // also backfills the open active meeting's heavy fields as belt-and-braces.
  useEffect(() => {
    const tick = async () => {
      // Nothing on screen to reconcile — don't wake the server (or the DB) for
      // a background tab. The SSE stream is the primary path anyway, and
      // `onopen` resyncs whatever was missed the moment the tab comes back.
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      try {
        const server = await api.list();
        const sel = selectedRef.current;
        const selRow = sel ? server.find((s) => s.id === sel) : undefined;
        const full =
          selRow && isActive(selRow.status) ? await api.get(sel!).catch(() => null) : null;
        setMeetings((prev) => {
          const byId = new Map(prev.map((m) => [m.id, m]));
          return server.map((s) => {
            const local = byId.get(s.id);
            const base = local ? mergeFromList(local, s, pendingEdits.current.has(s.id)) : s;
            if (full && s.id === full.id) {
              // Take enhancedNotes, but NOT transcript — that's cursor-owned by
              // syncTranscript below. Clobbering it here would drop segments the
              // delta path appended after this request went out.
              return { ...base, enhancedNotes: full.enhancedNotes };
            }
            return base;
          });
        });
        // Belt-and-braces for the transcript: if a publish was missed entirely,
        // this is what closes the gap. Cheap — it asks from the cursor.
        if (sel) await syncTranscript(sel);
        // Same gap for extension state (Sidecar, Agent Assist cards): a missed
        // `extension` publish would otherwise stay missed until the next one.
        // Only for an open LIVE meeting — that is where extension state moves.
        if (selRow && isActive(selRow.status) && enabledFeaturesRef.current.length > 0) {
          setExtensionSignals((current) => {
            const next = { ...current };
            for (const extension of enabledFeaturesRef.current) {
              next[extension] = (next[extension] ?? 0) + 1;
            }
            return next;
          });
        }
      } catch {
        /* transient — try again next tick */
      }
    };
    const interval = setInterval(tick, 30000);
    return () => clearInterval(interval);
  }, [syncTranscript]);

  const scheduleSave = useCallback((m: Meeting) => {
    const timers = saveTimers.current;
    const existing = timers.get(m.id);
    if (existing) clearTimeout(existing);
    // Mark unsaved NOW (through the debounce and the in-flight PATCH) so a
    // realtime refetch in that window can't overwrite the text being typed.
    pendingEdits.current.add(m.id);
    timers.set(
      m.id,
      setTimeout(() => {
        setSaveState((s) => ({ ...s, [m.id]: "saving" }));
        api
          .patch(m.id, {
            title: m.title,
            rawNotes: m.rawNotes,
            summary: m.summary,
            speakerNames: m.speakerNames,
            visibility: m.visibility,
            invitedAttendees: m.invitedAttendees,
          })
          .then(() => {
            // Confirmed on the server — stop protecting the local copy so this
            // meeting rejoins live sync (our own PATCH publishes, so the value
            // we just saved is exactly what a subsequent refetch returns).
            pendingEdits.current.delete(m.id);
            setSaveState((s) => ({ ...s, [m.id]: "saved" }));
            // Auto-clear the "saved" ping so it doesn't sit around.
            setTimeout(
              () => setSaveState((s) => (s[m.id] === "saved" ? { ...s, [m.id]: "idle" } : s)),
              1500
            );
          })
          .catch((e: unknown) => {
            // Save failed — keep protecting the local text (it's the user's
            // latest, unsaved) until the next edit reschedules a save.
            setSaveState((s) => ({ ...s, [m.id]: "error" }));
            // One toast per meeting however many saves fail in a row: the id replaces it.
            toastError("Your changes are not saved yet", e, { id: `save-${m.id}` });
          });
        timers.delete(m.id);
      }, 600)
    );
  }, []);

  const onChange = useCallback(
    (m: Meeting) => {
      setMeetings((prev) => prev.map((x) => (x.id === m.id ? m : x)));
      scheduleSave(m);
    },
    [scheduleSave]
  );

  const onEnhance = useCallback(async (templateId?: string) => {
    if (!selectedRef.current) return;
    const updated = await api.enhance(selectedRef.current, templateId);
    setMeetings((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
  }, []);

  const onArchive = useCallback(async (archived: boolean) => {
    const id = selectedRef.current;
    if (!id) return;
    const updated = await api.patch(id, { archived });
    // Take only the flag: a note save may still be debouncing, and the server
    // copy would overwrite the text being typed.
    setMeetings((prev) =>
      prev.map((x) => (x.id === updated.id ? { ...x, archivedAt: updated.archivedAt } : x))
    );
  }, []);

  const onDelete = useCallback(async () => {
    const id = selectedRef.current;
    if (!id) return;
    await api.remove(id);
    // Drop any debounced note save still queued for it — it would only 404.
    const timer = saveTimers.current.get(id);
    if (timer) clearTimeout(timer);
    saveTimers.current.delete(id);
    pendingEdits.current.delete(id);
    setMeetings((prev) => prev.filter((x) => x.id !== id));
    setSelectedId(null);
    setMeetingIdInUrl(null);
  }, []);

  const onBotAction = useCallback(async (action: BotAction, opts?: { passcode?: string }) => {
    const id = selectedRef.current;
    if (!id) return;
    if (action === "record-start" || action === "record-stop") {
      // The recorder's status flip + the mp4 arrive over the realtime stream;
      // setRecording just issues the command (and throws its note on a 4xx so
      // the banner's error line can show it — e.g. "already recording").
      await api.setRecording(id, action === "record-start" ? "start" : "stop");
      return;
    }
    const updated = action === "stop" ? await api.stopBot(id) : await api.rejoin(id, opts?.passcode);
    setMeetings((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
  }, []);

  const onCreated = useCallback((m: Meeting) => {
    setMeetings((prev) => [m, ...prev.filter((x) => x.id !== m.id)]);
    setSelectedId(m.id);
    setMeetingIdInUrl(m.id, m);
    setView("list");
    setNewOpen(false);
  }, []);

  const openImport = useCallback(() => {
    setImportStart({ tab: "upload" });
    setImportOpen(true);
  }, []);

  // Selecting a meeting (from the list or the calendar) opens its detail view.
  // The list is authoritative for id + title at this point, so we can write
  // the nice `/m/<slug>` URL directly instead of falling back to the query form.
  const selectMeeting = useCallback(
    (id: string) => {
      const target = meetings.find((x) => x.id === id);
      setSelectedId(id);
      setMeetingIdInUrl(id, target);
      setView("list");
    },
    [meetings]
  );

  /**
   * Open the PersonPopover for `email`, anchored to `anchor` when the click
   * came from a real DOM element (avatar in EventDetailsPopover, MeetingView,
   * or PersonPopover recent-meetings row). When invoked without an anchor —
   * e.g. from the Sidebar palette after it has closed — we fall through to a
   * body anchor and let the Popover's viewport-clamp handle placement.
   */
  const openPerson = useCallback((email: string, anchor?: HTMLElement | null) => {
    personAnchorRef.current = anchor ?? bodyAnchorRef.current ?? null;
    setOpenPersonEmail(email);
  }, []);

  /**
   * Set the person filter — from PersonPopover's "See all meetings" and from
   * the sidebar's People view. An empty email clears it.
   */
  const setFilterPerson = useCallback((email: string) => {
    const lowered = email.trim().toLowerCase();
    setFiltersState((prev) => ({ ...prev, person: lowered }));
    patchFilterUrl({ person: lowered });
  }, []);

  /**
   * The filters currently narrowing the list, as removable chips for the
   * sidebar. Every one of these was previously invisible: `?person=` set from
   * the popover (or a shared link) silently shortened the list with nothing on
   * screen saying so and no way to undo it short of editing the URL.
   */
  /**
   * Filters the schedule's FilterMenu does not render as its own tokens:
   * set from the palette or a shared link, so they still say what narrowed
   * the list and offer the way back. The facet keys stay off this list; they
   * would show twice.
   */
  const activeFilters = useMemo<ActiveFilter[]>(() => {
    const shortDate = (iso: string) => {
      const d = new Date(iso);
      return Number.isFinite(d.getTime())
        ? d.toLocaleDateString(undefined, { month: "short", day: "numeric" })
        : iso;
    };
    const chips: ActiveFilter[] = [];
    if (filters.from) chips.push({ key: "from", label: `From ${shortDate(filters.from)}` });
    if (filters.to) chips.push({ key: "to", label: `To ${shortDate(filters.to)}` });
    if (filters.topic) chips.push({ key: "topic", label: `Topic: ${filters.topic}` });
    if (filters.q) chips.push({ key: "q", label: `Search: ${filters.q}` });
    return chips;
  }, [filters]);

  const filtersActive = useMemo(() => Object.values(filters).some(Boolean), [filters]);

  const clearFilter = useCallback((key: string) => {
    setFiltersState((prev) => ({ ...prev, [key]: "" }));
    patchFilterUrl({ [key]: "" });
  }, []);

  const clearAllFilters = useCallback(() => {
    setFiltersState(EMPTY_FILTERS);
    patchFilterUrl({ person: "", owner: "", platform: "", source: "", archived: "", from: "", to: "", topic: "", q: "" });
  }, []);

  /**
   * The schedule's facets (Owner, With, Platform, Source, Time, Archive) write through
   * here: one patch, URL + state together, so a filtered view stays a
   * shareable link exactly like the rest of the app's filters.
   */
  const patchFilters = useCallback((patch: Partial<AppFilters>) => {
    setFiltersState((prev) => ({ ...prev, ...patch }));
    patchFilterUrl(patch as Partial<Record<keyof AppFilters, string>>);
  }, []);

  // Where the schedule was scrolled when a meeting opened, so coming back
  // lands where the reader left instead of jumping back to the next meeting.
  const scheduleScroll = useRef(0);

  /**
   * Receive filter changes from the command palette and mirror them into
   * URL + local state. The palette sends `undefined` for cleared chips so we
   * translate to "" (which `patchFilterUrl` treats as delete).
   */
  const setFiltersFromPalette = useCallback(
    (patch: Record<string, string | undefined>) => {
      const from = patch.from ?? "";
      const to = patch.to ?? "";
      const topic = patch.topic ?? "";
      const archived = patch.archived === "1" ? "1" : "";
      setFiltersState((prev) => ({
        ...prev,
        from,
        to,
        topic: topic.toLowerCase(),
        archived,
      }));
      patchFilterUrl({ from, to, topic, archived });
    },
    [],
  );

  /**
   * Reload the meetings list + the current calendar-events window. Wired to
   * the SyncButton's `onSynced` callback so newly dispatched meetings and
   * refreshed photos surface without a page refresh. Deliberately does NOT
   * touch the selected-meeting detail fetch — that runs on `selectedId` change
   * and stays authoritative for the open row.
   */
  const reloadAll = useCallback(() => {
    api
      .list()
      .then((all) => {
        setMeetings((prev) => {
          const byId = new Map(prev.map((m) => [m.id, m]));
          return all.map((s) => {
            const local = byId.get(s.id);
            return local
              ? mergeFromList(local, s, pendingEdits.current.has(s.id))
              : s;
          });
        });
      })
      .catch(() => {
        /* transient — background poll will retry */
      });
    refetchCalendarEvents();
  }, [refetchCalendarEvents]);

  // Meetings were made from recordings: pull them into the list, and open the one when exactly one was made.
  const onImported = useCallback(
    (ids: string[]) => {
      reloadAll();
      if (ids.length !== 1) return;
      api
        .get(ids[0])
        .then((m) => {
          setMeetings((prev) => [m, ...prev.filter((x) => x.id !== m.id)]);
          setSelectedId(m.id);
          setMeetingIdInUrl(m.id, m);
          setView("list");
        })
        .catch(() => {});
    },
    [reloadAll],
  );

  /**
   * Dispatch the Arctic bot for a calendar event from the popover. Optimistically
   * inserts the returned meeting into `meetings` so the chip flips to a real
   * meeting immediately (prevents the "chip flash" while we wait for the refetch),
   * then re-fetches events so any server-side de-dupe catches up.
   */
  const handleSendBot = useCallback(
    async (event: CalendarEvent): Promise<void> => {
      const res = await api.dispatchBot({
        meetingUrl: event.meetingUrl!,
        title: event.title,
        calendarEventId: `${event.id}:${event.start}`,
        organizerSelf: event.organizer?.self === true,
        invitedAttendees: event.attendees.map((a) => ({
          email: a.email,
          displayName: a.displayName,
          responseStatus: a.responseStatus,
          isOrgMember: a.isOrgMember,
          userId: a.userId,
          image: a.image,
        })),
      });
      setMeetings((prev) => {
        // Replace any local row with the same id (defensive — dispatch is a
        // one-shot, but a stale poll could race).
        const withoutDup = prev.filter((x) => x.id !== res.meeting.id);
        return [res.meeting, ...withoutDup];
      });
      refetchCalendarEvents();
    },
    [refetchCalendarEvents],
  );

  /**
   * Persist a per-meeting record/skip override from the calendar popover.
   * Optimistic: the local row flips immediately (badges + the popover switch
   * derive from `meetings`, so both react in the same render), then the PATCH
   * confirms; on failure the row reverts and the error re-throws so the
   * popover can show its inline alert.
   */
  const handleToggleAutoJoin = useCallback(
    async (m: Meeting, next: AutoJoinOverride | null): Promise<void> => {
      const prevOverride = m.autoJoinOverride;
      setMeetings((prev) =>
        prev.map((x) =>
          x.id === m.id ? { ...x, autoJoinOverride: next ?? undefined } : x,
        ),
      );
      try {
        const updated = await api.patch(m.id, { autoJoinOverride: next });
        // Fold back only the field this PATCH owns — a full-row replace could
        // clobber fresher poll/edit state that landed mid-flight.
        setMeetings((prev) =>
          prev.map((x) =>
            x.id === updated.id
              ? { ...x, autoJoinOverride: updated.autoJoinOverride }
              : x,
          ),
        );
      } catch (err) {
        setMeetings((prev) =>
          prev.map((x) =>
            x.id === m.id ? { ...x, autoJoinOverride: prevOverride } : x,
          ),
        );
        throw err;
      }
    },
    [],
  );

  /** Who can see a meeting, from a row's access menu. Optimistic like the toggle above. */
  const handleVisibility = useCallback(async (m: Meeting, next: MeetingVisibility): Promise<void> => {
    const prev = m.visibility;
    setMeetings((all) => all.map((x) => (x.id === m.id ? { ...x, visibility: next } : x)));
    try {
      const updated = await api.patch(m.id, { visibility: next });
      setMeetings((all) => all.map((x) => (x.id === updated.id ? { ...x, visibility: updated.visibility, visibilitySource: updated.visibilitySource } : x)));
    } catch (err) {
      setMeetings((all) => all.map((x) => (x.id === m.id ? { ...x, visibility: prev } : x)));
      throw err;
    }
  }, []);

  // Pre-mount skeleton: the kit's skeleton bar rather than an empty screen, so
  // hydration reads as "loading" instead of "broken".
  if (!mounted) {
    return (
      <div
        suppressHydrationWarning
        className="flex h-dvh items-center justify-center"
      >
        <Skeleton width={96} height={8} pill />
      </div>
    );
  }

  return (
    // The suite shell: the Rail (inside Sidebar) is the column above 900px and
    // a top bar with a drawer below it.
    <div className="fx-shell h-dvh overflow-hidden">
      <Sidebar
        current={view}
        onSelect={selectMeeting}
        onNewMeeting={() => setNewOpen(true)}
        onImport={openImport}
        onOpenPerson={(email) => openPerson(email)}
        activeFilters={activeFilters}
        onClearFilters={clearAllFilters}
        onFilterChange={setFiltersFromPalette}
        viewerRule={viewerRule}
        onViewerRuleChange={(rule) => setCalPrefs((p) => (p ? { ...p, autoJoinRule: rule } : p))}
        calendarConnected={calendarConnected}
        peopleReloadSignal={peopleReloadSignal}
        bugReports={appConfig?.bugReports === true}
      />
      {/* The main column. It exists as its own flex column so the one-time
          sharing card can sit above whatever is open without pushing the
          sidebar down with it. */}
      <div className="fx-shell-main flex h-dvh min-h-0 flex-col [@media(max-width:1023px)_and_(max-height:600px)]:overflow-y-auto">
        {calendarError === "needs_reconnect" && calendarReconnectUrl && (
          <CalendarReconnectBanner href={calendarReconnectUrl} />
        )}
        {showShareSetup && (
          <AutoShareSetupCard
            unsharedCount={unsharedCount}
            onAnswer={answerShareRule}
          />
        )}
        {view === "calendar" ? (
          <CalendarView
            meetings={filteredMeetings}
            selectedId={selectedId}
            onSelect={selectMeeting}
            calendarEvents={calendarEvents}
            calendarConnected={calendarConnected}
            oauthConfigured={calendarOauthConfigured}
            providers={calPrefs?.providers ?? undefined}
            onSendBot={handleSendBot}
            cursor={calCursor}
            mode={calMode}
            onCursorChange={setCalCursor}
            onModeChange={setCalMode}
            onOpenPerson={openPerson}
            viewerRule={viewerRule}
            currentUserId={currentUserId}
            lastSyncedAt={calendarLastSyncedAt}
            onSynced={reloadAll}
            onToggleAutoJoin={handleToggleAutoJoin}
            filtered={filtersActive}
            loading={loading}
          />
        ) : view === "booking" ? (
          <BookingView />
        ) : selected ? (
          <>
          <div className="flex shrink-0 items-center border-b border-border px-2 py-1.5 sm:px-4">
            <Button variant="ghost" size="sm" onClick={backToList}>
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Meetings
            </Button>
          </div>
          <MeetingView
            key={selected.id}
            meeting={selected}
            saveState={saveState[selected.id] ?? "idle"}
            onChange={onChange}
            onEnhance={onEnhance}
            onBotAction={onBotAction}
            onArchive={onArchive}
            onDelete={onDelete}
            onOpenPerson={(email, ev) => openPerson(email, ev.currentTarget)}
            authConfigured={authConfigured}
            orgLabel={orgLabel}
            extensions={meetingExtensions}
            viewerRule={viewerRule}
            onToggleAutoJoin={handleToggleAutoJoin}
            meetings={meetings}
            fennecOrigin={appConfig?.fennecOrigin ?? null}
            crmScoped={appConfig?.crmScoped === true}
          />
          </>
        ) : view === "list" && !loading && missingMeeting ? (
          <MeetingNotFound onBack={backToList} />
        ) : view === "list" && !loading && meetings.length === 0 && !filtersActive ? (
          <Welcome loading={loading} onNew={() => setNewOpen(true)} onImport={openImport} showSetup={session?.user?.role === "admin" && installWide} />
        ) : (
          <MeetingsPage
            view={view === "people" ? "people" : "list"}
            meetings={filteredMeetings}
            allMeetings={meetings}
            filters={filters}
            onFiltersChange={patchFilters}
            loading={loading}
            onSelect={selectMeeting}
            onNewMeeting={() => setNewOpen(true)}
            onImport={openImport}
            onOpenCalendar={() => goView("calendar")}
            onFilterPerson={(email) => {
              setFilterPerson(email);
              if (email && view === "people") goView("list");
            }}
            activePerson={filters.person}
            extraFilters={activeFilters}
            onClearFilter={clearFilter}
            onClearFilters={clearAllFilters}
            scrollPosRef={scheduleScroll}
            onSynced={reloadAll}
            viewerRule={viewerRule}
            peopleReloadSignal={peopleReloadSignal}
            onToggleAutoJoin={handleToggleAutoJoin}
            onVisibilityChange={handleVisibility}
            authConfigured={authConfigured}
            orgLabel={orgLabel}
            currentUserId={session?.user?.id}
          />
        )}
      </div>
      {newOpen && (
        <NewMeetingDialog
          onClose={() => setNewOpen(false)}
          onCreated={onCreated}
          authConfigured={authConfigured}
          orgLabel={orgLabel}
        />
      )}
      <Suspense fallback={null}>
        <ImportParam
          onOpen={(start) => {
            setImportStart(start);
            setImportOpen(true);
          }}
        />
      </Suspense>
      {importOpen && (
        <ImportDialog
          onClose={() => setImportOpen(false)}
          onImported={onImported}
          onOpenMeeting={(id) => {
            setImportOpen(false);
            selectMeeting(id);
          }}
          authConfigured={authConfigured}
          orgLabel={orgLabel}
          initialTab={importStart.tab}
          notice={importStart.notice}
        />
      )}
      <PersonPopover
        email={openPersonEmail}
        anchorRef={personAnchorRef}
        open={openPersonEmail !== null}
        onClose={() => setOpenPersonEmail(null)}
        onFilterByPerson={setFilterPerson}
        onOpenMeeting={selectMeeting}
      />
    </div>
  );
}

/**
 * The rule this card leads with. Ownership of the recommendation lives here
 * rather than in the type's copy map, because it is a property of this one
 * first-run moment: the Settings picker shows the same three rules with none of
 * them nudged, since by then the user has already answered once.
 */
const RECOMMENDED_SHARE_RULE: AutoShareRule = "internal";

/**
 * Shown while the provider refuses the calendar's refresh token (revoked,
 * expired, MFA required). Nothing syncs and no bot auto-joins until the user
 * reconnects, so it sits above every view rather than only the calendar, and
 * it goes away on its own once a reconnect lands. A plain link: the connect
 * route redirects to the provider's consent screen.
 */
type ImportStart = { tab: ImportTab; notice?: { tone: "warning" | "danger"; text: string } };

/**
 * `?import=` opens the import dialog: Google's Drive consent returns with it (`drive`, `drive-denied`,
 * `drive-error`) and the rail's Import row links to `upload`, often while this page is already showing, so it is
 * watched, not read once. The flag is dropped from the address so a reload does not repeat it. Its own Suspense
 * boundary keeps useSearchParams from holding the page.
 */
function ImportParam({ onOpen }: { onOpen: (start: ImportStart) => void }) {
  const outcome = useSearchParams().get("import");
  useEffect(() => {
    if (!outcome) return;
    const start: ImportStart | null =
      outcome === "upload"
        ? { tab: "upload" }
        : outcome === "drive"
          ? { tab: "drive" }
          : outcome === "drive-denied"
            ? { tab: "drive", notice: { tone: "warning", text: "Google Drive access was not granted, so nothing was connected." } }
            : outcome === "drive-error"
              ? { tab: "drive", notice: { tone: "danger", text: "Couldn't connect Google Drive. Try again in a moment." } }
              : null;
    const params = new URLSearchParams(window.location.search);
    params.delete("import");
    const rest = params.toString();
    window.history.replaceState(null, "", withBasePath(`/${rest ? `?${rest}` : ""}`));
    if (start) onOpen(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcome]);
  return null;
}

function CalendarReconnectBanner({ href }: { href: string }) {
  return (
    <section
      role="status"
      className="shrink-0 border-b border-border bg-surface px-4 py-3 sm:px-7"
    >
      <div className="flex flex-wrap items-center gap-3">
        <CalendarX aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
        <p className="min-w-0 flex-1 text-sm text-foreground">
          Your calendar connection stopped working. Reconnect it to keep meetings
          syncing and the notetaker joining.
        </p>
        <a href={withBasePath(href)} className={buttonClass({ variant: "primary", size: "sm" })}>
          Reconnect
        </a>
      </div>
    </section>
  );
}

/**
 * The one-time "who are your imported meetings for?" card.
 *
 * This is the single place the product asks rather than assumes, and it exists
 * because the alternative was worse in both directions: defaulting everyone to
 * sharing is the line other notetakers crossed, and defaulting everyone to
 * silence means the feature never turns on for anyone who doesn't go looking
 * for it in Settings. So: nobody is flipped without answering, and everybody is
 * asked exactly once.
 *
 * Three plain buttons rather than a radio group on purpose. A radio group's
 * arrow keys move focus AND select, which is right when you can revise the
 * answer in place — here the answer commits and the card unmounts, so arrowing
 * past an option would be indistinguishable from choosing it. Each button is
 * its own tab stop and Space/Enter commits, which is the ordinary behaviour of
 * the ordinary control.
 */
function AutoShareSetupCard({
  unsharedCount,
  onAnswer,
}: {
  unsharedCount: number;
  onAnswer: (rule: AutoShareRule) => Promise<void>;
}) {
  const [busy, setBusy] = useState<AutoShareRule | null>(null);
  const [error, setError] = useState<string | null>(null);

  const answer = async (rule: AutoShareRule) => {
    if (busy) return;
    setBusy(rule);
    setError(null);
    try {
      await onAnswer(rule);
      // No success state to render: the answer un-nulls the rule and the parent
      // stops rendering this card in the same pass.
    } catch (e) {
      setBusy(null);
      setError("Couldn't save that. Try again.");
      toastError("Couldn't save that", e);
    }
  };

  // One line, not a panel: it sits above every screen until answered, so it
  // asks and offers the three answers; each answer's detail is its tooltip.
  return (
    <section
      aria-labelledby="auto-share-setup-title"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-surface px-4 py-2 sm:px-6"
    >
      <Lock className="h-3.5 w-3.5 shrink-0 text-muted-foreground max-sm:hidden" aria-hidden="true" />
      <h2 id="auto-share-setup-title" className="font-sans text-sm font-medium text-foreground">
        Only you can see your meetings.{" "}
        <span className="font-normal text-muted-foreground">
          {unsharedCount > 0 ? `${unsharedCount} so far. ` : ""}Share new ones with your team?
        </span>
      </h2>
      <div role="group" aria-label="Who your calendar meetings are for" className="flex flex-wrap items-center gap-1.5">
        {AUTO_SHARE_RULES.map((rule) => {
          const meta = AUTO_SHARE_RULE_META[rule];
          return (
            <Button
              key={rule}
              size="sm"
              variant={rule === RECOMMENDED_SHARE_RULE ? "primary" : "ghost"}
              title={`${rule === RECOMMENDED_SHARE_RULE ? "Recommended. " : ""}${meta.description}. Nothing already recorded changes.`}
              onClick={() => void answer(rule)}
              disabled={busy !== null}
              aria-busy={busy === rule || undefined}
            >
              {meta.label}
            </Button>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </section>
  );
}

function Welcome({ loading, onNew, onImport, showSetup }: { loading: boolean; onNew: () => void; onImport: () => void; showSetup: boolean }) {
  const brand = useBrand();
  return (
    <main className="flex flex-1 flex-col items-center justify-center px-4 text-center">
      <ArcticMark size={56} />
      {/* Display moment — Sora 600 at the brand display size (40/1.10).
          Instrument Serif is sunset; hero moments speak the display face. */}
      <h1 className="mt-5 font-display text-4xl font-semibold leading-tight tracking-tight text-foreground text-balance">
        {brand.name}
      </h1>
      <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted">
        Send the {brand.name} bot into any {joinablePlatformsText()} call. It
        joins, records, and turns the conversation into structured notes.
      </p>
      <Button
        variant="primary"
        className="mt-6"
        onClick={onNew}
        disabled={loading}
      >
        New meeting
      </Button>
      <Button variant="ghost" size="sm" className="mt-2" onClick={onImport} disabled={loading}>
        Import a recording
      </Button>
      {showSetup && <Link href="/onboarding" className={buttonClass({ variant: "ghost", size: "sm", className: "mt-3" })}>Check workspace setup</Link>}
    </main>
  );
}
