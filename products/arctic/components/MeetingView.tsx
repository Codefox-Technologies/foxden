"use client";
import { copyText, useCopy } from "@brand/react/copy";
import { Fragment, memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  FileText,
  Users,
  ListChecks,
  AudioLines,
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  ExternalLink,
  Lock,
  Globe,
  CalendarClock,
  ShieldAlert,
  ShieldCheck,
  Film,
  MessageSquare,
  MessagesSquare,
  Square,
  Circle,
  Send,
  Copy,
  Download,
  RotateCw,
  XCircle,
  Share2,
  Link2,
  PenLine,
  Archive,
  ArchiveRestore,
  Trash2,
  MoreHorizontal,
  Video,
  VideoOff,
  X,
} from "lucide-react";
import { useSession } from "next-auth/react";
import { CommitmentsCard } from "./CommitmentsCard";
import { dueWords } from "@/lib/commitments";
import { api } from "@/lib/api";
import type {
  AskTurn,
  AutoJoinOverride,
  AutoJoinRule,
  InvitedAttendee,
  Meeting,
  MeetingVisibility,
} from "@/lib/types";
import { fennecMeetingLink } from "@/lib/fennec-link";
import { isActive, PLATFORM_META, STATUS_META, visibilityOf } from "@/lib/types";
import { meetingOrigin, ORIGIN_META } from "@/lib/import/origin";
import { accessControlsVisible, accessLabel, canEnhanceMeeting, canManageMeeting } from "@/lib/access-ui";
import { NOTE_TEMPLATES, STANDARD_NOTES_ID, noteTemplate } from "@/lib/note-templates";
import { VISIBILITY_COPY, VISIBILITY_ORDER } from "@codefox/shared/access";
import { shouldNudgeShare } from "@/lib/auto-share";
import { attendanceSummary, absentInvitees, resolveDetected } from "@/lib/participant-match";
import { showRejoinForDone } from "@/lib/rejoin-rules";
import { ImportBanner } from "@/components/import/ImportBanner";
import { redispatchBlock } from "@/lib/knock-guard";
import { joinBadgeOf, overrideForDesired } from "@/lib/auto-join";
import { Avatar, Person } from "@brand/react/Avatar";
import { Tabs } from "@brand/react/Tabs";
import { Button, buttonClass, Card, CardBody, Chip as BrandChip, IconButton } from "@brand/react/controls";
import { Checkbox } from "@brand/react/Choice";
import { Tag } from "@brand/react/Marks";
import { List, ListItem } from "@brand/react/List";
import { SkeletonText } from "@brand/react/Skeleton";
import { Menu, MenuContent, MenuItem, MenuTrigger, Popover, PopoverContent, PopoverTrigger } from "@brand/react/Popover";
import type { TranscriptProtectionState } from "@/lib/transcript-protection";
import { emptyTranscriptCause } from "@/lib/transcript-health";
import { Dialog, DialogContent, DialogTitle, useConfirm } from "@brand/react/Dialog";
import { safeSession } from "@brand/react/storage";
import { toast, toastError } from "@brand/react/Toaster";
import { EmptyState, PageHeader } from "@brand/react/feedback";
import { HeadBand, SectionHead, SyncState } from "@brand/react/Frame";
import { Alert, Meter } from "@brand/react/Notice";
import { Input, SearchInput } from "@brand/react/inputs";
import { Count, ToolbarBand } from "@brand/react/ToolbarBand";
import { ToggleGroup } from "@brand/react/Toggle";
import { MachineLine } from "@brand/react/MachineLine";
import type { FoxMoment } from "@brand/react/fox-moments";
import { Icon } from "@brand/react/icons";
import { AttendeeAvatar, attendeeTier } from "./ui/AttendeeAvatar";
import { SpeakerAssignPopover } from "./SpeakerAssignPopover";
import { LinkShareZone, PeopleShareZone } from "./MeetingSharing";
import { Markdown } from "./Markdown";
import { RemovePart } from "./RemovePart";
import type { Redaction } from "@/lib/redact";
import type { MeetingViewExtensionSlots } from "@/features/client";
import {
  cn,
  formatClock,
  formatTimecode,
  relativeDate,
  slugifyTitle,
} from "@/lib/utils";
import { displayMeetingUrl } from "@/lib/meeting-url";
import { meetingSharedLinks, splitOnUrls } from "@/lib/links";
import {
  isHostAdmissionTimeout,
  isZoomPasscodeFailure,
  isZoomSignInRequired,
  isTeamsSignInRequired,
  botSignInMemberHint,
  meetRefusalMessage,
  needsGoogleBotConnection,
} from "@/lib/meeting-connection-ui";
import {
  displayTranscriptSpeaker,
  inferredSpeakerLabels,
  speakerIndex,
  transcriptSpeakerKey,
} from "@/lib/speakers";
import {
  groupIntoTurns,
  parseTranscriptMoment,
  TRANSCRIPT_SOURCE_COPY,
  turnAtTime,
  type TranscriptTurn,
} from "@/lib/transcript-turns";
import { talkTime } from "@/lib/speaker-stats";
import { Transcript, TranscriptNote, Utterance } from "@brand/react/Transcript";
import { hueFor } from "@brand/react/person-hues";
import { formatBytes, formatDuration } from "@codefox/shared/format";
import { useBrand, useInstallWide } from "@/components/Providers";
import { isSampleMeeting } from "@/lib/playground-copy";
import { AskHandoffPane } from "@/components/AskHandoffPane";
import { useGlossaryFix } from "@/components/useGlossaryFix";
import { useMeetingCorrections } from "@/components/useMeetingCorrections";
import { composeTranscriptView, type CorrectionMark } from "@/lib/corrections-view";
import { withBasePath } from "@codefox/shared/http/base-path";

type Tab = "notes" | "summary" | "transcript" | "chat" | "recording" | "ask";

/** Live-bot controls surfaced in the status banner. */
export type BotAction = "stop" | "rejoin" | "record-start" | "record-stop";

interface Props {
  meeting: Meeting;
  /** Debounced-save round-trip status from the parent — the header uses it to
   * show a truthful saving/saved/error indicator. Driven by the actual PATCH
   * resolution, not a UI-only timer. */
  saveState?: "idle" | "saving" | "saved" | "error";
  onChange: (m: Meeting) => void;
  /** Queue Enhance; `templateId` picks a note template (lib/note-templates.ts). */
  onEnhance: (templateId?: string) => Promise<void>;
  onBotAction: (action: BotAction, opts?: { passcode?: string }) => Promise<void>;
  /** Archive (`true`) or unarchive (`false`) this meeting. */
  onArchive?: (archived: boolean) => Promise<void>;
  /** Permanently delete this meeting. Only called after the confirm dialog. */
  onDelete?: () => Promise<void>;
  /**
   * Fired when an attendee avatar is clicked. Anchor is the clicked element so
   * the parent can position a follow-up PersonPopover against it.
   */
  onOpenPerson?: (email: string, ev: React.MouseEvent<HTMLElement>) => void;
  /**
   * Whether per-user auth is set up at all. Supplied by the page from the one
   * `/api/calendar` read, never inferred here from a client session: a
   * single-tenant install has exactly one human, and every control that asks
   * "who else should see this" has to be absent rather than merely empty.
   */
  authConfigured: boolean;
  /** What to call the organization in user-facing copy ("Everyone at …"). */
  orgLabel: string;
  /** Optional distribution-owned controls and panes. The core app only owns
   * their placement; feature lifecycle and state stay behind this seam. */
  extensions?: MeetingViewExtensionSlots;
  /** The viewer's own auto-join rule (`null` = not loaded / no connection). */
  viewerRule?: AutoJoinRule | null;
  /** Persist a per-meeting record/don't-record override: the same handler
   * the calendar popover's switch uses. */
  onToggleAutoJoin?: (m: Meeting, next: AutoJoinOverride | null) => Promise<void>;
  /** Every meeting the viewer can see, so the commitments runway can show the coming ones. */
  meetings?: readonly Meeting[];
  /** Fennec's origin while the CRM bridge is wired (GET /api/config); null otherwise. */
  fennecOrigin?: string | null;
  /** Whether the CRM also receives meetings not shared with the org. */
  crmScoped?: boolean;
}

