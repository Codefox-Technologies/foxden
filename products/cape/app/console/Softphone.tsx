"use client";

import Link from "next/link";
import { Bell, Check, LogOut, Users, WifiOff } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { checkPreflight } from "./preflight";
// `/index` explicitly: a bare `./softphone` can resolve to this file on a case-insensitive disk.
import { createSoftphone, toDeviceCredential, type CallWarning, type DeviceCredential, type LineEvent, type PreflightResult, type SoftphoneAdapter, type SoftphoneCall } from "./softphone/index";
import { CALLER_VOLUME, callerVolumeDb } from "./softphone/leveller";
import { fileAudioReport, fileEchoReport } from "./softphone/quality";
import SoundTest, { CallerVolumeChoice, ECHO_SECONDS } from "./SoundTest";
import styles from "./Softphone.module.css";
import Worklist from "../worklist/Worklist";
import { ACTED } from "../outreach/AutoDial";
import TransferPicker, { type TransferTarget, type TransferTargets } from "./TransferPicker";
import { createConsoleAudio, type ConsoleAudio } from "./audio";
import CallMeters from "./CallMeters";
import CallKeys from "./CallKeys";
import HoldDial, { HOLD_CAP_SECONDS, nextCapDeadline } from "./HoldDial";
import Standby, { OfflineNote, type StandbyState } from "./Standby";
import PreflightChecks, { headsetWords } from "./PreflightChecks";
import OfferBand, { callerText, rangWords, type Offer } from "./OfferBand";
import AfterCall from "./AfterCall";
import CallerName from "./CallerName";
import Dialer from "./Dialer";
import WaitingForYou from "./WaitingForYou";
import { CallContext } from "./CallerHistory";
import type { OfferCallerHistory } from "./caller-summary";
import { useRinger } from "./useRinger";
import { useOfferAlerts } from "./useOfferAlerts";
import ConsentKey, { type ConsentOnCall, type ConsentRecord } from "./ConsentKey";
import { limitWords, OUTBOUND_UNAVAILABLE, refusalText, ResultBody, ResultCard, WARN_BEFORE_END_MS, type DialBasis, type DialOptions, type DialPurpose, type OutboundCall, type OutboundEnd } from "./DialPad";
import { publishConsoleDial, type CallBackItem, type PowerRequest } from "./dial-bridge";
import { dialWait, useFennecDial } from "./fennec-dial";
import { unansweredOutbound, type OutcomeSet } from "@/lib/outbound/outcomes";
import type { CallOutcomeSet } from "@/lib/campaigns/types";
import { POWER_ACTION_WORDS, type PowerActionRefusal, type PowerView } from "@/lib/campaigns/power";
import { bookingAsked, keyFor, markDoneByDefault, outcomeIn, shownSet, skipLoses, wrapupKeys } from "./outcome-keys";
import type { WrapupDraft } from "@/lib/ai/draft-types";
import { noteWithSummary, summaryFits, wrapupAiBody, type WrapupAiState } from "./ai-draft";
import { formatDuration } from "@codefox/shared/format/index.ts";
import { createReplay, replayColumns, replaySummary, type Replay as ReplayBuffer, type ReplayColumns } from "./replay";
import { safeLocal, safeSession } from "@/packages/brand/react/storage";
import { askForDesktopPermission, desktopPermission, useDesktopNoticePref, type DesktopPermission } from "@/packages/brand/react/desktop-notifications";
import { Button, Chip, buttonClass, type ChipTone } from "@/packages/brand/react/controls";
import { Alert, Banner, ProgressRing } from "@/packages/brand/react/Notice";
import { TopBar } from "@/packages/brand/react/Frame";
import { Kbd } from "@/packages/brand/react/Kbd";
import { Dot, type DotTone } from "@/packages/brand/react/Marks";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Keypad } from "@/packages/brand/react/Keypad";
import { bookingDue, NEW_BOOKING, type Booking } from "./booking";
import type { CalleeZone } from "./CallbackPicker";
import { dueWords } from "../worklist/due-words";
import { toast } from "@/packages/brand/react/Toaster";
import { useConfirm } from "@/packages/brand/react/Dialog";
import RecordingLane, { PauseBand, PauseNotice, RecordingKey } from "./RecordingLane";
import SupervisionNote from "./SupervisionNote";
import type { SupervisionNotice } from "./supervision";
import { OUTSIDE_WORDS, PROVIDER_PLACE, refusalWords, returnedWords } from "./refusals";
import { maskDigit, pausableFromCode, pauseLineFromToken, type Pausable, type RecordingView } from "./recording-pause";
import { CONSULT_OUTSIDE_WORDS, CONSULT_UNAVAILABLE, CONSULT_WORDS, consultEndedLine, consultEndedMyPart, consultHeadline, consultHolds, consultOpen, consultsOutside, consultUnavailableReason, consultWrapsUp, ownerLost, startedView, type ConsultView } from "./consult";

const CallbackPicker = lazy(() => import("./CallbackPicker"));
const ConsultBand = lazy(() => import("./ConsultBand"));
const AiDraft = lazy(() => import("./AiDraft"));
type ReturnKind = "voicemail" | "missed" | "callback";
const returnWords: Record<ReturnKind, string> = { voicemail: "voicemail", missed: "missed call", callback: "callback" };

type Phase = "Offline" | "Available" | "Connecting" | "On call" | "Wrap-up" | "Reconnecting";
type Session = { agentSessionId: string; generation: number };
type DeviceToken = Omit<DeviceCredential, "driver"> & { driver?: DeviceCredential["driver"] };
type PendingOffline = { reason: string; byName: string };
type OfflineNotice = PendingOffline & { afterCall: boolean };
/**
 * `set` absent = inbound, as older saved drafts. `outcomes` is the call's own set as the server gave it; until it is
 * read, the built-in set for `set`.
 */
type Wrapup = { interactionId: string; outcome: string; note: string; set?: OutcomeSet; outcomes?: CallOutcomeSet; callBack?: { kind: ReturnKind } | null;
  markDone?: boolean; markTouched?: boolean;
  optOut?: boolean;
  booking?: Booking;
  /** Ids and booleans only: the summary is never kept in the tab. */
  ai?: WrapupAiState };
type Dialled = { to: string; line: { label: string | null; number: string } | null; typed: string; fromNumberId: string | null;
  item?: { id: string; kind: ReturnKind | "lead" | "power"; numberId?: string; listName?: string }; purpose?: DialPurpose };
const markable = (item: Dialled["item"]) => item && item.kind !== "lead" && item.kind !== "power" ? { kind: item.kind } : null;
type CallFacts = { call: { state: string; direction?: "inbound" | "outbound"; outcome?: string | null; otherParty?: string | null; lineLabel?: string | null;
  lineNumber?: string | null; purpose?: DialPurpose | null; callBack?: { itemId: string; kind: ReturnKind } | null }; takenAway?: string | null };
const wrapupKey = "cape-console-wrapup";
/** Never the accent. */
const STATUS_TONE: Record<string, ChipTone> = { Available: "success", Ringing: "warning", "Wrap-up": "warning", Reconnecting: "warning", Away: "warning",
  "On call": "info", Calling: "info", Joining: "info", Connecting: "info", Offline: "quiet" };
const STATUS_WORD: Record<string, string> = { Available: "Available", Ringing: "Ringing", "Wrap-up": "After the call", Reconnecting: "Reconnecting", Away: "Away",
  "On call": "On a call", Calling: "Calling", Joining: "Connecting", Connecting: "Connecting", Offline: "Offline" };
const availabilityKey = "cape-console-available";
/** Past this the browser never reached the call: the console says so, hands the caller back and signs the line in again. */
const CONNECT_LIMIT_MS = 20_000;
/**
 * Inside the engine's 10 s for the agent's join (`AGENT_JOIN_LIMIT_SECONDS`), so the console gives up before the engine
 * does.
 */
const OUTBOUND_CONNECT_LIMIT_MS = 8_000;
/**
 * Told to the server only after this: a blip the line rides out should not send a caller to voicemail because nobody
 * looked present.
 */
const LINE_REPORT_DELAY_MS = 5_000;
/**
 * A ringing line counts as heard above this (RMS dBFS, three readings running, 0.3 s). -50 is line hiss; -35 is a ring or a
 * voice someone can actually hear.
 */
const LINE_HEARD_DBFS = -35;
/** A single failed poll (a network blip) is retried silently by the next tick. */
const POLL_FAILURES_BEFORE_ALERT = 2;
type Measured = { interactionId: string; buffer: ReplayBuffer; label: string; caller: string };
type Filed = { interactionId: string; outcome: string; label: string; durationMs: number | null; holds: number; heldMs: number; columns: ReplayColumns | null };
const KICKER_DOT: Record<string, DotTone> = { live: "success", consult: "info", ring: "attention", hold: "attention", join: "info", wait: "neutral", wrap: "neutral" };
const timesWord = (n: number) => n === 1 ? "once" : n === 2 ? "twice" : `${n} times`;
/**
 * On an outbound call nothing until its own set is read, never a guess. An inbound call only ever takes the built-in
 * inbound set.
 */
const callSet = (w: Pick<Wrapup, "set" | "outcomes">): CallOutcomeSet | null => shownSet(w.set, w.outcomes);
function isCallSet(v: unknown): v is CallOutcomeSet {
  const s = v as CallOutcomeSet | null;
  return !!s && typeof s.id === "string" && (s.direction === "inbound" || s.direction === "outbound") && Array.isArray(s.groups) && s.groups.length > 0
    && s.groups.every(g => typeof g.code === "string" && typeof g.label === "string" && Array.isArray(g.outcomes)
      && g.outcomes.every(o => typeof o.code === "string" && typeof o.label === "string" && !!o.flags));
}
async function readCallSet(interactionId: string): Promise<CallOutcomeSet | null> {
  try {
    const response = await fetch(`/api/agent/outcome-set?interactionId=${encodeURIComponent(interactionId)}`, { credentials: "same-origin", cache: "no-store" });
    const body = response.ok ? await response.json() as { outcomeSet?: unknown } : null;
    return isCallSet(body?.outcomeSet) ? body.outcomeSet : null;
  } catch { return null; }
}

type HoldInfo = { confirmed: boolean; capDeadline: number | null };
type ServerHold = { state: "requested" | "confirmed"; capInSeconds: number } | { state: "failed"; failed: "hold" }
  | { state: "failed"; failed: "resume"; confirmed: boolean; capInSeconds: number };
const HOLD_FAILED = "The caller couldn’t be put on hold, so they can still hear you. Press Hold to try again, or use Mute.";
const RESUME_FAILED = "Taking the caller off hold didn’t work, so they may still be on hold. Press Resume to try again.";
type Run = {
  abort: AbortController;
  audio: ConsoleAudio;
  release: () => void;
  phase: Phase;
  attempt: number;
  automatic: boolean;
  session?: Session;
  phone?: SoftphoneAdapter;
  call?: SoftphoneCall;
  control?: "hold" | "transfer" | "consult";
  /** A status read asked before then is out of date. */
  consultChangedAt?: number;
  /** A status read asked before then is out of date. */
  recordingChangedAt?: number;
  /** A status read asked before then is out of date. */
  holdChangedAt?: number;
  endDuringTransfer?: () => void;
  declining?: string;
  offersVersion?: number;
  pendingOffline?: PendingOffline | null;
  retired?: PendingOffline;
  /** While the adapter signs the line in again: no offers, no accept, nothing that heartbeats. */
  lineDown?: boolean;
  lineReported?: boolean;
  lineReport?: ReturnType<typeof setTimeout>;
  connectTimer?: ReturnType<typeof setTimeout>;
  lastPendingPoll?: number;
  pollFailures?: number;
  poll?: ReturnType<typeof setInterval>;
  refreshTimer?: ReturnType<typeof setTimeout>;
  restoreTimer?: ReturnType<typeof setTimeout>;
};

/**
 * Tested on the 1 s poll tick, whose ticks can land a hair under 1,000 ms apart: a 5,000 threshold would miss its fifth tick
 * and read every 6 s. 4,900 is a true 5 s.
 */
type AssistantCall = { id: string; to: string; purpose: DialPurpose; fromNumberId: string | null; fennecContactId: string | null };

const STATUS_READ_MS = 4900, STATUS_READ_FAST_MS = 900;
export const statusReadDue = (now: number, last: number | undefined, fast: boolean) => now - (last ?? -Infinity) >= (fast ? STATUS_READ_FAST_MS : STATUS_READ_MS);

/**
 * The phone credential is renewed `REFRESH_LEAD_SECONDS` before it runs out (Twilio's dies at exactly its TTL). A renewal that
 * fails (a network blip, a waking laptop, the engine restarting) is retried for `REFRESH_GIVE_UP_MS` before she is told.
 */
export const REFRESH_LEAD_SECONDS = 300, REFRESH_RETRY_MS = 5_000, REFRESH_GIVE_UP_MS = 120_000;
export const refreshDelayMs = (ttlSeconds: number) =>
  Math.max(1000, (ttlSeconds - (ttlSeconds > 2 * REFRESH_LEAD_SECONDS ? REFRESH_LEAD_SECONDS : 10)) * 1000);
/** When to try a failed renewal again (`Date.now()` clock: it counts a laptop's sleep), or null: give up and say so. */
export const refreshRetryIn = (failedSince: number, now: number): number | null => now - failedSince < REFRESH_GIVE_UP_MS ? REFRESH_RETRY_MS : null;
/**
 * When the retry window opened: now for a first failure, or after a gap longer than the whole window between two
 * tries (that was a sleep, not two minutes of trying). The first try on waking (often before the Wi-Fi) must not
 * be the last.
 */
export const refreshWindowFrom = (failedSince: number | null, lastTry: number, now: number) =>
  failedSince === null || now - lastTry > REFRESH_GIVE_UP_MS ? now : failedSince;

export function formatElapsed(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

const BROWSER_REFUSALS: Record<string, string> = {
  NotAllowedError: "Microphone permission was denied. Allow microphone access in your browser, then try again.",
  NotFoundError: "No microphone was found. Plug in your headset, then try again.",
  OverconstrainedError: "No microphone was found. Plug in your headset, then try again.",
  NotReadableError: "Your microphone can’t be opened: another app may be using it. Close that app, then try again.",
  NotSupportedError: "The browser won’t allow a microphone here. Allow the microphone for this site, or use a current Chrome, Edge or Firefox, then try again.",
};

export function formatSoftphoneError(error: unknown): string {
  if (error instanceof Error && BROWSER_REFUSALS[error.name]) return BROWSER_REFUSALS[error.name];
  if (typeof DOMException !== "undefined" && error instanceof DOMException) return error.message;
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string") {
    return "code" in error && !("refusal" in error) ? `${error.code}: ${error.message}` : error.message;
  }
  return "Your phone didn’t work just now. Try again.";
}

const HOLD_UNAVAILABLE = "Hold isn't available on this line yet: the caller would still hear you. Use Mute instead.";
const CONSULT_UNAVAILABLE_FALLBACK = CONSULT_UNAVAILABLE.unproven;
export function holdUnavailableReason(credential: DeviceCredential): string | null {
  return credential.holds === false ? HOLD_UNAVAILABLE : null;
}

