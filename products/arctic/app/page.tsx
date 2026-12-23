"use client";
import { Skeleton } from "@brand/react/Skeleton";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, CalendarX, Lock } from "lucide-react";
import { formatRelativeTime } from "@codefox/shared/format";
import { Sidebar, type View } from "@/components/Sidebar";
import { MeetingsPage } from "@/components/MeetingsPage";
import { MeetingNotFound } from "@/components/MeetingNotFound";
import { useOpenMeetingLeft } from "@/lib/use-open-meeting-left";
import { MeetingView, type BotAction } from "@/components/MeetingView";
import { BookingView } from "@/components/booking/BookingView";
import { NewMeetingDialog } from "@/components/NewMeetingDialog";
import { ImportDialog } from "@/components/ImportDialog";
import { ArcticMark } from "@/components/Logo";
import { Button, buttonClass } from "@brand/react/controls";
import { toast, toastError } from "@brand/react/Toaster";
import { useAppConfig } from "@/components/settings/config";
import { api, isNotFound } from "@/lib/api";
import type { OwnEvent } from "@/lib/calendar-items";
import { openLiveStream } from "@/lib/live-stream";
import {
  AUTO_JOIN_RULES,
  AUTO_SHARE_RULES,
  AUTO_SHARE_RULE_META,
  isActive,
  visibilityOf,
  type AutoJoinOverride,
  type AutoJoinRule,
  type AutoShareRule,
  type Meeting,
  type MeetingVisibility,
  joinablePlatformsText,
} from "@/lib/types";
import { idFromSlug, orgLabelFrom, slugForMeeting } from "@/lib/utils";
import { useBrand, useInstallWide, usePlayground } from "@/components/Providers";
import { withBasePath, withoutBasePath } from "@codefox/shared/http/base-path";


/**
 * Kept from the local copy during a background refetch only while this tab has an unsaved edit for that
 * meeting (`pendingEdits`), so other people's edits still show live.
 */
const USER_FIELDS: (keyof Meeting)[] = [
  "title",
  "rawNotes",
  "summary",
  "speakerNames",
  "visibility",
  "invitedAttendees",
];

const HEAVY_FIELDS: (keyof Meeting)[] = ["transcript", "enhancedNotes"];

function isEmptyHeavy(v: unknown): boolean {
  return v == null || (Array.isArray(v) && v.length === 0);
}

/**
 * Both `/m/<title-slug>-<id-suffix>` and the older `/?meeting=<id>`, which posted chat messages and bookmarks
 * still use.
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

function setMeetingIdInUrl(id: string | null, m?: Pick<Meeting, "id" | "title">): void {
  if (typeof window === "undefined") return;
  if (!id) {
    window.history.replaceState(null, "", withBasePath("/"));
    return;
  }
  // Keep the fragment: this runs as soon as a meeting is selected, before the pane has read a `#t=<turn>` link.
  // Only while the URL still names this meeting: a moment belongs to the meeting it was shared with.
  const hash = meetingIdFromUrl() === id ? window.location.hash : "";
  const path = m ? `/m/${slugForMeeting(m)}` : `/?meeting=${id}`;
  window.history.replaceState(null, "", `${withBasePath(path)}${hash}`);
}

interface AppFilters {
  person: string;
  owner: string;
  archived: string;
}

const EMPTY_FILTERS: AppFilters = {
  person: "",
  owner: "",
  archived: "",
};

function filtersFromSearch(search: string): AppFilters {
  const p = new URLSearchParams(search);
  return {
    person: (p.get("person") ?? "").toLowerCase(),
    owner: p.get("owner") ?? "",
    archived: p.get("archived") === "1" ? "1" : "",
  };
}

/** An empty value deletes the key; other params are kept. */
function patchFilterUrl(patch: Partial<Record<keyof AppFilters, string>>): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  for (const [k, v] of Object.entries(patch)) {
    if (v == null || v === "") url.searchParams.delete(k);
    else url.searchParams.set(k, v);
  }
  window.history.replaceState(null, "", url);
}

