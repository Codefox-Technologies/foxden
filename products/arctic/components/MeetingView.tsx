"use client";
import { copyText, useCopy } from "@brand/react/copy";
import { Fragment, memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  FileText,
  Users,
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
  Languages,
} from "lucide-react";
import { useSession } from "next-auth/react";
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
import type { LibraryFiledLink } from "@/lib/library-filed";
import { FennecClients } from "@/components/FennecPeople";
import { FromApp } from "@brand/react/OtherApp";
import { OnBoard, PutOnBoard, useMeetingWork } from "@/components/MeetingWork";
import { isActive, PLATFORM_META, STATUS_META, visibilityOf } from "@/lib/types";
import { meetingOrigin, ORIGIN_META } from "@/lib/import/origin";
import { accessControlsVisible, accessLabel, canEnhanceMeeting, canManageMeeting, MEETING_VISIBILITY_COPY } from "@/lib/access-ui";
import { NOTE_TEMPLATES, STANDARD_NOTES_ID, noteTemplate } from "@/lib/note-templates";
import { canRedoInArabic } from "@/lib/arabic-core";
import { VISIBILITY_ORDER } from "@codefox/shared/access";
import { attendanceSummary, missedInvitees, resolveDetected } from "@/lib/participant-match";
import { showRejoinForDone } from "@/lib/rejoin-rules";
import { TabMeetingBanner } from "@/components/tab-capture/TabMeetingBanner";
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
import { formatBytes, formatDuration, shortDate } from "@codefox/shared/format";
import { useBrand, useInstallWide } from "@/components/Providers";
import { isSampleMeeting } from "@/lib/playground-copy";
import { AskHandoffPane } from "@/components/AskHandoffPane";
import { useGlossaryFix } from "@/components/useGlossaryFix";
import { useMeetingCorrections } from "@/components/useMeetingCorrections";
import { composeTranscriptView, type CorrectionMark } from "@/lib/corrections-view";
import { withBasePath } from "@codefox/shared/http/base-path";

type Tab = "notes" | "transcript" | "chat" | "recording" | "ask";

export type BotAction = "stop" | "rejoin" | "record-start" | "record-stop";