export default function Softphone({ userId = "", visible = true, worklistPage = false, onCallState, settings = false, playground = false }: {
  userId?: string; visible?: boolean;
  settings?: boolean;
  /** The playground connects no carrier on purpose, so there is no setup notice on arrival. */
  playground?: boolean;
  worklistPage?: boolean;
  onCallState?: (state: "live" | "held" | null) => void;
}) {
  const preflightKey = `cape-preflight:${userId}`;
  const checked = useRef<PreflightResult | null>(null);
  const [pendingOffline, setPendingOffline] = useState<PendingOffline | null>(null);
  const [awayMisses, setAwayMisses] = useState<number | null>(null);
  const [offlineNotice, setOfflineNotice] = useState<OfflineNotice | null>(null);
  const [qualityWarning, setQualityWarning] = useState(false);
  const [line, setLine] = useState<{ reason: string } | null>(null);
  const [quietLine, setQuietLine] = useState<{ side: "caller" | "mic"; at: number } | null>(null);
  const [connectLeft, setConnectLeft] = useState<number | null>(null);
  const draftKey = `${wrapupKey}:${userId}`;
  // Survives a reload, so a call that ends while the page is gone still reaches wrap-up.
  const callKey = `cape-console-call:${userId}`;
  const transferKey = `cape-console-transferred:${userId}`;
  const transferred = useRef(new Set<string>());
  const dialled = useRef(new Map<string, Dialled>());
  const answered = useRef(new Set<string>());
  const [outbound, setOutboundState] = useState<OutboundCall | null>(null);
  const outboundRef = useRef<OutboundCall | null>(null);
  const setOutbound = (next: OutboundCall | null) => { outboundRef.current = next; setOutboundState(next); };
  const [ended, setEnded] = useState<(OutboundEnd & { retry: Dialled }) | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [dialling, setDialling] = useState(false);
  const connectLimitMs = dialling ? OUTBOUND_CONNECT_LIMIT_MS : CONNECT_LIMIT_MS;
  const restoringCall = useRef<string | null>(null);
  const transferButton = useRef<HTMLButtonElement | null>(null);
  const [heldAt, setHeldAt] = useState<number | null>(null);
  const heldRef = useRef(false);
  heldRef.current = heldAt !== null;
  const [holdUnavailable, setHoldUnavailable] = useState<string | null>(null);
  const [holdElapsed, setHoldElapsed] = useState(0);
  const [holdInfo, setHoldInfo] = useState<HoldInfo | null>(null);
  /** The meters keep quiet about the caller while the hold reaches them. */
  const [holdClickedAt, setHoldClickedAt] = useState<number | null>(null);
  /** The silence levels were calibrated on real Telnyx calls; Twilio's were not. */
  const [calibratedLevels, setCalibratedLevels] = useState(false);
  const [placesCalls, setPlacesCalls] = useState(true);
  /** On Twilio the agent's outbound room plays the ringback itself (`lib/driver/twilio/ringback.ts`), from the dial. */
  const [lineRingsBack, setLineRingsBack] = useState(false);
  const speakerKey = `cape-speaker:${userId}`;
  const speaker = useRef<string | null>(null);
  const [speakerId, setSpeakerId] = useState<string | null>(null);
  /** How loud the caller plays, in dB, remembered here. A stored preset name still reads, at its dB. */
  const volumeKey = `cape-caller-volume:${userId}`;
  const callerVolume = useRef<number>(CALLER_VOLUME.initial);
  const [volumeChoice, setVolumeChoice] = useState<number>(CALLER_VOLUME.initial);
  const [soundTools, setSoundTools] = useState(false);
  const micKey = `cape-microphone:${userId}`;
  const microphone = useRef<string | null>(null);
  const [micId, setMicId] = useState<string | null>(null);
  const [devicePickers, setDevicePickers] = useState({ speaker: false, mic: false });
  const [echoing, setEchoing] = useState(false);
  const echoCall = useRef<SoftphoneCall | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [control, setControl] = useState<"hold" | "transfer" | "consult" | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);
  const [consult, setConsultState] = useState<ConsultView | null>(null);
  const consultRef = useRef<ConsultView | null>(null);
  const setConsult = (next: ConsultView | null) => { consultRef.current = next; setConsultState(next); };
  const [consultUnavailable, setConsultUnavailable] = useState<string | null>(null);
  const [consultOutside, setConsultOutside] = useState(false);
  const [recording, setRecordingState] = useState<RecordingView | null>(null);
  const recordingRef = useRef<RecordingView | null>(null);
  const setRecording = (next: RecordingView | null) => { recordingRef.current = next; setRecordingState(next); };
  const [recordingLock, setRecordingLock] = useState<Pausable | null>(null);
  const [pauseLine, setPauseLine] = useState<Pausable | null>(null);
  const pausingRef = useRef(false);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [keypadSent, setKeypadSent] = useState<{ digit: string; masked: boolean }[]>([]);
  const togglePauseRef = useRef<(action?: "pause" | "resume") => Promise<void>>(async () => {});
  const [supervision, setSupervisionState] = useState<SupervisionNotice | null>(null);
  const [power, setPower] = useState<PowerView | null>(null);
  const supervisionRef = useRef<SupervisionNotice | null>(null);
  const setSupervision = (next: SupervisionNotice | null) => { supervisionRef.current = next; setSupervisionState(next); };
  const [consultSheet, setConsultSheet] = useState(false);
  const consultButton = useRef<HTMLButtonElement | null>(null);
  const [wrapNote, setWrapNote] = useState<string | null>(null);
  const [consultReturn, setConsultReturn] = useState<string | null>(null);
  const consultAsks = useRef(new Map<string, string>());
  const callIdRef = useRef<string | null>(null);
  const [targetsKey, setTargetsKey] = useState(0);
  const [declining, setDeclining] = useState<string | null>(null);
  const active = useRef<Run | null>(null);
  const endedByMe = useRef(new Set<string>());
  const assistantCalls = useRef(new Set<string>());
  const [preflight, setPreflight] = useState<PreflightResult | "checking" | null>(null);
  const [preflightFault, setPreflightFault] = useState<"mic" | "media" | "setup" | null>(null);
  const [waitingSince, setWaitingSince] = useState<number | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [keypad, setKeypad] = useState(false);
  const [wrapup, setWrapup] = useState<Wrapup | null>(null);
  const [aiDraft, setAiDraftState] = useState<{ interactionId: string; draft: WrapupDraft } | null>(null);
  const aiDraftRef = useRef<{ interactionId: string; draft: WrapupDraft } | null>(null);
  const wrapupRef = useRef<Wrapup | null>(null);
  const callSets = useRef(new Map<string, CallOutcomeSet>());
  const [setReads, setSetReads] = useState(0);
  const [saving, setSaving] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const confirm = useConfirm();
  /** The browser never joined the call it accepted, so retrying can never succeed: the agent may discard it. */
  const [notJoined, setNotJoined] = useState(false);
  const savingRef = useRef(false);
  const [hangingUp, setHangingUp] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState<DesktopPermission>("default");
  const desktopNotices = useDesktopNoticePref();
  const [currentOffer, setCurrentOffer] = useState<Offer | null>(null);
  const [phase, setPhase] = useState<Phase>("Offline");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [callId, setCallIdState] = useState<string | null>(null);
  const setCallId = (next: string | null) => { callIdRef.current = next; setCallIdState(next); };
  const [muted, setMuted] = useState(false);
  const [connectedAt, setConnectedAt] = useState<number | null>(null);
  const [connectedIn, setConnectedIn] = useState<number | null>(null);
  const [answeredIn, setAnsweredIn] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [reconnectNeeded, setReconnectNeeded] = useState(false);
  const [reattaching, setReattaching] = useState(false);
  /** She and the caller can already hear each other, so Mute and Hang up are live. Not on a re-attach. */
  const [joining, setJoining] = useState(false);
  const [reattachedAt, setReattachedAt] = useState<number | null>(null);
  const measured = useRef<Measured | null>(null);
  const [filed, setFiled] = useState<Filed | null>(null);

  useEffect(() => {
    const saved = safeSession.get(preflightKey);
    if (saved === "pass" || saved === "pass_relay" || saved === "degraded") {
      checked.current = saved;
      setPreflight(saved);
    }
    // The browser's `online` and `connection` events do not invalidate the headset check: a brief flap or a Wi-Fi
    // change is not a lost connection. A sustained loss is the line watchdog's (`onLine`), a media fault on a live call
    // the `warning` handler's.
  }, [preflightKey]);

  useEffect(() => {
    speaker.current = safeLocal.get(speakerKey) || null;
    setSpeakerId(speaker.current);
    microphone.current = safeLocal.get(micKey) || null;
    setMicId(microphone.current);
    callerVolume.current = callerVolumeDb(safeLocal.get(volumeKey));
    setVolumeChoice(callerVolume.current);
  }, [speakerKey, volumeKey, micKey]);

  function chooseVolume(db: number) {
    callerVolume.current = db;
    setVolumeChoice(db);
    safeLocal.set(volumeKey, String(db));
    active.current?.phone?.setCallerVolume?.(db);
  }

  function chooseSpeaker(id: string | null) {
    speaker.current = id;
    setSpeakerId(id);
    if (id) safeLocal.set(speakerKey, id); else safeLocal.remove(speakerKey);
    active.current?.phone?.setSpeaker?.(id);
    active.current?.audio.speaker(id);
  }

  /** From the next call on; the call in progress keeps the microphone it opened. */
  function chooseMic(id: string | null) {
    microphone.current = id;
    setMicId(id);
    if (id) safeLocal.set(micKey, id); else safeLocal.remove(micKey);
    active.current?.phone?.setMicrophone?.(id);
  }

  async function testHeadset() {
    const run = active.current;
    if (!run?.session || run.phase !== "Available" || run.call || echoCall.current) return;
    setEchoing(true);
    try {
      const probe = toDeviceCredential(await request<DeviceToken>(run, "/api/agent/device-token", { ...run.session, purpose: "preflight" }));
      const phone = createSoftphone(probe);
      if (!isActive(run) || !phone.echo) { setEchoing(false); return; }
      phone.setSpeaker?.(speaker.current);
      phone.setMicrophone?.(microphone.current);
      phone.setCallerVolume?.(callerVolume.current);
      const call = await phone.echo(probe);
      echoCall.current = call;
      const limit = setTimeout(() => call.hangup(), ECHO_SECONDS * 1000);
      call.on("ended", () => {
        clearTimeout(limit);
        echoCall.current = null;
        setEchoing(false);
        fileEchoReport(call.audioReport?.() ?? null);
      });
      call.on("error", () => call.hangup());
    } catch (failure) {
      setEchoing(false);
      toast("The headset test didn’t start", { tone: "danger", description: formatSoftphoneError(failure) });
    }
  }

  async function ensurePreflight(run: Run) {
    if (checked.current) { setPreflight(checked.current); return; }
    setPreflight("checking");
    setPreflightFault(null);
    try {
      const probe = toDeviceCredential(await request<DeviceToken>(run, "/api/agent/device-token", { ...run.session, purpose: "preflight" }));
      if (!isActive(run)) return;
      const result = await checkPreflight(createSoftphone(probe), probe, run.abort.signal, level => {
        if (isActive(run)) setMicLevel(level);
      });
      if (!isActive(run)) return;
      setPreflight(result);
      if (result === "fail") throw new Error("The headset check failed: no sound came back. Check your headset and your internet connection, then press Check again.");
      checked.current = result;
      safeSession.set(preflightKey, result);
    } catch (failure) {
      // A line that cannot mint a pre-flight token is the server's setting, never her headset or network.
      const setup = (failure as { code?: unknown })?.code === "preflight_unavailable";
      if (isActive(run)) { setPreflight("fail"); setPreflightFault(setup ? "setup" : "media"); }
      throw failure;
    }
  }

  function rememberTransfer(interactionId: string, pending: boolean) {
    if (pending) transferred.current.add(interactionId);
    else transferred.current.delete(interactionId);
    safeSession.set(transferKey, JSON.stringify([...transferred.current]));
  }

  function clearHold() {
    setHeldAt(null);
    setHoldElapsed(0);
    setHoldInfo(null);
  }

  function rememberAvailability(available: boolean) {
    if (available) safeSession.set(availabilityKey, "1");
    else safeSession.remove(availabilityKey);
  }

  function rememberCall(interactionId: string | null) {
    if (interactionId) safeSession.set(callKey, interactionId);
    else safeSession.remove(callKey);
  }

  function isActive(run: Run) {
    return active.current === run;
  }

  function draftFor(interactionId: string, outbound: { callBack: { kind: ReturnKind } | null } | null): Wrapup {
    return outbound ? { interactionId, outcome: "", note: "", set: "outbound", callBack: outbound.callBack } : { interactionId, outcome: "", note: "" };
  }
  function dialledDraft(interactionId: string): Wrapup {
    if (wrapupRef.current?.interactionId === interactionId) return wrapupRef.current;
    const meta = dialled.current.get(interactionId);
    return draftFor(interactionId, meta ? { callBack: markable(meta.item) } : null);
  }

  /** Returns whether there is a wrap-up to do. */
  function closedCall(interactionId: string, detail: CallFacts): boolean {
    const c = detail.call;
    if (c.direction === "outbound" && unansweredOutbound(c.outcome ?? null)) {
      const to = c.otherParty ?? "";
      const line = c.lineNumber ? { label: c.lineLabel ?? null, number: c.lineNumber } : null;
      const item = c.callBack ? { id: c.callBack.itemId, kind: c.callBack.kind } : undefined;
      setEnded({ interactionId, to, line, call: { result: c.outcome ?? null, detail: null }, callBack: item ? { kind: item.kind } : null,
        retry: { to, typed: to, line, fromNumberId: null, item, purpose: c.purpose ?? undefined } });
      if (wrapupRef.current?.interactionId === interactionId) updateWrapup(null);
      return false;
    }
    updateWrapup(wrapupRef.current?.interactionId === interactionId ? wrapupRef.current
      : draftFor(interactionId, c.direction === "outbound" ? { callBack: c.callBack ? { kind: c.callBack.kind } : null } : null));
    return true;
  }

  /**
   * The customer's final status can trail her own leg. If the read says the call was answered inside one poll, the card
   * gives way to the wrap-up.
   */
  function endDialled(run: Run, interactionId: string) {
    const meta = dialled.current.get(interactionId)!;
    if (answered.current.has(interactionId)) {
      updateWrapup(dialledDraft(interactionId));
      changePhase(run, "Wrap-up");
      return;
    }
    freeMeasured();
    setCurrentOffer(null);
    setOutbound(null);
    const last = outboundRef.current;
    const seen = last?.interactionId === interactionId && last.state === "ended" ? last : null;
    setEnded({ interactionId, to: meta.to, line: meta.line, call: seen, callBack: markable(meta.item), retry: meta });
    changePhase(run, "Available");
    if (seen) return;
    void (async () => {
      for (let i = 0; i < 10 && isActive(run); i++) {
        try {
          const call = await readOutbound();
          if (!isActive(run)) return;
          if (call?.interactionId === interactionId && (call.state === "ended" || call.state === "connected")) {
            if ((call.state === "connected" || call.result === "answered") && call.detail !== "answered-without-agent") {
              answered.current.add(interactionId);
              if (run.phase === "Available" && !run.call) {
                setEnded(current => current?.interactionId === interactionId ? null : current);
                updateWrapup(dialledDraft(interactionId));
                changePhase(run, "Wrap-up");
              }
              return;
            }
            setEnded(current => current?.interactionId === interactionId ? { ...current, call } : current);
            return;
          }
        } catch { /* The next read asks again. */ }
        await new Promise(resolve => setTimeout(resolve, 800));
      }
    })();
  }

  function changePhase(run: Run, next: Phase) {
    run.phase = next;
    setPhase(next);
  }

  function watchRestoration(run: Run, remainingMs = 45000) {
    clearTimeout(run.restoreTimer);
    run.restoreTimer = setTimeout(() => {
      if (isActive(run) && restoringCall.current) stop("Could not reconnect to your call. Go available to check again.");
    }, remainingMs);
  }

  function stop(message: string | null = null, forgetAvailability = false) {
    if (forgetAvailability) {
      rememberAvailability(false);
      setReconnectNeeded(false);
    }
    const run = active.current;
    active.current = null;
    if (run) {
      run.abort.abort();
      clearInterval(run.poll);
      clearTimeout(run.refreshTimer);
      clearTimeout(run.restoreTimer);
      clearTimeout(run.connectTimer);
      clearTimeout(run.lineReport);
      try {
        echoCall.current?.hangup();
        run.phone?.destroy();
      } finally {
        run.audio.close();
        run.release();
      }
    }
    clearHold();
    setControl(null);
    setTransferOpen(false);
    setConsultSheet(false);
    setConsult(null);
    setConsultReturn(null);
    setDeclining(null);
    setPhase("Offline");
    setPendingOffline(null);
    setStarting(false);
    setOffers([]);
    setCallId(null);
    setMuted(false);
    setConnectedAt(null);
    setConnectedIn(null);
    setAnsweredIn(null);
    setReattachedAt(null);
    setReattaching(false);
    setJoining(false);
    setKeypad(false);
    setHangingUp(false);
    setLine(null);
    setQuietLine(null);
    setConnectLeft(null);
    setFiled(null);
    setEnded(null);
    setOutbound(null);
    setError(message);
  }

  useEffect(() => {
    if (!settings || playground) return;
    let live = true;
    void fetch("/api/admin/calling/status").then(r => r.ok ? r.json() : null).then((body: { status?: { server?: { providerUnconfigured?: boolean } } } | null) => {
      if (live && body?.status?.server?.providerUnconfigured) setError(current => current ?? refusalWords(503, "provider_unconfigured"));
    }).catch(() => undefined);
    return () => { live = false; };
  }, [settings, playground]);

  useEffect(() => {
    let mounted = true;
    setNotificationPermission(desktopPermission());
    try {
      const savedTransfers: unknown = JSON.parse(safeSession.get(transferKey) || "[]");
      if (Array.isArray(savedTransfers)) transferred.current = new Set(savedTransfers.filter((id): id is string => typeof id === "string"));
    } catch { /* Storage unavailable. */ }
    try {
      const parsed = JSON.parse(safeSession.get(draftKey) || "null") as Wrapup | null;
      // A saved set that can't be drawn is dropped (the call's set is read again); the outcome must be one of it.
      const drawable = parsed && parsed.outcomes !== undefined && !isCallSet(parsed.outcomes) ? { ...parsed, outcomes: undefined } : parsed;
      // An outbound draft with no set of its own keeps its note, never an outcome chosen without one.
      const saved = drawable && !callSet(drawable) ? { ...drawable, outcome: "" } : drawable;
      if (saved && typeof saved.interactionId === "string" && typeof saved.note === "string"
        && (saved.outcome === "" || outcomeIn(callSet(saved), saved.outcome))) {
        wrapupRef.current = saved;
        setWrapup(saved);
      }
    } catch { /* A blocked store must not prevent calling. */ }
    // Let effect cleanup cancel a replayed mount before queuing a Web Lock request.
    void Promise.resolve().then(async () => {
      if (!mounted) return;
      const lastCall = safeSession.get(callKey);
      restoringCall.current = lastCall;
      if (lastCall) {
        try {
          const response = await fetch(`/api/calls/${encodeURIComponent(lastCall)}`, { credentials: "same-origin", cache: "no-store" });
          const detail = response.ok ? await response.json() as CallFacts : null;
          if (!mounted) return;
          if (detail?.call.state === "closed" && wrapupRef.current?.interactionId !== lastCall) closedCall(lastCall, detail);
          if (detail?.call.state === "closed") { restoringCall.current = null; rememberCall(null); }
        } catch { /* Offline: the re-attach path still runs. */ }
      }
      if (safeSession.get(availabilityKey) === "1") {
        setReconnectNeeded(true);
        goAvailable(true);
      }
    });
    const onPageHide = () => stop();
    window.addEventListener("pagehide", onPageHide);
    return () => {
      mounted = false;
      window.removeEventListener("pagehide", onPageHide);
      stop();
    };
  }, []);

  useEffect(() => {
    if (phase !== "Connecting" && phase !== "On call" && phase !== "Reconnecting") return;
    // An in-app link would take the agent away from the call's keys. The softphone stays mounted, so the caller is not
    // held.
    const guard = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || (link.target && link.target !== "_self")) return;
      const url = new URL(link.href, location.href);
      if (url.origin !== location.origin || url.pathname === location.pathname) return;
      if (!visible && url.pathname === "/console") return;
      event.preventDefault();
      event.stopPropagation();
      setError("Hang up before leaving the Phone page: the call’s buttons are only here.");
    };
    window.addEventListener("click", guard, true);
    return () => window.removeEventListener("click", guard, true);
  }, [phase, visible]);

  useEffect(() => {
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  const ringingNew = phase === "Available" && !line && offers.some(offer => !offer.reattach);
  // The audio runs only while it has something to play: a running context costs about 1.7 % of a core. Waking needs no
  // gesture once the page has had one.
  const audioWanted = ringingNew || phase === "Connecting" || phase === "On call" || (phase === "Reconnecting" && !!callId);
  useEffect(() => {
    const audio = active.current?.audio;
    if (!audio) return;
    if (audioWanted) audio.wake(); else audio.sleep();
  }, [audioWanted, phase]);
  // An offer rings with its own trill, never the ringback she hears on her own outbound calls.
  const ring = useRinger({ ringing: ringingNew, audio: () => active.current?.audio, quiet: reducedMotion, sound: "incoming" });
  const ringingOffers = useMemo(() => ringingNew ? offers.filter(offer => !offer.reattach) : [], [ringingNew, offers]);
  useOfferAlerts(ringingOffers, reducedMotion);

  useEffect(() => {
    if (phase === "Available") setWaitingSince(since => since ?? Date.now());
    else setWaitingSince(null);
  }, [phase]);

  useEffect(() => {
    if (!audioWanted) return;
    // An automatic re-attach starts the run's audio without a gesture, asleep: any click, tap or key wakes it (and the
    // meters, and a ring that could not sound). A touch activates the page only on its pointerup/touchend, so those are
    // listened to too.
    const wake = () => active.current?.audio.wake();
    const events = ["pointerdown", "pointerup", "touchend", "click", "keydown"] as const;
    for (const name of events) window.addEventListener(name, wake, true);
    return () => { for (const name of events) window.removeEventListener(name, wake, true); };
  }, [audioWanted]);

  useEffect(() => {
    if (phase !== "Connecting") return;
    const started = performance.now();
    const timer = setInterval(() => setConnectLeft(Math.max(0, Math.ceil((connectLimitMs - (performance.now() - started)) / 1000))), 1000);
    return () => clearInterval(timer);
  }, [phase, connectLimitMs]);

  useEffect(() => {
    if (connectedAt === null) return;
    const tick = () => setElapsed(performance.now() - connectedAt);
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [connectedAt]);

  useEffect(() => {
    if (heldAt === null) return;
    let chimed = false;
    const tick = () => {
      const elapsed = performance.now() - heldAt;
      setHoldElapsed(elapsed);
      if (elapsed < 60000 || chimed) return;
      chimed = true;
      const context = active.current?.audio.get();
      if (!context || context.state !== "running") return;
      const tone = context.createOscillator();
      const gain = context.createGain();
      tone.frequency.value = 660;
      gain.gain.setValueAtTime(0, context.currentTime);
      gain.gain.linearRampToValueAtTime(0.025, context.currentTime + 0.02);
      gain.gain.linearRampToValueAtTime(0, context.currentTime + 0.3);
      tone.connect(gain).connect(context.destination);
      tone.onended = () => { tone.disconnect(); gain.disconnect(); };
      tone.start();
      tone.stop(context.currentTime + 0.3);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [heldAt]);

  async function request<T>(run: Run, path: string, body?: object, timeoutMs?: number): Promise<T> {
    const deadline = new AbortController();
    const timer = timeoutMs ? setTimeout(() => deadline.abort(new DOMException("Confirmation timed out", "TimeoutError")), timeoutMs) : undefined;
    try {
      const response = await fetch(path, {
        method: body === undefined ? "GET" : "POST",
        credentials: "same-origin",
        cache: "no-store",
        signal: timeoutMs ? AbortSignal.any([run.abort.signal, deadline.signal]) : run.abort.signal,
        ...(body === undefined ? {} : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      }).catch((failure: unknown) => {
        // A dropped connection (TypeError "Failed to fetch") is Cape not answering; an abort or timeout keeps its name.
        if (failure instanceof TypeError) throw Object.assign(new Error(refusalWords(503, undefined)), { refusal: true });
        throw failure;
      });
      // A proxy's page during a deploy roll is not JSON; it reads as Cape not answering, not as a parse error.
      const data = await response.json().catch(() => null);
      if (!response.ok || data === null) {
        if (response.status === 409 && data?.code === "forced_offline" && isActive(run)) {
          // A lead took this session offline: not an error, so say who and why. A save in flight finishes first (it may
          // be what let the engine end the session), then goes offline itself.
          const asked = { reason: String(data.reason), byName: String(data.byName) };
          if (savingRef.current) run.retired = asked;
          else retire(run, asked);
        } else if (response.status === 409 && data?.code === "stale_session" && isActive(run)) {
          stop("Your phone was opened somewhere else (another tab, window or computer), so it went offline here. To take calls here instead, press Go available.", true);
        }
        if (!data) throw Object.assign(new Error(refusalWords(response.ok ? 502 : response.status, undefined)), { refusal: true });
        throw Object.assign(new Error(refusalWords(response.status, data.code)), { code: data.code, detail: data.detail, set: data.set, refusal: true,
          ...(typeof data.fix === "string" ? { fix: data.fix } : {}),
          ...(typeof data.reason === "string" ? { reason: data.reason } : {}),
          ...(data.claimedBy?.name ? { detail: data.claimedBy.name } : {}), ...(data.takenBy?.name ? { detail: data.takenBy.name } : {}) });
      }
      return data as T;
    } finally { clearTimeout(timer); }
  }

  async function initialize(run: Run) {
    if (run.automatic) {
      let granted = false;
      try {
        granted = (await navigator.permissions.query({ name: "microphone" as PermissionName })).state === "granted";
      } catch {
        // Unsupported permission queries cannot safely authorize an automatic prompt.
      }
      if (!isActive(run)) return;
      if (!granted) {
        stop();
        return;
      }
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setPreflight("fail");
      setPreflightFault("mic");
      throw new Error("This browser can’t use a microphone here. Use a current Chrome, Edge or Firefox.");
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
    } catch (micError) {
      if (isActive(run)) { setPreflight("fail"); setPreflightFault("mic"); }
      throw micError;
    }
    if (!isActive(run)) return;
    run.session = await request<Session>(run, "/api/agent/session", run.automatic ? { resume: true } : {});
    if (!isActive(run)) return;
    const token = toDeviceCredential(await request<DeviceToken>(run, "/api/agent/device-token", run.session));
    if (!isActive(run)) return;
    setHoldUnavailable(holdUnavailableReason(token));
    setConsultUnavailable(consultUnavailableReason(token));
    setConsultOutside(consultsOutside(token));
    setPauseLine(pauseLineFromToken(token));
    setCalibratedLevels(token.driver === "telnyx");
    setPlacesCalls(token.places ?? token.driver === "telnyx");
    setLineRingsBack(token.driver === "twilio");
    setSoundTools(token.driver === "twilio");
    const phone = createSoftphone(token, { audioContext: () => run.audio.get() });
    phone.setSpeaker?.(speaker.current);
    phone.setMicrophone?.(microphone.current);
    setDevicePickers({ speaker: !!phone.setSpeaker, mic: !!phone.setMicrophone });
    phone.setCallerVolume?.(callerVolume.current);
    // Only a known live call bypasses the check: its audio must recover promptly.
    if (!restoringCall.current && !wrapupRef.current) await ensurePreflight(run);
    if (!isActive(run)) return;
    // Owned by the run before it exists, so a stop() during init still destroys it.
    run.phone = phone;
    await phone.init(token);
    if (!isActive(run)) return;
    if (run.automatic && phone.audioSuspended()) {
      // A suspended audio context needs a gesture; leave reconnection to the button.
      stop();
      return;
    }
    phone.on("error", (sdkError: unknown) => {
      if (isActive(run)) stop(formatSoftphoneError(sdkError));
    });
    phone.on("line", event => { if (isActive(run)) onLine(run, event); });
    let refreshing = false;
    let failedSince: number | null = null;
    let lastTry = 0;
    const scheduleRefresh = (ttlSeconds: number) => {
      clearTimeout(run.refreshTimer);
      run.refreshTimer = setTimeout(() => void refresh(), refreshDelayMs(ttlSeconds));
    };
    const refresh = async () => {
      if (!isActive(run) || refreshing) return;
      refreshing = true;
      clearTimeout(run.refreshTimer);
      try {
        const fresh = await request<DeviceToken>(run, "/api/agent/device-token", run.session);
        if (isActive(run)) {
          failedSince = null;
          phone.updateCredential(toDeviceCredential(fresh));
          scheduleRefresh(fresh.ttlSeconds);
        }
      } catch (refreshError) {
        // A refused session (stale, forced offline) has already stopped the run in `request`.
        if (!isActive(run) || run.retired) return;
        const now = Date.now();
        failedSince = refreshWindowFrom(failedSince, lastTry, now);
        lastTry = now;
        const retryIn = refreshRetryIn(failedSince, now);
        if (retryIn === null) stop(formatSoftphoneError(refreshError));
        else run.refreshTimer = setTimeout(() => void refresh(), retryIn);
      } finally {
        refreshing = false;
      }
    };
    phone.on("credentialWillExpire", refresh);
    // An unregistered Device has no signaling or expiry event before its first call.
    scheduleRefresh(token.ttlSeconds);
    changePhase(run, wrapupRef.current && !restoringCall.current ? "Wrap-up" : "Available");
    if (restoringCall.current) watchRestoration(run);
    rememberAvailability(true);
    setReconnectNeeded(false);
    setStarting(false);

    let polling = false;
    const poll = async () => {
      // A line that is down takes no offers and sends nothing that would heartbeat (a call in progress keeps its reads).
      if (!isActive(run) || polling || run.retired || (run.lineDown && !run.call)) return;
      const offering = run.phase === "Available" || (run.phase === "Wrap-up" && transferred.current.has(wrapupRef.current?.interactionId ?? ""));
      // Busy, the only question is a lead's queued offline request: the light
      // status read, every 5 s, never the offer list and its side effects.
      if (!offering) {
        // Every second while a consult or a recording pause is open: the read carries its state.
        if ((run.phase === "On call" || run.phase === "Connecting" || run.phase === "Wrap-up" || run.phase === "Reconnecting") && !savingRef.current
          && statusReadDue(performance.now(), run.lastPendingPoll, Boolean(consultOpen(consultRef.current) || recordingRef.current?.pause || supervisionRef.current))) void pollPending();
        return;
      }
      polling = true;
      const offersVersion = run.offersVersion ?? 0;
      try {
        const restoring = restoringCall.current;
        if (restoring) {
          const detail = await request<CallFacts>(run, `/api/calls/${encodeURIComponent(restoring)}`);
          if (!isActive(run)) return;
          if (detail.call.state === "closed") {
            restoringCall.current = null;
            clearTimeout(run.restoreTimer);
            rememberCall(null);
            if (wrapupRef.current?.interactionId !== restoring && !closedCall(restoring, detail)) { changePhase(run, "Available"); return; }
            changePhase(run, "Wrap-up");
            return;
          }
        }
        const query = new URLSearchParams({
          agentSessionId: run.session!.agentSessionId,
          generation: String(run.session!.generation),
        });
        const result = await request<{ offers: Offer[]; pendingOffline?: PendingOffline | null; away?: { misses: number } | null;
          callRequest?: AssistantCall | null }>(run, `/api/agent/offers?${query}`);
        run.pollFailures = 0;
        if (isActive(run)) { notePending(run, result.pendingOffline); setAwayMisses(result.away ? result.away.misses : null); }
        if (isActive(run) && (run.phase === "Available" || run.phase === "Wrap-up")) {
          if (offersVersion !== (run.offersVersion ?? 0)) return;
          // A remembered live call takes precedence over unrelated offers and drafts.
          const visible = restoring ? result.offers.filter(offer => offer.interactionId === restoring
            && (offer.reattach || (offer.returned && transferred.current.has(restoring)))) : result.offers;
          const returned = visible.find(offer => offer.returned && transferred.current.has(offer.interactionId)
            && (run.phase === "Available" || wrapupRef.current?.interactionId === offer.interactionId));
          if (returned && !run.declining && !savingRef.current) { void accept(returned); return; }
          if (run.phase !== "Available") return;
          const pulled = visible.find(offer => offer.assignment?.kind === "pull");
          if (pulled && !run.declining && !savingRef.current) { void accept(pulled); return; }
          // An empty list again is no change, so the waiting console does not re-render on every poll.
          for (const [id, fromName] of consultAsks.current) if (!visible.some(offer => offer.interactionId === id)) {
            consultAsks.current.delete(id);
            if (!run.declining) setConsultReturn(`${fromName} stopped asking for you.`);
          }
          for (const offer of visible) if (offer.consult) consultAsks.current.set(offer.interactionId, offer.consult.fromName);
          setOffers(current => current.length === 0 && visible.length === 0 ? current : visible);
          const reattach = visible.find((offer) => offer.reattach === true && !endedByMe.current.has(offer.interactionId));
          if (reattach && !run.declining) void accept(reattach);
          const asked = result.callRequest;
          if (asked && !assistantCalls.current.has(asked.id) && visible.length === 0 && !reattach && !result.pendingOffline && !run.lineDown && !run.declining && !savingRef.current) {
            assistantCalls.current.add(asked.id);
            void dial(asked.to, asked.fromNumberId, asked.purpose, asked.fennecContactId ? { contactId: asked.fennecContactId } : undefined, asked.id)
              .then(() => toast("Calling for your assistant", { tone: "info", description: asked.to }))
              .catch((failure: { code?: string; detail?: string; message?: string }) => {
                if (isActive(run) && failure.code !== "request_gone")
                  toast(`${asked.to} not called`, { tone: "danger", description: failure.code === "not_available" ? (failure.message ?? "Go available on the Phone page to call.") : refusalText(failure.code, failure.detail) });
              });
          }
        }
      } catch (pollError) {
        if (isActive(run) && !run.retired && (run.pollFailures = (run.pollFailures ?? 0) + 1) >= POLL_FAILURES_BEFORE_ALERT) {
          setOffers([]);
          setError(formatSoftphoneError(pollError));
        }
      } finally {
        polling = false;
      }
    };
    const pollPending = async () => {
      if (polling) return;
      polling = true;
      run.lastPendingPoll = performance.now();
      try {
        const query = new URLSearchParams({ agentSessionId: run.session!.agentSessionId, generation: String(run.session!.generation) });
        const draftFor = run.phase === "Wrap-up" ? wrapupRef.current?.interactionId ?? null : null;
        if (draftFor && !(aiDraftRef.current?.interactionId === draftFor && aiDraftRef.current.draft.state !== "pending")) query.set("wrapup", draftFor);
        const asked = performance.now();
        const result = await request<{ pendingOffline: PendingOffline | null; hold?: ServerHold | null;
          consult?: ConsultView | null; recording?: RecordingView | null; supervision?: SupervisionNotice | null }>(run, `/api/agent/status?${query}`);
        if (isActive(run)) {
          notePending(run, result.pendingOffline);
          const draft = (result as { draft?: WrapupDraft }).draft, draftAsked = query.get("wrapup");
          if (draft && draftAsked) noteDraft(draftAsked, draft);
          // Never a read asked before this console's own Pause or Resume.
          if (result.recording !== undefined && callIdRef.current && asked >= (run.recordingChangedAt ?? -Infinity)
            && JSON.stringify(result.recording) !== JSON.stringify(recordingRef.current)) setRecording(result.recording);
          const hold = result.hold?.state === "failed" ? null : result.hold ?? null;
          if (result.consult !== undefined && asked >= (run.consultChangedAt ?? -Infinity)) noteConsult(run, result.consult, hold);
          const watched = callIdRef.current ? result.supervision ?? null : null;
          if (JSON.stringify(watched) !== JSON.stringify(supervisionRef.current)) setSupervision(watched);
          const run7 = (result as { power?: PowerView | null }).power;
          if (run7 !== undefined) setPower(current => JSON.stringify(current) === JSON.stringify(run7) ? current : run7);
          // Never a read asked before her last press.
          if (result.hold?.state === "failed" && asked >= (run.holdChangedAt ?? -Infinity) && !consultOpen(consultRef.current)) noteHoldFailed(result.hold);
          // Only refreshes a hold this console already shows: a late read never brings back a hold just resumed.
          if (hold) setHoldInfo(current => {
            if (!current) return current;
            return { confirmed: hold.state === "confirmed", capDeadline: nextCapDeadline(current.capDeadline, performance.now() + hold.capInSeconds * 1000) };
          });
        }
      } catch { /* The call carries on; the next poll asks again. */ }
      finally { polling = false; }
    };
    run.poll = setInterval(() => void poll(), 1000);
    void poll();
  }

  /**
   * The provider never took her Hold: the caller can hear her, so the hold goes and she is told. Or never took a Resume: the
   * caller may still be on hold, so the hold comes back. Said once: the read keeps saying so until she presses again.
   */
  function noteHoldFailed(hold: Extract<ServerHold, { state: "failed" }>) {
    if (hold.failed === "hold") {
      if (!heldRef.current) return;
      clearHold();
      setError(HOLD_FAILED);
    } else {
      if (heldRef.current) return;
      const now = performance.now();
      setHeldAt(now);
      setHoldInfo({ confirmed: hold.confirmed, capDeadline: now + hold.capInSeconds * 1000 });
      setError(RESUME_FAILED);
    }
  }

  async function comeBack() {
    const run = active.current;
    if (!run?.session) return;
    try { await request(run, "/api/agent/back", run.session); if (isActive(run)) setAwayMisses(null); }
    catch (backError) { if (isActive(run)) toast("Still away", { tone: "danger", description: formatSoftphoneError(backError) }); }
  }

  function notePending(run: Run, next: PendingOffline | null | undefined) {
    run.pendingOffline = next ?? null;
    setPendingOffline(run.pendingOffline);
  }

  /**
   * Down: out of the offers at once, the server told after 5 s, and the adapter signs in again on its own. Lost: the retries gave
   * up, so offline, saying why.
   */
  function onLine(run: Run, event: LineEvent) {
    const report = (up: boolean, reason: string | null) => void request(run, "/api/agent/line", { ...run.session, up, reason }).catch(() => {});
    if (event.state === "down") {
      run.lineDown = true;
      setLine({ reason: event.reason });
      setOffers([]);
      clearTimeout(run.lineReport);
      run.lineReport = setTimeout(() => {
        if (!isActive(run) || !run.lineDown) return;
        run.lineReported = true;
        report(false, event.reason);
      }, LINE_REPORT_DELAY_MS);
    } else if (event.state === "up") {
      run.lineDown = false;
      clearTimeout(run.lineReport);
      setLine(null);
      if (run.lineReported) { run.lineReported = false; report(true, null); }
    } else {
      const session = run.session;
      stop(`Your connection dropped and your phone didn’t come back after several tries (${event.reason}). Check your internet connection, then press Go available.`, true);
      // The run is gone, its requests with it: this one is sent on its own.
      if (session) void fetch("/api/agent/line", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...session, up: false, reason: event.reason }) }).catch(() => {});
    }
  }

  /**
   * The browser never reached the call it accepted. The accept is handed back at once, so the caller is offered again rather than
   * waiting out the join token. `timedOut`: the line itself is suspect and is signed in again.
   */
  function giveUpConnecting(run: Run, attempt: number, offer: Offer, timedOut: boolean) {
    if (!isActive(run) || run.attempt !== attempt || run.phase !== "Connecting") return;
    const call = run.call;
    run.call = undefined;
    run.attempt++;
    clearTimeout(run.connectTimer);
    try { call?.hangup(); } catch { /* A dead line has nothing to hang up. */ }
    setCallId(null);
    setReattaching(false);
    setJoining(false);
    setConnectedAt(null);
    if (measured.current?.interactionId === offer.interactionId) freeMeasured();
    setCurrentOffer(null);
    setConnectLeft(null);
    // The owner hung up or went back to the caller while she was joining: no failure of hers, so never an alert.
    if (offer.consult && !timedOut) setConsultReturn(`${offer.consult.fromName} stopped asking for you before you joined.`);
    else setError(notConnected(offer, timedOut));
    changePhase(run, wrapupRef.current && !restoringCall.current ? "Wrap-up" : "Available");
    // Best effort: unreleased, the join token still lapses on its own within a minute.
    void request(run, "/api/agent/release", { ...run.session, interactionId: offer.interactionId, reason: run.lineDown ? "line-down" : "no-leg" }).catch(() => {});
    if (timedOut) run.phone?.reconnect("couldn’t connect a call");
  }

  function notConnected(offer: Offer, timedOut: boolean) {
    if (offer.consult) return `Your phone didn’t connect, so you didn’t join ${offer.consult.fromName}. Your phone is being reconnected now.`;
    return dialled.current.has(offer.interactionId)
      ? (timedOut ? "Your phone didn’t connect in time, so the call wasn’t made. Your phone is being reconnected now." : "Your phone didn’t connect, so the call wasn’t made.")
      : offer.reattach
      ? (timedOut ? "Your phone didn’t get back to your call in time. It is being reconnected and will try again." : "Your call didn’t reconnect. It will be tried again.")
      : timedOut ? "Your phone didn’t connect in time, so the caller went back to the queue. Your phone is being reconnected now."
      : "That call didn’t connect, so the caller went back to the queue.";
  }

  /** A lead took this console offline: offline, calmly, saying who and why. */
  function retire(run: Run, asked: PendingOffline) {
    const afterCall = !!run.pendingOffline;
    stop(null, true);
    setOfflineNotice({ ...asked, afterCall });
  }

  function goAvailable(automatic = false) {
    if (active.current) return;
    if (!navigator.locks) {
      setError("This browser can’t keep your phone to one tab. Use a current Chrome, Edge or Firefox.");
      return;
    }
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const run: Run = { abort: new AbortController(), audio: createConsoleAudio(), release, phase: "Offline", attempt: 0, automatic };
    active.current = run;
    // The ring and the chime play on the speaker she picked, like the call.
    run.audio.speaker(speaker.current);
    run.audio.wake();
    if (!automatic && desktopPermission() === "default") void askForDesktopPermission().then(setNotificationPermission);
    setOfflineNotice(null);
    setStarting(true);
    if (automatic || reconnectNeeded) setPhase("Reconnecting");
    setError(null);
    void navigator.locks.request("cape-softphone", { ifAvailable: true }, async (lock) => {
      if (!isActive(run)) return;
      if (!lock) {
        stop("Your phone is already open in another tab. Use that tab, or close it and press Go available here.");
        return;
      }
      try {
        // Microphone permission can remain unanswered; cancellation must release the lock.
        await Promise.race([initialize(run), held]);
        if (isActive(run)) await held;
      } catch (startError) {
        if (isActive(run)) stop(formatSoftphoneError(startError));
      }
    }).catch((lockError: unknown) => {
      if (isActive(run)) stop(formatSoftphoneError(lockError));
    });
  }

  /** `join`: the token comes from the dial decision, not an accept; everything after is the same. */
  async function accept(offer: Offer, join?: () => Promise<{ joinToken: string; interactionId: string; expiresAt: string }>) {
    const acceptedAt = performance.now();
    const run = active.current;
    if (!run?.phone || !run.session || run.declining || run.lineDown) return;
    const returning = !!offer.returned && transferred.current.has(offer.interactionId);
    if (run.phase !== "Available" && !(returning && run.phase === "Wrap-up" && wrapupRef.current?.interactionId === offer.interactionId && !savingRef.current)) return;
    const attempt = ++run.attempt;
    consultAsks.current.clear();
    run.audio.wake();
    setHoldClickedAt(null);
    setQuietLine(null);
    clearTimeout(run.connectTimer);
    const limit = dialled.current.has(offer.interactionId) ? OUTBOUND_CONNECT_LIMIT_MS : CONNECT_LIMIT_MS;
    setDialling(limit === OUTBOUND_CONNECT_LIMIT_MS);
    // Her browser leg answered: the limit ran out on the server's confirmation, not on the line. Said as a call that
    // didn't connect, and the line is not signed in again.
    let legAnswered = false;
    run.connectTimer = setTimeout(() => giveUpConnecting(run, attempt, offer, !legAnswered), limit);
    setConnectLeft(Math.round(limit / 1000));
    // The queued-offline check resumes 5 s into the call, not on its first tick.
    run.lastPendingPoll = performance.now();
    changePhase(run, "Connecting");
    setError(null);
    setOffers([]);
    setConnectedIn(null);
    setAnsweredIn(null);
    setReattachedAt(null);
    setReattaching(offer.reattach === true);
    setJoining(false);
    setCurrentOffer(offer);
    setWrapNote(null);
    setConsultReturn(null);
    setConsultSheet(false);
    setConsult(offer.consult ? startedView({ id: "", interactionId: offer.interactionId, role: "target", withName: offer.consult.fromName, note: offer.consult.note })
      : offer.reattach && consultRef.current?.interactionId === offer.interactionId ? consultRef.current : null);
    setFiled(null);
    setEnded(null);
    setOutbound(null);
    clearHold();
    setTransferOpen(false);
    setKeypad(false);
    setElapsed(0);
    setMuted(false);
    try {
      const joined = join ? await join() : await request<{ joinToken: string; interactionId: string; expiresAt: string }>(
        run, "/api/agent/accept", { ...run.session, interactionId: offer.interactionId },
      );
      // The Connecting limit may have run out (and handed the offer back) while this was in flight.
      if (!isActive(run) || run.attempt !== attempt) return;
      setCallId(joined.interactionId);
      // So nothing on her computer turns the ring down (Twilio).
      const call = await run.phone.attach(joined.joinToken, { micAtAnswer: dialled.current.has(joined.interactionId) && !answered.current.has(joined.interactionId) });
      if (!isActive(run) || run.attempt !== attempt) {
        call.hangup();
        return;
      }
      run.call = call;
      call.on("ended", () => fileAudioReport(joined.interactionId, call.audioReport?.() ?? null));
      if (answered.current.has(joined.interactionId) || lineHeardFor.current === joined.interactionId) call.openMic?.();
      // Her browser leg answering is not her join. Telnyx answers it even when Cape never received the agent-join
      // fetch, and hangs it up 4 s later with nobody in the room, so Connecting lasts until the server confirms her leg
      // in the room (`leg`).
      const legRead = async () => {
        const query = new URLSearchParams({ agentSessionId: run.session!.agentSessionId, generation: String(run.session!.generation), interactionId: joined.interactionId });
        return (await request<{ leg?: "joined" | "left" | null }>(run, `/api/agent/status?${query}`)).leg ?? null;
      };
      // The call's clock and its replay start when her leg answered, not at the confirmation.
      let answeredAt: number | null = null;
      const startMeasure = (at: number) => {
        if (measured.current?.interactionId !== joined.interactionId && (!dialled.current.has(joined.interactionId) || answered.current.has(joined.interactionId))) {
          measured.current?.buffer.free();
          measured.current = { interactionId: joined.interactionId, buffer: createReplay(at), label: offer.numberLabel || "Unlabelled number", caller: callerText(offer, "Unknown caller") };
        }
      };
      const onAccept = () => {
        if (!isActive(run) || run.call !== call || run.phase !== "Connecting" || legAnswered) return;
        legAnswered = true;
        const now = performance.now();
        setAnsweredIn(Math.round(now - acceptedAt));
        if (offer.reattach !== true) {
          answeredAt = now;
          startMeasure(now);
          setConnectedAt(now);
          setJoining(true);
        }
        void (async () => {
          while (isActive(run) && run.attempt === attempt && run.call === call && run.phase === "Connecting") {
            // "left": confirmed, and gone before this read. The leg's end takes it from there.
            if (await legRead().catch(() => null)) { onJoined(); return; }
            await new Promise(resolve => setTimeout(resolve, 1000));
          }
        })();
      };
      const onJoined = () => {
        if (!isActive(run) || run.attempt !== attempt || run.phase !== "Connecting") return;
        clearTimeout(run.connectTimer);
        setConnectLeft(null);
        const now = performance.now();
        setConnectedIn(Math.round(now - acceptedAt));
        if (offer.reattach === true) setReattachedAt(Math.round(now));
        startMeasure(answeredAt ?? now);
        setConnectedAt(answeredAt ?? now);
        setJoining(false);
        restoringCall.current = null;
        clearTimeout(run.restoreTimer);
        if (returning) rememberTransfer(joined.interactionId, false);
        endedByMe.current.delete(joined.interactionId);
        rememberCall(joined.interactionId);
        run.lastPendingPoll = Math.min(run.lastPendingPoll ?? now, now - 4100);
        changePhase(run, "On call");
      };
      const onEnd = () => {
        if (!isActive(run) || run.call !== call) return;
        if (run.phase === "Connecting") {
          // Never opened: not a dropped call to recover, a connect that failed.
          if (!legAnswered) { giveUpConnecting(run, attempt, offer, false); return; }
          // Whether the agent ever joined is the server's to say, by their leg: never joined is handed back at once,
          // joined and gone is a call that ended.
          if (!endedByMe.current.has(joined.interactionId)) {
            void legRead().catch(() => null).then(leg => {
              if (!isActive(run) || run.attempt !== attempt || run.call !== call || run.phase !== "Connecting") return;
              if (!leg) { giveUpConnecting(run, attempt, offer, false); return; }
              onJoined();
              onEnd();
            });
            return;
          }
          clearTimeout(run.connectTimer);
          setConnectLeft(null);
          setJoining(false);
        }
        if (run.control === "transfer" || run.control === "consult") { run.endDuringTransfer = onEnd; return; }
        run.call = undefined;
        clearHold();
        setTransferOpen(false);
        setConnectedAt(null);
        setMuted(false);
        setCallId(null);
        setKeypad(false);
        setHangingUp(false);
        const finish = (consultSaid: string | null = null) => {
          restoringCall.current = null;
          clearTimeout(run.restoreTimer);
          rememberCall(null);
          // A call that ended with its consult still open ended because the caller hung up.
          let said = consultSaid;
          const seen = consultRef.current;
          if (seen?.interactionId === joined.interactionId && consultOpen(seen)) {
            setConsult({ ...seen, state: "cancelled", closeReason: "caller-hung-up", resolvedAt: new Date().toISOString() });
            said = "The caller hung up while you were asking a colleague.";
          }
          // A colleague the call never passed to goes back to Available: no wrap-up, nothing filed.
          const mine = consultRef.current?.interactionId === joined.interactionId ? consultRef.current : null;
          if (mine && !consultWrapsUp(mine)) { backToAvailable(run, joined.interactionId, said ?? consultEndedLine(mine)); return; }
          if (said) setWrapNote(said);
          if (dialled.current.has(joined.interactionId)) { endDialled(run, joined.interactionId); return; }
          updateWrapup(wrapupRef.current?.interactionId === joined.interactionId ? wrapupRef.current : { interactionId: joined.interactionId, outcome: "", note: "" });
          changePhase(run, "Wrap-up");
        };
        if (endedByMe.current.has(joined.interactionId)) { finish(); return; }
        const reconnect = () => {
        changePhase(run, "Reconnecting");
        // A disconnected browser leg does not mean the server-anchored call ended: wait for its projection or its
        // re-attach offer. The timer stops this run even while the loop awaits, so a stalled request cannot outlive the
        // window.
        const giveUp = setTimeout(() => {
          if (isActive(run) && run.attempt === attempt && run.phase === "Reconnecting")
            stop("Could not reconnect to your call. Go available to check again.");
        }, 45000);
        void (async () => {
          try {
          const deadline = performance.now() + 45000;
          while (isActive(run) && run.attempt === attempt && performance.now() < deadline) {
            try {
              const detail = await request<CallFacts>(run, `/api/calls/${encodeURIComponent(joined.interactionId)}`);
              if (!isActive(run) || run.attempt !== attempt) return;
              if (detail.call.state === "closed") { finish(); return; }
              if (consultRef.current?.interactionId === joined.interactionId) {
                const fresh = await readConsult(run).catch(() => undefined);
                if (!isActive(run) || run.attempt !== attempt) return;
                if (fresh && fresh.interactionId === joined.interactionId && consultEndedMyPart(fresh)) {
                  setConsult(fresh); finish(consultEndedLine(fresh)); return;
                }
              }
              // The 1-hour hold cap moved the caller back to the queue: not this console's call any more.
              if (detail.takenAway === "hold-cap") {
                finish();
                setError("The caller was on hold for an hour, so they went back to the queue. Write up the call and save.");
                return;
              }
              const query = new URLSearchParams({ agentSessionId: run.session!.agentSessionId, generation: String(run.session!.generation) });
              const pending = await request<{ offers: Offer[] }>(run, `/api/agent/offers?${query}`);
              if (!isActive(run) || run.attempt !== attempt) return;
              const reattach = pending.offers.find(item => item.interactionId === joined.interactionId && (item.reattach || (item.returned && transferred.current.has(item.interactionId))));
              if (reattach) {
                // Keep the same recovery deadline across a failed accept request.
                restoringCall.current = joined.interactionId;
                watchRestoration(run, Math.max(1, deadline - performance.now()));
                changePhase(run, "Available");
                void accept(reattach);
                return;
              }
            } catch (recoveryError) {
              if (!isActive(run)) return;
              // Recovery follows a confirmed join only, so a 404 here is a read that raced; it is never shown as the
              // raw code.
              if ((recoveryError as { code?: string }).code !== "not_found") setError(formatSoftphoneError(recoveryError));
            }
            await new Promise(resolve => setTimeout(resolve, 1000));
          }
          if (isActive(run) && run.attempt === attempt) stop("Could not reconnect to your call. Go available to check again.");
          } finally { clearTimeout(giveUp); }
        })();
        };
        // In a consult the server may have ended this leg on purpose: the originator went back to the caller, handed
        // over, or the consult ran out, so ask it once before treating the leg as lost: never "Reconnecting".
        const seen = consultRef.current;
        if (seen?.interactionId === joined.interactionId && consultOpen(seen)) {
          void readConsult(run).catch(() => undefined).then(fresh => {
            if (!isActive(run) || run.attempt !== attempt) return;
            if (fresh && fresh.interactionId === joined.interactionId && consultEndedMyPart(fresh)) {
              setConsult(fresh);
              finish(consultEndedLine(fresh));
              return;
            }
            reconnect();
          });
          return;
        }
        reconnect();
      };
      call.on("warning", detail => {
        if (!isActive(run) || run.call !== call) return;
        const warning = detail as CallWarning | undefined;
        console.warn(`Cape call warning ${warning?.code ?? "unknown"} ${warning?.name ?? ""} (${warning?.kind ?? "media"})`);
        // A quiet side is a fact about the sound, not the connection (Telnyx raises 31006 on a caller who is simply
        // silent): a polite note in the slot.
        if (warning?.kind === "quiet-caller" || warning?.kind === "quiet-mic") { setQuietLine({ side: warning.kind === "quiet-caller" ? "caller" : "mic", at: performance.now() }); return; }
        // A media warning is about this call and is cleared with its wrap-up. It does not throw the headset check away:
        // jitter warnings fire on most calls over a long route, and re-running the check (Twilio's echo test is a fixed
        // 20 s) would delay the next call.
        setQualityWarning(true);
      });
      // A media recovery before her join is confirmed is still Connecting (bounded by its limit), never On call by the
      // "reconnected" that follows.
      call.on("reconnecting", () => {
        if (isActive(run) && run.call === call && run.phase === "On call") changePhase(run, "Reconnecting");
      });
      call.on("reconnected", () => {
        if (isActive(run) && run.call === call && run.phase === "Reconnecting") changePhase(run, "On call");
      });
      call.on("accept", onAccept);
      call.on("ended", onEnd);
      call.on("error", (callError: unknown) => {
        // A provider can end the call before the error that explains it.
        if (!isActive(run) || run.attempt !== attempt) return;
        setError(formatSoftphoneError(callError));
        call.hangup();
        onEnd();
      });
      // connect() is asynchronous; account for a call that already changed state.
      if (call.status() === "open") onAccept();
      else if (call.status() === "closed") onEnd();
    } catch (acceptError) {
      if (!isActive(run) || run.attempt !== attempt) return;
      clearTimeout(run.connectTimer);
      setConnectLeft(null);
      const offerGone = acceptError && typeof acceptError === "object"
        && "code" in acceptError && acceptError.code === "offer_gone";
      if (!offer.reattach || !offerGone) setError(formatSoftphoneError(acceptError));
      setCallId(null);
      if (!checked.current && !restoringCall.current && !offer.reattach && !wrapupRef.current) {
        stop("Your connection changed while answering. Go available to check it again.", true);
        return;
      }
      changePhase(run, wrapupRef.current && !restoringCall.current ? "Wrap-up" : "Available");
    }
  }

  async function dial(to: string, fromNumberId: string | null, purpose: DialPurpose = "service", fennec?: { contactId: string | null }, callRequestId?: string,
    clientId?: string | null) {
    const run = active.current;
    if (!run?.session || !run.phone || run.phase !== "Available" || run.lineDown || run.declining)
      throw Object.assign(new Error("Go available to make a call."), { code: "not_available" });
    const placed = await request<Placed>(run, "/api/agent/dial",
      { ...run.session, to, ...(fromNumberId ? { fromNumberId } : {}), purpose,
        ...(fennec ? { source: "fennec", sourceRef: fennec.contactId } : { source: "dialpad" }), ...(callRequestId ? { callRequestId } : {}),
        ...(clientId ? { clientId } : {}) });
    connectDialled(placed, { to: placed.to, line: placed.line ?? null, typed: to, fromNumberId, purpose });
  }
  async function callBack(item: CallBackItem) {
    const run = active.current;
    if (!run?.session || !run.phone || run.phase !== "Available" || run.lineDown || run.declining || pendingOffline)
      throw Object.assign(new Error("Go available on the Phone page to call back."), { code: "not_available" });
    const placed = await request<Placed>(run, item.kind === "callback" ? `/api/callbacks/${encodeURIComponent(item.id)}/call`
      : item.kind === "lead" ? `/api/leads/${encodeURIComponent(item.id)}/call`
      : item.kind === "power" ? "/api/agent/power/next"
      : `/api/worklist/${encodeURIComponent(item.id)}/call-back`, { ...run.session, ...(item.kind === "lead" ? { numberId: item.numberId } : {}),
        ...(item.kind === "power" ? { dial: true } : {}) });
    const refusedStep = placed as unknown as { status?: string; code?: string; detail?: string };
    if (refusedStep.status === "refused") throw Object.assign(new Error("Not dialled."), { code: refusedStep.code, detail: refusedStep.detail });
    connectDialled(placed, { to: placed.to, line: placed.line ?? null, typed: placed.to, fromNumberId: null,
      item: { id: item.id, kind: item.kind, ...(item.kind === "lead" || item.kind === "power" ? { numberId: item.numberId, listName: item.listName } : {}) } });
  }
  /** A refusal's body is returned too: it carries the run. */
  async function powerRequest(path: "/api/agent/power" | "/api/agent/power/next", body: Record<string, unknown>) {
    const run = active.current;
    if (!run?.session) throw Object.assign(new Error("Go available on the Phone page to call."), { code: "not_available" });
    const response = await fetch(path, { method: "POST", credentials: "same-origin", cache: "no-store", signal: AbortSignal.any([run.abort.signal, AbortSignal.timeout(8000)]),
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...run.session, ...body }) });
    return { status: response.status, body: await response.json().catch(() => ({})) as Record<string, unknown> };
  }
  function connectDialled(placed: Placed, meta: Dialled) {
    dialled.current.set(placed.interactionId, meta);
    void accept({ interactionId: placed.interactionId, label: placed.to, waitingSince: new Date().toISOString(), reattach: false,
      numberLabel: meta.line?.label ?? "Outbound call", greeting: null, transfer: null, returned: null, callerNumber: placed.to }, async () => placed);
  }
  async function retryEnded() {
    const last = ended;
    if (!last || retrying) return;
    setRetrying(true);
    try {
      if (last.retry.item) await callBack({ ...last.retry.item, callerNumber: last.to });
      else await dial(last.retry.typed, last.retry.fromNumberId, last.retry.purpose);
    } catch (failure) {
      const f = failure as { code?: string; detail?: string; message?: string };
      toast(`${last.to} not called`, { tone: "danger", description: f.code === "not_available" ? (f.message ?? "Go available on the Phone page to call.") : refusalText(f.code, f.detail) });
    } finally { setRetrying(false); }
  }
  async function readCalleeZone(interactionId: string): Promise<CalleeZone> {
    const run = active.current;
    if (!run) throw Object.assign(new Error("offline"), { code: "offline" });
    return await request<CalleeZone>(run, `/api/agent/callback-zone?${new URLSearchParams({ interactionId })}`);
  }
  function patchBooking(patch: Partial<Booking>) {
    const draft = wrapupRef.current;
    if (draft) updateWrapup({ ...draft, booking: { ...(draft.booking ?? NEW_BOOKING), ...patch } });
  }
  async function recordConsent(interactionId: string, outcome: "given" | "refused"): Promise<ConsentRecord> {
    const run = active.current;
    if (!run) throw Object.assign(new Error("offline"), { code: "offline" });
    return (await request<{ record: ConsentRecord }>(run, "/api/agent/consent", { interactionId, outcome })).record;
  }
  async function readConsent(interactionId: string): Promise<ConsentOnCall> {
    const run = active.current;
    if (!run) throw Object.assign(new Error("offline"), { code: "offline" });
    return await request<ConsentOnCall>(run, `/api/agent/consent?${new URLSearchParams({ interactionId })}`);
  }
  async function readDialBasis(to: string, fromNumberId: string | null): Promise<DialBasis> {
    const run = active.current;
    if (!run?.session) return { recentContact: false, knownCustomer: false };
    const query = new URLSearchParams({ agentSessionId: run.session.agentSessionId, generation: String(run.session.generation), to, ...(fromNumberId ? { fromNumberId } : {}) });
    return await request<DialBasis>(run, `/api/agent/dial-basis?${query}`);
  }
  type Placed = { joinToken: string; interactionId: string; expiresAt: string; to: string; line?: { label: string | null; number: string } };
  async function readLines(): Promise<DialOptions> {
    const run = active.current;
    if (!run?.session) return { lines: [] };
    const query = new URLSearchParams({ agentSessionId: run.session.agentSessionId, generation: String(run.session.generation) });
    return await request<DialOptions>(run, `/api/agent/lines?${query}`);
  }
  async function readOutbound(): Promise<OutboundCall | null> {
    const run = active.current;
    if (!run?.session) return null;
    const query = new URLSearchParams({ agentSessionId: run.session.agentSessionId, generation: String(run.session.generation) });
    return (await request<{ outbound?: OutboundCall | null }>(run, `/api/agent/status?${query}`)).outbound ?? null;
  }

  function finishCall(run: Run, interactionId: string, wrap = true) {
    // A successful transfer ends only this leg, never the customer's call.
    const call = run.call;
    run.call = undefined;
    run.endDuringTransfer = undefined;
    run.attempt++;
    restoringCall.current = null;
    clearTimeout(run.restoreTimer);
    clearHold();
    setTransferOpen(false);
    setConsultSheet(false);
    setCallId(null);
    setConnectedAt(null);
    setMuted(false);
    setKeypad(false);
    setHangingUp(false);
    rememberCall(null);
    if (wrap) {
      updateWrapup(dialledDraft(interactionId));
      changePhase(run, "Wrap-up");
    } else backToAvailable(run, interactionId, null);
    call?.hangup();
  }

  /**
   * A colleague's part in a consult ended before the caller was hers: no wrap-up (the server would refuse it), straight back to
   * Available. `said` null keeps what is already there.
   */
  function backToAvailable(run: Run, interactionId: string, said: string | null) {
    endedByMe.current.add(interactionId);
    if (said !== null) setConsultReturn(said);
    if (measured.current?.interactionId === interactionId) freeMeasured();
    setCurrentOffer(null);
    setFiled(null);
    if (wrapupRef.current?.interactionId === interactionId) updateWrapup(null);
    changePhase(run, wrapupRef.current ? "Wrap-up" : "Available");
  }

  function endConsultPart(run: Run, interactionId: string, view: ConsultView, said: string | null) {
    if (consultWrapsUp(view)) { setWrapNote(said); finishCall(run, interactionId); }
    else { setConsultReturn(said); finishCall(run, interactionId, false); }
  }

  function controlError(run: Run, interactionId: string, failure: unknown) {
    const code = (failure as { code?: string }).code;
    if (code === "call_ended") {
      finishCall(run, interactionId);
      setError("This call has ended. Write it up and save.");
    } else if (code === "not_your_call") {
      finishCall(run, interactionId);
      setError("This call is no longer yours. Write it up and save.");
    } else if (code === "hold_unsupported") {
      setHoldUnavailable(HOLD_UNAVAILABLE);
    } else {
      setError(code === "target_unavailable" ? "That person can’t take it now. Choose someone else, or cancel."
        : code === "rate_unavailable" ? "The price of a call to that country isn’t known yet, so it wasn’t transferred. It is being looked up: try again in a few minutes."
        : OUTSIDE_WORDS[code ?? ""] ? `${OUTSIDE_WORDS[code!]} Transfer to a colleague or a queue instead.`
        : formatSoftphoneError(failure));
      if (code === "target_unavailable") setTargetsKey(key => key + 1);
    }
  }

  async function toggleHold() {
    const run = active.current;
    // While a consult is open the caller is on its hold; only the consult's own keys move them.
    if (!run?.session || !run.call || run.phase !== "On call" || !callId || run.control || hangingUp || holdUnavailable || consultOpen(consultRef.current)) return;
    const call = run.call;
    run.control = "hold";
    setControl("hold");
    setError(null);
    // Resume audio during the gesture, not when the delayed reminder fires.
    run.audio.wake();
    if (heldAt === null) setHoldClickedAt(performance.now());
    run.holdChangedAt = performance.now();
    try {
      const result = await request<{ ok: true; held: boolean; capInSeconds?: number | null }>(run, "/api/agent/hold", { ...run.session, interactionId: callId, hold: heldAt === null });
      if (!isActive(run) || run.call !== call) return;
      if (result.held) {
        const now = performance.now();
        setHeldAt(now);
        setHoldInfo({ confirmed: false, capDeadline: typeof result.capInSeconds === "number" ? now + result.capInSeconds * 1000 : null });
        // The provider confirms in 1-3 s: bring the next status read forward to 2.5 s from now instead of 5.
        run.lastPendingPoll = now - 2500;
      } else clearHold();
    } catch (failure) {
      if (isActive(run) && run.call === call) controlError(run, callId, failure);
    } finally {
      if (isActive(run)) { run.control = undefined; setControl(null); }
    }
  }

  function openTransfer() {
    const run = active.current;
    if (run?.phase !== "On call" || !run.call || run.control || hangingUp || consultOpen(consultRef.current)) return;
    setError(null);
    setKeypad(false);
    setConsultSheet(false);
    setTransferOpen(true);
  }

  function cancelTransfer() {
    setError(null);
    setTransferOpen(false);
    transferButton.current?.focus();
  }

  async function transferCall(target: TransferTarget, note: string) {
    const run = active.current;
    if (!run?.session || !run.call || run.phase !== "On call" || !callId || run.control || hangingUp) return;
    run.control = "transfer";
    setControl("transfer");
    setError(null);
    // Remember an attempted hand-off too: a lost response can still have committed.
    rememberTransfer(callId, true);
    try {
      await request<{ transferId: string }>(run, "/api/agent/transfer", { ...run.session, interactionId: callId, target, ...(note ? { note } : {}) }, 10000);
      if (!isActive(run)) return;
      finishCall(run, callId);
      toast("Call transferred", { tone: "success" });
    } catch (failure) {
      if (isActive(run)) {
        const code = (failure as { code?: string }).code;
        if (code === "not_your_call" || code === "target_unavailable" || code === "call_ended") rememberTransfer(callId, false);
        if (failure instanceof Error && failure.name === "TimeoutError") {
          setError("Transfer was not confirmed. Check the call before trying again.");
        } else controlError(run, callId, failure);
      }
    } finally {
      if (isActive(run)) {
        run.control = undefined;
        setControl(null);
        const ended = run.endDuringTransfer;
        run.endDuringTransfer = undefined;
        ended?.();
      }
    }
  }

  async function readConsult(run: Run): Promise<ConsultView | null | undefined> {
    const query = new URLSearchParams({ agentSessionId: run.session!.agentSessionId, generation: String(run.session!.generation) });
    return (await request<{ consult?: ConsultView | null }>(run, `/api/agent/status?${query}`)).consult;
  }

  /**
   * The caller's hold follows the consult: once it is over with the caller still held, the call is hers again with Resume, and a
   * colleague the call passed to takes that hold too. A consult that ended this agent's part ends the call here at once, never
   * "Reconnecting".
   */
  function noteConsult(run: Run, next: ConsultView | null, hold: { state: "requested" | "confirmed"; capInSeconds: number } | null) {
    const id = callIdRef.current;
    if (!next) { setConsult(null); return; }
    if (!id || next.interactionId !== id) return;
    const now = performance.now();
    // The server's hold is the truth for the agent who has the caller: the originator during her consult (the console's
    // own optimistic hold stands until the first read has one), and whoever owns the call once it is over. A hold that
    // never took (`hold-failed`) or was lifted (Back to caller, a three-way, max seconds) leaves no Resume behind.
    const holder = (consultHolds(next) && next.role === "originator") || (!consultOpen(next) && next.owner === "me");
    if (hold && holder) {
      setHeldAt(current => current ?? now);
      setHoldInfo(current => ({ confirmed: hold.state === "confirmed", capDeadline: nextCapDeadline(current?.capDeadline ?? null, now + hold.capInSeconds * 1000) }));
    } else if (!hold && (next.state === "conferenced" || (!consultOpen(next) && next.owner === "me"))) clearHold();
    if (consultEndedMyPart(next) && !run.control && (run.phase === "On call" || run.phase === "Reconnecting")) {
      setConsult(next);
      endConsultPart(run, id, next, consultEndedLine(next));
      return;
    }
    setConsult(next);
  }

  function openConsult() {
    const run = active.current;
    if (run?.phase !== "On call" || !run.call || run.control || hangingUp || consultUnavailable || consultOpen(consultRef.current)) return;
    setError(null);
    setKeypad(false);
    setTransferOpen(false);
    setConsultSheet(true);
  }

  function cancelConsultSheet() {
    setError(null);
    setConsultSheet(false);
    consultButton.current?.focus();
  }

  const consultTargets = useRef<TransferTargets | null>(null);

  async function startConsult(target: TransferTarget, note: string) {
    const run = active.current;
    if (!run?.session || !run.call || run.phase !== "On call" || !callId || run.control || hangingUp || target.kind === "queue") return;
    const call = run.call, interactionId = callId;
    run.control = "consult";
    setControl("consult");
    setError(null);
    try {
      const { consultId } = await request<{ consultId: string }>(run, "/api/agent/consult", { ...run.session, interactionId, target, ...(note ? { note } : {}) }, 10000);
      if (!isActive(run) || run.call !== call) return;
      const now = performance.now();
      run.consultChangedAt = now;
      const withName = target.kind === "agent" ? consultTargets.current?.agents.find(agent => agent.userId === target.userId)?.name ?? "your colleague"
        : consultTargets.current?.external?.find(item => item.id === target.destinationId)?.label ?? "the outside number";
      setConsult(startedView({ id: consultId, interactionId, role: "originator", withName, note: note || null, targetKind: target.kind }));
      setConsultSheet(false);
      setHoldClickedAt(now);
      setHeldAt(current => current ?? now);
      setHoldInfo(current => current ?? { confirmed: false, capDeadline: null });
      run.lastPendingPoll = now - 900;
    } catch (failure) {
      if (isActive(run) && run.call === call) {
        const code = (failure as { code?: string }).code;
        if (code === "consult_unproven") { setConsultUnavailable(consultUnavailable ?? CONSULT_UNAVAILABLE_FALLBACK); setConsultSheet(false); }
        else if (code === "consult_open") setError("You are already asking a colleague or transferring this call.");
        else if (code === "target_unavailable") {
          setError(target.kind === "external" ? "That number can’t be called from this call. Choose someone else, or cancel."
            : "That colleague can’t talk now. Choose someone else, or cancel.");
          setTargetsKey(key => key + 1);
        }
        else if (code === "consult_external_unproven") { setConsultOutside(false); setError("Calling an outside number isn’t on for your number yet. Choose a colleague, or cancel."); }
        else if (code === "rate_unavailable") setError("The price of a call to that country isn’t known yet, so it wasn’t dialled. It is being looked up: try again in a few minutes.");
        else if (code && OUTSIDE_WORDS[code]) setError(`${OUTSIDE_WORDS[code]} Ask a colleague instead.`);
        else if (failure instanceof Error && failure.name === "TimeoutError") setError("It couldn’t be confirmed that your colleague was called. Check the call before trying again.");
        else controlError(run, interactionId, failure);
      }
    } finally {
      if (isActive(run)) {
        run.control = undefined;
        setControl(null);
        const ended = run.endDuringTransfer;
        run.endDuringTransfer = undefined;
        ended?.();
      }
    }
  }

  async function consultAction(kind: "complete" | "conference" | "cancel") {
    const run = active.current;
    const view = consultRef.current;
    if (!run?.session || !view || !callId || run.control || view.role !== "originator" || !consultOpen(view)) return;
    const interactionId = callId;
    run.control = "consult";
    setControl("consult");
    setError(null);
    try {
      await request(run, `/api/agent/consult/${encodeURIComponent(view.id)}/${kind}`, { ...run.session }, 10000);
      if (!isActive(run)) return;
      const at = new Date().toISOString();
      run.consultChangedAt = performance.now();
      if (kind === "complete") {
        setConsult({ ...view, state: "completed", closeReason: "handed-over", owner: "other", resolvedAt: at });
        setWrapNote(`You handed the caller to ${view.withName}.`);
        finishCall(run, interactionId);
        return;
      }
      clearHold();
      setConsult(kind === "conference" ? { ...view, state: "conferenced", conferencedAt: at } : { ...view, state: "cancelled", closeReason: "back-to-caller", resolvedAt: at });
      run.lastPendingPoll = performance.now() - 900;
    } catch (failure) {
      if (!isActive(run)) return;
      const code = (failure as { code?: string }).code;
      if (code === "consult_closed") { setError("Asking your colleague has already ended."); run.lastPendingPoll = -Infinity; }
      else if (code === "not_connected") setError(`${view.withName} isn’t on the line yet. Wait for them, or go back to the caller.`);
      else if (code === "not_your_consult") setError("This isn’t yours to change: your colleague started it.");
      else if (failure instanceof Error && failure.name === "TimeoutError") setError("That wasn’t confirmed. Check the call before trying again.");
      else controlError(run, interactionId, failure);
    } finally {
      if (isActive(run)) {
        run.control = undefined;
        setControl(null);
        const ended = run.endDuringTransfer;
        run.endDuringTransfer = undefined;
        ended?.();
      }
    }
  }

  async function leaveCall() {
    const run = active.current;
    if (!run?.session || !callId || run.control || hangingUp) return;
    const view = consultRef.current, interactionId = callId;
    run.control = "consult";
    setControl("consult");
    setError(null);
    // Never auto-re-attach a call this console chose to leave.
    endedByMe.current.add(interactionId);
    try {
      await request(run, "/api/agent/leave", { ...run.session, interactionId }, 10000);
      if (!isActive(run)) return;
      run.consultChangedAt = performance.now();
      if (!view) { finishCall(run, interactionId); return; }
      const said = view.role === "target" && ownerLost(view) && !view.tookCall ? `You left. The caller stays on hold for ${view.withName}.`
        : view.role === "target" && !view.tookCall ? "You left before taking the caller."
        : view.state === "conferenced" ? (ownerLost(view) ? `You left the call. The caller stays on hold for ${view.withName}.` : `You left the call. ${view.withName} has the caller.`)
        : `You handed the caller to ${view.withName}.`;
      endConsultPart(run, interactionId, view, said);
    } catch (failure) {
      if (!isActive(run)) return;
      const code = (failure as { code?: string }).code;
      endedByMe.current.delete(interactionId);
      // Nothing is dropped here: dropping the consult view only to have the next read restore it made the keys flicker.
      if (code === "not_shared") run.lastPendingPoll = -Infinity;
      else if (code === "not_on_call") finishCall(run, interactionId);
      else if (failure instanceof Error && failure.name === "TimeoutError") setError("Leaving wasn’t confirmed. Check the call before trying again.");
      else controlError(run, interactionId, failure);
    } finally {
      if (isActive(run)) {
        run.control = undefined;
        setControl(null);
        const ended = run.endDuringTransfer;
        run.endDuringTransfer = undefined;
        ended?.();
      }
    }
  }

  async function takeCaller() {
    const run = active.current;
    const view = consultRef.current;
    if (!run?.session || !view?.id || !callId || run.control || !ownerLost(view)) return;
    run.control = "consult";
    setControl("consult");
    setError(null);
    try {
      await request(run, `/api/agent/consult/${encodeURIComponent(view.id)}/take`, { ...run.session }, 10000);
      if (!isActive(run)) return;
      run.consultChangedAt = performance.now();
      setConsult({ ...view, state: "completed", closeReason: "taken-over", owner: "me", tookCall: true, ownerLostUntil: null, resolvedAt: new Date().toISOString() });
      run.lastPendingPoll = performance.now() - 900;
    } catch (failure) {
      if (!isActive(run)) return;
      const code = (failure as { code?: string }).code;
      if (code === "consult_closed" || code === "not_connected") run.lastPendingPoll = -Infinity;
      else if (code === "not_your_consult") setError("This isn’t yours to change: your colleague started it.");
      else if (failure instanceof Error && failure.name === "TimeoutError") setError("Taking the caller wasn’t confirmed. Check the call before trying again.");
      else controlError(run, callId, failure);
    } finally {
      if (isActive(run)) {
        run.control = undefined;
        setControl(null);
        const ended = run.endDuringTransfer;
        run.endDuringTransfer = undefined;
        ended?.();
      }
    }
  }

  async function decline(offer: Offer) {
    const run = active.current;
    if (!run?.session || run.phase !== "Available" || run.declining) return;
    run.declining = offer.interactionId;
    consultAsks.current.delete(offer.interactionId);
    setDeclining(offer.interactionId);
    setError(null);
    try {
      await request(run, "/api/agent/decline", { ...run.session, interactionId: offer.interactionId });
      if (!isActive(run)) return;
      run.offersVersion = (run.offersVersion ?? 0) + 1;
      setOffers(current => current.filter(item => item.interactionId !== offer.interactionId));
    } catch (failure) {
      if (isActive(run)) toast("Call not declined", { tone: "danger", description: formatSoftphoneError(failure) });
    } finally {
      if (isActive(run)) { run.declining = undefined; setDeclining(null); }
    }
  }

  function loadHistory(interactionId: string) {
    const run = active.current;
    if (!run?.session) return Promise.reject(new Error("Your phone isn’t connected. Press Go available."));
    const query = new URLSearchParams({ agentSessionId: run.session.agentSessionId, generation: String(run.session.generation) });
    return request<OfferCallerHistory>(run, `/api/agent/offers/${encodeURIComponent(interactionId)}/caller?${query}`, undefined, 8000);
  }

  function toggleMute() {
    const call = active.current?.call;
    if (!call) return;
    try {
      call.mute(!call.isMuted());
      setMuted(call.isMuted());
    } catch (muteError) {
      setError(formatSoftphoneError(muteError));
    }
  }

  function hangUp() {
    if (hangingUp || active.current?.control === "transfer") return;
    setHangingUp(true);
    const run = active.current;
    const interactionId = callId;
    // Never auto-re-attach a call this console chose to end, whatever the server managed to record.
    if (interactionId) endedByMe.current.add(interactionId);
    void (async () => {
      // Tell the engine first: a deliberate hang-up must not look like a dropped leg, which would hold the caller and
      // offer the call straight back. Bounded, so a slow server never traps the agent on the line.
      const endOnServer = async () => {
        if (!run?.session || !interactionId) return true;
        try {
          return await Promise.race([
            request(run, "/api/agent/hangup", { ...run.session, interactionId }).then(() => true),
            new Promise<boolean>(resolve => setTimeout(() => resolve(false), 1500)),
          ]);
        } catch (hangupError) {
          return (hangupError as { code?: string }).code === "not_on_call";
        }
      };
      const ended = await endOnServer();
      try {
        run?.call?.hangup();
      } catch (disconnectError) {
        setError(formatSoftphoneError(disconnectError));
      }
      // The server accepts a retry after this leg has gone, so the caller is
      // not left on hold waiting for a re-attach that will never come.
      for (let attempt = 0; !ended && attempt < 3; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        if (await endOnServer()) break;
        if (attempt === 2) setError("Hang-up was not confirmed by the server. The caller may still be on hold.");
      }
    })();
  }

  /** A suggestion is never chosen for her. */
  function noteDraft(interactionId: string, next: WrapupDraft) {
    const current = wrapupRef.current;
    if (current?.interactionId !== interactionId) return;
    const draft: WrapupDraft = next.state === "ready" && next.hint && !outcomeIn(callSet(current), next.hint.outcome) ? { ...next, hint: null } : next;
    if (JSON.stringify(aiDraftRef.current) !== JSON.stringify({ interactionId, draft })) { aiDraftRef.current = { interactionId, draft }; setAiDraftState(aiDraftRef.current); }
    if (draft.state !== "ready") return;
    const ai: WrapupAiState = current.ai?.analysisId === draft.analysisId ? current.ai
      : { analysisId: draft.analysisId, hintOutcome: draft.hint?.outcome ?? null, hintShown: !!draft.hint, used: false, summaryInserted: false };
    if (ai !== current.ai) updateWrapup({ ...current, ai });
  }
  function takeSuggestion() {
    const current = wrapupRef.current, draft = aiDraftRef.current?.draft;
    if (!current?.ai || draft?.state !== "ready" || !draft.hint || savingRef.current) return;
    chooseOutcome({ ...current, ai: { ...current.ai, used: true } }, draft.hint.outcome);
  }
  function insertSummary() {
    const current = wrapupRef.current, draft = aiDraftRef.current?.draft;
    if (!current?.ai || draft?.state !== "ready" || savingRef.current) return;
    if (!summaryFits(current.note, draft.summary)) return; // no room for a whole line: nothing goes in, and nothing is claimed
    const note = noteWithSummary(current.note, draft.summary);
    updateWrapup({ ...current, note, ai: { ...current.ai, summaryInserted: true } });
  }

  function chooseOutcome(draft: Wrapup, outcome: string) {
    const k = outcomeIn(callSet(draft), outcome);
    if (!k) return;
    updateWrapup({ ...draft, outcome, ...(draft.set === "outbound" && draft.callBack && !draft.markTouched ? { markDone: markDoneByDefault(k) } : {}) });
  }

  function withCallSet(draft: Wrapup, outcomes: CallOutcomeSet): Wrapup {
    return { ...draft, outcomes, set: outcomes.direction, ...(draft.outcome && !outcomeIn(outcomes, draft.outcome) ? { outcome: "", markTouched: false } : {}) };
  }

  function updateWrapup(input: Wrapup | null) {
    const known = input && !input.outcomes ? callSets.current.get(input.interactionId) : undefined;
    const next = input && known ? withCallSet(input, known) : input;
    if (next?.interactionId !== wrapupRef.current?.interactionId) setNotJoined(false);
    if (next?.interactionId !== aiDraftRef.current?.interactionId) { aiDraftRef.current = null; setAiDraftState(null); }
    wrapupRef.current = next;
    setWrapup(next);
    if (next) safeSession.set(draftKey, JSON.stringify(next));
    else safeSession.remove(draftKey);
  }

  async function saveWrapup() {
    const run = active.current;
    const draft = wrapupRef.current;
    if (!run?.session || !draft?.outcome || saving) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    let sent = false;
    try {
      // An agent a lead has asked to go offline is not going available again.
      if (!run.pendingOffline) await ensurePreflight(run);
      if (!isActive(run)) return;
      // Save waits for a valid time.
      const shown = callSet(draft);
      if (!shown) return;
      const due = bookingAsked(shown, draft.outcome, draft.booking) ? bookingDue(draft.booking) : null;
      if (due && "problem" in due) return;
      // Exactly what the engine takes, never the draft's own bookkeeping. With the set and version she was shown, so the
      // engine can refuse an outcome read under another meaning.
      sent = true;
      await request(run, "/api/agent/wrapup", { ...run.session, interactionId: draft.interactionId, outcome: draft.outcome,
        outcomeSetId: shown.id, outcomeSetVersion: shown.version, note: draft.note || undefined,
        ...(draft.set === "outbound" && draft.callBack ? { markDone: !!draft.markDone } : {}),
        ...(shown.direction === "inbound" && draft.optOut ? { optOut: true } : {}),
        ...(due ? { callback: { dueAt: due.dueAt, owner: draft.booking!.owner, requested: draft.booking!.requested } } : {}),
        ...(draft.ai ? { ai: wrapupAiBody(draft.ai, draft.outcome) } : {}) });
      if (!isActive(run)) return;
      if (due) toast("Callback booked", { tone: "success", description: `${dueWords({ dueAt: due.dueAt, zone: draft.booking!.zone! })} · ${draft.booking!.owner === "team" ? "for the team" : "yours"}` });
      else toast("Call notes saved", { tone: "success" });
      const m = measured.current?.interactionId === draft.interactionId ? measured.current : null;
      const data = m?.buffer.data() ?? null, sum = data ? replaySummary(data) : null;
      const outcome = outcomeIn(shown, draft.outcome)?.label ?? "";
      const done: Filed = { interactionId: draft.interactionId, outcome, label: m?.label ?? "", durationMs: sum?.durationMs ?? null,
        holds: sum?.holds.length ?? 0, heldMs: sum?.heldMs ?? 0, columns: data && data.length ? replayColumns(data, 600) : null };
      freeMeasured();
      setQualityWarning(false);
      setWrapNote(null);
      setConsultReturn(null);
      updateWrapup(null);
      setCurrentOffer(null);
      if (run.retired) { retire(run, run.retired); return; }
      // Pending: stay reachable for a transfer that may still come back until
      // the engine ends the session; the next poll's forced_offline retires it.
      if (run.pendingOffline) { changePhase(run, "Available"); return; }
      setFiled(done);
      changePhase(run, "Available");
    } catch (saveError) {
      if (isActive(run) && run.retired) retire(run, run.retired);
      else if (isActive(run)) {
        const refusal = saveError as { code?: string; set?: OutcomeSet; reason?: string };
        if (refusal.code === "callback_refused") {
          updateWrapup({ ...draft, booking: { ...(draft.booking ?? NEW_BOOKING), refused: (refusal.reason ?? "past") as Booking["refused"] } });
          return;
        }
        // The draft is in the wrong set. The call's own set is read again; only if that fails does the draft switch to the
        // other direction's built-in, and the agent chooses again.
        if (refusal.code === "wrong_outcome_set") {
          callSets.current.delete(draft.interactionId);
          const fresh = await readCallSet(draft.interactionId);
          if (!isActive(run) || wrapupRef.current?.interactionId !== draft.interactionId) return;
          if (fresh) callSets.current.set(draft.interactionId, fresh);
          else setSetReads(n => n + 1); // unread: the retrying read below starts again
          const set: OutcomeSet = fresh?.direction ?? (refusal.set === "inbound" || refusal.set === "outbound" ? refusal.set : draft.set === "outbound" ? "inbound" : "outbound");
          updateWrapup({ ...draft, set, outcomes: fresh ?? undefined, outcome: "", markTouched: false });
          setError(set === "outbound" ? "This was an outbound call: choose one of its outcomes." : "Choose one of this call’s outcomes.");
        } else if (refusal.code === "no_number_to_block") {
          setError("The caller’s number was withheld, so it can’t go on the do-not-call list. Untick it to save.");
        // The save refused is a toast; a check before it (the microphone, the network) stays the console's own banner.
        } else if (sent) toast("Call notes not saved", { tone: "danger", description: formatSoftphoneError(saveError) });
        else setError(formatSoftphoneError(saveError));
        if (refusal.code === "not_your_call") setNotJoined(true);
      }
    } finally { savingRef.current = false; setSaving(false); }
  }

  async function skipWrapup() {
    const run = active.current;
    const draft = wrapupRef.current;
    if (!run?.session || !draft || savingRef.current) return;
    if (skipLoses(callSet(draft), draft) && !(await confirm({ title: "Skip without saving?", message: "Your notes for this call will be lost.",
      confirmLabel: "Skip", cancelLabel: "Keep writing", tone: "danger" }))) return;
    if (!isActive(run) || wrapupRef.current?.interactionId !== draft.interactionId || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSkipping(true);
    setError(null);
    let sent = false;
    try {
      // As Save: an agent a lead has asked to go offline is not going available again, so her headset is not checked.
      if (!run.pendingOffline) await ensurePreflight(run);
      if (!isActive(run)) return;
      sent = true;
      await request(run, "/api/agent/wrapup/skip", { ...run.session, interactionId: draft.interactionId });
      if (!isActive(run)) return;
      toast("Notes skipped", { tone: "info" });
      freeMeasured();
      setQualityWarning(false);
      setWrapNote(null);
      setConsultReturn(null);
      updateWrapup(null);
      setCurrentOffer(null);
      if (run.retired) { retire(run, run.retired); return; }
      changePhase(run, "Available");
    } catch (skipError) {
      if (isActive(run) && run.retired) retire(run, run.retired);
      else if (isActive(run)) {
        if (sent) toast("Not skipped", { tone: "danger", description: formatSoftphoneError(skipError) });
        else setError(formatSoftphoneError(skipError));
        if ((skipError as { code?: string }).code === "not_your_call") setNotJoined(true);
      }
    } finally { savingRef.current = false; setSaving(false); setSkipping(false); }
  }

  function discardWrapup() {
    const run = active.current;
    if (!run || !notJoined || saving) return;
    setNotJoined(false);
    setError(null);
    freeMeasured();
    setWrapNote(null);
    updateWrapup(null);
    setCurrentOffer(null);
    if (run.retired) { retire(run, run.retired); return; }
    if (run.pendingOffline) { changePhase(run, "Available"); return; }
    if (!checked.current) { stop("Call notes discarded. Press Go available to check your connection again.", true); return; }
    changePhase(run, "Available");
  }

  function freeMeasured() {
    measured.current?.buffer.free();
    measured.current = null;
  }

  useEffect(() => { setRecording(null); setRecordingLock(null); setKeypadSent([]); setSupervision(null); }, [callId]);

  function sendDigit(digit: string) {
    try { active.current?.call?.sendDigits(digit); }
    catch (digitError) { setError(formatSoftphoneError(digitError)); return; }
    // A digit sent while the recording is paused is never shown. Masked too before the recording's state is known, and
    // while a Pause is on its way.
    setKeypadSent(sent => [...sent, { digit, masked: maskDigit(recordingRef.current, pausingRef.current) }].slice(-24));
  }

  /** The words follow the server's read-back, never the press. */
  async function togglePause(action?: "pause" | "resume") {
    const run = active.current;
    const view = recordingRef.current;
    const pause = view?.pause ?? null;
    const doing = action ?? (pause ? "resume" : "pause");
    if (!run?.session || !run.call || run.phase !== "On call" || !callId || pauseBusy || hangingUp) return;
    // Pause may be asked again while it resumes (preemptive, the safe direction); a stuck Resume may be sent again.
    if (doing === "pause" && pause && pause.state !== "unverified" && pause.state !== "resuming") return;
    if (doing === "resume" && (!pause || (pause.state === "resuming" && !pause.resumeStuck))) return;
    const interactionId = callId, call = run.call;
    setPauseBusy(true);
    if (doing === "pause") pausingRef.current = true;
    try {
      await request<{ pauseId: string }>(run, "/api/agent/recording", { ...run.session, interactionId, action: doing });
      if (!isActive(run) || run.call !== call) return;
      const now = performance.now();
      run.recordingChangedAt = now;
      const current = recordingRef.current;
      setRecording({ pausable: current?.pausable ?? "yes", pause: doing === "pause"
        ? { id: current?.pause?.id ?? "", byName: "", byMe: true, limitSeconds: current?.pause?.limitSeconds ?? 180, limitPrompts: current?.pause?.limitPrompts ?? 0,
          resumeStuck: false, unverifiedReason: null, pausedAt: current?.pause?.pausedAt ?? new Date().toISOString(), ...current?.pause, state: "pausing" }
        : { ...current!.pause!, state: "resuming", resumeStuck: false } });
      run.lastPendingPoll = now - 4100;
    } catch (failure) {
      if (!isActive(run) || run.call !== call) return;
      const code = (failure as { code?: string }).code;
      const locked = pausableFromCode(code);
      // Only a fact about the LINE locks the key; a refusal about the call asks the server again at once.
      if (locked) { setRecordingLock(locked); setRecording({ pausable: locked, pause: null }); }
      else if (code === "not_paused" || code === "not_recording" || code === "recording_unknown") {
        if (code === "not_paused") setRecording({ pausable: recordingRef.current?.pausable ?? "yes", pause: null });
        run.lastPendingPoll = -Infinity;
      }
      else controlError(run, interactionId, failure);
    } finally {
      pausingRef.current = false;
      if (isActive(run)) setPauseBusy(false);
    }
  }

  const setFor = phase === "On call" && callId ? callId : wrapup && !wrapup.outcomes ? wrapup.interactionId : null;
  useEffect(() => {
    if (!setFor || callSets.current.has(setFor)) return;
    let stopped = false, timer: ReturnType<typeof setTimeout> | undefined, delay = 1000;
    const read = async () => {
      const set = await readCallSet(setFor);
      if (stopped) return;
      if (!set) { timer = setTimeout(() => void read(), delay); delay = Math.min(delay * 2, 10_000); return; }
      callSets.current.set(setFor, set);
      const current = wrapupRef.current;
      if (current?.interactionId === setFor && !current.outcomes) updateWrapup(withCallSet(current, set));
    };
    void read();
    return () => { stopped = true; clearTimeout(timer); };
  }, [setFor, setReads]);

  // A layout effect: the listener is swapped before the frame paints. With a plain effect, a key pressed as "On call"
  // appeared reached the previous listener and did nothing.
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      const target = event.target as HTMLElement;
      const key = event.key.toLowerCase();
      if (key === "escape" && transferOpen && !control) { event.preventDefault(); cancelTransfer(); return; }
      if (key === "escape" && consultSheet && !control) { event.preventDefault(); cancelConsultSheet(); return; }
      if (key === "escape" && error) { setError(null); return; }
      if (!visible) return;
      if (target.closest("input:not([type=radio]):not([type=checkbox]), textarea, select, [contenteditable=true]")) return;
      if (key === "a" && phase === "Available" && offers[0]) { event.preventDefault(); void accept(offers[0]); }
      if ((transferOpen || consultSheet) && (key === "p" || key === "h" || key === "t" || key === "c")) { event.preventDefault(); return; }
      if (consultShown && (key === "p" || key === "t" || key === "c" || key === "h")) {
        event.preventDefault();
        if (key === "h" && consultShared) void leaveCall();
        return;
      }
      if (key === "p" && phase === "On call") { event.preventDefault(); void toggleHold(); }
      if (key === "r" && phase === "On call" && !transferOpen && !consultSheet && !consultShown && !waitingAnswer) { event.preventDefault(); void togglePause(); }
      if (key === "t" && phase === "On call") { event.preventDefault(); openTransfer(); }
      if (key === "c" && phase === "On call" && !waitingAnswer) { event.preventDefault(); openConsult(); }
      if (key === "m" && (phase === "On call" || joiningShown || (phase === "Reconnecting" && callId))) { event.preventDefault(); toggleMute(); }
      if (key === "h" && (phase === "On call" || joiningShown || (phase === "Reconnecting" && callId))) { event.preventDefault(); hangUp(); }
      const picked = phase === "Wrap-up" && wrapup && !saving && /^[0-9a-z]$/.test(key) ? keyFor(wrapupKeys(callSet(wrapup)), key) : null;
      if (picked && wrapup) { event.preventDefault(); chooseOutcome(wrapup, picked.code); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const callUp = phase === "Connecting" || phase === "On call" || phase === "Reconnecting";
  const dialledId = callId && dialled.current.has(callId) ? callId : null;
  useEffect(() => {
    if (!dialledId || !callUp) return;
    let stopped = false;
    const tick = async () => {
      try {
        const next = await readOutbound();
        if (stopped || next?.interactionId !== dialledId) return;
        // Only a change re-renders the console: the read is once a second.
        const last = outboundRef.current;
        if (!last || last.interactionId !== next.interactionId || last.state !== next.state || last.result !== next.result || last.detail !== next.detail || last.endsAt !== next.endsAt) setOutbound(next);
        const connected = next.state === "connected" || (next.state === "ended" && next.result === "answered" && next.detail !== "answered-without-agent");
        if (connected && !answered.current.has(dialledId)) {
          answered.current.add(dialledId);
          active.current?.call?.openMic?.();
          const now = performance.now(), meta = dialled.current.get(dialledId)!;
          if (active.current?.phase === "On call") setConnectedAt(now);
          if (measured.current?.interactionId !== dialledId) {
            measured.current?.buffer.free();
            measured.current = { interactionId: dialledId, buffer: createReplay(now), label: `Outbound · ${meta.line?.label ?? meta.line?.number ?? "call"}`, caller: meta.to };
          }
        }
      } catch { /* The next tick asks again; the console's own polls report a lost session. */ }
    };
    void tick();
    const timer = setInterval(() => void tick(), 1000);
    return () => { stopped = true; clearInterval(timer); };
  }, [dialledId, callUp]);
  const dialMeta = dialledId ? dialled.current.get(dialledId)! : null;
  const stage: "dialling" | "ringing" | "connected" | null = !dialledId ? null : answered.current.has(dialledId) ? "connected"
    : outbound?.interactionId === dialledId && outbound.state === "ringing" ? "ringing" : "dialling";
  const waitingAnswer = stage === "dialling" || stage === "ringing";
  // On Twilio the call's own audio carries the ringback, so the console plays no second tone. On Telnyx the ringing
  // line is in the room (early media): once it makes a sound, the console's tone stops for this dial. A held microphone
  // opens at that same first sound or at the reported answer, whichever comes first: Telnyx reports the answer about
  // 1.2 s after the pick-up, and waiting for it would lose her first words.
  const [lineHeard, setLineHeard] = useState<string | null>(null);
  const lineHeardFor = useRef<string | null>(null);
  useEffect(() => {
    if (!waitingAnswer || !dialledId || lineRingsBack || lineHeard === dialledId) return;
    let loud = 0;
    const timer = setInterval(() => {
      const remote = active.current?.call?.levels().remote;
      loud = remote != null && remote > LINE_HEARD_DBFS ? loud + 1 : 0;
      if (loud >= 3) {
        setLineHeard(dialledId);
        lineHeardFor.current = dialledId;
        active.current?.call?.openMic?.();
      }
    }, 100);
    return () => clearInterval(timer);
  }, [waitingAnswer, dialledId, lineRingsBack, lineHeard]);
  // On Telnyx it starts with the dial: the ringing report comes 7 to 10 s later, and that silence reads as a dead line.
  useRinger({ ringing: (lineRingsBack ? stage === "ringing" : waitingAnswer) && phase === "On call", audio: () => active.current?.audio, quiet: reducedMotion,
    tone: !lineRingsBack && lineHeard !== dialledId });
  const endsIn = stage === "connected" && outbound?.interactionId === dialledId && outbound.endsAt ? Date.parse(outbound.endsAt) - Date.now() : null;

  const wrapCall = useMemo(() => {
    const m = phase === "Wrap-up" && wrapup && measured.current?.interactionId === wrapup.interactionId ? measured.current : null;
    const data = m?.buffer.data();
    return m && data ? { data, summary: replaySummary(data), label: m.label, caller: m.caller } : null;
  }, [phase, wrapup?.interactionId]);

  const joiningShown = phase === "Connecting" && joining && !reattaching;
  const consultHere = consult && consult.interactionId === callId && (phase === "On call" || phase === "Reconnecting") ? consult : null;
  const consultShown = consultOpen(consultHere);
  const pauseHere = callId && (phase === "On call" || phase === "Reconnecting") ? recording?.pause ?? null : null;
  const watchedHere = callId && (phase === "On call" || phase === "Reconnecting") ? supervision : null;
  const consultShared = consultShown && (consultHere?.state === "conferenced" || consultHere?.role === "target");
  const consultBandView = consultHere && (consultShown || (!consultEndedMyPart(consultHere) && consultEndedLine(consultHere))) ? consultHere : null;
  const targetHolds = consultHere?.role === "target" && consultHolds(consultHere);
  const status = phase === "Available" && line ? "Reconnecting"
    : phase === "Available" && awayMisses !== null && offers.length === 0 ? "Away"
    : phase === "Available" && offers.some(o => !o.reattach) ? "Ringing"
    // Never "On call" before the server confirms the join.
    : joiningShown ? (dialMeta ? "Calling" : "Joining")
    : phase === "Connecting" ? (reattaching ? "Reconnecting" : "Connecting")
    : phase === "On call" && waitingAnswer ? "Calling" : phase;

  const ringing = phase === "Available" && offers.length > 0;
  const inCall = ringing || phase === "Connecting" || phase === "On call" || phase === "Wrap-up" || (phase === "Reconnecting" && !!callId);
  const worklistHidden = inCall || phase === "Reconnecting";
  const showFiled = !!filed && phase === "Available" && !inCall;
  const showEnded = !!ended && phase === "Available" && !inCall;
  const showConsultReturn = !!consultReturn && phase === "Available" && !inCall && !showEnded;
  const quiet = reducedMotion;
  // The meters are memoised, and a new element every console render would re-render them each tick.
  togglePauseRef.current = togglePause;
  const pauseSecond = pauseHere ? Math.floor(Date.now() / 1000) : 0;
  const laneOff = phase !== "On call" || waitingAnswer || hangingUp || transferOpen || consultSheet || !!control;
  const pausable = pauseLine ?? recordingLock ?? recording?.pausable ?? null;
  const pauseNodes = useMemo(() => {
    const now = pauseSecond ? pauseSecond * 1000 : Date.now();
    const onPause = () => void togglePauseRef.current("pause"), onResume = () => void togglePauseRef.current("resume");
    return {
      band: pauseHere ? <PauseBand pause={pauseHere} now={now} /> : null,
      notice: <><PauseNotice pause={pauseHere} busy={pauseBusy} onPause={onPause} onResume={onResume} /><SupervisionNote supervision={watchedHere} /></>,
      lane: <RecordingLane pausable={pausable} pause={pauseHere} now={now} busy={pauseBusy} quiet={quiet} disabled={laneOff} consultOpen={consultShown}
        onPause={onPause} onResume={onResume} />,
      key: <RecordingKey pausable={pausable} pause={pauseHere} now={now} busy={pauseBusy} quiet={quiet} disabled={laneOff} consultOpen={consultShown}
        onPause={onPause} onResume={onResume} />,
    };
  }, [pauseHere, pauseSecond, pausable, pauseBusy, quiet, laneOff, consultShown, watchedHere]);
  const capLeft = heldAt !== null && holdInfo?.capDeadline != null ? (holdInfo.capDeadline - (heldAt + holdElapsed)) / 1000 : null;
  const heldSeconds = capLeft !== null ? Math.max(0, HOLD_CAP_SECONDS - capLeft) : holdElapsed / 1000;
  const checkedOk = preflight === "pass" || preflight === "pass_relay" || preflight === "degraded";
  const standby: StandbyState = phase === "Available" ? (pendingOffline ? "leaving" : line ? "line-down" : awayMisses !== null ? "away" : "ready")
    : phase === "Reconnecting" ? "reconnecting" : starting ? "starting" : "offline";

  const dialReady = phase === "Available" && !line && !pendingOffline && !ringing && !echoing;
  const fennecWait = dialWait(dialReady, phase);
  useFennecDial({ hasSession: phase !== "Offline" || visible, wait: fennecWait });
  const dialWhy = dialReady ? null : phase === "Offline" ? "Go available on the Phone page to call." : line ? "Your phone is reconnecting. Try again in a few seconds."
    : pendingOffline ? "You’re going offline after this call, so no new calls." : ringing ? "Answer or decline the ringing call first."
    : phase === "Wrap-up" ? "Save your notes on the last call first." : phase === "Available" ? null : "Finish your current call first.";
  const callBackRef = useRef(callBack);
  callBackRef.current = callBack;
  const stableCallBack = useCallback((item: CallBackItem) => callBackRef.current(item), []);
  const powerRef = useRef(powerRequest);
  powerRef.current = powerRequest;
  const stablePower = useCallback<PowerRequest>((path, body) => powerRef.current(path, body), []);
  async function powerKey(action: "pause" | "resume" | "stop") {
    const failed = (description: string) => toast(`Auto-dial ${ACTED[action][1]}`, { tone: "danger", description });
    try {
      const { status, body } = await powerRequest("/api/agent/power", { action });
      if (body.power !== undefined) setPower(body.power as PowerView | null);
      if (status !== 200) failed(POWER_ACTION_WORDS[body.code as PowerActionRefusal] ?? "Couldn’t reach the server. Try again.");
    } catch { failed("Couldn’t reach the server. Try again."); }
  }
  const powerKeyRef = useRef(powerKey);
  powerKeyRef.current = powerKey;
  const powerOpen = worklistHidden && power && power.state !== "stopped" ? power : null;
  useEffect(() => {
    if (!powerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
      if (event.code === "KeyP") { event.preventDefault(); void powerKeyRef.current(powerOpen.state === "running" ? "pause" : "resume"); }
      if (event.code === "KeyX") { event.preventDefault(); void powerKeyRef.current("stop"); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [powerOpen]);
  const callBackReady = dialReady && placesCalls;
  const callBackWhy = dialReady && !placesCalls ? OUTBOUND_UNAVAILABLE : dialWhy;
  const padRef = useRef({ dial, readLines, readDialBasis, goAvailable });
  padRef.current = { dial, readLines, readDialBasis, goAvailable };
  const stableDial = useCallback((to: string, fromNumberId: string | null, purpose: DialPurpose, fennec?: { contactId: string | null }, clientId?: string | null) =>
    padRef.current.dial(to, fromNumberId, purpose, fennec, undefined, clientId), []);
  const stableGoOnline = useCallback(() => padRef.current.goAvailable(), []);
  const goOnline = phase === "Offline" && !starting && preflight !== "fail" ? stableGoOnline : null;
  const stableLines = useCallback(() => padRef.current.readLines(), []);
  const stableBasis = useCallback((to: string, fromNumberId: string | null) => padRef.current.readDialBasis(to, fromNumberId), []);
  useEffect(() => { publishConsoleDial({ ready: callBackReady, reason: callBackWhy, callBack: stableCallBack, power: stablePower,
    dial: stableDial, lines: stableLines, basis: stableBasis, goOnline, starting }); },
    [callBackReady, callBackWhy, stableCallBack, stablePower, stableDial, stableLines, stableBasis, goOnline, starting]);
  useEffect(() => () => publishConsoleDial(null), []);
  const callState = phase === "On call" || (phase === "Reconnecting" && !!callId) ? (heldAt !== null || targetHolds ? "held" : "live") : null;
  const bookingCheck = phase === "Wrap-up" && wrapup && bookingAsked(callSet(wrapup), wrapup.outcome, wrapup.booking) ? bookingDue(wrapup.booking) : null;
  const draftHere = phase === "Wrap-up" && wrapup && aiDraft?.interactionId === wrapup.interactionId && aiDraft.draft.state !== "none" ? aiDraft.draft : null;
  const bookingBlocks = !!bookingCheck && "problem" in bookingCheck;
  useEffect(() => { onCallState?.(callState); }, [callState, onCallState]);

  // `data-phase` keeps the phone's own word, which the real-call harnesses read.
  const statusWord = starting && phase === "Offline" ? "Getting ready" : phase === "On call" && heldAt !== null && !waitingAnswer ? "On hold" : STATUS_WORD[status] ?? status;
  const offerNumber = (offer: Offer) => offer.callerNumber !== undefined ? offer.callerNumber : offer.label;
  const callWith = dialMeta ? dialMeta.to : currentOffer ? callerText(currentOffer, "the caller") : null;
  const liveCall = phase === "Connecting" || phase === "On call" || (phase === "Reconnecting" && !!callId);
  const wrapDialled = phase === "Wrap-up" && wrapup ? dialled.current.get(wrapup.interactionId) ?? null : null;
  const wrapOffer = phase === "Wrap-up" && wrapup && currentOffer?.interactionId === wrapup.interactionId ? currentOffer : null;
  const wrapNumber = wrapDialled ? wrapDialled.to : wrapOffer ? offerNumber(wrapOffer) : null;
  const wrapFacts = phase === "Wrap-up" && wrapup ? [wrapCall && wrapCall.summary.durationMs > 0 ? `${formatDuration(wrapCall.summary.durationMs / 1000, { style: "clock" })} long` : null,
    wrapDialled ? (wrapDialled.line ? `You called from ${wrapDialled.line.label ?? wrapDialled.line.number}` : "You called them") : wrapOffer ? rangWords(wrapOffer) : null]
    .filter(Boolean).join(" · ") || null : null;
  const wrapSound = wrapCall && wrapCall.summary.durationMs > 0 ? [wrapCall.summary.youShare !== null ? `You talked ${wrapCall.summary.youShare}% of the time.` : null,
    wrapCall.summary.holds.length ? `On hold ${timesWord(wrapCall.summary.holds.length)}, ${formatDuration(wrapCall.summary.heldMs / 1000, { style: "clock" })}.` : null,
    wrapCall.summary.mutes.length ? `Muted ${timesWord(wrapCall.summary.mutes.length)}.` : null].filter(Boolean).join(" ") || null : null;
  const notifications = <p className={styles.notification}><Bell size={15} aria-hidden />
    {notificationPermission === "default" && <><span>Get an alert on your screen when a call rings and this tab is hidden.</span>
      <Button size="sm" onClick={() => { void askForDesktopPermission().then(setNotificationPermission); }}>Turn on call alerts</Button></>}
    {notificationPermission === "denied" && <span>Call alerts are blocked in your browser’s settings for this site, so keep this tab in sight.</span>}
    {notificationPermission === "granted" && <span>{desktopNotices.enabled ? "Call alerts are on: a call that rings while this tab is hidden shows on your screen." : "Call alerts are turned off in the bell’s settings."}</span>}
    {notificationPermission === "unsupported" && <span>This browser can’t show call alerts, so keep this tab in sight.</span>}
  </p>;

  return <>
    {/* The one role=status of the page. */}
    <TopBar
      actions={<>
        <Chip role="status" tone={STATUS_TONE[status] ?? "neutral"} data-phase={status} data-ringer={ringingNew || undefined}>{statusWord}</Chip>
        {!visible && ringing && <Link className={buttonClass({ size: "sm", variant: "primary" })} href="/console">See who is calling</Link>}
        {!visible && liveCall && <Link className={buttonClass({ size: "sm", variant: "primary" })} href="/console" data-back-to-call>
          Back to the call{callWith && <span className={styles.backWho}>{callWith}</span>}{phase !== "Connecting" && <span className={styles.backTime}>{formatElapsed(elapsed)}</span>}</Link>}
        {!visible && phase === "Wrap-up" && <Link className={buttonClass({ size: "sm", variant: "primary" })} href="/console">Finish the call notes</Link>}
        {phase === "Available" && (!visible || ringing) && <Button size="sm" onClick={() => stop(null, true)}>Go offline</Button>}
        {phase === "Offline" && !visible && !starting && <Button size="sm" disabled={preflight === "fail"} title={preflight === "fail" ? "The headset check failed: open the Phone page to see why" : undefined}
          onClick={() => goAvailable()}>Go available</Button>}
        {starting && !visible && <Button size="sm" onClick={() => stop(null, true)}>Cancel</Button>}
      </>} />
    {/* Notes, never a second status: the chip above is the phone's one. */}
    {line && phase !== "Available" && phase !== "Offline" && <Banner role="note" className={styles.band} icon={<WifiOff size={16} />} data-line="down" title={line.reason}>Your connection dropped and your phone is being reconnected. {phase === "Wrap-up" ? "You can finish the call notes meanwhile; no calls will ring until it’s back." : "No new calls will ring until it’s back."}</Banner>}
    {pendingOffline && phase !== "Offline" && <Banner role="note" className={styles.band} icon={<LogOut size={16} />}>{pendingOffline.byName} asked you to go offline after this call: {pendingOffline.reason}</Banner>}
    {!worklistPage && <Worklist userId={userId} />}
    {!visible && (error || preflight === "fail" || preflight === "checking") && <Banner tone="danger" live="assertive" className={styles.band} action={<Link href="/console">Open the Phone page</Link>}>
      {error || headsetWords(preflight, preflightFault, starting, settings).title}</Banner>}
    {visible && <main className={`fx-page ${styles.page}`} data-mode={inCall ? "call" : "standby"}>
      {error && !transferOpen && !consultSheet && !(preflight === "fail" && !inCall) && <Alert tone="danger" live="assertive" title="Something needs your attention"
        action={<>{settings && error.includes(PROVIDER_PLACE) && <Link className="fx-btn fx-btn-sm" href="/admin/provider">Open Phone provider settings</Link>}
          <Button size="sm" onClick={() => setError(null)} trailing={<Kbd aria-hidden>Esc</Kbd>}>Dismiss</Button></>}>{error}</Alert>}
      {qualityWarning && <Alert tone="warning" live="assertive" icon={<WifiOff size={16} />} title="Your connection is struggling">This call may sound delayed or choppy. Moving closer to your router or using a cable helps.</Alert>}
      <div className={styles.home} data-call={inCall || undefined}>
      <div className={styles.homeMain}>
      {inCall ? <div className={styles.stage}>
      <section className={`${styles.panel} ${phase === "Wrap-up" ? styles.wrapupPanel : ""} ${ringing ? styles.offerPanel : ""}`} aria-label="Call">
        {ringing && <OfferBand offers={offers} declining={declining} calm={quiet} audible={ring.audible} soundOff={ring.soundOff} loadHistory={loadHistory}
          onAccept={offer => void accept(offer)} onDecline={offer => void decline(offer)} />}
        {liveCall && <div className={styles.call} data-calm={quiet || undefined} data-joining={joiningShown || undefined}>
          <div className={styles.callHead}>
            <div className={styles.callWho}>
              {(() => { const tone = phase === "On call" ? (consultShown ? "consult" : waitingAnswer ? (stage === "ringing" ? "ring" : "wait") : heldAt !== null ? "hold" : "live") : joiningShown && !dialMeta ? "join" : "wait";
                return <p className={styles.callKicker} data-tone={tone}><Dot tone={KICKER_DOT[tone]} data-ringer={stage === "ringing" || undefined} />{phase === "Reconnecting" ? "Reconnecting to your call…"
                : consultShown && consultHere ? consultHeadline(consultHere)
                : phase === "Connecting" ? (reattaching ? "Reconnecting to your call…" : dialMeta ? "Calling …" : "Connecting you to the caller…")
                : stage === "dialling" ? "Calling …" : stage === "ringing" ? "Ringing" : heldAt !== null ? "On hold" : stage === "connected" ? "Connected" : "On a call"}</p>; })()}
              {dialMeta ? <>
                <CallerName number={dialMeta.to} callId={dialledId ?? undefined} knowFor={dialledId ?? undefined} />
                <p className={styles.callMeta}>
                  {dialMeta.line && <span className={styles.outLine}>Calling from <b>{dialMeta.line.label ?? dialMeta.line.number}</b>{dialMeta.line.label && <span className={styles.lineNumber}>{dialMeta.line.number}</span>}</span>}
                  {dialMeta.item && <Chip>{dialMeta.item.kind === "power" ? `Auto-dial: ${dialMeta.item.listName ?? "call list"}${power?.state === "paused" ? ", paused after this call" : ""}` : dialMeta.item.kind === "lead" ? (dialMeta.item.listName ? `Call list: ${dialMeta.item.listName}` : "From a call list") : dialMeta.item.kind === "callback" ? "Callback" : `Returning a ${returnWords[dialMeta.item.kind]}`}</Chip>}
                  {dialMeta.item?.kind === "power" && powerOpen && <Button size="sm" aria-keyshortcuts="Alt+P"
                    onClick={() => void powerKey(powerOpen.state === "running" ? "pause" : "resume")}>{powerOpen.state === "running" ? "Pause auto-dial" : "Resume auto-dial"}</Button>}
                  {endsIn !== null && endsIn <= WARN_BEFORE_END_MS && <Chip tone="warning" role="note">This call ends at its {limitWords(outbound?.maxMinutes)} limit in {Math.max(0, Math.ceil(endsIn / 60_000))} min.</Chip>}
                </p>
              </> : currentOffer && <>
                <CallerName number={offerNumber(currentOffer)} fennec={currentOffer.contact} callId={currentOffer.interactionId} knowFor={currentOffer.interactionId} fallback="Unknown caller" />
                <p className={styles.callMeta}>
                  <span>{rangWords(currentOffer)}</span>
                  {currentOffer.transfer && <Chip>Passed to you by {currentOffer.transfer.fromName}</Chip>}
                  {currentOffer.returned && <Chip tone="info" role="note">{returnedWords(currentOffer.returned)}</Chip>}
                </p>
                {!consultShown && currentOffer.greeting && <p className={styles.greet}><b>Say</b> <q>{currentOffer.greeting}</q></p>}
              </>}
              {phase === "Connecting" && !joiningShown && connectLeft !== null && <p className={styles.connectLimit} data-connect-left={connectLeft}>{reattaching ? "If your phone doesn’t reconnect" : "If your phone doesn’t connect"} within {connectLeft} seconds, {reattaching ? "it is tried again" : dialling ? "the call isn’t made" : "the caller goes back to the queue"}.</p>}
              {pauseNodes.lane}
              {consultBandView && <Suspense fallback={null}><ConsultBand view={consultBandView} /></Suspense>}
            </div>
            {phase === "Connecting" && !joiningShown && connectLeft !== null && <ProgressRing className={styles.connectDial} aria-hidden size="lg"
              value={connectLeft} max={connectLimitMs / 1000} readout={connectLeft} label="seconds" />}
            {(phase === "On call" || phase === "Reconnecting" || joiningShown) && <div className={styles.clock} data-hold={heldAt !== null || undefined}>
              {heldAt !== null && <HoldDial heldSeconds={heldSeconds} capLeft={capLeft} confirmed={!!holdInfo?.confirmed} />}
              <div className={styles.callTime}><p className={styles.elapsed} role="timer" aria-label={`${waitingAnswer ? "Ringing for" : "On the call for"} ${formatElapsed(elapsed)}`}>{formatElapsed(elapsed)}</p><span className={styles.clockSub}>{waitingAnswer ? "ringing" : "on the call"}</span></div>
            </div>}
          </div>
          <div className={styles.callBody} data-sheet={transferOpen || consultSheet || undefined}>
          <CallMeters key={currentOffer?.interactionId} read={() => active.current?.call?.levels() ?? null}
            micName={() => active.current?.call?.microphone?.() ?? null}
            asleep={() => calibratedLevels && !active.current?.audio.running()} calibrated={calibratedLevels} calm={quiet}
            connecting={phase === "Connecting" && !joiningShown} reconnecting={phase === "Reconnecting"} connectedAt={connectedAt}
            muted={muted} held={heldAt !== null || targetHolds} holdConfirmed={!!holdInfo?.confirmed || targetHolds} holdClickedAt={holdClickedAt}
            consultWith={consultHere && consultHolds(consultHere) ? consultHere.withName : null}
            band={pauseNodes.band} notice={pauseNodes.notice}
            quiet={phase === "On call" ? quietLine : null} outbound={(phase === "On call" || joiningShown) && waitingAnswer ? stage as "dialling" | "ringing" : null} onSample={(now, r) => {
              if (r.caller.state === "connecting" || !callId || measured.current?.interactionId !== callId) return;
              measured.current.buffer.record(now, { fill: r.caller.fill, mark: r.caller.state === "held" || r.caller.state === "holding" }, { fill: r.you.fill, mark: r.you.state === "muted" });
            }} />
          <CallKeys connecting={phase === "Connecting" && !joiningShown} joining={joiningShown} joiningNote={!dialMeta} muted={muted} held={heldAt !== null} holdConfirmed={!!holdInfo?.confirmed}
            holdBlink={!quiet && heldAt !== null && !holdInfo?.confirmed && Math.floor(holdElapsed / 1000) % 2 === 1}
            holdLocked={holdUnavailable} holdDisabled={!!control || hangingUp || phase !== "On call" || waitingAnswer}
            transferDisabled={!!control || hangingUp || phase !== "On call" || waitingAnswer || consultSheet} transferOpen={transferOpen} transferRef={transferButton}
            keypadOpen={keypad} hangingUp={hangingUp} hangDisabled={hangingUp || control === "transfer" || control === "consult"} sheetOpen={transferOpen || consultSheet}
            onMute={toggleMute} onHold={() => void toggleHold()} onTransfer={transferOpen ? cancelTransfer : openTransfer} onKeypad={() => setKeypad(!keypad)} onHangUp={hangUp}
            consultLocked={consultUnavailable} consultDisabled={!!control || hangingUp || phase !== "On call" || waitingAnswer} consultSheetOpen={consultSheet}
            consultRef={consultButton} onConsult={consultSheet ? cancelConsultSheet : openConsult}
            consult={consultShown && consultHere ? { role: consultHere.role, state: consultHere.state as "holding" | "offered" | "accepted" | "connected" | "conferenced",
              ownerLost: ownerLost(consultHere), outside: consultHere.targetKind === "external" } : null} onTake={() => void takeCaller()} takeDisabled={!consultHere?.id}
            consultBusy={control === "consult"} onHandOver={() => void consultAction("complete")} onThreeWay={() => void consultAction("conference")}
            onBackToCaller={() => void consultAction("cancel")} onLeave={() => void leaveCall()} recordingKey={pauseNodes.key} />
          {joiningShown && !dialMeta && <p id="joining-note" className={styles.joiningNote} role="note">Hold, Transfer, Ask a colleague and Keypad work as soon as you are connected to the caller.</p>}
          {(phase === "On call" || phase === "Reconnecting") && <>
            {holdUnavailable && <p id="hold-unavailable" className={styles.holdUnavailable} role="note">{holdUnavailable}</p>}
            {consultUnavailable && !consultShown && <p id="consult-unavailable" className={styles.consultUnavailable} role="note">{consultUnavailable}</p>}
            {consultSheet && <TransferPicker words={consultOutside ? CONSULT_OUTSIDE_WORDS : CONSULT_WORDS} withExternal={consultOutside} withQueues={false} pending={control === "consult" || hangingUp || phase !== "On call"}
              reload={targetsKey} alert={error} load={async () => {
                const run = active.current!;
                const query = new URLSearchParams({ agentSessionId: run.session!.agentSessionId, generation: String(run.session!.generation) });
                const targets = await request<TransferTargets>(run, `/api/agent/transfer-targets?${query}`);
                consultTargets.current = targets;
                return targets;
              }} onError={failure => { if (active.current) setError(formatSoftphoneError(failure)); }} onTransfer={(target, note) => void startConsult(target, note)} onCancel={cancelConsultSheet} />}
            {transferOpen && <TransferPicker pending={control === "transfer" || hangingUp || phase !== "On call"} reload={targetsKey} alert={error} load={() => {
              const run = active.current!;
              const query = new URLSearchParams({ agentSessionId: run.session!.agentSessionId, generation: String(run.session!.generation) });
              return request<TransferTargets>(run, `/api/agent/transfer-targets?${query}`);
            }} onError={failure => { if (active.current) setError(formatSoftphoneError(failure)); }} onTransfer={(target, note) => void transferCall(target, note)} onCancel={cancelTransfer} />}
            {keypad && <Keypad className={styles.keypad} keyLabel={digit => `Send digit ${digit}`} onKey={sendDigit}
              readout={keypadSent.length > 0 && <p className={styles.keypadSent} data-keypad-sent>Sent<span>{keypadSent.map(d => d.masked ? "•" : d.digit).join(" ")}</span></p>} />}
          </>}
          {(phase === "On call" || phase === "Reconnecting") && <>
            {phase === "On call" && !waitingAnswer && !consultHolds(consultHere) && callId && <ConsentKey key={callId} interactionId={callId} record={recordConsent} read={readConsent} />}
            <div className={styles.volumeRow}><CallerVolumeChoice id="caller-volume-call" volume={volumeChoice} onVolume={chooseVolume} /></div>
          </>}
          {currentOffer && <CallContext interactionId={currentOffer.interactionId} load={loadHistory} />}
          </div>
        </div>}
        {phase === "Wrap-up" && wrapup && <AfterCall caller={wrapNumber !== null || wrapOffer ? <CallerName number={wrapNumber} fennec={wrapOffer?.contact} callId={wrapup.interactionId} as="p" offerSave className={styles.wrapName} /> : null}
          facts={wrapFacts} sound={wrapSound} pendingOffline={!!pendingOffline} wrapNote={wrapNote}
          set={callSet(wrapup)} keys={wrapupKeys(callSet(wrapup))} outcome={wrapup.outcome} onOutcome={code => chooseOutcome(wrapup, code)} saving={saving}
          note={wrapup.note} onNote={note => updateWrapup({ ...wrapup, note })}
          summaryKey={draftHere?.state === "ready" ? (() => { const room = summaryFits(wrapup.note, draftHere.summary);
            return <Button type="button" size="sm" disabled={saving || !!wrapup.ai?.summaryInserted || !room} onClick={insertSummary}>
              {wrapup.ai?.summaryInserted ? "Summary added" : room ? "Use this summary" : "Notes too long to add it"}</Button>; })() : null}
          draft={draftHere ? <Suspense fallback={null}><AiDraft draft={draftHere} chosen={wrapup.outcome} disabled={saving} onUse={takeSuggestion} /></Suspense> : null}
          followUp={(bookingAsked(callSet(wrapup), wrapup.outcome, wrapup.booking) || (wrapup.set === "outbound" && wrapup.callBack) || callSet(wrapup)?.direction === "inbound") ? <>
            <div className={styles.followChecks}>
              {wrapup.set === "outbound" && wrapup.callBack && <Checkbox className={styles.markDone} checked={!!wrapup.markDone} disabled={saving}
                onCheckedChange={markDone => updateWrapup({ ...wrapup, markDone, markTouched: true })} label={`Mark the ${returnWords[wrapup.callBack.kind]} done`} />}
              {callSet(wrapup)?.direction === "inbound" && outcomeIn(callSet(wrapup), wrapup.outcome)?.flags.callback && <Checkbox className={styles.markDone} checked={!!wrapup.booking?.on}
                disabled={saving} onCheckedChange={on => patchBooking({ on })} label="Call them back later" />}
              {callSet(wrapup)?.direction === "inbound" && <Checkbox className={styles.markDone} checked={!!wrapup.optOut} disabled={saving}
                onCheckedChange={optOut => updateWrapup({ ...wrapup, optOut })} label="They asked not to be called again" />}
            </div>
            {bookingAsked(callSet(wrapup), wrapup.outcome, wrapup.booking) && <Suspense fallback={null}><CallbackPicker interactionId={wrapup.interactionId}
              booking={wrapup.booking ?? NEW_BOOKING} disabled={saving} onChange={patchBooking} loadZone={readCalleeZone} /></Suspense>}
          </> : null}
          saveBlocked={!wrapup.outcome || bookingBlocks} onDiscard={notJoined ? discardWrapup : null}
          onSkip={() => void skipWrapup()} skipping={skipping} onSubmit={() => void saveWrapup()} />}
        {/* The connect as this page timed it, for the real-call harnesses (they read it); not for the agent's eyes. */}
        {connectedIn !== null && phase !== "Wrap-up" && !ringing && <p className={styles.telemetry} aria-hidden data-answered-in={answeredIn ?? undefined}>connected in {connectedIn} ms{reattachedAt !== null && <> · Re-attached {reattachedAt} ms after page load</>}</p>}
      </section>
      </div>
      : <Standby state={standby} waitingSince={waitingSince}
          progress={standby === "starting" ? (preflight === "checking" ? 1 / 3 : checkedOk ? 2 / 3 : 0.06) : null}
          heading={phase === "Available" ? (pendingOffline ? "Going offline" : line ? "Reconnecting your phone…" : awayMisses !== null ? `You missed ${awayMisses} calls in a row` : "Ready for calls")
            : phase === "Reconnecting" ? (starting && !restoringCall.current ? "Reconnecting…" : "Reconnecting to your call…") : starting ? "Getting you ready…" : wrapup ? "You have call notes to finish" : "You’re offline"}
          actions={phase === "Offline" && !starting ? <>
              <Button variant="primary" size="touch" className={styles.goKey} disabled={preflight === "fail"} onClick={() => goAvailable()}>Go available</Button></>
            : starting ? <Button size="touch" onClick={() => stop(null, true)}>Cancel</Button>
            : standby === "away" ? <><Button variant="primary" size="touch" className={styles.goKey} onClick={() => void comeBack()}>I’m back</Button>
              <Button size="touch" onClick={() => stop(null, true)}>Go offline</Button></>
            : phase === "Available" ? <Button size="touch" onClick={() => stop(null, true)}>Go offline</Button> : null}>
          {phase === "Available" ? (pendingOffline ? <p className={styles.secondary}>{pendingOffline.byName} asked you to go offline, so no new calls will ring. It happens in a moment.</p>
            : line ? <p className={styles.secondary} aria-live="polite" title={line.reason}>Your connection dropped. No calls ring until it’s back, usually within a few seconds. Go offline if you want to stop.</p>
            : awayMisses !== null ? <p className={styles.secondary} aria-live="polite">Calls rang here and nobody answered, so you were set to Away and no more calls are sent to you. Your team lead has been told. Press I’m back when you’re ready.</p>
            : <p className={styles.secondary}>The next caller rings here and in your headset. Keep this tab open. Go offline when you take a break.</p>)
          : reconnectNeeded && !starting ? <p className={styles.secondary}>Click anywhere on the page to reconnect, then press Go available.</p>
          : <p className={styles.secondary}>{starting ? "Checking your headset, then connecting your phone." : wrapup ? "Go available to save them, then take your next call." : "Put on your headset and press Go available to take calls. You can still return calls while offline: use Make a call."}</p>}
          {offlineNotice && phase === "Offline" && <OfflineNote {...offlineNotice} />}
        </Standby>}
      {/* A polite live region with no role (the phone keeps one role=status), always mounted so it is announced. */}
      <div className={styles.filedRow} data-shown={showFiled || showEnded || showConsultReturn || undefined} data-calm={quiet || undefined} data-result={showEnded || undefined}>
        <div className={showEnded ? styles.resultSlot : styles.filedCard} aria-live="polite">{showEnded ? <ResultCard end={ended} />
          : showConsultReturn ? <><Users aria-hidden /><div data-consult-return><b>{consultReturn}</b><span>Nothing to write up: the caller wasn’t yours.</span></div></>
          : showFiled && <><Check aria-hidden data-filed-check /><div><b>Saved: {filed.outcome}</b>
          <span>{[filed.label, filed.durationMs !== null && formatDuration(filed.durationMs / 1000, { style: "clock" }), filed.holds > 0 && `on hold ${timesWord(filed.holds)}`].filter(Boolean).join(", ")}</span></div></>}</div>
        {showEnded && <ResultBody end={ended} busy={retrying} onRetry={() => void retryEnded()} onDone={() => setEnded(null)} />}
      </div>
      {!inCall && <WaitingForYou />}
      {!inCall && <PreflightChecks preflight={preflight} fault={preflightFault} micLevel={micLevel} starting={starting} manager={settings}
        onRetry={preflight === "fail" ? () => { setPreflight(null); setPreflightFault(null); goAvailable(); } : null} foot={notifications}>
        {phase === "Available" && !line && <div className={styles.soundTools}><SoundTest speaker={speakerId} onSpeaker={devicePickers.speaker ? chooseSpeaker : null}
          mic={micId} onMic={devicePickers.mic ? chooseMic : null} volume={volumeChoice} onVolume={chooseVolume}
          testing={echoing} onTest={soundTools ? () => void testHeadset() : null} onStop={() => echoCall.current?.hangup()} disabled={ringing} /></div>}
      </PreflightChecks>}
      </div>
      {!inCall && <aside className={styles.homeSide} aria-label="Make a call"><Dialer userId={userId} /></aside>}
      </div>
    </main>}
  </>;
}