function applyFilters(meetings: Meeting[], f: AppFilters): Meeting[] {
  return meetings.filter((m) => {
    if (f.person && !(m.invitedAttendees ?? []).some((a) => a.email.toLowerCase() === f.person)) return false;
    return !f.owner || m.createdBy === f.owner;
  });
}

/**
 * `authConfigured` is the server's fact, never inferred from `useSession()`: a signed-out or still-hydrating
 * tab has an empty session too.
 * `autoJoinRule` null means not known yet, so badges stay hidden rather than guess. `autoShareRule` null means
 * never asked, which is what shows the one-time card.
 */
interface CalendarPrefs {
  authConfigured: boolean;
  connected: boolean;
  autoJoinRule: AutoJoinRule | null;
  autoShareRule: AutoShareRule | null;
  /** Null while it works. */
  reconnectUrl: string | null;
  /** Set only once that is over an hour ago; null while it answers. */
  unreadSince: string | null;
}

/** An unknown enum value reads as "not answered". */
function parseCalendarPrefs(body: unknown): CalendarPrefs | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const inSet = <T extends string>(list: readonly T[], v: unknown): T | null =>
    typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : null;
  return {
    authConfigured: b.authConfigured === true,
    connected: b.connected === true,
    autoJoinRule: inSet(AUTO_JOIN_RULES, b.autoJoinRule),
    autoShareRule: inSet(AUTO_SHARE_RULES, b.autoShareRule),
    reconnectUrl: typeof b.reconnectUrl === "string" ? b.reconnectUrl : null,
    unreadSince: typeof b.unreadSince === "string" ? b.unreadSince : null,
  };
}

/**
 * Union by segment id, never one replacing the other: the delta path reads the child table only, and a detail
 * fetch can carry segments still inline in an old `data.transcript`. Dropped segments are never sent again,
 * because the cursor has passed them. Safe because segments never change once written.
 */
function mergeTranscripts(
  local: Meeting["transcript"],
  incoming: Meeting["transcript"],
): Meeting["transcript"] {
  if (!incoming.length) return local;
  // Sort even on the first fill: the delta endpoint orders by arrival, and speech-to-text retries land segments
  // out of time order. Returned as it is, that order would stay, because of the `added === 0` return below.
  if (!local.length) return [...incoming].sort((a, b) => a.t - b.t);
  const byId = new Map(local.map((s) => [s.id, s]));
  let added = 0;
  for (const s of incoming) if (!byId.has(s.id)) { byId.set(s.id, s); added++; }
  // Same array when nothing is new, so the transcript memos hold.
  if (added === 0) return local;
  return [...byId.values()].sort((a, b) => a.t - b.t);
}