interface Props {
  meeting: Meeting;
  /** From the actual PATCH, not a timer. */
  saveState?: "idle" | "saving" | "saved" | "error";
  onChange: (m: Meeting) => void;
  /** `templateId` picks a note template (lib/note-templates.ts). */
  onEnhance: (templateId?: string) => Promise<void>;
  onBotAction: (action: BotAction, opts?: { passcode?: string }) => Promise<void>;
  onArchive?: (id: string, archived: boolean) => Promise<void>;
  /** Only called after the confirm dialog. */
  onDelete?: () => Promise<void>;
  onOpenPerson?: (email: string) => void;
  /**
   * Passed in, never inferred from a client session: a single-tenant install has one person, and controls about
   * who else can see a meeting must be absent there.
   */
  authConfigured: boolean;
  orgLabel: string;
  /** The viewer's own auto-join rule (`null` = not loaded / no connection). */
  viewerRule?: AutoJoinRule | null;
  /** null follows the rule again. */
  onToggleAutoJoin?: (m: Meeting, next: AutoJoinOverride | null) => Promise<void>;
  /** Fennec's origin while the CRM bridge is wired (GET /api/config); null otherwise. */
  fennecOrigin?: string | null;
  /** Whether the CRM also receives meetings not shared with the org. */
  crmScoped?: boolean;
  fennecPeople?: boolean;
  libraryFiling?: boolean;
  arabic?: boolean;
  onArabic?: () => Promise<void>;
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
  viewerRule = null,
  onToggleAutoJoin,
  fennecOrigin = null,
  crmScoped = false,
  fennecPeople = false,
  libraryFiling = false,
  arabic = false,
  onArabic,
}: Props) {
  const brand = useBrand();
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  // A link to a moment (`#t=<turn>`, `#at=<seconds>`) and a running call open on the transcript, anything else
  // on the notes. Read once: the view is keyed by meeting and never server-rendered.
  const [tab, setTab] = useState<Tab>(() =>
    typeof window !== "undefined" && (parseTranscriptMoment(window.location.hash) || isActive(meeting.status))
      ? "transcript"
      : "notes",
  );
  // Covers only the request; the persisted job state (meeting.enhancement) carries the rest, through deploys and
  // reloads.
  const [enqueueing, setEnqueueing] = useState(false);
  const jobState = meeting.enhancement?.state;
  const enhancing = enqueueing || jobState === "queued" || jobState === "running";
  // Says once that the write-up has arrived: a queued or running job whose state clears has finished. Seeded at
  // mount, so opening a finished meeting says nothing.
  const watchedJob = useRef(meeting.enhancement);
  useEffect(() => {
    const was = watchedJob.current;
    watchedJob.current = meeting.enhancement;
    if ((was?.state === "queued" || was?.state === "running") && !meeting.enhancement && meeting.enhancedNotes) {
      toast("Notes ready", { tone: "success" });
    }
  }, [meeting.enhancement, meeting.enhancedNotes]);
  const [botBusy, setBotBusy] = useState(false);
  const [botError, setBotError] = useState<string | null>(null);
  const [joinBusy, setJoinBusy] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  // Opened from two places, so the open state and the anchor (whichever control was pressed) live here.
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetAnchorRef = useRef<HTMLElement | null>(null);
  const live = isActive(meeting.status);
  const hasRecordings = (meeting.recordings?.length ?? 0) > 0;
  const chatMessages = meeting.chatMessages ?? [];
  const sharedLinks = useMemo(() => meetingSharedLinks(meeting), [meeting]);
  const { data: session } = useSession();
  const isPrivate = visibilityOf(meeting) === "private";
  // The link adds no access: Fennec resolves it for the reader.
  const fennecHref = fennecMeetingLink({ origin: fennecOrigin, meeting, scoped: crmScoped });
  const [libraryFiled, setLibraryFiled] = useState<LibraryFiledLink | null>(null);
  const askLibrary = libraryFiling && !!meeting.summary;
  useEffect(() => {
    if (!askLibrary) return;
    let live = true;
    void api.libraryFiled(meeting.id).then((filed) => {
      if (live) setLibraryFiled(filed);
    });
    return () => {
      live = false;
    };
  }, [askLibrary, meeting.id]);
  const libraryLink = askLibrary ? libraryFiled : null;
  const isOwner = !!session?.user?.id && meeting.createdBy === session.user.id;
  // `accessControlsVisible`, not `isOwner` alone, so a synthetic user can never bring the chooser to a
  // single-tenant install.
  const canChooseAccess = accessControlsVisible({ authConfigured, isOwner });
  // Mirrors the route's owner-only rule; single-tenant has no session to ask.
  const canManage = !authConfigured || canManageMeeting(meeting, session?.user?.id);
  // A re-run is the owner's; the first one is anyone's who can see the meeting. The route agrees.
  const canEnhance = !authConfigured || canEnhanceMeeting(meeting, session?.user?.id);
  // Owner-only and upcoming-only, as the route is. An imported recording has no call: nothing here may dispatch
  // or talk to a bot.
  const imported = meeting.source === "import";
  const fromTab = meeting.source === "tab";
  const showJoinToggle =
    !imported && !fromTab && meeting.status === "upcoming" && isOwner && viewerRule !== null && !!onToggleAutoJoin;
  const willJoin = viewerRule !== null && joinBadgeOf(meeting, viewerRule) === "will_join";
  // Only once the call is over and no Enhance is in flight: either could write the removed line back, and the
  // route refuses both. Takes back only what it changed, so a note still being typed is not overwritten.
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
  // No confirmation: archiving can be undone, and the message offers the way back.
  const setArchived = async (archived: boolean) => {
    if (!onArchive) return;
    setArchiveBusy(true);
    setArchiveError(null);
    try {
      await onArchive(meeting.id, archived);
      if (archived) {
        toast("Meeting archived", { tone: "success", action: { label: "Undo", onClick: () => void setArchived(false) } });
      }
    } catch (e) {
      setArchiveError(e instanceof Error ? e.message : "Archive failed");
      toastError(archived ? "Could not archive the meeting" : "Could not restore the meeting", e);
    } finally {
      setArchiveBusy(false);
    }
  };
  const accessText = accessLabel(meeting.visibility, orgLabel, meeting.sharedWith);

  const openSheet = useCallback((anchor: HTMLElement | null) => {
    sheetAnchorRef.current = anchor;
    setSheetOpen(true);
  }, []);
  // Normalized again at display time: old rows can hold two links pasted together.
  const joinUrl = displayMeetingUrl(meeting.meetingUrl);

  // The tab can disappear when the meeting ends with no video.
  useEffect(() => {
    if (tab === "recording" && !hasRecordings && meeting.status !== "recording") {
      setTab("notes");
    }
  }, [tab, hasRecordings, meeting.status]);

  const enhanceIsNextStep = !live && !enhancing && !meeting.enhancedNotes;
  const confirm = useConfirm();
  // Before the first run the template may still come from the series, so nothing is ticked yet.
  const activeTemplateId = meeting.templateId ?? (meeting.enhancedNotes ? STANDARD_NOTES_ID : undefined);
  const activeTemplateTitle = noteTemplate(activeTemplateId)?.title;

  const runEnhance = async (templateId?: string) => {
    // Enhance rebuilds from the transcript, so anything the owner removed from the notes (but not the transcript)
    // can come back. Picking a template on written-up notes redoes the notes only.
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
      // A refusal comes back in the server's words.
      toastError("Could not enhance the notes", e);
    } finally {
      setEnqueueing(false);
    }
  };

  // Covers only the request; the state rides on the meeting, as Enhance's does.
  const [arabicEnqueueing, setArabicEnqueueing] = useState(false);
  const arabicJob = meeting.retranscribe?.language === "ar" ? meeting.retranscribe.state : undefined;
  const arabicBusy = arabicEnqueueing || arabicJob === "queued" || arabicJob === "running";
  const watchedArabic = useRef(arabicJob);
  useEffect(() => {
    const was = watchedArabic.current;
    watchedArabic.current = arabicJob;
    if (was !== "queued" && was !== "running") return;
    if (arabicJob === "done") toast("Arabic transcript ready", { tone: "success" });
    if (arabicJob === "failed") {
      toastError("Could not write the transcript in Arabic", new Error(meeting.retranscribe?.error ?? "Try again."));
    }
  }, [arabicJob, meeting.retranscribe?.error]);

  const runArabic = async () => {
    if (!onArabic) return;
    const ok = await confirm({
      title: "Write the transcript in Arabic?",
      message:
        "This call's transcript is written again with the Arabic model, and the notes and summary are rewritten from it. " +
        "The transcript and notes are replaced for everyone who can see this meeting. An hour-long call takes about 20 minutes.",
      confirmLabel: "Write in Arabic",
    });
    if (!ok) return;
    setArabicEnqueueing(true);
    try {
      await onArabic();
      setTab("transcript");
    } catch (e) {
      toastError("Could not write the transcript in Arabic", e);
    } finally {
      setArabicEnqueueing(false);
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
      // Shown, never swallowed: the person came here because something was already wrong.
      setBotError(err instanceof Error ? err.message : "That didn't work. Try again.");
      toastError("The notetaker did not do that", err);
    } finally {
      setBotBusy(false);
    }
  };

  /** Applied on the spot, with no confirmation: it can be undone. */
  const setAccess = useCallback(
    (next: MeetingVisibility) => {
      if (visibilityOf(meeting) === next) return;
      onChange({ ...meeting, visibility: next });
    },
    [meeting, onChange],
  );

  // Written straight through: the parent's autosave does not include `sharedWith`, so a local change alone would
  // be lost on the next refetch.
  const setShares = useCallback(
    (next: string[]) => {
      onChange({ ...meeting, sharedWith: next });
      void api.patch(meeting.id, { sharedWith: next }).catch((e) => toastError("Could not save who this is shared with", e));
    },
    [meeting, onChange],
  );

  const headActions = (
    <>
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
      {!imported && !fromTab && meeting.status === "upcoming" && (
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
      {!imported && !fromTab && showRejoinForDone(meeting) && (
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
        // Picking a template on written-up notes rewrites the notes only; the summary and its ticks stay.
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
      {arabic && onArabic && canManage && !live && (arabicBusy || canRedoInArabic(meeting)) && (
        <Button
          variant="ghost"
          size="sm"
          onClick={runArabic}
          disabled={arabicBusy}
          title="The people in this call spoke Arabic: write the transcript again with the Arabic model"
        >
          {arabicBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Languages className="h-4 w-4" />}
          {arabicBusy ? "Writing in Arabic…" : "Arabic transcript"}
        </Button>
      )}
      {canManage && onArchive && (
        <IconButton
          onClick={() => setArchived(!meeting.archivedAt)}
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
          title={live ? (fromTab ? "Stop transcribing before deleting" : "Stop the bot before deleting") : "Delete this meeting permanently"}
          className="fx-desktop-only hover:text-danger"
        >
          <Trash2 className="h-4 w-4" />
        </IconButton>
      )}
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
                onSelect={() => setArchived(!meeting.archivedAt)}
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
                {live ? (fromTab ? "Stop transcribing to delete" : "Stop the bot to delete") : "Delete"}
              </MenuItem>
            )}
          </MenuContent>
        </Menu>
      )}
    </>
  );

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col [@media(max-width:1023px)_and_(max-height:600px)]:min-h-[calc(100dvh-3rem)] [@media(max-width:1023px)_and_(max-height:600px)]:shrink-0">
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
              // As wide as the title (field-sizing where the browser has it, cols elsewhere), so the state chip sits beside
              // it.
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
                      <FromApp app="fennec" href={fennecHref}>
                        Filed in Customers
                      </FromApp>
                    ),
                  },
                ]
              : []),
            ...(libraryLink
              ? [
                  {
                    key: "library",
                    label: (
                      <FromApp app="library" href={libraryLink.pageUrl}>
                        Notes in Documents
                      </FromApp>
                    ),
                  },
                ]
              : []),
            ...(libraryLink?.spaceUrl
              ? [
                  {
                    key: "library-space",
                    label: (
                      <FromApp app="library" href={libraryLink.spaceUrl}>
                        Client space
                      </FromApp>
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
          {/* The server asks Fennec only about outside people on meetings this reader can see. */}
          {meeting.invitedAttendees && <FennecClients attendees={meeting.invitedAttendees} on={fennecPeople} before={meeting.status === "upcoming" || isActive(meeting.status)} />}
        </PageHeader>

        <Tabs
          label="Meeting sections"
          flush
          // Without their icons the sections fit a phone's width, so Ask is not past its edge.
          className="max-sm:[&_.fx-tab-icon]:hidden"
          value={tab}
          onValueChange={(next) => setTab(next as Tab)}
          items={[
            { value: "notes", label: "Notes", icon: <FileText className="h-3.5 w-3.5" /> },
            { value: "transcript", label: "Transcript", icon: <AudioLines className="h-3.5 w-3.5" />, count: meeting.transcript.length || undefined },
            ...(chatMessages.length > 0
              ? [{ value: "chat", label: "Chat", icon: <MessagesSquare className="h-3.5 w-3.5" />, count: chatMessages.length }]
              : []),
            // Only when an mp4 exists or the bot is rolling: BOT_RECORD_VIDEO is off by default.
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
      ) : fromTab ? (
        <TabMeetingBanner meeting={meeting} isOwner={isOwner || !authConfigured} />
      ) : (
        <StatusBanner
          meeting={meeting}
          canConnectBot={!authConfigured || session?.user?.role === "admin"}
          onAction={runBotAction}
          busy={botBusy}
          error={botError}
        />
      )}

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

      {/*
       * On a short viewport the page scrolls instead. These panes waive their min-content floor (`min-h-0`), which
       * left the scroller at 0 height there; `min-h-fit` restores it.
       */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden [@media(max-width:1023px)_and_(max-height:600px)]:min-h-fit">
        <div className="min-h-0 min-w-0 flex-1 overflow-hidden [@media(max-width:1023px)_and_(max-height:600px)]:min-h-fit">
          {tab === "notes" && (
            <NotesPane
              meeting={meeting}
              enhancing={enhancing}
              live={live}
              onChange={onChange}
              onEnhance={canEnhance ? () => runEnhance() : undefined}
              onOpenTranscript={() => setTab("transcript")}
              onRedact={onRedact}
            />
          )}
          {tab === "transcript" && (
            <TranscriptPane meeting={meeting} live={live} onChange={onChange} onRedact={onRedact} canManage={canManage} />
          )}
          {/* The tab state can linger after the tab is hidden. */}
          {tab === "chat" && chatMessages.length > 0 && <ChatPane meeting={meeting} />}
          {/* The tab state can linger after the tab is hidden, and RecordingPane assumes at least one recording. */}
          {tab === "recording" && hasRecordings && <RecordingPane meeting={meeting} />}
          {tab === "ask" &&
            (brand.assistantChatUrl ? (
              <AskHandoffPane meetingId={meeting.id} chatUrl={brand.assistantChatUrl} name={brand.assistantName} />
            ) : (
              <AskPane meeting={meeting} />
            ))}
        </div>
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
      {deleteOpen && onDelete && (
        <DeleteMeetingDialog
          title={meeting.title}
          onClose={() => setDeleteOpen(false)}
          onConfirm={onDelete}
          onArchiveInstead={
            onArchive && !meeting.archivedAt
              ? async () => {
                  setDeleteOpen(false);
                  await setArchived(true);
                }
              : undefined
          }
        />
      )}
    </main>
  );
}

function placeLabel(m: Pick<Meeting, "source" | "import" | "platform">): string {
  if (m.source === "tab") return ORIGIN_META.tab.label;
  return m.source === "import" && m.import ? `Imported · ${ORIGIN_META[meetingOrigin(m)].label}` : PLATFORM_META[m.platform].label;
}

/** Delete is permanent, so it asks once and offers Archive instead. */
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

function AskPane({ meeting }: { meeting: Meeting }) {
  // Switching tabs unmounts this pane; sessionStorage keeps the conversation.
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
  // Separate from `messages` so partial text never reaches sessionStorage.
  const [draft, setDraft] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    safeSession.set(storageKey, JSON.stringify(messages.slice(-40)));
  }, [messages, storageKey]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy, draft]);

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
        text="Ask questions once the meeting has a transcript. It fills in as people speak."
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

/** Labels come from `accessLabel`, so every screen uses the same words for one state. */
const ACCESS_ICONS: Readonly<Record<MeetingVisibility, typeof Globe>> = {
  org: Globe,
  admins: ShieldCheck,
  private: Lock,
};

/**
 * The hints are `MEETING_VISIBILITY_COPY`'s, so the sheet can never claim something the access rule does not
 * enforce.
 */
const ACCESS_CHOICES: readonly {
  id: MeetingVisibility;
  icon: typeof Globe;
  hint: string;
}[] = VISIBILITY_ORDER.map((v) => ({
  id: v,
  icon: ACCESS_ICONS[v],
  hint: MEETING_VISIBILITY_COPY[v].blurb,
}));

/**
 * The level is absent, not disabled, when there is nothing to decide: a single-tenant install, or a reader who
 * is not the owner (who gets a sentence). Per-person shares and link sharing are the owner's: a reader who was
 * shared in can never re-share. Sending a copy sits apart, so nobody shares the whole meeting while meaning to
 * send the notes.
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

  // A WAI-ARIA radiogroup: focus follows selection.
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
  const zoneLabelClass =
    "mb-1.5 block font-mono text-xs uppercase tracking-widest text-muted-foreground";

  return (
    <Popover anchorRef={anchorRef} open={open} onOpenChange={(next) => !next && onClose()}>
      <PopoverContent align="end" aria-label="Sharing" className="w-[380px] p-3 sm:p-4">
        <div className="w-full">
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
                        // Selection is the row's border, fill and check mark, never the focus ring, which can be on the same row.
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
            // A sentence, not disabled controls, for a reader who is not the owner.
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

          {/* Owner-only: a reader who was shared in cannot re-share or mint links. */}
          {isOwner && (
            <>
              <div aria-hidden="true" className="my-2.5 h-px bg-border" />
              <div className="flex flex-col gap-3">
                <PeopleShareZone
                  meetingId={meeting.id}
                  sharedWith={meeting.sharedWith ?? []}
                  onSetShares={onSetShares}
                />
                <LinkShareZone meetingId={meeting.id} onlyYou={visibilityOf(meeting) === "private"} />
              </div>
            </>
          )}

          {(canChooseAccess || authConfigured || isOwner) && (
            <div aria-hidden="true" className="my-2.5 h-px bg-border" />
          )}

          {/* A copy leaves the app and grants nothing. */}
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
 * One block per speaker turn, not one line per 15-second fragment. The Markdown export and the pane's copy
 * button both use it.
 */