export function MeetingView({
  meeting,
  saveState = "idle",
  onChange,
  onEnhance,
  onBotAction,
  onArchive,
  onDelete,
  onOpenPerson,
  authConfigured,
  orgLabel,
  extensions,
  viewerRule = null,
  onToggleAutoJoin,
  meetings = [],
  fennecOrigin = null,
  crmScoped = false,
}: Props) {
  const brand = useBrand();
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  // A link to a moment (`#t=<turn>`, `#at=<seconds>`) opens on the transcript,
  // where the pane below finds the moment; anything else opens on the notes.
  // Read once, at mount: the view is keyed by meeting, and never server-rendered.
  const [tab, setTab] = useState<Tab>(() =>
    typeof window !== "undefined" && parseTranscriptMoment(window.location.hash) ? "transcript" : "notes",
  );
  // Local flag covers only the enqueue round-trip; the persisted job state
  // (meeting.enhancement, updated over the realtime channel) carries the rest —
  // a queued/running job keeps the spinner through deploys and reloads.
  const [enqueueing, setEnqueueing] = useState(false);
  const jobState = meeting.enhancement?.state;
  const enhancing = enqueueing || jobState === "queued" || jobState === "running";
  // The write-up lands minutes after the click, often while the reader is
  // elsewhere on the page, so its arrival is said once. A queued or running
  // job whose state then clears is the finish (a failure keeps "failed", and
  // the pane says why). Seeded from the state at mount, so opening or
  // reloading a meeting that is already written up says nothing.
  const watchedJob = useRef(meeting.enhancement);
  useEffect(() => {
    const was = watchedJob.current;
    watchedJob.current = meeting.enhancement;
    if ((was?.state === "queued" || was?.state === "running") && !meeting.enhancement && meeting.enhancedNotes) {
      // A template switch rewrites the notes and leaves the summary alone.
      toast(was.scope === "notes" ? "Notes ready" : "Summary ready", { tone: "success" });
    }
  }, [meeting.enhancement, meeting.enhancedNotes]);
  const [botBusy, setBotBusy] = useState(false);
  const [botError, setBotError] = useState<string | null>(null);
  const [joinBusy, setJoinBusy] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  // The share sheet is opened from two places — the "who can see this" line in
  // the header and the Share button in the action cluster — so its open state
  // and its anchor live here rather than inside the sheet. The anchor is
  // whichever control was clicked, so the card points at the thing you pressed.
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetAnchorRef = useRef<HTMLElement | null>(null);
  const live = isActive(meeting.status);
  // A call can have several recordings (one per start/stop); the tab shows when
  // at least one exists (or one is imminent — the bot is currently rolling).
  const hasRecordings = (meeting.recordings?.length ?? 0) > 0;
  // In-call chat (#502): the tab only exists when the bot captured messages,
  // and the links strip only when someone actually shared a link.
  const chatMessages = meeting.chatMessages ?? [];
  const sharedLinks = useMemo(() => meetingSharedLinks(meeting), [meeting]);
  const { data: session } = useSession();
  const isPrivate = visibilityOf(meeting) === "private";
  // Only a meeting this reader can already open reaches here; the link adds no access (Fennec resolves it for them).
  const fennecHref = fennecMeetingLink({ origin: fennecOrigin, meeting, scoped: crmScoped });
  const isOwner = !!session?.user?.id && meeting.createdBy === session.user.id;
  // Whether the audience is this reader's to change. `accessControlsVisible` —
  // not `isOwner` on its own — is what decides, so the single-tenant install
  // can't be talked back into rendering a chooser by a session that starts
  // reporting a synthetic user.
  const canChooseAccess = accessControlsVisible({ authConfigured, isOwner });
  // Mirrors the route's owner-only gate; single-tenant has no session to ask.
  const canManage = !authConfigured || canManageMeeting(meeting, session?.user?.id);
  // Re-running Enhance over an existing write-up is the owner's, like removing
  // parts; the first one is anyone's who can see the meeting (the route agrees).
  const canEnhance = !authConfigured || canEnhanceMeeting(meeting, session?.user?.id);
  // The per-meeting opt-out, on the page the sidebar opens. Same owner-only,
  // upcoming-only gate as the calendar popover's switch (and the route's).
  // An imported recording has no call and no bot: nothing here may dispatch or talk to one.
  const imported = meeting.source === "import";
  const showJoinToggle =
    !imported && meeting.status === "upcoming" && isOwner && viewerRule !== null && !!onToggleAutoJoin;
  const willJoin = viewerRule !== null && joinBadgeOf(meeting, viewerRule) === "will_join";
  // Removing parts (beta): same owner gate, and only once the call is over and
  // no Enhance is in flight — either could write the removed line back (the
  // route refuses both too). Takes back only what it changed, so a note still
  // being typed is not overwritten.
  const redact = useCallback(
    async (edit: Redaction) => {
      const updated = await api.redact(meeting.id, edit);
      const field =
        edit.target === "transcript" ? "transcript" : edit.target === "notes" ? "enhancedNotes" : "summary";
      onChange({ ...meeting, [field]: updated[field], notesRedactedAt: updated.notesRedactedAt });
    },
    [meeting, onChange],
  );
  const onRedact = canManage && !live && !enhancing ? redact : undefined;
  const toggleArchive = async () => {
    if (!onArchive) return;
    setArchiveBusy(true);
    setArchiveError(null);
    try {
      await onArchive(!meeting.archivedAt);
    } catch (e) {
      setArchiveError(e instanceof Error ? e.message : "Archive failed");
      toastError(meeting.archivedAt ? "Could not restore the meeting" : "Could not archive the meeting", e);
    } finally {
      setArchiveBusy(false);
    }
  };
  const accessText = accessLabel(meeting.visibility, orgLabel);

  // Colleagues on the invite who could actually open a shared meeting: in the
  // org, with an account here, and not the owner being asked. Someone with no
  // account is not a reason to share — there is nobody on the other end yet.
  const recallPeerCount = useMemo(
    () =>
      (meeting.invitedAttendees ?? []).filter(
        (a) => a.isOrgMember && a.userId && a.userId !== meeting.createdBy,
      ).length,
    [meeting.invitedAttendees, meeting.createdBy],
  );
  const nudgeShare = canChooseAccess && shouldNudgeShare(meeting, recallPeerCount);

  const openSheet = useCallback((anchor: HTMLElement | null) => {
    sheetAnchorRef.current = anchor;
    setSheetOpen(true);
  }, []);
  // Re-normalize the meeting URL at display time so old rows with concatenated
  // links (a real paste-mishap bug — see displayMeetingUrl) still open cleanly.
  const joinUrl = displayMeetingUrl(meeting.meetingUrl);

  // If the user was on the Recording tab and that tab disappears (meeting
  // finalizes with no video at all), pop them back to Notes so they don't stare
  // at an empty pane.
  useEffect(() => {
    if (tab === "recording" && !hasRecordings && meeting.status !== "recording") {
      setTab("notes");
    }
  }, [tab, hasRecordings, meeting.status]);

  // The one moment Enhance is the obvious next thing: the call is over and the
  // AI write-up hasn't been made yet. Outside it the button stays available but
  // stops shouting — a permanent accent button is decoration, not hierarchy.
  const enhanceIsNextStep = !live && !enhancing && !meeting.enhancedNotes;
  const confirm = useConfirm();
  // The template the notes are in: the meeting's pick, or the standard notes
  // once there are notes without one. Before the first run it may still come
  // from the series, so nothing is ticked yet.
  const activeTemplateId = meeting.templateId ?? (meeting.enhancedNotes ? STANDARD_NOTES_ID : undefined);
  const activeTemplateTitle = noteTemplate(activeTemplateId)?.title;

  const runEnhance = async (templateId?: string) => {
    // Enhance rebuilds notes and summary from the transcript (picking a
    // template on written-up notes, the notes only), so anything the owner
    // removed from them (but not from the transcript) can come back.
    const notesOnly = !!templateId && !!meeting.summary;
    if (
      meeting.notesRedactedAt &&
      !(await confirm({
        title: "Enhance these notes?",
        message: notesOnly
          ? "This rewrites the notes from the transcript in the new template; the summary stays. Anything you removed from the notes can come back unless you also removed it from the transcript."
          : "Enhance rewrites the notes and summary from the transcript. Anything you removed from them can come back unless you also removed it from the transcript.",
        confirmLabel: "Enhance",
      }))
    ) {
      return;
    }
    setEnqueueing(true);
    try {
      await onEnhance(templateId);
      setTab("notes");
    } catch (e) {
      // A refusal (no transcript, owner only) comes back in the server's words;
      // without this the click did nothing visible at all.
      toastError("Could not enhance the notes", e);
    } finally {
      setEnqueueing(false);
    }
  };

  const toggleJoin = async () => {
    if (!viewerRule || !onToggleAutoJoin || joinBusy) return;
    setJoinBusy(true);
    setJoinError(null);
    try {
      await onToggleAutoJoin(meeting, overrideForDesired(meeting, viewerRule, !willJoin));
    } catch (e) {
      setJoinError("Couldn't update. Try again.");
      toastError("Could not change whether the notetaker joins", e);
    } finally {
      setJoinBusy(false);
    }
  };

  const runBotAction = async (action: BotAction, opts?: { passcode?: string }) => {
    setBotBusy(true);
    setBotError(null);
    try {
      await onBotAction(action, opts);
    } catch (err) {
      // Surface it: the user reached for this because something was already
      // wrong, and a button that silently does nothing is worse than the wedge.
      setBotError(err instanceof Error ? err.message : "That didn't work. Try again.");
      toastError("The notetaker did not do that", err);
    } finally {
      setBotBusy(false);
    }
  };

  /**
   * Move the meeting between audiences. Applied on the spot, no confirmation
   * step: this is a two-way door, the header says the new answer immediately,
   * and a modal asking "are you sure" is how people learn to click through
   * without reading.
   */
  const setAccess = useCallback(
    (next: MeetingVisibility) => {
      if (visibilityOf(meeting) === next) return;
      onChange({ ...meeting, visibility: next });
    },
    [meeting, onChange],
  );

  // Per-person shares are written straight through, like the nudge dismissal
  // below: the parent's debounced autosave carries a fixed field list that does
  // not include `sharedWith`, so a change that only rode local state would come
  // back empty on the next refetch. `onChange` keeps the panel live; the patch
  // persists it.
  const setShares = useCallback(
    (next: string[]) => {
      onChange({ ...meeting, sharedWith: next });
      // The local copy already reflects it; the next load reconciles, so say it did not save.
      void api.patch(meeting.id, { sharedWith: next }).catch((e) => toastError("Could not save who this is shared with", e));
    },
    [meeting, onChange],
  );

  /**
   * Asked once, then never again for this meeting. Written straight through
   * rather than riding the parent's debounced autosave, which carries a fixed
   * field list — a dismissal that only lives in local state comes back on the
   * next refetch, which is exactly the nag this flag exists to prevent.
   */
  const dismissNudge = useCallback(() => {
    const at = new Date().toISOString();
    onChange({ ...meeting, shareNudgeDismissedAt: at });
    void api.patch(meeting.id, { shareNudgeDismissedAt: at }).catch(() => {
      /* the local copy already hides it; next load re-offers at worst */
    });
  }, [meeting, onChange]);

  // Controls only: status is the state chip beside the title. One action
  // leads (Enhance, while there is still something to enhance); the rest are
  // ghosts, so the cluster has a shape instead of four buttons of equal weight.
  const headActions = (
    <>
      {extensions?.headerActions}
      <Button
        variant="ghost"
        size="sm"
        onClick={(e) => (sheetOpen ? setSheetOpen(false) : openSheet(e.currentTarget))}
        aria-haspopup="dialog"
        aria-expanded={sheetOpen}
      >
        <Share2 className="h-4 w-4" />
        Share
      </Button>
      {!imported && meeting.status === "upcoming" && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => runBotAction("rejoin")}
          disabled={botBusy}
          title="Don't wait for the scheduled join: send the notetaker into the call now"
        >
          {botBusy ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Send className="h-4 w-4" />
          )}
          Send bot now
        </Button>
      )}
      {showJoinToggle && (
        <Button
          variant="ghost"
          size="sm"
          onClick={toggleJoin}
          disabled={joinBusy}
          aria-pressed={!willJoin}
          title={
            joinError ??
            (willJoin
              ? "The notetaker joins this meeting when it starts. Skip just this one."
              : "The notetaker won't join this meeting. Have it join when it starts.")
          }
        >
          {joinBusy ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : willJoin ? (
            <VideoOff className="h-4 w-4" />
          ) : (
            <Video className="h-4 w-4" />
          )}
          {willJoin ? "Don't record" : "Record"}
        </Button>
      )}
      {!imported && showRejoinForDone(meeting) && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => runBotAction("rejoin")}
          disabled={botBusy}
          title="Send the bot back into this meeting. The transcript picks up where it left off"
        >
          <RotateCw className={cn("h-4 w-4", botBusy && "animate-spin")} />
          Rejoin
        </Button>
      )}
      {canEnhance && (
        // A split button: Enhance runs in the meeting's template, the
        // chevron picks another. Picking one on written-up notes
        // rewrites the notes only; the summary and its ticks stay.
        <div role="group" aria-label="Enhance" className="inline-flex">
          <Button
            variant={enhanceIsNextStep ? "primary" : "secondary"}
            size="sm"
            className="rounded-r-none"
            onClick={() => runEnhance()}
            disabled={enhancing || live}
            title={live ? "Available once the meeting ends" : "Enhance notes with AI"}
          >
            {enhancing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Icon name="sparkles" className={cn("h-4 w-4", !enhanceIsNextStep && "text-accent")} />
            )}
            {enhancing ? "Enhancing…" : "Enhance"}
          </Button>
          <Menu>
            <MenuTrigger asChild>
              <Button
                variant={enhanceIsNextStep ? "primary" : "secondary"}
                size="sm"
                className="-ml-px rounded-l-none border-l-current/25 px-1.5"
                disabled={enhancing || live}
                aria-label={activeTemplateTitle ? `Note template: ${activeTemplateTitle}` : "Note template"}
                title="Write the notes in a template"
              >
                <ChevronDown className="h-4 w-4" />
              </Button>
            </MenuTrigger>
            <MenuContent align="end" aria-label="Note template">
              <p className="px-2.5 pb-1 pt-1.5 text-xs text-muted">Write the notes as</p>
              {NOTE_TEMPLATES.map((t) => (
                <MenuItem
                  key={t.id}
                  onSelect={() => runEnhance(t.id)}
                  aria-current={t.id === activeTemplateId ? "true" : undefined}
                >
                  <span className="fx-menu-icon" aria-hidden="true">
                    {t.id === activeTemplateId && <Check />}
                  </span>
                  {t.title}
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
        </div>
      )}
      {canManage && onArchive && (
        <IconButton
          onClick={() => (meeting.archivedAt ? toggleArchive() : setArchiveConfirmOpen(true))}
          disabled={archiveBusy}
          aria-label={meeting.archivedAt ? "Unarchive meeting" : "Archive meeting"}
          title={
            archiveError ??
            (meeting.archivedAt
              ? "Put this meeting back in the list"
              : "Archive: hide it from the list, keep everything")
          }
          className={cn("fx-desktop-only", archiveError && "text-danger")}
        >
          {archiveBusy ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : meeting.archivedAt ? (
            <ArchiveRestore className="h-4 w-4" />
          ) : (
            <Archive className="h-4 w-4" />
          )}
        </IconButton>
      )}
      {canManage && onDelete && (
        <IconButton
          onClick={() => setDeleteOpen(true)}
          disabled={live}
          aria-label="Delete meeting"
          title={live ? "Stop the bot before deleting" : "Delete this meeting permanently"}
          className="fx-desktop-only hover:text-danger"
        >
          <Trash2 className="h-4 w-4" />
        </IconButton>
      )}
      {/* On a phone, archive and delete are the two things you almost
          never came here to do, and they sat under the thumb beside
          Share. They fold into one ⋯ menu below the shell breakpoint;
          the icon pair above is desktop-only. */}
      {canManage && (onArchive || onDelete) && (
        <Menu>
          <MenuTrigger asChild>
            <IconButton
              aria-label="More actions"
              title={archiveError ?? "More actions"}
              className={cn("fx-mobile-only", archiveError && "text-danger")}
            >
              {archiveBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <MoreHorizontal className="h-4 w-4" />
              )}
            </IconButton>
          </MenuTrigger>
          <MenuContent align="end" aria-label="More actions">
            {onArchive && (
              <MenuItem
                disabled={archiveBusy}
                onSelect={() => (meeting.archivedAt ? toggleArchive() : setArchiveConfirmOpen(true))}
              >
                {meeting.archivedAt ? (
                  <ArchiveRestore className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Archive className="h-4 w-4" aria-hidden="true" />
                )}
                {meeting.archivedAt ? "Unarchive" : "Archive"}
              </MenuItem>
            )}
            {onDelete && (
              <MenuItem tone="danger" disabled={live} onSelect={() => setDeleteOpen(true)}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                {live ? "Stop the bot to delete" : "Delete"}
              </MenuItem>
            )}
          </MenuContent>
        </Menu>
      )}
    </>
  );

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col [@media(max-width:1023px)_and_(max-height:600px)]:min-h-[calc(100dvh-3rem)] [@media(max-width:1023px)_and_(max-height:600px)]:shrink-0">
      {/* The record's head (den canon v9, 4.1 "Record"): the meeting's name with
          its state chip, then its key facts, on the species wash. The title
          stays a field because a meeting is renamed where it is read; it wears
          the page title's register (font: inherit from the h1). Status leads
          the facts as the state chip: where the bot is (recording / in call /
          done) is the most important fact about a meeting. No dot separators:
          the facts wrap, and each carries its own icon. */}
      <HeadBand composition="record" className="shrink-0">
        <PageHeader
          title={
            <textarea
              value={meeting.title}
              onChange={(e) => onChange({ ...meeting, title: e.target.value.replace(/\s*\n\s*/g, " ") })}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
              // One line that wraps on a narrow screen: as wide as the title
              // (field-sizing where the browser has it, cols elsewhere), so the
              // state chip sits beside it, and as tall as its lines.
              rows={1}
              cols={Math.max(meeting.title.length, 16)}
              className="block max-w-full min-w-0 resize-none overflow-hidden rounded-md bg-transparent [field-sizing:content] [font:inherit] [color:inherit] [letter-spacing:inherit] outline-none transition-colors placeholder:text-muted-foreground hover:bg-surface-2 focus:bg-surface-2 focus-visible:ring-2 focus-visible:ring-focus-ring"
              placeholder="Untitled meeting"
              aria-label="Meeting title"
            />
          }
          state={<StatusBadge meeting={meeting} />}
          meta={[
            ...(saveState === "saving"
              ? [{ key: "save", label: <SyncState tone="busy" /> }]
              : saveState === "saved"
                ? [{ key: "save", label: <SyncState tone="saved" /> }]
                : saveState === "error"
                  ? [{ key: "save", label: <SyncState tone="error" title="Save failed. Check your connection and try again.">Save failed</SyncState> }]
                  : []),
            {
              key: "platform",
              label: joinUrl ? (
                <a
                  href={joinUrl}
                  target="_blank"
                  rel="noreferrer"
                  title={`Open ${joinUrl}`}
                  className="fx-link inline-flex items-center gap-1"
                >
                  {placeLabel(meeting)}
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              ) : (
                placeLabel(meeting)
              ),
            },
            {
              key: "when",
              icon: meeting.source === "calendar" ? <CalendarClock className="h-3 w-3" /> : undefined,
              label: (
                <span title={meeting.source === "calendar" ? "Joined automatically from your calendar" : undefined}>
                  {relativeDate(meeting.startedAt)}
                </span>
              ),
            },
            {
              key: "access",
              label: (
                <button
                  type="button"
                  onClick={(e) => openSheet(e.currentTarget)}
                  aria-haspopup="dialog"
                  aria-expanded={sheetOpen}
                  title={canChooseAccess ? "Who can see this: click to change" : "Who can see this"}
                  className="fx-press fx-focusable -mx-1 inline-flex items-center gap-1.5 rounded px-1 font-medium hover:text-foreground"
                >
                  {isPrivate ? <Lock className="h-3 w-3" aria-hidden="true" /> : <Globe className="h-3 w-3" aria-hidden="true" />}
                  {accessText}
                </button>
              ),
            },
            ...(fennecHref
              ? [
                  {
                    key: "fennec",
                    label: (
                      <a
                        href={fennecHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open the deal, lead, contact or company Fennec filed this meeting on"
                        className="fx-link inline-flex items-center gap-1"
                      >
                        Open in Fennec
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    ),
                  },
                ]
              : []),
          ]}
          actions={headActions}
        >
          {meeting.invitedAttendees && meeting.invitedAttendees.length > 0 && (
            <AttendeesRow attendees={meeting.invitedAttendees} onOpenPerson={onOpenPerson} />
          )}
          <LiveSeenPill meeting={meeting} />
        </PageHeader>

        <Tabs
          label="Meeting sections"
          flush
          value={tab}
          onValueChange={(next) => setTab(next as Tab)}
          items={[
            { value: "notes", label: "Notes", icon: <FileText className="h-3.5 w-3.5" /> },
            { value: "summary", label: "Summary", icon: <ListChecks className="h-3.5 w-3.5" /> },
            { value: "transcript", label: "Transcript", icon: <AudioLines className="h-3.5 w-3.5" />, count: meeting.transcript.length || undefined },
            // Like Recording below: only list the Chat tab when the bot
            // actually captured chat; an empty tab would advertise a feature
            // with nothing behind it.
            ...(chatMessages.length > 0
              ? [{ value: "chat", label: "Chat", icon: <MessagesSquare className="h-3.5 w-3.5" />, count: chatMessages.length }]
              : []),
            // Only list the Recording tab when there is something to show (an
            // mp4 exists) or something imminent (the bot is rolling video).
            // BOT_RECORD_VIDEO is off by default, so most calls never have one.
            ...(hasRecordings || meeting.status === "recording"
              ? [{
                  value: "recording",
                  label: "Recording",
                  icon: <Film className="h-3.5 w-3.5" />,
                  count: (meeting.recordings?.length ?? 0) > 1 ? meeting.recordings!.length : undefined,
                  disabled: !hasRecordings,
                  title: !hasRecordings ? "Available after the recording finishes processing." : undefined,
                }]
              : []),
            { value: "ask", label: brand.assistantChatUrl ? `Ask ${brand.assistantName ?? "the assistant"}` : "Ask", icon: <MessageSquare className="h-3.5 w-3.5" /> },
          ]}
        />
      </HeadBand>

      {imported ? (
        <ImportBanner meeting={meeting} />
      ) : (
        <StatusBanner
          meeting={meeting}
          canConnectBot={!authConfigured || session?.user?.role === "admin"}
          onAction={runBotAction}
          busy={botBusy}
          error={botError}
        />
      )}

      {nudgeShare && (
        <ShareNudge
          orgLabel={orgLabel}
          peerCount={recallPeerCount}
          // Sharing needs no dismissal stamp of its own — an org-wide meeting
          // fails `shouldNudgeShare` on the first check, so the banner is gone
          // the moment the audience changes.
          onShare={() => setAccess("org")}
          onDismiss={dismissNudge}
        />
      )}

      {/* Links shared in the call (#502) — the headline value of chat capture,
          so they sit above the panes on every tab rather than buried in one. */}
      {sharedLinks.length > 0 && (
        <section
          aria-label="Links shared in this meeting"
          className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-border px-4 py-2.5 sm:px-7"
        >
          <span className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
            <Link2 className="h-3.5 w-3.5" />
            Links shared
          </span>
          {sharedLinks.map((url) => (
            <a
              key={url}
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="max-w-full truncate rounded-full border border-border bg-surface-2 px-2.5 py-1 text-xs text-accent-ink hover:bg-surface-3 hover:underline"
              title={url}
            >
              {url.replace(/^https?:\/\/(www\.)?/, "")}
            </a>
          ))}
        </section>
      )}

      {/* On a short viewport `main` is allowed to grow past 100dvh (see its own
          className above) and the page scrolls instead — but these two panes
          explicitly waive their min-content floor (`min-h-0`), so the active
          tab's toolbar rows ate the whole budget and left its scroller at 0
          height instead of pushing `main` taller. `min-h-fit` on the same
          breakpoint restores that floor so content can push back up the chain. */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden [@media(max-width:1023px)_and_(max-height:600px)]:min-h-fit">
        <div className="min-h-0 min-w-0 flex-1 overflow-hidden [@media(max-width:1023px)_and_(max-height:600px)]:min-h-fit">
          {tab === "notes" && (
            <EnhancedPane
              meeting={meeting}
              enhancing={enhancing}
              live={live}
              onEnhance={canEnhance ? () => runEnhance() : undefined}
              onRedact={onRedact}
            />
          )}
          {tab === "summary" && (
            <SummaryPane
              meeting={meeting}
              onChange={onChange}
              onRedact={onRedact}
              meetings={meetings}
              viewerEmail={session?.user?.email}
            />
          )}
          {tab === "transcript" && (
            <TranscriptPane meeting={meeting} live={live} onChange={onChange} onRedact={onRedact} canManage={canManage} />
          )}
          {/* Guarded like Recording: the tab is hidden when there are no
              messages, but the tab state could linger from a prior meeting. */}
          {tab === "chat" && chatMessages.length > 0 && <ChatPane meeting={meeting} />}
          {/* Guarded — the tab can be hidden mid-session (meeting finalizes with
              no video), but the tab state might still be "recording" from before.
              RecordingPane assumes ≥1 recording, so bail if there are none. */}
          {tab === "recording" && hasRecordings && <RecordingPane meeting={meeting} />}
          {tab === "ask" &&
            (brand.assistantChatUrl ? (
              <AskHandoffPane meetingId={meeting.id} chatUrl={brand.assistantChatUrl} name={brand.assistantName} />
            ) : (
              <AskPane meeting={meeting} />
            ))}
        </div>
        {extensions?.panels}
      </div>

      <ShareSheet
        meeting={meeting}
        anchorRef={sheetAnchorRef}
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        authConfigured={authConfigured}
        canChooseAccess={canChooseAccess}
        isOwner={isOwner}
        accessText={accessText}
        orgLabel={orgLabel}
        onSetAccess={setAccess}
        onSetShares={setShares}
      />
      {archiveConfirmOpen && onArchive && (
        <ArchiveMeetingDialog
          title={meeting.title}
          onClose={() => setArchiveConfirmOpen(false)}
          onConfirm={() => onArchive(true)}
        />
      )}
      {deleteOpen && onDelete && (
        <DeleteMeetingDialog
          title={meeting.title}
          onClose={() => setDeleteOpen(false)}
          onConfirm={onDelete}
          onArchiveInstead={
            onArchive && !meeting.archivedAt
              ? async () => {
                  setDeleteOpen(false);
                  await toggleArchive();
                }
              : undefined
          }
        />
      )}
    </main>
  );
}