/** The list omits the heavy fields, so keep what is loaded; on the open meeting keep in-progress edits. */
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
  const [missingMeeting, setMissingMeeting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [newOpen, setNewOpen] = useState(false);
  const [newSecret, setNewSecret] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [view, setView] = useState<View>("list");
  // Driven by the real PATCH, so a network failure never looks like a save.
  const [saveState, setSaveState] = useState<
    Record<string, "idle" | "saving" | "saved" | "error">
  >({});
  // Render the dashboard only after mount: extensions such as DarkReader change the DOM and break hydration.
  const [mounted, setMounted] = useState(false);

  const [filters, setFiltersState] = useState<AppFilters>(EMPTY_FILTERS);

  // The calendar's consent screen returns here: say how it went once, and drop the flag so a reload does not
  // repeat it.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get("calendar");
    if (params.get("view") !== "booking" || !outcome) return;
    window.history.replaceState(null, "", withBasePath("/?view=booking"));
    if (outcome === "connected") toast("Your calendar can take bookings now", { tone: "success" });
    else toast("The calendar permission was not granted", { tone: "danger", description: "Booking links need it. You can try again from here." });
  }, []);

  const { data: session } = useSession();
  const installWide = useInstallWide();

  const [calPrefs, setCalPrefs] = useState<CalendarPrefs | null>(null);
  const [ownEvents, setOwnEvents] = useState<OwnEvent[]>([]);
  const refreshCalendarPrefs = useCallback(() => {
    api.ownEvents().then(setOwnEvents, () => {
      /* Transient: the next signal reads them again. */
    });
    fetch("/api/calendar", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        const prefs = parseCalendarPrefs(body);
        if (prefs) setCalPrefs(prefs);
      })
      .catch(() => {
        /* Transient: gated surfaces stay hidden until a later refresh lands. */
      });
  }, []);
  useEffect(() => {
    refreshCalendarPrefs();
  }, [refreshCalendarPrefs]);

  // `null` is not known yet: badges hide, so a "none" person never sees a false "Will join".
  const viewerRule = calPrefs?.autoJoinRule ?? null;
  // Fail closed while the answer is in flight.
  const authConfigured = calPrefs?.authConfigured ?? false;
  const orgName = useBrand().orgName;
  const inPlayground = Boolean(usePlayground());
  const orgLabel = useMemo(
    () => orgLabelFrom(session?.user?.email, session?.user?.orgId, orgName, inPlayground),
    [session?.user?.email, session?.user?.orgId, orgName, inPlayground],
  );

  const [peopleReloadSignal, setPeopleReloadSignal] = useState(0);
  // Meetings with a local edit not yet confirmed by the server. A background refetch keeps this tab's
  // USER_FIELDS only for these.
  const pendingEdits = useRef(new Set<string>());

  // The highest segment row this tab has pulled, per meeting; absent means start from zero.
  const transcriptCursors = useRef(new Map<string, number>());

  const saveTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedId;

  const selected = meetings.find((m) => m.id === selectedId) || null;

  const filteredMeetings = useMemo(
    () => applyFilters(meetings, filters),
    [meetings, filters],
  );

  /**
   * On screen exactly while `autoShareRule` is null: any answer writes the column and ends it on every device.
   * Not shown without a calendar or in a single-tenant install.
   */
  const showShareSetup = !!(
    calPrefs &&
    calPrefs.authConfigured &&
    calPrefs.connected &&
    calPrefs.autoShareRule === null
  );

  // The list is already scoped by the server, so anything unshared in it is this reader's own.
  const unsharedCount = useMemo(
    () => meetings.filter((m) => visibilityOf(m) === "private").length,
    [meetings],
  );

  const answerShareRule = useCallback(async (rule: AutoShareRule) => {
    await api.setAutoShareRule(rule);
    setCalPrefs((p) => (p ? { ...p, autoShareRule: rule } : p));
  }, []);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!mounted || !selected) return;
    setMeetingIdInUrl(selected.id, selected);
  }, [mounted, selected?.id, selected?.title]);

  useEffect(() => {
    if (!mounted) return;
    setFiltersState(filtersFromSearch(window.location.search));
    const onPop = () => setFiltersState(filtersFromSearch(window.location.search));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [mounted]);

  // The page follows the address, so a rail click, back and forward all land here. `/` naming no meeting closes
  // whatever was open.
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const urlView = searchParams.get("view");
  const urlMeeting = searchParams.get("meeting");
  useEffect(() => {
    if (!mounted) return;
    setView(urlView === "booking" ? urlView : "list");
    if (withoutBasePath(pathname) === "/" && !urlMeeting) setSelectedId(null);
  }, [mounted, pathname, urlView, urlMeeting]);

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

  useEffect(() => {
    if (selectedId || urlView) setMissingMeeting(false);
  }, [selectedId, urlView]);

  useEffect(() => {
    api
      .list()
      .then((all) => {
        setMeetings(all);
        if (all.length) {
          const wanted = meetingIdFromUrl();
          if (wanted && all.some((m) => m.id === wanted)) setSelectedId(wanted);
          else if (wanted) setMissingMeeting(true);
        } else if (meetingIdFromUrl()) setMissingMeeting(true);
      })
      .finally(() => setLoading(false));
  }, []);

  /**
   * Reads only what is after the cursor. Merged by id, so an overlapping page never duplicates a line. `reset`
   * re-reads from zero when a meeting is opened, so an old cursor cannot hide what came in between.
   */
  const syncTranscript = useCallback(async (id: string, reset = false) => {
    if (reset) transcriptCursors.current.delete(id);
    let cursor = transcriptCursors.current.get(id) ?? 0;
    try {
      // The endpoint pages: keep asking, or a tab back from sleep stops one page short.
      for (let guard = 0; guard < 50; guard++) {
        const { segments, lastSeq, complete } = await api.transcriptSince(id, cursor);
        if (segments.length) {
          transcriptCursors.current.set(id, lastSeq);
          cursor = lastSeq;
          setMeetings((prev) =>
            prev.map((m) => {
              if (m.id !== id) return m;
              const merged = mergeTranscripts(m.transcript, segments);
              return merged === m.transcript ? m : { ...m, transcript: merged };
            })
          );
        } else if (lastSeq > cursor) {
          // Advance even with nothing visible, or the same empty window is asked for ever.
          transcriptCursors.current.set(id, lastSeq);
          cursor = lastSeq;
        }
        if (complete) break;
      }
    } catch {
      /* Transient: the next event or the poll retries. */
    }
  }, []);

  /** Any meeting route answers 404 for a meeting this person may not see, so its existence is not confirmed. */
  const meetingGone = useCallback((id: string) => {
    setMeetings((prev) => prev.filter((m) => m.id !== id));
    setMissingMeeting(true);
  }, []);

  // Without this the address falls through to the list or the welcome screen.
  useOpenMeetingLeft(selectedId, selected !== null, () => setMissingMeeting(true));

  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    api
      .get(selectedId)
      .then((full) => {
        if (cancelled) return;
        setMeetings((prev) =>
          // Opened from outside the list (the bell, the palette): the detail read is the authority, so it joins.
          !prev.some((m) => m.id === full.id) ? [full, ...prev] : prev.map((m) => {
            if (m.id !== full.id) return m;
            const merged: Meeting = {
              ...full,
              // Union, not replace: `syncTranscript` runs at the same time, and a segment it applied while this was in
              // flight would be lost for good.
              transcript: mergeTranscripts(m.transcript, full.transcript),
            };
            for (const f of USER_FIELDS) (merged as unknown as Record<string, unknown>)[f] = m[f];
            return merged;
          })
        );
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        // A 404 means this person cannot see the meeting: say so. Anything else (a dropped connection) keeps what is
        // on screen.
        if (isNotFound(e)) meetingGone(selectedId);
      });
    void syncTranscript(selectedId, true);
    return () => {
      cancelled = true;
    };
  }, [selectedId, syncTranscript, meetingGone]);

  // Does not replace the transcript, which the cursor-driven `syncTranscript` owns.
  const refreshSelected = useCallback(async () => {
    const sel = selectedRef.current;
    if (!sel) return;
    const full = await api.get(sel).catch((e: unknown) => {
      if (isNotFound(e) && selectedRef.current === sel) meetingGone(sel);
      return null;
    });
    if (!full) return;
    setMeetings((prev) =>
      prev.map((m) => {
        if (m.id !== full.id) return m;
        const merged: Meeting = {
          ...full,
          // Union, as in the first fetch: this may be the only source of an old inline transcript.
          transcript: mergeTranscripts(m.transcript, full.transcript),
        };
        // Only while a save is unconfirmed; otherwise the server's copy wins, so another tab's edit shows.
        if (pendingEdits.current.has(full.id)) {
          for (const f of USER_FIELDS) (merged as unknown as Record<string, unknown>)[f] = m[f];
        }
        return merged;
      })
    );
  }, [meetingGone]);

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
      /* Transient: the next event or the poll retries. */
    }
  }, []);

  // The primary sync path: a signal names what changed and the client refetches through the authorized GETs, so
  // a private meeting only ever reaches its owner. Debounced per topic.
  // `onOpen` resyncs everything, since a dropped stream missed signals. The refetchers are read through a ref so
  // the stream is not reopened each time one changes identity.
  const live = { reloadList, refreshSelected, syncTranscript, refreshCalendarPrefs };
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
      const { reloadList, refreshSelected, syncTranscript, refreshCalendarPrefs } =
        liveRef.current;
      let evt: { topic?: string; id?: string };
      try {
        evt = JSON.parse(e.data);
      } catch {
        return;
      }
      switch (evt.topic) {
        case "meeting":
          debounced("list", () => void reloadList());
          if (evt.id && evt.id === selectedRef.current) {
            debounced("detail", () => void refreshSelected());
          }
          break;
        case "transcript":
          // The hot path during a live call: never touch the list here, or one meeting re-renders every viewer once per
          // burst.
          if (evt.id && evt.id === selectedRef.current) {
            debounced("transcript", () => void syncTranscript(evt.id!));
          }
          break;
        case "meetings":
          debounced("list", () => void reloadList());
          break;
        case "calendar":
          debounced("calendar", () => refreshCalendarPrefs());
          break;
        case "people":
          debounced("people", () => setPeopleReloadSignal((n) => n + 1));
          break;
      }
    };
    const onOpen = () => {
      const { reloadList, refreshSelected, syncTranscript, refreshCalendarPrefs } =
        liveRef.current;
      void reloadList();
      void refreshSelected();
      if (selectedRef.current) void syncTranscript(selectedRef.current);
      refreshCalendarPrefs();
      setPeopleReloadSignal((n) => n + 1);
    };
    const close = openLiveStream({ url: "/api/events", onMessage, onOpen });
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      close();
    };
  }, []);

  // The fallback for a missed signal, and for the background sweep, which does not publish.
  useEffect(() => {
    const tick = async () => {
      // A background tab wakes nothing; `onopen` resyncs when it comes back.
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
              // Not the transcript: `syncTranscript` owns it, and a segment added meanwhile would be dropped.
              return { ...base, enhancedNotes: full.enhancedNotes };
            }
            return base;
          });
        });
        if (sel) await syncTranscript(sel);
      } catch {
        /* Transient: try again next tick. */
      }
    };
    const interval = setInterval(tick, 30000);
    return () => clearInterval(interval);
  }, [syncTranscript]);

  const scheduleSave = useCallback((m: Meeting) => {
    const timers = saveTimers.current;
    const existing = timers.get(m.id);
    if (existing) clearTimeout(existing);
    // From now until the PATCH is confirmed, so a refetch cannot overwrite the text being typed.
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
            pendingEdits.current.delete(m.id);
            setSaveState((s) => ({ ...s, [m.id]: "saved" }));
            setTimeout(
              () => setSaveState((s) => (s[m.id] === "saved" ? { ...s, [m.id]: "idle" } : s)),
              1500
            );
          })
          .catch((e: unknown) => {
            // Save failed: keep protecting the local text until the next edit.
            setSaveState((s) => ({ ...s, [m.id]: "error" }));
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

  const onArabic = useCallback(async () => {
    if (!selectedRef.current) return;
    const updated = await api.arabic(selectedRef.current);
    setMeetings((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
  }, []);

  // By id, not by what is open: Undo can be pressed after going to another meeting.
  const onArchive = useCallback(async (id: string, archived: boolean) => {
    const updated = await api.patch(id, { archived });
    // Only the flag: a note save may be pending, and the server copy would overwrite the text being typed.
    setMeetings((prev) =>
      prev.map((x) => (x.id === updated.id ? { ...x, archivedAt: updated.archivedAt } : x))
    );
  }, []);

  const onDelete = useCallback(async () => {
    const id = selectedRef.current;
    if (!id) return;
    await api.remove(id);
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
    setNewOpen(false);
    setImportOpen(true);
  }, []);

  const selectMeeting = useCallback(
    (id: string) => {
      const target = meetings.find((x) => x.id === id);
      setSelectedId(id);
      setMeetingIdInUrl(id, target);
      setView("list");
    },
    [meetings]
  );

  const openPerson = useCallback(
    (email: string) => {
      setSelectedId(null);
      router.push(`/?person=${encodeURIComponent(email.trim().toLowerCase())}`);
    },
    [router],
  );

  const filtersActive = useMemo(() => Object.values(filters).some(Boolean), [filters]);

  const clearAllFilters = useCallback(() => {
    setFiltersState(EMPTY_FILTERS);
    patchFilterUrl({ person: "", owner: "", archived: "" });
  }, []);

  const patchFilters = useCallback((patch: Partial<AppFilters>) => {
    setFiltersState((prev) => ({ ...prev, ...patch }));
    patchFilterUrl(patch as Partial<Record<keyof AppFilters, string>>);
  }, []);

  const scheduleScroll = useRef(0);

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
        /* Transient: the poll will retry. */
      });
    refreshCalendarPrefs();
  }, [refreshCalendarPrefs]);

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
        // Only the field this PATCH owns: a whole row could overwrite fresher state.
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
    <div className="fx-shell h-dvh overflow-hidden">
      <Sidebar
        current={view}
        onSelect={selectMeeting}
        onNewMeeting={() => setNewOpen(true)}
        onImport={openImport}
        onOpenPerson={openPerson}
        onClearFilters={filtersActive ? clearAllFilters : undefined}
        onFilterChange={patchFilters}
        viewerRule={viewerRule}
        onViewerRuleChange={(rule) => setCalPrefs((p) => (p ? { ...p, autoJoinRule: rule } : p))}
        calendarConnected={calPrefs?.connected ?? true}
        peopleReloadSignal={peopleReloadSignal}
        bugReports={appConfig?.bugReports === true}
        inboxSource={appConfig?.inboxSource}
      />
      <div className="fx-shell-main flex h-dvh min-h-0 flex-col [@media(max-width:1023px)_and_(max-height:600px)]:overflow-y-auto">
        {calPrefs?.reconnectUrl && <CalendarReconnectBanner href={calPrefs.reconnectUrl} />}
        {calPrefs?.unreadSince && <CalendarUnreadBanner since={calPrefs.unreadSince} />}
        {showShareSetup && (
          <AutoShareSetupCard
            unsharedCount={unsharedCount}
            onAnswer={answerShareRule}
          />
        )}
        {view === "booking" ? (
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
            onOpenPerson={(email) => openPerson(email)}
            authConfigured={authConfigured}
            orgLabel={orgLabel}
            viewerRule={viewerRule}
            onToggleAutoJoin={handleToggleAutoJoin}
            fennecOrigin={appConfig?.fennecOrigin ?? null}
            crmScoped={appConfig?.crmScoped === true}
            fennecPeople={appConfig?.fennecPeople === true}
            libraryFiling={appConfig?.libraryFiling === true}
            arabic={appConfig?.arabic === true}
            onArabic={onArabic}
          />
          </>
        ) : view === "list" && !loading && missingMeeting ? (
          <MeetingNotFound onBack={backToList} />
        ) : view === "list" && !loading && meetings.length === 0 && !filtersActive ? (
          <Welcome onNew={() => setNewOpen(true)} onImport={openImport} connectCalendar={calPrefs?.connected === false} showSetup={session?.user?.role === "admin" && installWide} />
        ) : (
          <MeetingsPage
            meetings={filteredMeetings}
            allMeetings={meetings}
            ownEvents={ownEvents}
            filters={filters}
            onFiltersChange={patchFilters}
            loading={loading}
            onSelect={selectMeeting}
            onNewMeeting={() => setNewOpen(true)}
            onImport={openImport}
            onClearFilters={clearAllFilters}
            scrollPosRef={scheduleScroll}
            onSynced={reloadAll}
            calendarConnected={calPrefs?.connected ?? null}
            viewerRule={viewerRule}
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
          initialMode={newSecret ? "secret" : undefined}
          onClose={() => {
            setNewOpen(false);
            setNewSecret(false);
          }}
          onCreated={onCreated}
          onImport={inPlayground ? undefined : openImport}
          authConfigured={authConfigured}
          orgLabel={orgLabel}
        />
      )}
      <Suspense fallback={null}>
        <NewParam
          onOpen={() => {
            setNewSecret(true);
            setNewOpen(true);
          }}
        />
        <ImportParam onOpen={openImport} />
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
        />
      )}
    </div>
  );
}