function transcriptToMarkdown(m: Meeting): string {
  const index = speakerIndex(m.transcript);
  const inferred = inferredSpeakerLabels(m.transcript);
  return turnsToMarkdown(groupIntoTurns(m.transcript, { index }), (turn) =>
    displayTranscriptSpeaker(m, turn.segments[0], inferred, index),
  );
}

/** Takes the turns, not the meeting, so the pane can paste exactly what it shows. */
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
  // The bot rolling video must read apart from the bot only being present: people need to see whether they are
  // being recorded.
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
 * For the states that need the user to act. A live state always offers a way out: a wedged bot otherwise stays
 * until the worker's own cap, hours later.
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
  // The app knows whether the bot's Google account is signed in, which the worker does not. Null (unknown or
  // simulated) keeps the neutral copy.
  const meetRefusal = meeting.status === "failed" && needsGoogleBotConnection(meeting.platform, failReason);
  const [botConnected, setBotConnected] = useState<boolean | null>(null);
  // The notetaker's sign-in is only the playground operators' to see: anyone else's ask is refused (403).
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
    // Name the place where the host has to let the bot in: each platform calls it something different.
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

  // `recording` is red (the bot is rolling); `in_call` is quiet (present but not recording).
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
              {/* Before the bot is in the call there is no recorder, and the control would 409. */}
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
              {/*
               * Not while the bot is knocking: a rejoin withdraws the knock, and Meet stops admitting a bot that keeps doing
               * that (lib/knock-guard.ts).
               */}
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
    // Match the worker's exact refusal, not broad keywords: a bad link must not send the user to reconnect the
    // account. A worker that saw the bot signed out outranks the stored session, which can still look connected on
    // cookies Google has revoked.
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
                <a href={withBasePath("/settings/notetaker")} className={buttonClass({ size: "sm" })}>
                  <ShieldCheck aria-hidden="true" /> Sign in bot account
                </a>
              )}
              {zoomSignIn && canConnectBot && (
                <a href={withBasePath("/settings/notetaker?account=zoom")} className={buttonClass({ size: "sm" })}>
                  <ShieldCheck aria-hidden="true" /> Sign bot into Zoom
                </a>
              )}
              {teamsSignIn && canConnectBot && (
                <a href={withBasePath("/settings/notetaker?account=teams")} className={buttonClass({ size: "sm" })}>
                  <ShieldCheck aria-hidden="true" /> Sign bot into Teams
                </a>
              )}
              {passcodeNeeded && (
                <ZoomPasscodeForm busy={busy} onSubmit={(passcode) => onAction("rejoin", { passcode })} />
              )}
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