/**
 * Archive is reversible, but it makes a meeting vanish from the list, so it
 * asks once and says where the meeting went.
 */
/** Where the call happened: its platform, or for an import where the recording came from. */
function placeLabel(m: Pick<Meeting, "source" | "import" | "platform">): string {
  return m.source === "import" && m.import ? `Imported · ${ORIGIN_META[meetingOrigin(m)].label}` : PLATFORM_META[m.platform].label;
}

function ArchiveMeetingDialog({
  title,
  onClose,
  onConfirm,
}: {
  title: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Archive failed");
      toastError("Could not archive the meeting", e);
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose}>
      <DialogContent size="sm" className="fx-dialog-flush">
        <div className="flex items-center justify-between border-b border-border px-4 py-3.5 sm:px-5">
          <DialogTitle className="font-display text-base font-semibold text-foreground">
            Archive this meeting?
          </DialogTitle>
          <IconButton onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </IconButton>
        </div>
        <div className="space-y-2 px-4 py-4 text-sm text-muted sm:px-5">
          <p>
            <span className="font-medium text-foreground">{title || "Untitled meeting"}</span> will be
            hidden from the meeting list. Its transcript, notes and recording are kept. Find it
            under the archive button in the sidebar, and unarchive it any time.
          </p>
          {error && <p className="text-danger">{error}</p>}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3 sm:px-5">
          <Button variant="secondary" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" onClick={confirm} loading={busy} loadingLabel="Archiving…">
            <Archive className="h-4 w-4" />
            Archive
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Delete is permanent — transcript, notes, recording — so it asks once, and
 * offers Archive as the reversible alternative right where the decision is made.
 */
function DeleteMeetingDialog({
  title,
  onClose,
  onConfirm,
  onArchiveInstead,
}: {
  title: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  onArchiveInstead?: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
      toastError("Could not delete the meeting", e);
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose}>
      <DialogContent size="sm" className="fx-dialog-flush">
        <div className="flex items-center justify-between border-b border-border px-4 py-3.5 sm:px-5">
          <DialogTitle className="font-display text-base font-semibold text-foreground">
            Delete this meeting?
          </DialogTitle>
          <IconButton onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </IconButton>
        </div>
        <div className="space-y-2 px-4 py-4 text-sm text-muted sm:px-5">
          <p>
            <span className="font-medium text-foreground">{title || "Untitled meeting"}</span> will be
            removed for everyone, with its transcript, notes and recording. This can&apos;t be undone.
          </p>
          {error && <p className="text-danger">{error}</p>}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3 sm:px-5">
          {onArchiveInstead && (
            <Button variant="ghost" size="sm" onClick={onArchiveInstead} disabled={busy}>
              <Archive className="h-4 w-4" />
              Archive instead
            </Button>
          )}
          <Button variant="secondary" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" size="sm" onClick={confirm} loading={busy} loadingLabel="Deleting…">
            <Trash2 className="h-4 w-4" />
            Delete
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Chat with the meeting — Q&A grounded in its transcript. */
function AskPane({ meeting }: { meeting: Meeting }) {
  // Switching tabs unmounts this pane; sessionStorage keeps the conversation
  // for the browser session so a glance at the transcript doesn't erase it.
  const storageKey = `recall-ask:${meeting.id}`;
  const [messages, setMessages] = useState<AskTurn[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      return JSON.parse(safeSession.get(storageKey) ?? "[]") as AskTurn[];
    } catch {
      return [];
    }
  });
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  // The assistant reply currently streaming in, rendered as the last bubble.
  // Separate from `messages` so partial text never hits sessionStorage.
  const [draft, setDraft] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    safeSession.set(storageKey, JSON.stringify(messages.slice(-40)));
  }, [messages, storageKey]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy, draft]);

  // Autoresize the composer as the user types — capped by max-h-32 which the
  // classList enforces via overflow-y-auto once we exceed it.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  }, [input]);

  const ask = async (q: string) => {
    const question = q.trim();
    if (!question || busy) return;
    setInput("");
    const history = messages.slice(-8);
    setMessages((m) => [...m, { role: "user", content: question }]);
    setBusy(true);
    try {
      let acc = "";
      const answer = await api.ask(meeting.id, question, history, (delta) => {
        acc += delta;
        setDraft(acc);
      });
      setMessages((m) => [...m, { role: "assistant", content: answer }]);
    } catch (e) {
      setMessages((m) => [
        ...m,
        { role: "assistant", content: e instanceof Error ? e.message : "Something went wrong." },
      ]);
    } finally {
      setDraft(null);
      setBusy(false);
    }
  };

  if (meeting.transcript.length === 0) {
    return (
      <Empty
        text="Ask questions once the meeting has a transcript. The bot captures it as people speak."
      />
    );
  }

  const suggestions = ["What were the key decisions?", "What are my action items?", "Summarize this meeting"];

  return (
    <div className="flex h-full flex-col px-4 py-4 sm:px-7 sm:py-6 lg:px-10">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-accent-soft">
              <MessageSquare className="h-5 w-5 text-accent" />
            </div>
            <p className="max-w-[260px] text-sm leading-relaxed text-muted">
              Ask anything about this meeting. Answers come straight from the transcript.
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-1.5">
              {suggestions.map((s) => (
                <button
                  key={s}
                  onClick={() => ask(s)}
                  className="fx-press inline-flex items-center gap-1 rounded-full border border-border bg-surface-2 px-2.5 py-1 text-xs text-foreground/80 hover:border-accent/40 hover:bg-accent-soft hover:text-accent-ink"
                >
                  <Icon name="sparkles" className="h-3 w-3" />
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg, i) => (
            <div key={i} className={cn("flex", msg.role === "user" ? "justify-end" : "justify-start")}>
              <div
                className={cn(
                  "max-w-[85%] rounded-2xl px-3.5 py-2 text-sm leading-relaxed",
                  msg.role === "user" ? "bg-accent-hover text-accent-foreground" : "bg-surface-2 text-foreground/90"
                )}
              >
                {msg.role === "assistant" ? <Markdown source={msg.content} /> : msg.content}
              </div>
            </div>
          ))
        )}
        {draft !== null && (
          <div className="flex justify-start">
            <div className="max-w-[85%] rounded-2xl bg-surface-2 px-3.5 py-2 text-sm leading-relaxed text-foreground/90">
              <Markdown source={draft} />
            </div>
          </div>
        )}
        {busy && draft === null && (
          <div className="flex justify-start">
            <div className="rounded-2xl bg-surface-2 px-3.5 py-2 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>
      <div className="mt-3 flex items-end gap-2">
        <textarea
          ref={textareaRef}
          rows={1}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              ask(input);
            }
          }}
          placeholder="Ask about this meeting…"
          aria-label="Ask about this meeting"
          title="Enter to send, Shift+Enter for newline"
          className="max-h-32 min-h-[40px] flex-1 resize-none overflow-y-auto rounded-lg border border-border bg-surface-2 px-3.5 py-2 text-sm leading-relaxed text-foreground outline-none focus:border-border-strong focus:ring-2 focus:ring-focus-ring"
        />
        <IconButton variant="primary" aria-label="Send" onClick={() => ask(input)} disabled={busy || !input.trim()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </IconButton>
      </div>
    </div>
  );
}

/**
 * The two answers this meeting can have, in the order they are offered.
 *
 * An array and not a boolean, and a radiogroup and not a switch, because the
 * list is the thing that changes next: "Specific people" is a third entry
 * here and nothing else — no new control, no re-plumbing of the sheet. A
 * switch would have to be torn out to grow a third state, which is how the
 * previous version of this surface ended up as a switch whose "off" position
 * silently meant three different things.
 *
 * Labels come from `accessLabel`, so the sheet, the header line and the new-
 * meeting dialog cannot drift into saying different words for one state.
 */
const ACCESS_ICONS: Readonly<Record<MeetingVisibility, typeof Globe>> = {
  org: Globe,
  admins: ShieldCheck,
  private: Lock,
};

/**
 * Zone 1's rows: the whole shared ladder, in the shared order, described in
 * the shared words. Labels stay `accessLabel` (the product voice that names
 * the audience); the one-line hints are `VISIBILITY_COPY[..].blurb`, so the
 * sheet can never claim something the predicate doesn't enforce. The two
 * hard-coded rows this replaces did both: they omitted the middle rung — a
 * level the org default can land meetings on — and their private hint said
 * people on the call couldn't open it, which `canView`'s participant arm has
 * never been true of.
 */
const ACCESS_CHOICES: readonly {
  id: MeetingVisibility;
  icon: typeof Globe;
  hint: string;
}[] = VISIBILITY_ORDER.map((v) => ({
  id: v,
  icon: ACCESS_ICONS[v],
  hint: VISIBILITY_COPY[v].blurb,
}));

/**
 * The share sheet, in fenced zones.
 *
 * Zone 1 — who can see this. Absent, not disabled, when there is nothing to
 * decide: a single-tenant install has one human and no audience to choose
 * between, and a reader who doesn't own the meeting gets the sentence in
 * zone 1's place rather than controls that reject them on click.
 *
 * Zone 2 — the two arms the ladder doesn't carry: per-person shares ("Shared
 * with", an org member or any outside email address) and link sharing.
 * Owner-only, like changing the level — a reader who was shared in can open
 * the meeting but never re-share it or mint links.
 *
 * Zone 3 — send a copy: email, clipboard, file. Fenced off by a rule and its
 * own heading because these two used to share one flat list, where reaching
 * for "share the notes" could hand the whole meeting to the org. The subtext
 * says the quiet part out loud: a copy grants nobody anything.
 */