const RECOMMENDED_SHARE_RULE: AutoShareRule = "internal";

/**
 * Watched, not read once: the link is often followed while this page is already showing. The flag is dropped
 * so a reload does not repeat it. The Suspense boundary keeps useSearchParams from holding the page.
 */
function ImportParam({ onOpen }: { onOpen: () => void }) {
  const wanted = useSearchParams().get("import");
  useEffect(() => {
    if (!wanted) return;
    const params = new URLSearchParams(window.location.search);
    params.delete("import");
    const rest = params.toString();
    window.history.replaceState(null, "", withBasePath(`/${rest ? `?${rest}` : ""}`));
    if (wanted === "upload") onOpen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
  return null;
}

function NewParam({ onOpen }: { onOpen: () => void }) {
  const wanted = useSearchParams().get("new");
  useEffect(() => {
    if (wanted !== "encrypted") return;
    const params = new URLSearchParams(window.location.search);
    params.delete("new");
    const rest = params.toString();
    window.history.replaceState(null, "", withBasePath(`/${rest ? `?${rest}` : ""}`));
    onOpen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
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
 * Nobody's meetings are shared without an answer, and everybody is asked once.
 * Plain buttons, not a radio group: arrow keys in a radio group also select, and here an answer commits and
 * the card goes.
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
    } catch (e) {
      setBusy(null);
      setError("Couldn't save that. Try again.");
      toastError("Couldn't save that", e);
    }
  };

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

function Welcome({ onNew, onImport, connectCalendar, showSetup }: { onNew: () => void; onImport: () => void; connectCalendar: boolean; showSetup: boolean }) {
  const brand = useBrand();
  return (
    <main className="flex flex-1 flex-col items-center justify-center px-4 text-center">
      <ArcticMark size={56} />
      <h1 className="mt-5 font-display text-4xl font-semibold leading-tight tracking-tight text-foreground text-balance">
        {brand.name}
      </h1>
      <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted">
        Send the {brand.name} bot into any {joinablePlatformsText()} call. It
        joins, records, and turns the conversation into structured notes.
      </p>
      <Button variant="primary" className="mt-6" onClick={onNew}>
        New meeting
      </Button>
      <div className="mt-2 flex flex-wrap items-center justify-center gap-1">
        {connectCalendar && (
          <Link href="/settings/calendar" className={buttonClass({ variant: "ghost", size: "sm" })}>
            Connect a calendar
          </Link>
        )}
        <Button variant="ghost" size="sm" onClick={onImport}>
          Import a recording
        </Button>
        {showSetup && (
          <Link href="/onboarding" className={buttonClass({ variant: "ghost", size: "sm" })}>
            Check the setup
          </Link>
        )}
      </div>
    </main>
  );
}

function CalendarUnreadBanner({ since }: { since: string }) {
  return (
    <section role="status" className="flex shrink-0 items-center gap-3 border-b border-border bg-surface px-4 py-3 sm:px-7">
      <CalendarX aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1 text-sm text-foreground">
        Your calendar was last read {formatRelativeTime(since)}. It is not answering, so recent changes may be missing here.
      </p>
    </section>
  );
}