/** A Zoom link's `pwd` is an encoded token, not the passcode, so the number from the invite goes here. */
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

/** Never "in the call" while joining. */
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

function NotesPane({
  meeting,
  enhancing,
  live,
  onChange,
  onEnhance,
  onOpenTranscript,
  onRedact,
}: {
  meeting: Meeting;
  enhancing: boolean;
  live: boolean;
  onChange: (m: Meeting) => void;
  onEnhance?: () => void;
  onOpenTranscript: () => void;
  onRedact?: (edit: Redaction) => Promise<void>;
}) {
  const s = meeting.summary;
  if (!enhancing && !s && !meeting.enhancedNotes) {
    return (
      <div className="h-full overflow-y-auto px-4 pb-4 pt-5 sm:px-6 sm:pb-6">
        {live ? (
          <EmptyState
            bare
            moment="waiting"
            title="The call is still going"
            hint="The notes are written when it ends. What people say appears in the transcript as they say it."
            action={
              <Button variant="secondary" size="sm" onClick={onOpenTranscript}>
                Follow the transcript
              </Button>
            }
          />
        ) : (
          <EmptyState
            bare
            title="No notes yet"
            hint={`${meeting.source === "tab" ? "Your browser transcribes the meeting" : "The bot captures the transcript"}; Enhance turns it into a summary, action items and structured notes.`}
            action={
              onEnhance && (
                <Button variant="secondary" size="sm" onClick={onEnhance}>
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
                      Open Foxden Admin → AI
                    </a>
                  </>
                )}
              </p>
            )}
          </EmptyState>
        )}
        <AttendancePanel meeting={meeting} />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto px-4 py-4 sm:px-7 sm:py-6 lg:px-10">
      {s && <SummarySections meeting={meeting} summary={s} onChange={onChange} onRedact={onRedact} />}
      {(enhancing || meeting.enhancedNotes) && (
        <section>
          <SectionHead as="h3" title="Notes" />
          <div className="mt-2">
            {/* Machine-written, so it says so. A playground sample was written by hand. */}
            {enhancing || !meeting.enhancedNotes ? (
              <SkeletonText lines={6} />
            ) : (
              <>
                {isSampleMeeting(meeting.id) ? (
                  <MachineLine by="Sample notes" className="mb-4">
                    Written as an example, not from a real call
                  </MachineLine>
                ) : (
                  <MachineLine by="Machine generated" className="mb-4">
                    Written from the transcript
                  </MachineLine>
                )}
                <Markdown
                  source={meeting.enhancedNotes}
                  onRemoveLine={onRedact ? (line, text) => onRedact({ target: "notes", line, text }) : undefined}
                />
              </>
            )}
          </div>
        </section>
      )}
      {s && s.topics.length > 0 && <Topics topics={s.topics} onRedact={onRedact} />}
      <AttendancePanel meeting={meeting} />
    </div>
  );
}