function ShareSheet({
  meeting,
  anchorRef,
  open,
  onClose,
  authConfigured,
  canChooseAccess,
  isOwner,
  accessText,
  orgLabel,
  onSetAccess,
  onSetShares,
}: {
  meeting: Meeting;
  anchorRef: React.RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  authConfigured: boolean;
  canChooseAccess: boolean;
  isOwner: boolean;
  accessText: string;
  orgLabel: string;
  onSetAccess: (next: MeetingVisibility) => void;
  onSetShares: (next: string[]) => void;
}) {
  const { status: copiedStatus, copy: copyToClipboard } = useCopy();
  const copied = copiedStatus === "copied";
  const current = visibilityOf(meeting);
  const choiceRefs = useRef<Partial<Record<MeetingVisibility, HTMLButtonElement | null>>>({});

  // WAI-ARIA's radiogroup: focus follows selection, or the focused row and the
  // checked row drift apart and the announced state stops matching the caret.
  const cycle = (dir: 1 | -1) => {
    const idx = ACCESS_CHOICES.findIndex((c) => c.id === current);
    const next = ACCESS_CHOICES[(idx + dir + ACCESS_CHOICES.length) % ACCESS_CHOICES.length];
    onSetAccess(next.id);
    requestAnimationFrame(() => choiceRefs.current[next.id]?.focus());
  };

  const copy = async () => {
    await copyToClipboard(meetingToMarkdown(meeting));
  };

  const download = () => {
    const blob = new Blob([meetingToMarkdown(meeting)], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slugifyTitle(meeting.title)}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const itemClass =
    "fx-press flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm font-medium text-foreground hover:bg-surface-2 outline-none focus-visible:ring-2 focus-visible:ring-focus-ring";
  // House mono micro-label register (Fragment Mono 400 — its only weight).
  const zoneLabelClass =
    "mb-1.5 block font-mono text-xs uppercase tracking-widest text-muted-foreground";

  return (
    <Popover anchorRef={anchorRef} open={open} onOpenChange={(next) => !next && onClose()}>
      <PopoverContent align="end" aria-label="Sharing" className="w-[380px] p-3 sm:p-4">
        {/* Fills the panel at every width. A fixed 272px column inside the
            380px panel left a dead strip down its right-hand side. */}
        <div className="w-full">
          {/* Zone 1 — who can see this. */}
          {canChooseAccess ? (
            <fieldset
              role="radiogroup"
              aria-label="Who can see this"
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowRight") {
                  e.preventDefault();
                  cycle(1);
                } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
                  e.preventDefault();
                  cycle(-1);
                }
              }}
              className="border-0 p-0"
            >
              <legend className={zoneLabelClass}>Who can see this</legend>
              <div className="flex flex-col gap-1">
                {ACCESS_CHOICES.map((c) => {
                  const selected = current === c.id;
                  const Icon = c.icon;
                  return (
                    <button
                      key={c.id}
                      ref={(el) => {
                        choiceRefs.current[c.id] = el;
                      }}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      tabIndex={selected ? 0 : -1}
                      onClick={() => onSetAccess(c.id)}
                      className={cn(
                        "fx-press flex w-full items-start gap-2.5 rounded-md border px-2.5 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
                        // Selection is carried by the row's own border and fill
                        // plus the check mark — never by the focus indicator,
                        // which can be on this same row at the same time.
                        selected
                          ? "border-accent bg-accent-soft"
                          : "border-transparent hover:bg-surface-2",
                      )}
                    >
                      <Icon
                        className={cn(
                          "mt-0.5 h-4 w-4 shrink-0",
                          selected ? "text-accent" : "text-muted",
                        )}
                      />
                      <span className="min-w-0 flex-1">
                        <span
                          className={cn(
                            "block text-sm font-medium",
                            selected ? "text-accent-ink" : "text-foreground",
                          )}
                        >
                          {accessLabel(c.id, orgLabel)}
                        </span>
                        <span className="mt-0.5 block text-xs leading-snug text-muted">
                          {c.hint}
                        </span>
                      </span>
                      {selected && (
                        <Check aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                      )}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          ) : authConfigured ? (
            // Not this reader's meeting. A sentence, not disabled controls: a
            // dimmed chooser invites a click and then refuses it.
            <div className="px-0.5">
              <span className={zoneLabelClass}>Who can see this</span>
              <p className="flex items-start gap-2 text-xs leading-snug text-muted">
                {(() => {
                  const Icon = ACCESS_ICONS[current];
                  return <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />;
                })()}
                <span>
                  {accessText}. Only the person who set this meeting up can change that.
                </span>
              </p>
            </div>
          ) : null}

          {/* Zone 2 — per-person shares and link sharing. Owner-only: a reader who
              was shared in can open the meeting but cannot re-share or mint links. */}
          {isOwner && (
            <>
              <div aria-hidden="true" className="my-2.5 h-px bg-border" />
              <div className="flex flex-col gap-3">
                <PeopleShareZone
                  meetingId={meeting.id}
                  sharedWith={meeting.sharedWith ?? []}
                  onSetShares={onSetShares}
                />
                <LinkShareZone meetingId={meeting.id} />
              </div>
            </>
          )}

          {(canChooseAccess || authConfigured || isOwner) && (
            <div aria-hidden="true" className="my-2.5 h-px bg-border" />
          )}

          {/* Zone 3 — a copy leaves the app and grants nothing. */}
          <span className={zoneLabelClass}>Send a copy</span>
          <p className="mb-1.5 px-0.5 text-xs leading-snug text-muted">
            A copy is just the notes. It doesn&apos;t let anyone open this meeting here.
          </p>
          <button type="button" className={itemClass} onClick={copy}>
            {copied ? <Check className="h-4 w-4 text-success" /> : <Copy className="h-4 w-4 text-muted" />}
            {copied ? "Copied to clipboard" : "Copy as Markdown"}
          </button>
          <span role="status" aria-live="polite" className="sr-only">
            {copied ? "Copied to clipboard" : ""}
          </span>
          <button type="button" className={itemClass} onClick={download}>
            <Download className="h-4 w-4 text-muted" />
            Download .md
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * N1 — the one time the app asks. A meeting finished, colleagues who have
 * accounts here were on it, and it isn't shared beyond the people in the call.
 *
 * Inline above the notes rather than a toast: it is about the thing on screen,
 * it has to survive being ignored, and it must not steal focus from someone
 * who came here to read. Both answers are final — "No thanks" records that the
 * question was asked, so it is asked exactly once per meeting.
 */
function ShareNudge({
  orgLabel,
  peerCount,
  onShare,
  onDismiss,
}: {
  orgLabel: string;
  peerCount: number;
  onShare: () => void;
  onDismiss: () => void;
}) {
  const org = orgLabel.trim() || "your organization";
  return (
    <div className="shrink-0 border-b border-border bg-accent-soft/50 px-4 py-2.5 sm:px-7">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="flex min-w-0 flex-1 items-center gap-2 text-xs leading-snug text-foreground/90">
          <Users className="h-3.5 w-3.5 shrink-0 text-accent" />
          <span>
            {peerCount === 1 ? "1 person" : `${peerCount} people`} from {org}{" "}
            {peerCount === 1 ? "was" : "were"} in this call. Right now only people who were in
            it can open the notes.
          </span>
        </p>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button variant="secondary" size="sm" onClick={onShare}>
            Share with {org}
          </Button>
          <Button variant="ghost" size="sm" onClick={onDismiss}>
            No thanks
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Render a meeting as a shareable Markdown document. */
function meetingToMarkdown(m: Meeting): string {
  const out: string[] = [`# ${m.title}`, "", `_${placeLabel(m)} · ${relativeDate(m.startedAt)}_`, ""];
  if (m.summary?.tldr) out.push("## TL;DR", m.summary.tldr, "");
  if (m.summary?.actionItems?.length) {
    out.push("## Action items");
    for (const a of m.summary.actionItems) out.push(`- [${a.done ? "x" : " "}] ${a.text}${a.owner ? ` (@${a.owner})` : ""}`);
    out.push("");
  }
  if (m.summary?.decisions?.length) {
    out.push("## Decisions");
    for (const d of m.summary.decisions) out.push(`- ${d}`);
    out.push("");
  }
  const links = meetingSharedLinks(m);
  if (links.length) {
    out.push("## Links shared");
    for (const url of links) out.push(`- ${url}`);
    out.push("");
  }
  const notes = m.enhancedNotes || m.rawNotes.trim();
  if (notes) out.push("## Notes", notes, "");
  if (m.transcript.length) out.push("## Transcript", transcriptToMarkdown(m), "");
  if (m.chatMessages?.length) {
    out.push("## Chat");
    for (const c of m.chatMessages)
      out.push(`- **${c.sender ?? "Participant"}** (${formatTimecode(c.t)}): ${c.text}`);
    out.push("");
  }
  return out.join("\n");
}

/**
 * The whole transcript as one pasteable document.
 *
 * Grouped the same way the pane renders it: one block per speaker turn rather
 * than one line per 15-second ASR fragment, so a pasted transcript reads as a
 * conversation instead of a machine log. Shared by the meeting-level Markdown
 * export and the transcript pane's own copy button — one formatting, so what
 * you paste is the same either way.
 */
function transcriptToMarkdown(m: Meeting): string {
  const index = speakerIndex(m.transcript);
  const inferred = inferredSpeakerLabels(m.transcript);
  return turnsToMarkdown(groupIntoTurns(m.transcript, { index }), (turn) =>
    displayTranscriptSpeaker(m, turn.segments[0], inferred, index),
  );
}

/**
 * Turns → text, the one place the pasted shape is decided. Takes the turns
 * rather than the meeting so the pane can paste exactly the turns it is
 * showing (speaker filter applied) with no second formatting to drift.
 */
function turnsToMarkdown(
  turns: TranscriptTurn[],
  nameOf: (turn: TranscriptTurn) => string,
): string {
  return turns
    .map(
      (turn) =>
        `**${nameOf(turn)}** (${formatTimecode(turn.tStart)}): ${turn.segments
          .map((s) => s.text)
          .join(" ")}`,
    )
    .join("\n\n");
}

/** The in-call chat as the bot captured it (#502) — timeline order, links clickable. */
function ChatPane({ meeting }: { meeting: Meeting }) {
  const messages = meeting.chatMessages ?? [];
  return (
    <div className="h-full overflow-y-auto px-4 py-4 sm:px-7 sm:py-6 lg:px-10">
      <ul className="space-y-3">
        {messages.map((c) => (
          <li key={c.id}>
            <div className="flex items-baseline gap-2">
              <span className="text-sm font-semibold text-foreground">
                {c.sender ?? "Participant"}
              </span>
              <span className="text-xs tabular-nums text-muted-foreground">
                {formatTimecode(c.t)}
              </span>
            </div>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground/90">
              {splitOnUrls(c.text).map((span, i) =>
                span.type === "link" ? (
                  <a
                    key={i}
                    href={span.value}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent-ink underline decoration-accent-ink/40 underline-offset-2 hover:decoration-accent-ink"
                  >
                    {span.value}
                  </a>
                ) : (
                  <span key={i}>{span.value}</span>
                ),
              )}
            </p>
          </li>
        ))}
      </ul>
      <p className="mt-6 text-xs text-muted-foreground">
        Captured from the meeting&apos;s chat panel. Commands to the notetaker and its own
        posts aren&apos;t stored.
      </p>
    </div>
  );
}


function StatusBadge({ meeting }: { meeting: Meeting }) {
  const meta = STATUS_META[meeting.status];
  // Bot present with video off (a quiet live mark) reads apart from the bot
  // rolling (the danger chip with the live mark): a participant needs to see
  // at a glance whether they are being recorded. The live mark is the kit's
  // one (SyncState's breathing ring); the word carries the state.
  const tone = ({
    recording: "danger",
    "in-call": "neutral",
    pending: "warning",
    done: "success",
    error: "danger",
    upcoming: "quiet",
    cancelled: "quiet",
  } as const)[meta.tone];
  const live = meta.tone === "recording" || meta.tone === "in-call";
  return (
    <BrandChip tone={tone} icon={live ? <span className="fx-sync-live" /> : undefined}>
      {meta.label}
    </BrandChip>
  );
}

/**
 * A full-width alert under the header for the states that need the user to act:
 * "waiting to be admitted" (go admit the bot), "failed" (here's why + a fix), and
 * any live state (a way out when the bot wedges — without one the only escape is
 * the worker's own hard cap, hours later).
 */
function StatusBanner({
  meeting,
  canConnectBot,
  onAction,
  busy,
  error,
}: {
  meeting: Meeting;
  /** Signing the bot in is admin-only; a member gets who to ask instead. */
  canConnectBot: boolean;
  onAction: (action: BotAction, opts?: { passcode?: string }) => void;
  busy: boolean;
  error: string | null;
}) {
  const brand = useBrand();
  const live = isActive(meeting.status);
  const failReason = meeting.status === "failed" ? meeting.failureReason?.trim() : undefined;
  // A Meet refusal is the one failure the app can explain better than the
  // worker: it knows whether the bot's Google account is signed in. Ask once
  // per failed meeting; null (unknown / simulated mode) keeps the neutral copy.
  const meetRefusal = meeting.status === "failed" && needsGoogleBotConnection(meeting.platform, failReason);
  const [botConnected, setBotConnected] = useState<boolean | null>(null);
  // The notetaker's sign-in state is the playground operators' business: anyone else's ask is refused (403).
  const installWide = useInstallWide();
  useEffect(() => {
    if (!meetRefusal || !installWide) return;
    let alive = true;
    fetch("/api/connect")
      // A member's answer is a 403 that still says whether the notetaker is signed in (app/api/connect).
      .then((r) => (r.ok || r.status === 403 ? r.json() : null))
      .then((j) => alive && setBotConnected(j && "connected" in j ? Boolean(j.connected) : null))
      .catch(() => alive && setBotConnected(null));
    return () => {
      alive = false;
    };
  }, [meetRefusal, installWide, meeting.id]);

  if (meeting.status === "waiting_admission") {
    // Both guest platforms park the bot somewhere the HOST has to act on, and
    // each calls that place something different. Naming it is the difference
    // between an organizer finding the bot and one hunting for it.
    const teamsLobby = meeting.platform === "teams";
    const zoomWaitingRoom = meeting.platform === "zoom";
    return (
      <div className="shrink-0 px-4 pt-3 sm:px-7">
        <Alert
          size="sm"
          tone="warning"
          icon={<Loader2 className="animate-spin" />}
          title={
            teamsLobby
              ? "Admit the bot from the Teams lobby"
              : zoomWaitingRoom
                ? "Admit the bot from the Zoom waiting room"
                : "Admit the bot in your meeting"
          }
          action={
            <>
              {meeting.meetingUrl && (
                <a
                  href={displayMeetingUrl(meeting.meetingUrl)}
                  target="_blank"
                  rel="noreferrer"
                  className={buttonClass({ size: "sm" })}
                >
                  <ExternalLink aria-hidden="true" /> Open call
                </a>
              )}
              <Button size="sm" onClick={() => onAction("stop")} disabled={busy}>
                <XCircle aria-hidden="true" /> Stop bot
              </Button>
            </>
          }
        >
          {error ??
            (teamsLobby
              ? "Teams holds detected bots in the lobby: an organizer must open it and admit the bot from Suspected threats."
              : zoomWaitingRoom
                ? "Ask the host to admit it from Participants → Waiting Room."
                : `${brand.botName} is waiting for the host to let it in.`)}
        </Alert>
      </div>
    );
  }

  // Any other live state. Split RECORDING from IN-CALL:
  //   • recording → red tint + red dot, "the bot is rolling"
  //   • in_call   → quiet tint + grey dot, "the bot is present but NOT recording"
  //     (someone hit @arctic stop recording, or BOT_RECORD_VIDEO is off)
  //   • scheduled/joining → quiet chrome
  if (live) {
    const isRecording = meeting.status === "recording";
    const inCallQuiet = meeting.status === "in_call";
    return (
      <div className="shrink-0 px-4 pt-3 sm:px-7">
        <Alert
          size="sm"
          tone={isRecording ? "danger" : "plain"}
          live="off"
          role="note"
          icon={isRecording || inCallQuiet ? <span className="fx-sync-live" /> : <Loader2 className="animate-spin" />}
          action={
            <>
              {/* Record toggle: only once the bot is in the call (recording or
                  present-but-not-recording); before that the recorder doesn't
                  exist yet and the control would 409. */}
              {isRecording ? (
                <Button size="sm" variant="danger" onClick={() => onAction("record-stop")} disabled={busy}>
                  <Square aria-hidden="true" /> Stop recording
                </Button>
              ) : (
                inCallQuiet && (
                  <Button size="sm" onClick={() => onAction("record-start")} disabled={busy}>
                    <Circle className="fill-current" aria-hidden="true" /> Record
                  </Button>
                )
              )}
              {/* Not while the bot is still knocking: a rejoin withdraws the knock,
                  and Meet stops admitting a bot that keeps doing that
                  (lib/knock-guard.ts). Stop bot stays for a join that is truly stuck. */}
              {!redispatchBlock(meeting, Date.now()) && (
                <Button size="sm" variant="ghost" onClick={() => onAction("rejoin")} disabled={busy}>
                  <RotateCw className={cn(busy && "animate-spin")} aria-hidden="true" /> Rejoin
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => onAction("stop")} disabled={busy}>
                <XCircle aria-hidden="true" /> Stop bot
              </Button>
            </>
          }
        >
          {/* The pane's own words for each live state. Building a sentence out
              of the badge label read "Arctic Notetaker is bot sent." */}
          {error ?? liveLabel(meeting.status)}
          {meeting.recordingNotice === "not_delivered" && (
            <span className="mt-1 flex items-center gap-1.5">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              The recording notice couldn&apos;t be posted in the chat. Tell everyone the call is recorded.
            </span>
          )}
        </Alert>
      </div>
    );
  }

  if (meeting.status === "failed") {
    const reason = failReason;
    // Auth/sign-in failures get a one-click path to fix the root cause. Match the
    // specific refusal signature the worker sends, NOT broad keywords — a
    // bad-link failure must not send the user to re-connect the account. Offer
    // the sign-in unless the account is known to be connected already.
    // A worker that saw the bot signed out outranks the stored session, which
    // can still read as connected from cookies Google has already revoked.
    const botSignedOut = /Google account is signed out/i.test(reason ?? "");
    const needsAuth = meetRefusal && (botConnected !== true || botSignedOut);
    const admissionTimeout = isHostAdmissionTimeout(meeting.platform, reason);
    const passcodeNeeded = isZoomPasscodeFailure(meeting.platform, reason);
    const zoomSignIn = isZoomSignInRequired(meeting.platform, reason);
    const teamsSignIn = isTeamsSignInRequired(meeting.platform, reason);
    return (
      <div className="shrink-0 px-4 pt-3 sm:px-7">
        <Alert
          size="sm"
          tone={admissionTimeout ? "warning" : "danger"}
          title={
            admissionTimeout
              ? "Nobody admitted the bot."
              : zoomSignIn
                ? "Zoom only admits signed-in users."
                : teamsSignIn
                  ? "Teams asked the bot to sign in."
                  : passcodeNeeded
                    ? "Zoom needs the meeting passcode."
                    : "The bot couldn't join."
          }
          action={
            <>
              {needsAuth && canConnectBot && (
                <a href={withBasePath("/connect")} className={buttonClass({ size: "sm" })}>
                  <ShieldCheck aria-hidden="true" /> Sign in bot account
                </a>
              )}
              {zoomSignIn && canConnectBot && (
                <a href={withBasePath("/connect?account=zoom")} className={buttonClass({ size: "sm" })}>
                  <ShieldCheck aria-hidden="true" /> Sign bot into Zoom
                </a>
              )}
              {teamsSignIn && canConnectBot && (
                <a href={withBasePath("/connect?account=teams")} className={buttonClass({ size: "sm" })}>
                  <ShieldCheck aria-hidden="true" /> Sign bot into Teams
                </a>
              )}
              {passcodeNeeded && (
                <ZoomPasscodeForm busy={busy} onSubmit={(passcode) => onAction("rejoin", { passcode })} />
              )}
              {/* Most failures are transient (an ended call, a knock nobody
                  answered, a wedged join), so the first thing to try is simply
                  going again. */}
              <Button size="sm" onClick={() => onAction("rejoin")} disabled={busy}>
                <RotateCw className={cn(busy && "animate-spin")} aria-hidden="true" /> Try again
              </Button>
            </>
          }
        >
          {error ??
            (meetRefusal ? meetRefusalMessage(botConnected, failReason) : reason) ??
            (meeting.platform === "google_meet"
              ? "No reason reported. Try rejoining; if it fails again, check that the bot account is connected."
              : "No reason reported. Try rejoining; if it fails again, check the meeting link and host settings.")}
          {(needsAuth || zoomSignIn || teamsSignIn) && !canConnectBot && (
            <span className="mt-1 block">{botSignInMemberHint(meeting.platform)}</span>
          )}
        </Alert>
      </div>
    );
  }

  return null;
}

/**
 * The passcode Zoom wanted, typed in place. A link's `pwd` is an encoded token,
 * not this number, so the invite's "Passcode: …" line is what goes here.
 */
function ZoomPasscodeForm({
  busy,
  onSubmit,
}: {
  busy: boolean;
  onSubmit: (passcode: string) => void;
}) {
  const [passcode, setPasscode] = useState("");
  const value = passcode.trim();
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (value && !busy) onSubmit(value);
      }}
    >
      <Input
        size="sm"
        value={passcode}
        onValueChange={setPasscode}
        placeholder="Meeting passcode"
        aria-label="Zoom meeting passcode"
        autoComplete="off"
        spellCheck={false}
        maxLength={64}
        className="w-40"
      />
      <Button type="submit" size="sm" disabled={busy || !value}>
        Join with passcode
      </Button>
    </form>
  );
}

/** Honest live-status label above the notes — never "in the call" while joining. */
function liveLabel(status: Meeting["status"]): string {
  switch (status) {
    case "scheduled":
      return "Sending the bot…";
    case "joining":
      return "Bot is joining…";
    case "waiting_admission":
      return "Waiting to be admitted…";
    case "recording":
      return "Recording";
    case "in_call":
      return "In call (not recording)";
    default:
      return "Bot is in the call";
  }
}

/**
 * The meeting's first tab: the live conversation while the call runs, the
 * enhanced write-up once there is one.
 */
function EnhancedPane({
  meeting,
  enhancing,
  live,
  onEnhance,
  onRedact,
}: {
  meeting: Meeting;
  enhancing: boolean;
  live: boolean;
  onEnhance?: () => void;
  onRedact?: (edit: Redaction) => Promise<void>;
}) {
  const showLiveStream = live && !enhancing && !meeting.enhancedNotes;
  return (
    <div className="flex h-full min-h-0 flex-col bg-surface/40">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-5 sm:px-6 sm:pb-6">
        {enhancing ? (
          <EnhancingSkeleton />
        ) : meeting.enhancedNotes ? (
          <div>
            {/* Machine-written, so it says so (canon 7.6): who wrote it,
                then what from. The notes carry no time of their own. */}
            {/* A playground sample was written by hand, not enhanced from a call. */}
            {isSampleMeeting(meeting.id) ? (
              <MachineLine by="Sample notes" className="mb-4">
                Written as an example, not from a real call
              </MachineLine>
            ) : (
              <MachineLine by="Machine generated" className="mb-4">
                Enhanced from your notes and the transcript
              </MachineLine>
            )}
            <Markdown
              source={meeting.enhancedNotes}
              onRemoveLine={onRedact ? (line, text) => onRedact({ target: "notes", line, text }) : undefined}
            />
          </div>
        ) : showLiveStream ? (
          // Mid-call there is nothing to enhance yet and the button below is
          // disabled anyway, so the pane carries the conversation instead of
          // a description of what it will hold later.
          <LiveTranscriptStream meeting={meeting} />
        ) : (
          // The library's empty state (its fox asleep) rather than a
          // sparkles mark in the accent wash: the accent is never a machine
          // and never a status (canon 6).
          <div className="flex h-full flex-col items-center justify-center">
            <EmptyState
              bare
              title="No enhanced notes yet"
              hint="The bot captures the transcript; Enhance turns it into structured notes."
              action={
                onEnhance && (
                  <Button variant="secondary" size="sm" onClick={onEnhance} disabled={enhancing || live}>
                    <Icon name="sparkles" className="h-4 w-4" />
                    Enhance now
                  </Button>
                )
              }
            >
              {meeting.enhancement?.state === "failed" && meeting.enhancement.error && (
                <p className="mt-2 max-w-[230px] text-xs leading-relaxed text-danger">
                  {meeting.enhancement.error}
                  {meeting.enhancement.adminUsageUrl && (
                    <>
                      {" "}
                      <a
                        href={meeting.enhancement.adminUsageUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="underline underline-offset-2"
                      >
                        Open Codefox Admin → Usage
                      </a>
                    </>
                  )}
                </p>
              )}
            </EmptyState>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The right pane during a live call.
 *
 * Before this, the two-column split only became the product AFTER the meeting:
 * while a call was actually running the right half showed a sparkles icon,
 * copy about what would eventually appear, and an Enhance button that is
 * disabled precisely while `live`. The transcript was streaming the whole time,
 * one tab away.
 *
 * So during a call the split now reads "your notes | what is being said", and
 * afterwards "your notes | enhanced". PRODUCT.md's second principle asks for
 * live status to be content rather than chrome; this is that principle applied
 * to the surface it calls the hero.
 *
 * Deliberately NOT the Transcript tab. That pane owns search, speaker filters,
 * renaming, per-turn copy and deep links — a reader's tool. This is a glance
 * surface for someone typing notes with one eye on it, so it carries speaker,
 * text, and nothing else. Same speaker hue (`hueFor` the speaker key) and the
 * same turn grouping, so a speaker looks the same in both places.
 */
function LiveTranscriptStream({ meeting }: { meeting: Meeting }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  // The org glossary's known mishearings, corrected on screen only.
  const fixSpelling = useGlossaryFix(meeting.id);
  // Follow the live edge only while the reader is already at the bottom —
  // the same courtesy TranscriptPane documents. Scrolling up to re-read
  // something must not be undone by the next segment landing.
  const [atBottom, setAtBottom] = useState(true);

  const index = useMemo(() => speakerIndex(meeting.transcript), [meeting.transcript]);
  const turns = useMemo(
    () => groupIntoTurns(meeting.transcript, { index }),
    [meeting.transcript, index],
  );
  const inferred = useMemo(
    () => inferredSpeakerLabels(meeting.transcript),
    [meeting.transcript],
  );

  useEffect(() => {
    if (!atBottom) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns.length, atBottom]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 48);
  };

  if (turns.length === 0) {
    return (
      <Empty
        moment="waiting"
        text="Listening. What people say appears here as it is transcribed, and your notes stay on the left."
      />
    );
  }

  return (
    <div ref={scrollRef} onScroll={onScroll} className="h-full overflow-y-auto">
      {/* Keyed on the turn id, which is stable across appends, so an arriving
          segment extends the last turn in place. */}
      <Transcript aria-label="Live transcript" empty={null}>
        {turns.map((turn) => {
          const name = displayTranscriptSpeaker(meeting, turn.segments[0], inferred, index);
          return (
            <Utterance key={turn.id} at={turn.tStart} speaker={{ id: turn.key, name, hue: hueFor(turn.key) }}>
              {fixSpelling(turn.segments.map((seg) => seg.text).join(" "))}
            </Utterance>
          );
        })}
      </Transcript>
    </div>
  );
}

function EnhancingSkeleton() {
  return <SkeletonText lines={6} />;
}

function SummaryPane({
  meeting,
  onChange,
  onRedact,
  meetings,
  viewerEmail,
}: {
  meeting: Meeting;
  onChange: (m: Meeting) => void;
  onRedact?: (edit: Redaction) => Promise<void>;
  meetings: readonly Meeting[];
  viewerEmail?: string | null;
}) {
  const s = meeting.summary;
  if (!s) {
    // Attendance is derived from the roster, not the AI summary — so surface it
    // even before Enhance has run, above the empty-summary prompt.
    if (!hasAttendanceData(meeting)) {
      return (
        <Empty
          text="No summary yet. Hit Enhance to generate a TL;DR, decisions, and action items."
        />
      );
    }
    return (
      <div className="h-full overflow-y-auto px-4 py-4 sm:px-7 sm:py-6 lg:px-10">
        <AttendancePanel meeting={meeting} />
        <p className="mt-6 text-sm text-muted">
          No summary yet. Hit Enhance to generate a TL;DR, decisions, and action items.
        </p>
      </div>
    );
  }

  const toggle = (id: string) => {
    onChange({
      ...meeting,
      summary: {
        ...s,
        actionItems: s.actionItems.map((a) => (a.id === id ? { ...a, done: !a.done } : a)),
      },
    });
  };

  // A face only for an owner the recap matched to an invitee by email.
  const ownerImage = (email?: string) => {
    const want = email?.toLowerCase();
    return want ? meeting.invitedAttendees?.find((i) => i.email.toLowerCase() === want)?.image : undefined;
  };

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto px-4 py-4 sm:px-7 sm:py-6 lg:px-10">
      {s.tldr && (
        <section className="group/line">
          <SectionHead
            as="h3"
            title="TL;DR"
            actions={
              onRedact && (
                <RemovePart
                  label="the TL;DR"
                  revealClass="group-hover/line:opacity-100"
                  onRemove={() => onRedact({ target: "summary", field: "tldr" })}
                />
              )
            }
          />
          <Card className="mt-2">
            <CardBody>
              <p>{s.tldr}</p>
            </CardBody>
          </Card>
        </section>
      )}

      <CommitmentsCard meeting={meeting} meetings={meetings} viewerEmail={viewerEmail} />

      {s.actionItems.length > 0 && (
        <section>
          <SectionHead as="h3" title="Action items" count={s.actionItems.length} />
          <ul className="mt-2 flex flex-col gap-2">
            {s.actionItems.map((a) => (
              <li key={a.id} className="group/line flex items-start gap-2">
                <Checkbox
                  checked={!!a.done}
                  onCheckedChange={() => toggle(a.id)}
                  label={
                    <>
                      <span className={cn(a.done && "line-through")}>{a.text}</span>
                      {a.owner && (
                        <Person name={a.owner} image={ownerImage(a.ownerEmail)} size="xs" className="ml-2" />
                      )}
                      {a.due && <span className="ml-2 whitespace-nowrap text-muted">{dueWords(a.due, a.dueKind)}</span>}
                    </>
                  }
                />
                {onRedact && (
                  <RemovePart
                    label="this action item"
                    revealClass="group-hover/line:opacity-100"
                    onRemove={() => onRedact({ target: "summary", field: "actionItems", id: a.id })}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {s.decisions.length > 0 && (
        <section>
          <SectionHead as="h3" title="Decisions" count={s.decisions.length} />
          <ul className="mt-2 flex flex-col gap-1.5">
            {s.decisions.map((d, i) => (
              <li key={i} className="group/line flex gap-2">
                <Icon name="check" className="mt-1 h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
                <span>{d}</span>
                {onRedact && (
                  <RemovePart
                    label="this decision"
                    revealClass="group-hover/line:opacity-100"
                    onRemove={() => onRedact({ target: "summary", field: "decisions", index: i, text: d })}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {s.topics.length > 0 && (
        <section>
          <SectionHead as="h3" title="Topics" />
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {s.topics.map((t, i) => (
              <li key={i} className="group/line inline-flex items-center gap-1">
                <Tag>{t}</Tag>
                {onRedact && (
                  <RemovePart
                    label={`the topic ${t}`}
                    revealClass="group-hover/line:opacity-100"
                    onRemove={() => onRedact({ target: "summary", field: "topics", index: i, text: t })}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* The recap leads: who turned up is worth knowing, but it is not what
          anybody opens a summary to read, and on a phone it pushed the TL;DR
          below the fold. */}
      <AttendancePanel meeting={meeting} />
    </div>
  );
}

/** Per-turn action: shown on the turn's hover, and always on focus. */
const TURN_ACTION_CLASS = "opacity-0 focus-visible:opacity-100 group-hover/turn:opacity-100";

/**
 * Highlight every occurrence of `q` in a turn's text, marking the one at
 * `activeOffset` distinctly so "which match am I on" is visible rather than
 * implied by the counter. With `marks` (the stored corrections' spans,
 * lib/corrections-view.ts) the corrected words are drawn as undo buttons and
 * the search marks render only where a correction is not: the correction's
 * own replacement owns its span.
 */
function Highlighted({
  text,
  q,
  activeOffset,
  marks = [],
  onUndo,
}: {
  text: string;
  q: string;
  activeOffset: number | null;
  marks?: CorrectionMark[];
  onUndo?: (correctionId: string) => void;
}) {
  if (marks.length === 0) {
    if (!q) return <>{text}</>;
    const lower = text.toLowerCase();
    const needle = q.toLowerCase();
    const out: React.ReactNode[] = [];
    let from = 0;
    for (;;) {
      const at = lower.indexOf(needle, from);
      if (at === -1) break;
      if (at > from) out.push(text.slice(from, at));
      out.push(
        <mark
          key={at}
          data-offset={at}
          className={cn(
            "rounded-[3px] px-0.5",
            // Inactive hits are the SOLID --warning fill with --background text.
            // Hit text is reading text, so it owes 4.5:1: solid it measures
            // 5.63:1 light / 8.40:1 dark. The fill used to be faded to 70%,
            // which composited to 3.06:1 on the light theme, under even the
            // non-text floor (lib/wcag.ts compositeOver is the arithmetic).
            // The ring is the whole signal for WHICH hit is active, not
            // decoration: the active hit's --accent fill against the other
            // hits' --warning fill is 1.26:1 light / 1.03:1 dark, so fill alone
            // does not say which hit you are on. It used to be drawn in
            // --accent, the same colour as the fill it surrounds, and 2.79:1
            // once a hit lands on --surface-2. --selected clears 3:1 on every
            // surface, so it no longer depends on the offset landing on
            // --background. The offset itself stays: it is what separates the
            // ring from the fill (--selected on --accent is only 1.31:1 in dark).
            at === activeOffset
              ? "bg-accent text-accent-foreground ring-2 ring-selected ring-offset-1 ring-offset-background"
              : "bg-warning text-background",
          )}
        >
          {text.slice(at, at + needle.length)}
        </mark>,
      );
      from = at + needle.length;
    }
    if (!out.length) return <>{text}</>;
    if (from < text.length) out.push(text.slice(from));
    return <>{out}</>;
  }

  // The corrected view: cut the text at every correction and search span, and
  // render each slice as itself, a search mark, or an undo button for the
  // correction that owns it. A query overlapping a correction lights up only
  // around it: the replacement, not the query, owns that span.
  const cuts = new Set<number>([0, text.length]);
  for (const m of marks) {
    cuts.add(m.start);
    cuts.add(m.end);
  }
  const hits: Array<[number, number]> = [];
  if (q) {
    const lower = text.toLowerCase();
    const needle = q.toLowerCase();
    let from = 0;
    for (;;) {
      const at = lower.indexOf(needle, from);
      if (at === -1) break;
      const end = at + needle.length;
      if (!marks.some((m) => at < m.end && end > m.start)) {
        hits.push([at, end]);
        cuts.add(at);
        cuts.add(end);
      }
      from = at + needle.length;
    }
  }
  const bounds = [...cuts].sort((a, b) => a - b);
  const out: React.ReactNode[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const from = bounds[i];
    const to = bounds[i + 1];
    if (to <= from) continue;
    const correction = marks.find((m) => m.start <= from && to <= m.end);
    if (correction) {
      out.push(
        <button
          key={`c${from}`}
          type="button"
          onClick={() => onUndo?.(correction.correctionId)}
          title={`Heard as "${correction.original}"; click to undo the correction`}
          aria-label={`Corrected from "${correction.original}" to "${text.slice(from, to)}". Activate to undo.`}
          className="rounded underline decoration-dotted decoration-border-strong underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          {text.slice(from, to)}
        </button>,
      );
      continue;
    }
    const hit = hits.find(([s, e]) => s <= from && to <= e);
    if (hit) {
      out.push(
        <mark
          key={`q${hit[0]}`}
          data-offset={hit[0]}
          className={cn(
            "rounded-[3px] px-0.5",
            hit[0] === activeOffset
              ? "bg-accent text-accent-foreground ring-2 ring-selected ring-offset-1 ring-offset-background"
              : "bg-warning text-background",
          )}
        >
          {text.slice(from, to)}
        </mark>,
      );
      continue;
    }
    out.push(text.slice(from, to));
  }
  return <>{out}</>;
}

/**
 * One speaker's turn — the whole run of consecutive fragments they spoke,
 * rendered as a single block instead of one row per 15-second ASR chunk.
 *
 * Memoized with an explicit comparator because `groupIntoTurns` necessarily
 * returns fresh objects whenever the transcript changes, so identity alone
 * would never match. Comparing the fields that actually affect the output means
 * an incoming segment re-renders only the turn it extends, rather than every
 * turn in the meeting — that is what takes the per-utterance cost from O(n)
 * back to O(1).
 */
/** One chip per distinct label among a turn's sources; the two speech-to-text titles join. */
function sourceChips(sources: TranscriptTurn["sources"]): { label: string; title: string; captions: boolean }[] {
  const byLabel = new Map<string, { label: string; title: string; captions: boolean }>();
  for (const source of sources) {
    const copy = TRANSCRIPT_SOURCE_COPY[source];
    const prior = byLabel.get(copy.label);
    byLabel.set(copy.label, prior ? { ...prior, title: `${prior.title}. ${copy.title}` } : { ...copy });
  }
  return [...byLabel.values()];
}

/**
 * A turn's words: one paragraph over the joined text, not one span per ASR
 * fragment, so a phrase straddling a 15-second chunk boundary is findable.
 * Memoised on what it draws: groupIntoTurns hands back fresh objects on every
 * transcript change, and an append must not redraw every turn's highlights.
 */
const TurnText = memo(function TurnText({
  text,
  query,
  activeOffset,
  marks,
  onUndo,
}: {
  text: string;
  query: string;
  activeOffset: number | null;
  /** The stored corrections' spans inside `text` (lib/corrections-view.ts). */
  marks: CorrectionMark[];
  onUndo?: (correctionId: string) => void;
}) {
  return <Highlighted text={text} q={query} activeOffset={activeOffset} marks={marks} onUndo={onUndo} />;
});

/**
 * What follows a speaker's name on a turn: whether they talked over the
 * previous person, where the words came from, and the turn's actions (copy,
 * copy a link, remove). Reachable by keyboard: focus shows the actions.
 */
function TurnAside({
  turn,
  displayName,
  onCopy,
  onCopyLink,
  copiedMode,
  onRemove,
}: {
  turn: TranscriptTurn;
  displayName: string;
  onCopy: (turnId: string) => void;
  onCopyLink: (turnId: string) => void;
  copiedMode: "text" | "link" | null;
  /** Owner-only, finished meetings only (beta). Absent hides the control. */
  onRemove?: (turnId: string) => Promise<void>;
}) {
  return (
    <>
      {turn.overlapsPrevious && (
        <span className="text-muted" title="Started while the previous person was still talking">
          overlapping
        </span>
      )}
      {sourceChips(turn.sources).map((chip) => (
        <BrandChip key={chip.label} size="sm" tone={chip.captions ? "info" : "quiet"} title={chip.title} data-source={chip.label}>
          {chip.label}
        </BrandChip>
      ))}
      <IconButton onClick={() => onCopy(turn.id)} aria-label={`Copy ${displayName}'s remark`} className={TURN_ACTION_CLASS}>
        {copiedMode === "text" ? <Check className="text-success" /> : <Copy />}
      </IconButton>
      <IconButton onClick={() => onCopyLink(turn.id)} aria-label={`Copy a link to ${displayName}'s remark`} className={TURN_ACTION_CLASS}>
        {copiedMode === "link" ? <Check className="text-success" /> : <Link2 />}
      </IconButton>
      {onRemove && (
        <RemovePart label={`${displayName}'s remark`} revealClass="group-hover/turn:opacity-100" onRemove={() => onRemove(turn.id)} />
      )}
    </>
  );
}

/**
 * How this transcript is held at rest, read from its rows (lib/transcript-
 * protection.ts), so it can only claim what the database actually shows.
 * Refetched when the meeting changes status: a live call's lines are sealed as
 * they arrive, and the sweep catches older ones up. Draws nothing until it
 * knows, and nothing for a meeting with no stored lines.
 */
function TranscriptProtectionBadge({ meetingId, status }: { meetingId: string; status: Meeting["status"] }) {
  const [info, setInfo] = useState<{ state: TranscriptProtectionState; lines: number; sealed: number } | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .transcriptProtection(meetingId)
      .then((r) => alive && setInfo(r))
      .catch(() => alive && setInfo(null));
    return () => {
      alive = false;
    };
  }, [meetingId, status]);

  if (!info || info.state === "none") return null;
  const view = {
    encrypted: { icon: ShieldCheck, label: "Encrypted", tone: "text-success", title: "Encrypted at rest" },
    sealing: { icon: Lock, label: "Encrypting", tone: "text-muted-foreground", title: "Being encrypted" },
    off: { icon: ShieldAlert, label: "Not encrypted", tone: "text-warning", title: "Not encrypted" },
  }[info.state];
  const Icon = view.icon;

  return (
    <Popover>
      <PopoverTrigger
        className={cn(buttonClass({ variant: "ghost", size: "sm" }), view.tone)}
        aria-label={`Transcript: ${view.title}`}
      >
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        <span className="hidden sm:inline">{view.label}</span>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label={view.title} className="w-[320px] p-3 text-xs leading-relaxed">
        <p className="mb-1.5 font-medium text-foreground">{view.title}</p>
        {info.state === "encrypted" && (
          <p className="text-muted-foreground">
            All {info.lines} lines of this transcript are stored encrypted (AES-256-GCM), with a key this Arctic
            server holds outside the database. A copy or backup of the database does not contain what was said.
          </p>
        )}
        {info.state === "sealing" && (
          <p className="text-muted-foreground">
            {info.sealed} of {info.lines} lines are encrypted. The rest were saved before encryption was switched
            on, and Arctic is encrypting them in the background.
          </p>
        )}
        {info.state === "off" && (
          <p className="text-muted-foreground">
            This server has no encryption key configured, so the transcript is stored as plain text. An
            someone who can manage Arctic can fix this.
          </p>
        )}
        {info.state !== "off" && (
          <p className="mt-2 text-muted-foreground">
            Encrypted at rest, not end-to-end: Arctic decrypts it to show it to people who can see this meeting.
            The title, AI notes and summary, chat, speaker names, attendees and recording are not covered.
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** One shared empty marks array, so unmarked turns keep the memoized block's
 * O(1) append: identity, not emptiness, is what the comparator checks. */
const EMPTY_MARKS: CorrectionMark[] = [];

export function TranscriptPane({
  meeting,
  live,
  onChange,
  onRedact,
  canManage = true,
}: {
  meeting: Meeting;
  live: boolean;
  onChange: (m: Meeting) => void;
  onRedact?: (edit: Redaction) => Promise<void>;
  /** Undoing a correction is the owner's (the route 403s anyone else), so a viewer is not offered it. */
  canManage?: boolean;
}) {
  const brand = useBrand();
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const anchorRef = useRef<HTMLElement | null>(null);

  const [picking, setPicking] = useState<{ key: string; baseLabel: string } | null>(null);
  const [query, setQuery] = useState("");
  // The org glossary's known mishearings, corrected in what this pane shows,
  // searches and copies; the stored transcript keeps what was heard.
  const fixSpelling = useGlossaryFix(meeting.id);
  // The stored corrections the post-meeting pass accepted (ARC-162), composed
  // UNDER the glossary layer with their spans marked for undo. Empty while the
  // feature is off, which is this pane's pre-corrections behaviour exactly.
  const { corrections, undo: undoStoredCorrection } = useMeetingCorrections(meeting.id);
  const undoCorrection = useCallback(
    async (correctionId: string) => {
      if (!(await undoStoredCorrection(correctionId))) {
        toastError("Could not undo the correction", new Error("The server refused it; try again."));
      }
    },
    [undoStoredCorrection],
  );
  const [matchAt, setMatchAt] = useState(0);
  const [copied, setCopied] = useState<{ id: string; mode: "text" | "link" } | null>(null);
  const { status: copiedAllStatus, copy: copyTranscript } = useCopy();
  const copiedAll = copiedAllStatus === "copied";
  /** Speaker filter. Empty means everyone — see the `turns` memo below. */
  const [selectedSpeakers, setSelectedSpeakers] = useState<string[]>([]);
  // Follow the live edge only while the reader is already at the bottom. The
  // old pane called scrollIntoView on every append unconditionally, which
  // yanked you back down mid-sentence whenever you scrolled up to re-read
  // something — during a live call, roughly every fifteen seconds.
  const [atBottom, setAtBottom] = useState(true);
  const [pendingNew, setPendingNew] = useState(0);

  // One pass over the transcript, shared by the key resolution, the labels and
  // the grouping — and memoized on the array identity, which is stable because
  // the delta sync only allocates a new array when segments actually changed.
  const index = useMemo(() => speakerIndex(meeting.transcript), [meeting.transcript]);
  const allTurns = useMemo(
    () => groupIntoTurns(meeting.transcript, { index }),
    [meeting.transcript, index],
  );
  const inferred = useMemo(
    () => inferredSpeakerLabels(meeting.transcript),
    [meeting.transcript],
  );
  // Seconds of speech per identity, keyed exactly as the turns are. Null while
  // any line is untimed, which keeps the rail on turn counts.
  const talk = useMemo(
    () => talkTime(meeting.transcript, (s) => transcriptSpeakerKey(s, index)),
    [meeting.transcript, index],
  );

  // Who said each turn, resolved once. Also what the filter chips are built
  // from, so the names you pick from are literally the names on the turns —
  // rename a speaker and both move together.
  const turnSpeakers = useMemo(
    () =>
      new Map(
        allTurns.map((t) => [
          t.id,
          displayTranscriptSpeaker(meeting, t.segments[0], inferred, index),
        ]),
      ),
    [allTurns, meeting, inferred, index],
  );
  const speakers = useMemo(
    () => [...new Set(turnSpeakers.values())].sort((a, b) => a.localeCompare(b)),
    [turnSpeakers],
  );

  /**
   * The visible transcript. Everything downstream — search, the copy button,
   * the live-edge follow — reads `turns`, not `allTurns`, so filtering to one
   * speaker narrows what you search and what you paste too. An empty filter is
   * everyone: "none selected" and "all selected" would otherwise be the same
   * picture with opposite meanings.
   */
  const turns = useMemo(
    () =>
      selectedSpeakers.length === 0
        ? allTurns
        : allTurns.filter((t) => selectedSpeakers.includes(turnSpeakers.get(t.id) ?? "")),
    [allTurns, selectedSpeakers, turnSpeakers],
  );

  // The exact string each turn renders, composed (corrections, then the
  // glossary pass) rather than glossary-only, and where each stored
  // correction's replacement sits in it, for the undo marks. The join must
  // match the paragraph so a match offset means the same thing in both
  // places. Unmarked turns share one empty array, so the memoized turn
  // blocks below keep their O(1) append: only a turn whose text or marks
  // changed re-renders.
  const turnViews = useMemo(
    () =>
      new Map(
        turns.map((t) => {
          const view = composeTranscriptView(t.segments, corrections, fixSpelling);
          return [t.id, { ...view, marks: view.marks.length ? view.marks : EMPTY_MARKS }] as const;
        }),
      ),
    [turns, corrections, fixSpelling],
  );

  // Search runs on a deferred copy of the query: the input repaints on the
  // keystroke at once, and the match pass plus the highlight re-render follow
  // at lower priority, abandoned if another keystroke lands first. On a long
  // meeting that is the difference between typing and typing into treacle.
  const searchQuery = useDeferredValue(query).trim();
  const searching = searchQuery.length >= 2;

  // Every occurrence, in reading order, as (turn, offset-within-turn). Counting
  // occurrences rather than turns is what makes "3 / 18" mean what it says.
  const matches = useMemo(() => {
    const q = searchQuery.toLowerCase();
    if (q.length < 2) return [] as { turnId: string; offset: number }[];
    const out: { turnId: string; offset: number }[] = [];
    for (const t of turns) {
      const hay = (turnViews.get(t.id)?.text ?? "").toLowerCase();
      let from = 0;
      for (;;) {
        const at = hay.indexOf(q, from);
        if (at === -1) break;
        out.push({ turnId: t.id, offset: at });
        from = at + q.length;
      }
    }
    return out;
  }, [searchQuery, turns, turnViews]);

  // Turns with at least one hit. Only these are handed the query: a turn with
  // no hit renders the same plain text whatever was typed, so giving it the
  // query would change its props, and so re-render it, on every keystroke —
  // which is what made typing re-render all two thousand turns of a long call.
  const matchedTurns = useMemo(() => new Set(matches.map((m) => m.turnId)), [matches]);

  const activeMatch = matches.length ? matches[matchAt % matches.length] : null;

  // Keep the active match in range as the result set changes under the cursor.
  useEffect(() => {
    setMatchAt(0);
  }, [searchQuery]);

  // Reveal the active match. `block: "center"` so a hit never lands under the
  // sticky search bar.
  useEffect(() => {
    if (!activeMatch) return;
    scrollRef.current
      ?.querySelector(`[data-turn="${CSS.escape(activeMatch.turnId)}"]`)
      ?.scrollIntoView({ block: "center", behavior: "auto" });
  }, [activeMatch]);

  // Resolves reduced-motion itself so no caller can forget it. The previous
  // shape checked the media query at one call site and not the other, so the
  // longest scroll in the pane — "jump to live" — was the one that ignored it.
  const scrollToBottom = useCallback((smooth: boolean) => {
    const el = scrollRef.current;
    if (!el) return;
    const reduce =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth && !reduce ? "smooth" : "auto" });
  }, []);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    setAtBottom(bottom);
    if (bottom) setPendingNew(0);
  }, []);

  // Follow new segments, or count them for the jump pill if the reader is
  // somewhere else in the transcript.
  const count = meeting.transcript.length;
  const prevCount = useRef(count);
  useEffect(() => {
    const added = count - prevCount.current;
    prevCount.current = count;
    if (added <= 0) return;
    if (atBottom) scrollToBottom(true);
    else setPendingNew((n) => n + added);
  }, [count, atBottom, scrollToBottom]);

  // Open at a shared moment, else at the live edge. A moment is a turn
  // (`#t=<turnId>`, the copy-link button's) or a time (`#at=<seconds>`, the
  // turn it falls in: how a link from the CRM side points at one).
  //
  // Retries until the target exists: on a cold load the transcript arrives after
  // mount, so a mount-only attempt always missed and silently dropped the reader
  // at the end of the meeting instead. `resolvedHash` makes it fire exactly once
  // per link so it can't fight the stick-to-bottom logic afterwards.
  const resolvedHash = useRef(false);
  useEffect(() => {
    if (resolvedHash.current) return;
    const moment = parseTranscriptMoment(typeof window !== "undefined" ? window.location.hash : "");
    if (moment) {
      let turnId: string | undefined;
      let wait = 0;
      if (moment.kind === "turn") {
        turnId = moment.turnId;
      } else {
        const turn = turnAtTime(turns, moment.seconds);
        turnId = turn?.id;
        // Past the end of what has arrived: the transcript loads in pages, so
        // the moment may be in one still on its way. Settle on the last turn
        // only once the transcript has stopped growing for a moment.
        if (turn && turn === turns[turns.length - 1] && moment.seconds > turn.tEnd) wait = 1500;
      }
      const reveal = () => {
        const el = turnId ? scrollRef.current?.querySelector(`#t-${CSS.escape(turnId)}`) : null;
        if (!el) return; // not rendered yet: try again when more turns arrive
        resolvedHash.current = true;
        el.scrollIntoView({ block: "center", behavior: "auto" });
        // --selected, not --accent: this flash is the only thing marking the turn
        // a shared link points at, and --accent is 2.79:1 in light, under the
        // 3:1 floor on a surface the pane can genuinely be. It is on screen for
        // two seconds, which is an argument for making it legible, not for
        // exempting it. The turn carries no focus ring of its own, so a ring is
        // the right channel here even though selection elsewhere uses a bar.
        el.classList.add("ring-2", "ring-selected", "rounded-md");
        setTimeout(() => el.classList.remove("ring-2", "ring-selected", "rounded-md"), 2000);
      };
      if (wait === 0) {
        reveal();
        return;
      }
      // More turns arriving re-run this effect, which cancels the wait.
      const timer = setTimeout(reveal, wait);
      return () => clearTimeout(timer);
    }
    resolvedHash.current = true;
    if (live) scrollToBottom(false);
  }, [turns, live, scrollToBottom]);

  const displayNameFor = useCallback(
    (turn: TranscriptTurn) =>
      turnSpeakers.get(turn.id) ??
      displayTranscriptSpeaker(meeting, turn.segments[0], inferred, index),
    [turnSpeakers, meeting, inferred, index],
  );

  // Stable across renders so it never invalidates a memoized turn — the
  // identity of the clicked turn is read off the DOM node instead of being
  // closed over per row.
  const openPicker = useCallback((ev: React.MouseEvent<HTMLButtonElement>) => {
    const el = ev.currentTarget;
    anchorRef.current = el;
    setPicking({
      key: el.dataset.turnKey ?? "",
      baseLabel: el.dataset.turnLabel ?? "",
    });
  }, []);

  // A speaker's name in the transcript opens the same picker as the rail's
  // rename button, anchored to the name that was pressed.
  const renameSpeaker = useCallback(
    (speaker: { id?: string }, trigger: HTMLButtonElement) => {
      const key = speaker.id ?? "";
      anchorRef.current = trigger;
      setPicking({ key, baseLabel: allTurns.find((t) => t.key === key)?.speaker ?? "" });
    },
    [allTurns],
  );

  const copyTurn = useCallback(
    async (turnId: string) => {
      const turn = turns.find((t) => t.id === turnId);
      if (!turn) return;
      const who = displayNameFor(turn);
      const body = turnViews.get(turnId)?.text ?? "";
      try {
        if (await copyText(`${who} (${formatTimecode(turn.tStart)}): ${body}`)) {
          setCopied({ id: turnId, mode: "text" });
          setTimeout(() => setCopied((c) => (c?.id === turnId ? null : c)), 1500);
        } else toastError("Could not copy", new Error("The browser blocked the clipboard."));
      } catch (e) {
        toastError("Could not copy", e);
      }
    },
    [turns, displayNameFor, turnViews],
  );

  /**
   * Remove one whole turn — every segment in it — for good (owner, beta).
   * Read through refs so the callback is stable: `onRedact` changes with every
   * meeting edit, and a fresh prop here would re-render every memoized turn.
   */
  const removeRefs = useRef({ turns, onRedact });
  removeRefs.current = { turns, onRedact };
  const removeTurn = useCallback(async (turnId: string) => {
    const { turns: current, onRedact: redact } = removeRefs.current;
    const turn = current.find((t) => t.id === turnId);
    if (!turn || !redact) return;
    await redact({ target: "transcript", segIds: turn.segments.map((seg) => seg.id) });
  }, []);

  /**
   * Copy the transcript as shown, formatted exactly as the meeting-level
   * Markdown export writes it. The per-turn copy above covers quoting one
   * remark; this is the "paste the call into a doc" case, which otherwise
   * meant selecting a scroller that keeps appending underneath you during a
   * live call. Filtered to a speaker, it copies that speaker — what you see is
   * what you get, rather than a button that quietly ignores the filter.
   */
  const copyAll = useCallback(async () => {
    await copyTranscript(turnsToMarkdown(turns, displayNameFor));
  }, [turns, displayNameFor, copyTranscript]);

  /**
   * Copy a link that reopens this exact moment. The consumer for `#t=` lives in
   * the mount effect below; without this producer the feature had no way in.
   */
  const copyTurnLink = useCallback(async (turnId: string) => {
    try {
      const { origin, pathname, search } = window.location;
      if (await copyText(`${origin}${pathname}${search}#t=${turnId}`)) {
        setCopied({ id: turnId, mode: "link" });
        setTimeout(() => setCopied((c) => (c?.id === turnId ? null : c)), 1500);
      } else toastError("Could not copy the link", new Error("The browser blocked the clipboard."));
    } catch (e) {
      toastError("Could not copy the link", e);
    }
  }, []);

  const assign = (key: string, baseLabel: string, name: string) => {
    const trimmed = name.trim();
    const names = { ...(meeting.speakerNames ?? {}) };
    // Only an EMPTY name clears the mapping. Previously a name equal to the
    // inferred label also deleted it, so deliberately pinning the name the
    // transcript already showed looked like it worked and silently didn't —
    // the next vote could rename them again.
    if (!trimmed) delete names[key];
    else names[key] = trimmed;
    onChange({ ...meeting, speakerNames: names });
  };

  const invitedAttendees = meeting.invitedAttendees ?? [];

  if (meeting.transcript.length === 0) {
    return (
      <Empty
        moment={live ? "waiting" : undefined}
        text={
          live
            ? `${brand.botName} is in the call. The live transcript appears here as people speak.`
            : (meeting.status === "done" || meeting.status === "failed"
                ? emptyTranscriptCause(meeting.transcriptHealth, brand.botName)
                : null) ??
              "No transcript. Once the bot joins a meeting, what's said is transcribed here in real time."
        }
        action={
          meeting.status === "failed" ? (
            <a
              href={displayMeetingUrl(meeting.meetingUrl)}
              target="_blank"
              rel="noreferrer"
              className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-accent-ink hover:underline"
            >
              <ExternalLink className="h-3.5 w-3.5" /> Open meeting link
            </a>
          ) : undefined
        }
      />
    );
  }

  const hasCustomNames = !!meeting.speakerNames && Object.keys(meeting.speakerNames).length > 0;
  const filtering = selectedSpeakers.length > 0;
  // One row per raw speaker identity — the thing a rename actually targets —
  // carrying its current display name and how much it said. Sorted by talk
  // time, or by turns when a line is untimed: on a call with a host and six
  // listeners, "who talked" is the useful order and alphabetical buries them.
  // A turn count alone gets that order wrong: a run of short interjections
  // outnumbers a few long answers.
  const speakerRows = Array.from(
    allTurns
      .reduce((acc, t) => {
        const row = acc.get(t.key);
        if (row) row.turns += 1;
        else
          acc.set(t.key, {
            key: t.key,
            baseLabel: t.speaker,
            name: turnSpeakers.get(t.id) ?? t.speaker,
            turns: 1,
            ...talk?.get(t.key),
          });
        return acc;
      }, new Map<string, SpeakerRow>())
      .values(),
  ).sort((a, b) => (b.talkSec ?? 0) - (a.talkSec ?? 0) || b.turns - a.turns);
  const toggleSpeaker = (name: string) =>
    setSelectedSpeakers((s) =>
      s.includes(name) ? s.filter((n) => n !== name) : [...s, name],
    );
  const stepMatch = (delta: number) => {
    if (!matches.length) return;
    setMatchAt((n) => (n + delta + matches.length) % matches.length);
  };

  return (
    /* Canvas + inspector. The rail is a SIBLING of the scroller, never a child:
       `scrollRef` must stay on the element that actually scrolls, or the
       stick-to-bottom follow, `atBottom`/`pendingNew`, and the `#t=` deep-link
       reveal all silently stop working. It also means the rail doesn't scroll
       away with the transcript, which is the point of an inspector. */
    // A container: the pane lives in the resizable side panel, so the rail
    // appears when the PANE is wide enough, whatever the window is.
    <div className="@container flex h-full min-h-0">
      <div className="relative flex min-w-0 flex-1 flex-col">
      {/* The pane's toolbar band (den canon v9, 7.4), above the scroller so it
          survives a long transcript. Chrome, so it spans the canvas rather than
          sitting inside the reading measure. */}
      <div className="shrink-0">
        <ToolbarBand label="Transcript tools">
          <div className="fx-toolbar-grow">
            <SearchInput
              ref={searchRef}
              size="sm"
              value={query}
              onValueChange={setQuery}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  stepMatch(e.shiftKey ? -1 : 1);
                } else if (e.key === "Escape") {
                  setQuery("");
                  e.currentTarget.blur();
                }
              }}
              placeholder="Search this transcript…"
              aria-label="Search this transcript"
            />
          </div>
          {/* Always mounted. A live region that appears in the same tick as its
              first content is usually not announced at all, so the very first
              result count (the one the user is waiting for) was silent. */}
          <span role="status" aria-live="polite" className="sr-only">
            {!searching
              ? ""
              : matches.length
                ? `${(matchAt % matches.length) + 1} of ${matches.length} matches`
                : "No matches"}
          </span>
          {searching && (
            <>
              <span aria-hidden="true">
                <Count>{matches.length ? `${(matchAt % matches.length) + 1} / ${matches.length}` : "No matches"}</Count>
              </span>
              <IconButton onClick={() => stepMatch(-1)} disabled={!matches.length} aria-label="Previous match">
                <ChevronUp />
              </IconButton>
              <IconButton onClick={() => stepMatch(1)} disabled={!matches.length} aria-label="Next match">
                <ChevronDown />
              </IconButton>
            </>
          )}
          {/* Copy the whole call. After the search controls so they never move
              under the pointer when a query starts matching. */}
          <Button variant="ghost" size="sm" onClick={copyAll} aria-label={copiedAll ? "Copied" : filtering ? "Copy shown" : "Copy transcript"}>
            {copiedAll ? <Check className="text-success" aria-hidden="true" /> : <Copy aria-hidden="true" />}
            <span className="hidden sm:inline">{copiedAll ? "Copied" : filtering ? "Copy shown" : "Copy transcript"}</span>
          </Button>
          <span role="status" aria-live="polite" className="sr-only">
            {copiedAll ? "Transcript copied to clipboard" : ""}
          </span>
          <TranscriptProtectionBadge meetingId={meeting.id} status={meeting.status} />
        </ToolbarBand>

        {/* Who to listen to: one pressed button per speaker, so picking two
            people takes two clicks instead of open-pick-pick-close. Below an
            880px-wide pane there is no inspector rail, so this row is the only
            way to filter; above it the rail says the same thing with more
            information (avatar, talk time, rename). */}
        {speakers.length > 1 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 sm:px-7 @min-[880px]:hidden">
            <ToggleGroup
              type="multiple"
              size="sm"
              label="Filter by speaker"
              value={selectedSpeakers}
              onValueChange={setSelectedSpeakers}
              items={speakers.map((name) => ({ value: name, label: name }))}
            />
            {filtering && (
              <Button variant="ghost" size="sm" onClick={() => setSelectedSpeakers([])}>
                Show everyone
              </Button>
            )}
            <span role="status" aria-live="polite" className="sr-only">
              {filtering
                ? `Showing ${turns.length} of ${allTurns.length} turns, from ${selectedSpeakers.join(", ")}`
                : ""}
            </span>
          </div>
        )}
      </div>

      <div
        ref={scrollRef}
        onScroll={onScroll}
        // Focusable so a keyboard-only user can actually scroll the pane —
        // without this it's an axe `scrollable-region-focusable` failure.
        tabIndex={0}
        role="region"
        aria-label={`Transcript, ${meeting.transcript.length} segments`}
        className="min-h-0 flex-1 overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
      >
        {/* The transcript is the first thing in the scroller. It used to be the
            fourth: a roster editor, a speaker-mapping list and a tutorial
            paragraph sat above it, inside the scroll container, so configuration
            occupied the reading measure and came back every time you scrolled to
            the top. All three now live in the rail — which also fixes the
            live-call case where a mid-call roster scrape grew content ABOVE the
            reader and pushed the sentence they were on down the page.
            68ch at 14px is ~65 characters: the old max-w-2xl measured ~88 once
            the timecode gutter was subtracted, well past the editorial ceiling. */}
        <div className="mx-auto max-w-[68ch] px-4 py-4 sm:px-7 sm:py-6 @min-[880px]:mx-0">
          {/* Reachable when a filtered speaker is renamed out from under the
              selection — the chips no longer offer the name, so without a way
              back the pane would just look empty. */}
          {filtering && turns.length === 0 && (
            <p className="flex flex-wrap items-center gap-2 text-muted">
              Nobody selected here said anything.
              <Button variant="ghost" size="sm" onClick={() => setSelectedSpeakers([])}>
                Show everyone
              </Button>
            </p>
          )}
          <Transcript aria-label="Transcript turns" empty={null} onRenameSpeaker={renameSpeaker}>
            {turns.map((turn) => {
              const displayName = displayNameFor(turn);
              return (
                <Fragment key={turn.id}>
                  {/* A hole in the transcript is meaning-bearing: the bot dropped
                      or rejoined. Silently closing the gap would read as
                      continuous conversation that never happened. */}
                  {turn.gapBefore != null && (
                    <TranscriptNote key={`gap-${turn.id}`}>{formatTimecode(turn.gapBefore)} not captured</TranscriptNote>
                  )}
                  <Utterance
                    key={turn.id}
                    id={`t-${turn.id}`}
                    data-turn={turn.id}
                    className="group/turn"
                    at={turn.tStart}
                    speaker={{ id: turn.key, name: displayName, hue: hueFor(turn.key) }}
                    aside={
                      <TurnAside
                        turn={turn}
                        displayName={displayName}
                        onCopy={copyTurn}
                        onCopyLink={copyTurnLink}
                        copiedMode={copied?.id === turn.id ? copied.mode : null}
                        onRemove={onRedact ? removeTurn : undefined}
                      />
                    }
                  >
                    <TurnText
                      text={turnViews.get(turn.id)?.text ?? ""}
                      query={matchedTurns.has(turn.id) ? searchQuery : ""}
                      // Scoped to this turn so navigating matches redraws the
                      // two turns involved, not the whole transcript.
                      activeOffset={activeMatch?.turnId === turn.id ? activeMatch.offset : null}
                      marks={turnViews.get(turn.id)?.marks ?? EMPTY_MARKS}
                      onUndo={canManage ? undoCorrection : undefined}
                    />
                  </Utterance>
                </Fragment>
              );
            })}
          </Transcript>
          {live && (
            <div className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Listening…
            </div>
          )}
        </div>
      </div>

      {/* Always-mounted live region so the pill's appearance and count are
          announced rather than silently painted. */}
      <div role="status" aria-live="polite" className="sr-only">
        {!atBottom && pendingNew > 0 ? `${pendingNew} new transcript lines below` : ""}
      </div>
      {!atBottom && (live || pendingNew > 0) && (
        <Button
          size="sm"
          onClick={() => {
            setPendingNew(0);
            setAtBottom(true);
            scrollToBottom(true);
          }}
          className="absolute bottom-4 left-1/2 z-10 -translate-x-1/2"
        >
          <ArrowDown aria-hidden="true" />
          {pendingNew > 0 ? `${pendingNew} new, jump to live` : "Jump to live"}
        </Button>
      )}
      </div>

      {/* Inspector. Everything here answers "who am I reading" — the question a
          transcript raises constantly and the header can only answer once. It
          was previously three stacked cards on the canvas; a transcript view has
          a permanent secondary-information problem, which is what a rail is for.
          Hidden while the pane is under 880px wide, where the toolbar's chip
          row covers filtering: below that it cannot hold both a 320px rail and
          a full reading measure without losing its gutters entirely. */}
      <aside
        aria-label="Speakers and attendees"
        className="hidden w-80 shrink-0 flex-col overflow-y-auto border-l border-border @min-[880px]:flex"
      >
        <SpeakerRail
          rows={speakerRows}
          selectedSpeakers={selectedSpeakers}
          onToggle={toggleSpeaker}
          onClearAll={() => setSelectedSpeakers([])}
          onPick={openPicker}
          onClear={(key) => assign(key, "", "")}
          speakerNames={meeting.speakerNames}
          hasCustomNames={hasCustomNames}
          meeting={meeting}
          onChange={onChange}
        />
      </aside>

      <SpeakerAssignPopover
        rawLabel={picking?.baseLabel ?? ""}
        attendees={invitedAttendees}
        currentDisplayName={
          picking
            ? meeting.speakerNames?.[picking.key] ??
              picking.baseLabel
            : ""
        }
        anchorRef={anchorRef}
        open={!!picking}
        onClose={() => setPicking(null)}
        onAssign={(name) => {
          if (picking) assign(picking.key, picking.baseLabel, name);
        }}
      />
    </div>
  );
}

/** A speaker in the rail. Talk time and share are present only when every line is timed. */
type SpeakerRow = {
  key: string;
  baseLabel: string;
  name: string;
  turns: number;
  talkSec?: number;
  share?: number;
};

/**
 * The transcript inspector. One row per speaker identity, carrying every job
 * that used to need its own surface: filtering (was a chip row), renaming (was
 * a click on the turn — still is, this is the second door), and undoing a
 * rename (was a whole bordered "SPEAKER MAPPING" card that only appeared after
 * the fact and listed each mapping again).
 *
 * A row is a filter toggle. The rename control is a separate button inside it,
 * so the two actions never fight over one click target.
 */
function SpeakerRail({
  rows,
  selectedSpeakers,
  onToggle,
  onClearAll,
  onPick,
  onClear,
  speakerNames,
  hasCustomNames,
  meeting,
  onChange,
}: {
  rows: SpeakerRow[];
  selectedSpeakers: string[];
  onToggle: (name: string) => void;
  onClearAll: () => void;
  onPick: (ev: React.MouseEvent<HTMLButtonElement>) => void;
  onClear: (key: string) => void;
  speakerNames: Meeting["speakerNames"];
  hasCustomNames: boolean;
  meeting: Meeting;
  onChange: (m: Meeting) => void;
}) {
  const attendees = meeting.invitedAttendees ?? [];
  const byName = new Map(
    attendees.map((a) => [(a.displayName ?? a.email).trim().toLowerCase(), a]),
  );
  const filtering = selectedSpeakers.length > 0;

  return (
    <div className="flex min-h-0 flex-col">
      <SectionHead
        as="h2"
        title="Speakers"
        className="px-4 pb-2 pt-5"
        actions={
          filtering && (
            <Button variant="ghost" size="sm" onClick={onClearAll}>
              Show everyone
            </Button>
          )
        }
      />

      <ul className="px-2">
        {rows.map((row) => {
          const on = selectedSpeakers.includes(row.name);
          const matched = byName.get(row.name.trim().toLowerCase());
          const renamed = !!speakerNames?.[row.key];
          const percent = row.share != null ? Math.round(row.share * 100) : null;
          return (
            <li key={row.key} className="group/row">
              <div
                className={cn(
                  "flex items-center gap-2 rounded-md px-2 py-1.5 transition-colors duration-(--fx-motion-press)",
                  on ? "bg-accent-soft" : "hover:bg-surface-2",
                )}
              >
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => onToggle(row.name)}
                  title={
                    (on ? `Stop filtering to ${row.name}` : `Show only ${row.name}`) +
                    (percent != null
                      ? ` (${percent}% of talk, ${row.turns} ${row.turns === 1 ? "turn" : "turns"})`
                      : "")
                  }
                  className="fx-press flex min-w-0 flex-1 items-center gap-2 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  {matched ? (
                    <AttendeeAvatar
                      email={matched.email}
                      displayName={matched.displayName}
                      image={matched.image}
                      responseStatus={matched.responseStatus}
                      isOrgMember={matched.isOrgMember}
                      size={24}
                    />
                  ) : (
                    <Avatar name={row.name} hue={hueFor(row.key)} size="sm" />
                  )}
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="truncate font-medium">{row.name}</span>
                    {/* Share of all speech, so the bars of a call sum to the
                        whole. Overlapping speech counts for both people. */}
                    {percent != null && (
                      <Meter
                        inline
                        aria-hidden="true"
                        value={percent}
                        max={100}
                        hue={hueFor(row.key)}
                        label={`${row.name}'s share of talk`}
                      />
                    )}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted">
                    {row.talkSec != null
                      ? formatDuration(row.talkSec, { minutes: row.talkSec >= 60 })
                      : row.turns}
                    {percent != null && <span className="sr-only">, {percent}% of talk</span>}
                  </span>
                </button>
                {/* Same handler as the turn label — openPicker reads the key and
                    base label off the dataset, so this needs no new plumbing and
                    cannot drift from the in-transcript path. */}
                <IconButton
                  onClick={onPick}
                  data-turn-key={row.key}
                  data-turn-label={row.baseLabel}
                  aria-label={`Rename ${row.name}`}
                  title="Rename this speaker"
                  className="shrink-0 opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100"
                >
                  <PenLine />
                </IconButton>
              </div>
              {/* Undo, in the one place the rename happened — not a separate
                  card restating every mapping. Labelled with the visible name;
                  the raw key is often an opaque diarization id, which must never
                  be read out to a screen reader. */}
              {renamed && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onClear(row.key)}
                  aria-label={`Undo the rename of ${row.name}`}
                  className="ml-9"
                >
                  Undo rename
                </Button>
              )}
            </li>
          );
        })}
      </ul>

      {!hasCustomNames && rows.length > 0 && (
        <p className="px-4 pt-1 text-xs leading-relaxed text-muted-foreground">
          Names come from the call. Rename anyone here, or click their name in the
          transcript.
        </p>
      )}

      <TranscriptAttendeesStrip meeting={meeting} onChange={onChange} />
    </div>
  );
}

/**
 * "Who was in this meeting" — the invited roster and its editor, now the lower
 * half of the transcript inspector. Silent for legacy meetings (no
 * invitedAttendees). Uses the same AttendeeAvatar primitive as the meeting
 * header, so the roster reads the same wherever it appears.
 */
function TranscriptAttendeesStrip({
  meeting,
  onChange,
}: {
  meeting: Meeting;
  onChange: (m: Meeting) => void;
}) {
  const attendees = meeting.invitedAttendees ?? [];
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<
    Array<{ email: string; displayName?: string; image?: string; isOrgMember: boolean }>
  >([]);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Debounced autocomplete against the org's people index. Two-char threshold
  // + 200ms so keystrokes don't fan out one-request-per-keystroke.
  useEffect(() => {
    if (!editing) return;
    const q = query.trim();
    if (q.length < 2) {
      setSuggestions([]);
      return;
    }
    const t = setTimeout(() => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      api
        .people({ q, limit: 6 }, { signal: controller.signal })
        .then((r) => {
          if (controller.signal.aborted) return;
          const alreadyOn = new Set(attendees.map((a) => a.email.toLowerCase()));
          setSuggestions(
            r.people
              .filter((p) => !alreadyOn.has(p.email.toLowerCase()))
              .map((p) => ({
                email: p.email,
                displayName: p.displayName,
                image: p.image,
                isOrgMember: p.isOrgMember,
              })),
          );
        })
        .catch(() => {
          /* silent — user still has the freetext fallback */
        });
    }, 200);
    return () => clearTimeout(t);
  }, [query, editing, attendees]);

  const addAttendee = (email: string, displayName?: string) => {
    const cleanedEmail = email.trim().toLowerCase();
    if (!cleanedEmail.includes("@")) return;
    if (attendees.some((a) => a.email.toLowerCase() === cleanedEmail)) return;
    const next: InvitedAttendee[] = [
      ...attendees,
      {
        email: cleanedEmail,
        displayName: displayName?.trim() || undefined,
        // Server normalizer recomputes isOrgMember + hydrates userId/image;
        // these local values are optimistic-render defaults only.
        responseStatus: "accepted",
        isOrgMember: false,
      },
    ];
    onChange({ ...meeting, invitedAttendees: next });
    setQuery("");
    setSuggestions([]);
    inputRef.current?.focus();
  };

  const removeAttendee = (email: string) => {
    const next = attendees.filter((a) => a.email.toLowerCase() !== email.toLowerCase());
    onChange({ ...meeting, invitedAttendees: next });
  };

  const parseAdd = () => {
    const raw = query.trim();
    if (!raw) return;
    // Accept "Alice Kim <alice@codefox.ai>" and bare "alice@codefox.ai".
    const bracket = raw.match(/^\s*(.+?)\s*<([^>]+@[^>]+)>\s*$/);
    if (bracket) {
      addAttendee(bracket[2], bracket[1]);
      return;
    }
    if (raw.includes("@")) addAttendee(raw);
  };

  return (
    // No card. This was a bordered, tinted box nested inside the canvas — a
    // third surface depth (background → surface-2/40 → elevated chips) before
    // any transcript. In the rail the left border is already the boundary.
    <div className="mt-5 border-t border-border px-4 pt-4">
      <div className="flex flex-col gap-2">
        <div className="flex shrink-0 items-center gap-1.5">
          <Users className="h-3.5 w-3.5 text-muted-foreground" />
          <span className="font-mono text-xs uppercase tracking-widest text-muted-foreground">
            In this meeting
          </span>
        </div>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {attendees.map((a) => (
            <span
              key={a.email}
              className="group relative inline-flex items-center gap-1 rounded-full border border-border bg-elevated py-0.5 pl-0.5 pr-2 text-xs"
              title={`${a.displayName ?? a.email}${a.displayName ? ` · ${a.email}` : ""}${a.isOrgMember ? " · in-org" : " · external"}`}
            >
              <AttendeeAvatar
                email={a.email}
                displayName={a.displayName}
                image={a.image}
                responseStatus={a.responseStatus}
                isOrgMember={a.isOrgMember}
                size={20}
              />
              <span className="max-w-[140px] truncate text-foreground">
                {a.displayName ?? a.email}
              </span>
              <button
                type="button"
                onClick={() => removeAttendee(a.email)}
                aria-label={`Remove ${a.displayName ?? a.email}`}
                className="rounded-full px-1 text-sm leading-none text-muted-foreground opacity-0 transition-opacity hover:bg-danger/10 hover:text-danger group-hover:opacity-100 focus:opacity-100 focus:outline-none focus:ring-2 focus:ring-focus-ring"
              >
                ×
              </button>
            </span>
          ))}
          {editing ? (
            <div className="relative flex items-center gap-1">
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    parseAdd();
                  } else if (e.key === "Escape") {
                    setEditing(false);
                    setQuery("");
                  }
                }}
                onBlur={() => {
                  // Close after a tick so a click on a suggestion registers first.
                  setTimeout(() => setEditing(false), 150);
                }}
                autoFocus
                placeholder="Name or email"
                className="h-6 w-48 rounded border border-border bg-surface-2 px-2 text-xs text-foreground outline-none focus:border-border-strong focus:ring-2 focus:ring-focus-ring"
                aria-label="Add attendee"
              />
              {suggestions.length > 0 && (
                <ul className="absolute left-0 top-full z-20 mt-1 max-h-56 w-64 overflow-y-auto overscroll-contain rounded-md border border-border bg-elevated shadow-md">
                  {suggestions.map((p) => (
                    <li key={p.email}>
                      <button
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          addAttendee(p.email, p.displayName);
                        }}
                        className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs hover:bg-surface-2 focus:outline-none focus:ring-2 focus:ring-focus-ring"
                      >
                        <AttendeeAvatar
                          email={p.email}
                          displayName={p.displayName}
                          image={p.image}
                          isOrgMember={p.isOrgMember}
                          size={20}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-foreground">
                            {p.displayName ?? p.email}
                          </span>
                          {p.displayName && (
                            <span className="block truncate text-xs text-muted-foreground">
                              {p.email}
                            </span>
                          )}
                        </span>
                        {p.isOrgMember && (
                          <span className="shrink-0 text-xs text-muted-foreground">
                            org
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="fx-press inline-flex items-center gap-1 rounded-full border border-dashed border-border px-2 py-0.5 text-xs text-muted-foreground hover:border-border-strong hover:text-foreground focus:outline-none focus:ring-2 focus:ring-focus-ring"
              aria-label="Add attendee"
            >
              <span className="text-sm leading-none">+</span> Add
            </button>
          )}
        </div>
      </div>
      {attendees.length === 0 && !editing && (
        <p className="mt-1.5 text-xs text-muted-foreground">
          Add the people who were on this call to unlock one-click speaker
          labeling below.
        </p>
      )}
      <UnmatchedDetectedRow meeting={meeting} />
    </div>
  );
}

/** Is there anything for the attendance panel to show — a detected participant
 * or an invited attendee to reconcile against? */
function hasAttendanceData(meeting: Meeting): boolean {
  return (
    (meeting.detectedParticipants?.length ?? 0) > 0 ||
    (meeting.invitedAttendees?.length ?? 0) > 0
  );
}

/** Below this, "late"/"left early" is noise (bot vs. human join jitter). */
const ATTENDANCE_GRACE_MS = 120_000;

/**
 * Attendance timeline — who actually showed, and when. Built from the roster
 * snapshots the bot streamed (`detectedParticipants[].intervals`), reconciled
 * against `invitedAttendees`:
 *  - late arrivals (joined > grace after the meeting started)
 *  - people who left before the end, and whether they came back (rejoined)
 *  - invitees who never joined (absent)
 * Renders nothing when there's no roster/invite data (legacy meetings, or a run
 * where the bot never scraped). No new colors — reuses status tokens.
 */
function AttendancePanel({ meeting }: { meeting: Meeting }) {
  // Stored match verdicts can predate an invitee's user record — re-resolve
  // at render so the panel always reflects the current invitee list.
  const detected = resolveDetected(meeting.detectedParticipants, meeting.invitedAttendees);
  const invited = meeting.invitedAttendees ?? [];
  if (detected.length === 0 && invited.length === 0) return null;

  const startISO = meeting.startedAt;
  // Meeting end: known only once finished. While live, leave "present" open.
  const endISO =
    meeting.status === "done" && meeting.durationSec > 0
      ? new Date(Date.parse(startISO) + meeting.durationSec * 1000).toISOString()
      : undefined;

  const present = detected.map((dp) => ({
    dp,
    summary: attendanceSummary(dp, startISO, endISO),
  }));
  // Earliest arrival first, so the timeline reads top-to-bottom.
  present.sort((a, b) => Date.parse(a.summary.joinedAt) - Date.parse(b.summary.joinedAt));
  const absent = absentInvitees(invited, detected);

  if (present.length === 0 && absent.length === 0) return null;

  return (
    <section>
      <SectionHead as="h3" title="Attendance" count={present.length + absent.length} />
      <Card className="mt-2">
        <List label="Attendance">
          {present.map(({ dp, summary }) => {
            const name = dp.matchedDisplayName ?? dp.name;
            const late = summary.lateByMs > ATTENDANCE_GRACE_MS;
            const leftEarly =
              summary.leftEarlyByMs !== null && summary.leftEarlyByMs > ATTENDANCE_GRACE_MS;
            return (
              <ListItem
                key={`d-${dp.name}`}
                lead={
                  dp.matchedEmail ? (
                    <AttendeeAvatar email={dp.matchedEmail} displayName={name} image={dp.matchedImage} size={24} />
                  ) : (
                    <Avatar name={name} size="sm" />
                  )
                }
                title={name}
                sub={dp.matchConfidence === "none" ? "Guest" : undefined}
                trail={
                  <span className="flex items-center gap-1.5">
                    {late && (
                      <BrandChip size="sm" tone="warning">
                        {formatDuration(summary.lateByMs / 1000, { minutes: true })} late
                      </BrandChip>
                    )}
                    {summary.rejoined && (
                      <BrandChip size="sm" tone="quiet">
                        Rejoined ×{summary.stints - 1}
                      </BrandChip>
                    )}
                    {summary.present ? (
                      <BrandChip size="sm" tone="success">
                        Present
                      </BrandChip>
                    ) : leftEarly ? (
                      <BrandChip size="sm" tone="warning">
                        Left {formatDuration(summary.leftEarlyByMs! / 1000, { minutes: true })} early
                      </BrandChip>
                    ) : (
                      <BrandChip size="sm" tone="quiet">
                        Left
                      </BrandChip>
                    )}
                  </span>
                }
              />
            );
          })}
          {absent.map((a) => (
            <ListItem
              key={`a-${a.email}`}
              lead={
                <AttendeeAvatar
                  email={a.email}
                  displayName={a.displayName}
                  image={a.image}
                  responseStatus={a.responseStatus}
                  isOrgMember={a.isOrgMember}
                  size={24}
                />
              }
              title={a.displayName ?? a.email}
              trail={
                <BrandChip size="sm" tone="quiet">
                  {a.responseStatus === "declined" ? "Declined" : "Didn't join"}
                </BrandChip>
              }
            />
          ))}
        </List>
      </Card>
    </section>
  );
}

/**
 * "Also seen in the meeting" row — surfaces names the bot spotted in the
 * meeting UI but couldn't match against `invitedAttendees` (walk-ins, guests,
 * anyone off the invite). Silent when nothing is unmatched. Kept inside the
 * TranscriptAttendeesStrip's box so the user sees the delta right next to the
 * invited list.
 */
function UnmatchedDetectedRow({ meeting }: { meeting: Meeting }) {
  // Same staleness rule as AttendancePanel: judge against CURRENT invitees.
  const detected = resolveDetected(meeting.detectedParticipants, meeting.invitedAttendees);
  const invitedEmails = new Set(
    (meeting.invitedAttendees ?? []).map((a) => a.email.toLowerCase()),
  );
  // Unmatched = confidence "none" (no invitee link at all) OR matched-medium
  // to an email we don't actually have in the invited list any more (rare, but
  // possible if the invited list was pruned after the scrape).
  const unmatched = detected.filter((dp) => {
    if (dp.matchConfidence === "high") return false;
    if (dp.matchConfidence === "medium" && dp.matchedEmail) {
      return !invitedEmails.has(dp.matchedEmail.toLowerCase());
    }
    return true;
  });
  if (unmatched.length === 0) return null;
  return (
    <p className="mt-1.5 text-xs text-muted-foreground">
      Also seen in the meeting:{" "}
      {unmatched.map((dp, i) => (
        <span key={dp.name}>
          {i > 0 && ", "}
          <span className="text-foreground">{dp.name}</span>{" "}
          <span className="opacity-70">(unmatched)</span>
        </span>
      ))}
    </p>
  );
}

/**
 * Compact "N seen live" pill for the header meta row. Renders only when the
 * bot detected MORE names in the meeting UI than were on the invite (drop-ins,
 * walk-ins, guest joins). No pill when the roster matches the invite exactly
 * — that's the boring case and doesn't need a badge.
 *
 * Uses existing tokens; no new colors. Contrast ≥4.5:1 (muted-foreground on
 * surface-2 already validated by TranscriptAttendeesStrip above).
 */
function LiveSeenPill({ meeting }: { meeting: Meeting }) {
  const invited = meeting.invitedAttendees?.length ?? 0;
  const detected = meeting.detectedParticipants?.length ?? 0;
  if (detected === 0 || detected <= invited) return null;
  return (
    <BrandChip tone="quiet" icon={<Users />} className="mt-2">
      {detected} seen live
    </BrandChip>
  );
}

/**
 * The Loom-style meeting recordings — streamed from the bot-service via the app.
 * A call can produce several (one per "@arctic start recording" / UI record
 * toggle), so this lists them in capture order, each its own player + download.
 */
function RecordingPane({ meeting }: { meeting: Meeting }) {
  const recordings = meeting.recordings ?? [];
  const multiple = recordings.length > 1;
  return (
    <div className="h-full space-y-6 overflow-y-auto px-4 py-4 sm:px-7 sm:py-6 lg:px-10">
      {recordings.map((rec, i) => {
        const src = withBasePath(`/api/meetings/${meeting.id}/recording?rec=${encodeURIComponent(rec.id)}`);
        const startedLabel = new Date(rec.startedAt).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        });
        return (
          <div key={rec.id}>
            {multiple && (
              <div className="mb-2 flex items-baseline gap-2 text-sm font-medium text-foreground">
                <span>Recording {i + 1}</span>
                <span className="text-xs font-normal text-muted-foreground">
                  started {startedLabel}
                </span>
              </div>
            )}
            <div className="overflow-hidden rounded-xl border border-border bg-black">
              {/* eslint-disable-next-line jsx-a11y/media-has-caption -- transcript is the caption */}
              <video src={src} controls preload="metadata" className="aspect-video w-full" />
            </div>
            <div className="mt-3 flex items-center justify-between text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <Film className="h-3.5 w-3.5" />
                {formatClock(rec.durationSec)} · {formatBytes(rec.sizeBytes)}
              </span>
              <a
                href={src}
                download={`meeting-${meeting.id}${multiple ? `-${i + 1}` : ""}.mp4`}
                className="inline-flex items-center gap-1.5 font-medium text-accent-ink hover:underline"
              >
                <Download className="h-3.5 w-3.5" /> Download
              </a>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Rich attendee row for meetings dispatched with a calendar event (i.e. carrying
 * `invitedAttendees`). Uses the shared `AttendeeAvatar` primitive from
 * `components/ui/AttendeeAvatar.tsx` — same visual language + image cascade as
 * EventDetailsPopover so the two surfaces stay in lock-step.
 */
const ATTENDEE_VISIBLE_CAP = 10;

function AttendeesRow({
  attendees,
  onOpenPerson,
}: {
  attendees: InvitedAttendee[];
  onOpenPerson?: (email: string, ev: React.MouseEvent<HTMLElement>) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? attendees : attendees.slice(0, ATTENDEE_VISIBLE_CAP);
  const hidden = attendees.length - visible.length;

  // An overlapping stack on one line, not a labelled block over a wrapping row.
  // The old shape spent two lines and ~56px saying what six overlapping circles
  // and a count say in one — and on a 40-person invite the wrap ran to six rows
  // of pure chrome above the transcript. `-space-x-1.5` is why the avatars need
  // their own ring to stay separable; AttendeeAvatar already draws one.
  return (
    <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
      <Users className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="shrink-0">{attendees.length} invited</span>
      <div className="flex flex-wrap items-center -space-x-1.5">
        {visible.map((a, i) => (
          <AttendeeAvatar
            key={`${a.email}:${i}`}
            email={a.email}
            displayName={a.displayName}
            image={a.image}
            responseStatus={a.responseStatus}
            isOrgMember={a.isOrgMember}
            userId={a.userId}
            // Derived here rather than left to the component's default so the
            // row and any future legend read from one helper. It also decides
            // interactivity: this list passes one handler for everybody, and
            // only a colleague with an account has a page to open.
            tier={attendeeTier({ isOrgMember: a.isOrgMember, userId: a.userId })}
            onClick={
              onOpenPerson
                ? (email, ev) => onOpenPerson(email, ev)
                : undefined
            }
          />
        ))}
        {hidden > 0 && (
          <button
            type="button"
            onClick={() => setExpanded(true)}
            // ml-3 steps out of the stack's negative gap so the pill doesn't sit
            // under the last avatar.
            className="fx-press ml-3 inline-flex h-6 items-center rounded-full border border-border bg-surface-2 px-2 text-xs font-medium text-muted-foreground hover:border-border-strong hover:text-foreground"
          >
            +{hidden} more
          </button>
        )}
      </div>
    </div>
  );
}

/** A pane with nothing in it yet. Its fox follows the suite's grammar
 *  (`emptyStateFox`): asleep, or listening while a live call is still being
 *  transcribed (`moment="waiting"`). */
function Empty({ moment, text, action }: { moment?: FoxMoment; text: string; action?: React.ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center px-4 sm:px-8">
      <EmptyState bare moment={moment} hint={text} action={action} />
    </div>
  );
}