/** A due day is a day, not an instant, so no time zone moves it. */
function dueWords(due: string, kind?: "on" | "before"): string {
  const day = shortDate(Date.parse(`${due}T12:00:00Z`), { timeZone: "UTC" });
  return kind === "before" ? `by ${day}` : day;
}

function SummarySections({
  meeting,
  summary: s,
  onChange,
  onRedact,
}: {
  meeting: Meeting;
  summary: NonNullable<Meeting["summary"]>;
  onChange: (m: Meeting) => void;
  onRedact?: (edit: Redaction) => Promise<void>;
}) {
  const work = useMeetingWork(meeting);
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
    <>
      {s.tldr && (
        <section className="group/line">
          <SectionHead
            as="h3"
            title="Summary"
            actions={
              onRedact && (
                <RemovePart
                  label="the summary"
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

      {s.actionItems.length > 0 && (
        <section>
          <SectionHead
            as="h3"
            title="Action items"
            count={s.actionItems.length}
            actions={work.linked && <PutOnBoard meeting={meeting} items={s.actionItems.filter((a) => !a.done && !work.items[a.id])} put={work.reload} />}
          />
          <ul className="mt-2 flex flex-col gap-2">
            {s.actionItems.map((a) => (
              <li key={a.id} className="group/line flex items-start gap-2">
                <Checkbox
                  checked={!!a.done}
                  onCheckedChange={() => toggle(a.id)}
                  disabled={work.linked && !!work.items[a.id]}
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
                {work.items[a.id] && <OnBoard url={work.items[a.id]!.url} />}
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

    </>
  );
}

function Topics({ topics, onRedact }: { topics: readonly string[]; onRedact?: (edit: Redaction) => Promise<void> }) {
  return (
    <section>
      <SectionHead as="h3" title="Topics" />
      <ul className="mt-2 flex flex-wrap gap-1.5">
        {topics.map((t, i) => (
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
  );
}

const TURN_ACTION_CLASS = "opacity-0 focus-visible:opacity-100 group-hover/turn:opacity-100";

/**
 * `marks` are the stored corrections, drawn as undo buttons. A correction's own replacement owns its span:
 * search marks render only around it.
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
            // Hit text needs 4.5:1, so inactive hits use the solid --warning fill, never a faded one. The active hit's
            // fill is too close to the others', so the ring is what marks it: in --selected, which clears 3:1 on every
            // surface, with an offset that separates it from the fill.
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

  // Cut at every correction and search span. A query overlapping a correction lights up only around it.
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
 * The comparator compares fields because `groupIntoTurns` returns fresh objects on every change: a new segment
 * then re-renders only the turn it extends.
 */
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
 * One paragraph over the joined text, so a phrase across a 15-second boundary can be found. Memoised on what
 * it draws, so an append does not redraw every turn.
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
  marks: CorrectionMark[];
  onUndo?: (correctionId: string) => void;
}) {
  // dir="auto": each turn reads right to left or left to right by its own first letters.
  return (
    <div dir="auto">
      <Highlighted text={text} q={query} activeOffset={activeOffset} marks={marks} onUndo={onUndo} />
    </div>
  );
});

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
  /** Owner-only, finished meetings only. Absent hides the control. */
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
 * Read from the stored rows, so it only claims what the database shows. Refetched on a status change: a live
 * call's lines are sealed as they arrive.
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
            All {info.lines} lines of this transcript are stored encrypted (AES-256-GCM), with a key this
            server holds outside the database. A copy or backup of the database does not contain what was said.
          </p>
        )}
        {info.state === "sealing" && (
          <p className="text-muted-foreground">
            {info.sealed} of {info.lines} lines are encrypted. The rest were saved before encryption was switched
            on, and are being encrypted in the background.
          </p>
        )}
        {info.state === "off" && (
          <p className="text-muted-foreground">
            This server has no encryption key configured, so the transcript is stored as plain text. Ask
            someone who can manage the server to fix this.
          </p>
        )}
        {info.state !== "off" && (
          <p className="mt-2 text-muted-foreground">
            Encrypted at rest, not end-to-end: this server decrypts it to show it to people who can see this meeting.
            The title, AI notes and summary, chat, speaker names, attendees and recording are not covered.
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** One shared empty array: the memoized turns compare by identity. */
const EMPTY_MARKS: CorrectionMark[] = [];

function TranscriptPane({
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
  canManage?: boolean;
}) {
  const brand = useBrand();
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const anchorRef = useRef<HTMLElement | null>(null);

  const [picking, setPicking] = useState<{ key: string; baseLabel: string } | null>(null);
  const [query, setQuery] = useState("");
  // Changes only what this pane shows, searches and copies; the stored transcript keeps what was heard.
  const fixSpelling = useGlossaryFix(meeting.id);
  // Applied under the glossary layer. Empty while the feature is off.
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
  const [selectedSpeakers, setSelectedSpeakers] = useState<string[]>([]);
  // Follow the live edge only while the reader is already at the bottom, or every append would pull them away
  // from what they are reading.
  const [atBottom, setAtBottom] = useState(true);
  const [pendingNew, setPendingNew] = useState(0);

  // The delta sync allocates a new array only when segments changed, so its identity is a safe memo key.
  const index = useMemo(() => speakerIndex(meeting.transcript), [meeting.transcript]);
  const allTurns = useMemo(
    () => groupIntoTurns(meeting.transcript, { index }),
    [meeting.transcript, index],
  );
  const inferred = useMemo(
    () => inferredSpeakerLabels(meeting.transcript),
    [meeting.transcript],
  );
  // Keyed exactly as the turns are. Null while any line is untimed.
  const talk = useMemo(
    () => talkTime(meeting.transcript, (s) => transcriptSpeakerKey(s, index)),
    [meeting.transcript, index],
  );

  // The filter chips are built from this too, so a rename moves both together.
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
   * The visible transcript: search, copy and the live-edge follow read this, not `allTurns`. An empty filter
   * means everyone.
   */
  const turns = useMemo(
    () =>
      selectedSpeakers.length === 0
        ? allTurns
        : allTurns.filter((t) => selectedSpeakers.includes(turnSpeakers.get(t.id) ?? "")),
    [allTurns, selectedSpeakers, turnSpeakers],
  );

  // The exact string each turn renders. The join must match the paragraph, or match offsets point at the wrong
  // place. Unmarked turns share one empty array, so only changed turns re-render.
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

  const searchQuery = useDeferredValue(query).trim();
  const searching = searchQuery.length >= 2;

  // Counts occurrences, not turns.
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

  // Only turns with a hit get the query; giving it to the rest would re-render every turn on each keystroke.
  const matchedTurns = useMemo(() => new Set(matches.map((m) => m.turnId)), [matches]);

  const activeMatch = matches.length ? matches[matchAt % matches.length] : null;

  useEffect(() => {
    setMatchAt(0);
  }, [searchQuery]);

  // `block: "center"` so a hit never lands under the sticky search bar.
  useEffect(() => {
    if (!activeMatch) return;
    scrollRef.current
      ?.querySelector(`[data-turn="${CSS.escape(activeMatch.turnId)}"]`)
      ?.scrollIntoView({ block: "center", behavior: "auto" });
  }, [activeMatch]);

  // Checks reduced motion itself, so no caller can forget it.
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

  const count = meeting.transcript.length;
  const prevCount = useRef(count);
  useEffect(() => {
    const added = count - prevCount.current;
    prevCount.current = count;
    if (added <= 0) return;
    if (atBottom) scrollToBottom(true);
    else setPendingNew((n) => n + added);
  }, [count, atBottom, scrollToBottom]);

  // Opens at a shared moment (`#t=<turnId>` or `#at=<seconds>`), else at the live edge. Retries until the turn
  // exists, because the transcript arrives after mount; `resolvedHash` makes it fire once, so it cannot fight
  // the live-edge follow.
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
        // The transcript loads in pages, so the moment may still be on its way: settle on the last turn only once it
        // stops growing.
        if (turn && turn === turns[turns.length - 1] && moment.seconds > turn.tEnd) wait = 1500;
      }
      const reveal = () => {
        const el = turnId ? scrollRef.current?.querySelector(`#t-${CSS.escape(turnId)}`) : null;
        if (!el) return; // not rendered yet: try again when more turns arrive
        resolvedHash.current = true;
        el.scrollIntoView({ block: "center", behavior: "auto" });
        // --selected, not --accent: this flash alone marks the shared turn, and --accent is under the 3:1 floor in
        // light.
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

  // Reads the turn off the DOM node so the callback stays stable and never invalidates a memoized turn.
  const openPicker = useCallback((ev: React.MouseEvent<HTMLButtonElement>) => {
    const el = ev.currentTarget;
    anchorRef.current = el;
    setPicking({
      key: el.dataset.turnKey ?? "",
      baseLabel: el.dataset.turnLabel ?? "",
    });
  }, []);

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
   * Read through refs so the callback is stable: `onRedact` changes with every edit, and a fresh prop would
   * re-render every turn.
   */
  const removeRefs = useRef({ turns, onRedact });
  removeRefs.current = { turns, onRedact };
  const removeTurn = useCallback(async (turnId: string) => {
    const { turns: current, onRedact: redact } = removeRefs.current;
    const turn = current.find((t) => t.id === turnId);
    if (!turn || !redact) return;
    await redact({ target: "transcript", segIds: turn.segments.map((seg) => seg.id) });
  }, []);

  /** Copies what is shown: filtered to a speaker, only that speaker. */
  const copyAll = useCallback(async () => {
    await copyTranscript(turnsToMarkdown(turns, displayNameFor));
  }, [turns, displayNameFor, copyTranscript]);

  /** Writes the `#t=` link that the effect above opens. */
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
    // Only an empty name clears the mapping. A name equal to the inferred label is kept: it pins it against a
    // later vote.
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
            ? meeting.source === "tab"
              ? "Listening to the meeting tab. Words appear here a few seconds after they are said."
              : `${brand.botName} is in the call. The live transcript appears here as people speak.`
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
  // One row per raw identity, which is what a rename targets. Sorted by talk time, or by turns when a line is
  // untimed.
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
    /*
     * The rail is a sibling of the scroller, never a child: `scrollRef` must stay on the element that scrolls, or
     * the live-edge follow and the `#t=` links stop working.
     */
    // A container query: the rail appears when the pane is wide enough, whatever the window is.
    <div className="@container flex h-full min-h-0">
      <div className="relative flex min-w-0 flex-1 flex-col">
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
          {/* Always mounted: a live region that appears together with its first content is usually not announced. */}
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
          {/* After the search controls, so they never move under the pointer. */}
          <Button variant="ghost" size="sm" onClick={copyAll} aria-label={copiedAll ? "Copied" : filtering ? "Copy shown" : "Copy transcript"}>
            {copiedAll ? <Check className="text-success" aria-hidden="true" /> : <Copy aria-hidden="true" />}
            <span className="hidden sm:inline">{copiedAll ? "Copied" : filtering ? "Copy shown" : "Copy transcript"}</span>
          </Button>
          <span role="status" aria-live="polite" className="sr-only">
            {copiedAll ? "Transcript copied to clipboard" : ""}
          </span>
          <TranscriptProtectionBadge meetingId={meeting.id} status={meeting.status} />
        </ToolbarBand>

        {/* Below 880px there is no rail, so this row is the only way to filter. */}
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
        // Focusable so a keyboard user can scroll the pane.
        tabIndex={0}
        role="region"
        aria-label={`Transcript, ${meeting.transcript.length} segments`}
        className="min-h-0 flex-1 overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
      >
        {/*
         * Nothing may sit above the transcript inside the scroller: content that grows there during a live call pushes
         * the reader's line down the page.
         */}
        <div className="mx-auto max-w-[68ch] px-4 py-4 sm:px-7 sm:py-6 @min-[880px]:mx-0">
          {/*
           * The filtered speaker was renamed, so the chips no longer offer the name: without a way back the pane would
           * look empty.
           */}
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
                  {/* The bot dropped or rejoined. Never close the gap silently: it would read as continuous conversation. */}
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
                      // Scoped to this turn so moving between matches redraws two turns, not all.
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

      {/* Always mounted, so its appearance and count are announced. */}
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

      {/* Hidden while the pane is under 880px wide, where the toolbar's chip row does the filtering. */}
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

/** The rename control is a separate button inside the row, so it never shares a click target with the filter. */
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
                    {/* Share of all speech; overlapping speech counts for both people. */}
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
                {/* openPicker reads the key and base label off the dataset. */}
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
              {/*
               * Labelled with the visible name: the raw key can be an opaque diarization id, which must never be read out to
               * a screen reader.
               */}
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

  // Two characters and 200ms, so typing does not send a request per key.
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
          /* Silent: free text still works. */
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
        // Only for the optimistic render: the server recomputes isOrgMember, userId and image.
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
    // Accepts "Name <address>" and a bare address.
    const bracket = raw.match(/^\s*(.+?)\s*<([^>]+@[^>]+)>\s*$/);
    if (bracket) {
      addAttendee(bracket[2], bracket[1]);
      return;
    }
    if (raw.includes("@")) addAttendee(raw);
  };

  return (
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
                  // After a tick, so a click on a suggestion registers first.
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
    </div>
  );
}

/** Below this, "late" or "left early" is only the bot and the people joining at different moments. */
const ATTENDANCE_GRACE_MS = 120_000;

/** The bot's roster snapshots against the invite list. Draws nothing when either is missing. */
function AttendancePanel({ meeting }: { meeting: Meeting }) {
  // Stored matches can predate an invitee's user record, so they are resolved again here.
  const detected = resolveDetected(meeting.detectedParticipants, meeting.invitedAttendees);
  const invited = meeting.invitedAttendees ?? [];
  if (detected.length === 0 && invited.length === 0) return null;

  const startISO = meeting.startedAt;
  const endISO =
    meeting.status === "done" && meeting.durationSec > 0
      ? new Date(Date.parse(startISO) + meeting.durationSec * 1000).toISOString()
      : undefined;

  const present = detected.map((dp) => ({
    dp,
    summary: attendanceSummary(dp, startISO, endISO),
  }));
  present.sort((a, b) => Date.parse(a.summary.joinedAt) - Date.parse(b.summary.joinedAt));
  const absent = missedInvitees(meeting.status, invited, detected);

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
                    <AttendeeAvatar email={dp.matchedEmail} displayName={name} size={24} />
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

const ATTENDEE_VISIBLE_CAP = 10;

function AttendeesRow({
  attendees,
  onOpenPerson,
}: {
  attendees: InvitedAttendee[];
  onOpenPerson?: (email: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? attendees : attendees.slice(0, ATTENDEE_VISIBLE_CAP);
  const hidden = attendees.length - visible.length;

  // `-space-x-1.5` overlaps the avatars, so each needs its own ring to stay separable.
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
            // The tier also decides interactivity: only a colleague with an account has a page to open.
            tier={attendeeTier({ isOrgMember: a.isOrgMember, userId: a.userId })}
            onClick={
              onOpenPerson
                ? (email) => onOpenPerson(email)
                : undefined
            }
          />
        ))}
        {hidden > 0 && (
          <button
            type="button"
            onClick={() => setExpanded(true)}
            // ml-3 steps out of the stack's negative gap.
            className="fx-press ml-3 inline-flex h-6 items-center rounded-full border border-border bg-surface-2 px-2 text-xs font-medium text-muted-foreground hover:border-border-strong hover:text-foreground"
          >
            +{hidden} more
          </button>
        )}
      </div>
    </div>
  );
}

/** `moment="waiting"`: a live call is still being transcribed. */
function Empty({ moment, text, action }: { moment?: FoxMoment; text: string; action?: React.ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center px-4 sm:px-8">
      <EmptyState bare moment={moment} hint={text} action={action} />
    </div>
  );
}
