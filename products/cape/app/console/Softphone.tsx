"use client";

import Link from "next/link";
import { Bell, Check, Headphones, LogOut, ListChecks, Users, WifiOff } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { checkPreflight } from "./preflight";
// `/index` explicitly: a bare `./softphone` can resolve to this file on a case-insensitive disk.
import { createSoftphone, toDeviceCredential, type CallWarning, type DeviceCredential, type LineEvent, type PreflightResult, type SoftphoneAdapter, type SoftphoneCall } from "./softphone/index";
import { CALLER_VOLUME, callerVolumeDb } from "./softphone/leveller";
import { fileAudioReport, fileEchoReport } from "./softphone/quality";
import SoundTest, { CallerVolumeChoice, ECHO_SECONDS } from "./SoundTest";
import styles from "./Softphone.module.css";
import Worklist from "../worklist/Worklist";
import { ACTED } from "../worklist/PowerStrip";
import TransferPicker, { type TransferTarget, type TransferTargets } from "./TransferPicker";
import { createConsoleAudio, type ConsoleAudio } from "./audio";
import CallMeters from "./CallMeters";
import CallKeys from "./CallKeys";
import HoldDial, { HOLD_CAP_SECONDS, nextCapDeadline } from "./HoldDial";
import Standby, { OfflineNote, type StandbyState } from "./Standby";
import PreflightChecks from "./PreflightChecks";
import OfferBand, { callerText, type Offer } from "./OfferBand";
import FennecContact from "../components/FennecContact";
import { CallContext } from "./CallerHistory";
import type { OfferCallerHistory } from "./caller-summary";
import { useRinger } from "./useRinger";
import { useOfferAlerts } from "./useOfferAlerts";
import ConsentKey, { type ConsentOnCall, type ConsentRecord } from "./ConsentKey";
import DialPad, { limitWords, OUTBOUND_UNAVAILABLE, refusalText, ResultBody, ResultCard, WARN_BEFORE_END_MS, type DialBasis, type DialOptions, type DialPurpose, type OutboundCall, type OutboundEnd } from "./DialPad";
import { publishConsoleDial, type CallBackItem, type PowerRequest } from "./dial-bridge";
import { dialWait, useFennecDial } from "./fennec-dial";
import { unansweredOutbound, type OutcomeSet } from "@/lib/outbound/outcomes";
import type { CallOutcomeSet } from "@/lib/campaigns/types";
import { POWER_ACTION_WORDS, type PowerActionRefusal, type PowerView } from "@/lib/campaigns/power";
import { bookingAsked, keyFor, keysWords, markDoneByDefault, outcomeIn, shownSet, wrapupKeys, type WrapupKey } from "./outcome-keys";
import type { WrapupDraft } from "@/lib/ai/draft-types";
import { noteWithSummary, summaryFits, wrapupAiBody, type WrapupAiState } from "./ai-draft";
import aiDraftStyles from "./AiDraft.module.css";
import Replay, { shortTime } from "./CallReplay";
import { createReplay, replayColumns, replaySummary, resampleColumns, type Replay as ReplayBuffer, type ReplayColumns } from "./replay";
import TodayStrip, { TodaySkeleton, useToday } from "./Today";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import { CallRating } from "./CallRating";
import { safeLocal, safeSession } from "@/packages/brand/react/storage";
import { askForDesktopPermission, desktopPermission, useDesktopNoticePref, type DesktopPermission } from "@/packages/brand/react/desktop-notifications";
import { Button, Chip, buttonClass, type ChipTone } from "@/packages/brand/react/controls";
import { Alert, Banner, ProgressRing } from "@/packages/brand/react/Notice";
import { TopBar } from "@/packages/brand/react/Frame";
import { Field } from "@/packages/brand/react/Form";
import { Textarea } from "@/packages/brand/react/inputs";
import { Kbd } from "@/packages/brand/react/Kbd";
import { Dot, type DotTone } from "@/packages/brand/react/Marks";
import { Checkbox, Radio, RadioCards } from "@/packages/brand/react/Choice";
import { Keypad } from "@/packages/brand/react/Keypad";
import { bookingDue, NEW_BOOKING, type Booking } from "./booking";
import type { CalleeZone } from "./CallbackPicker";
import { useWorklistCount } from "../worklist/worklist-count";
import { useCallbackCount } from "../worklist/callback-count";
import { dueWords } from "../worklist/due-words";
import { toast } from "@/packages/brand/react/Toaster";
import RecordingLane, { PauseBand, PauseNotice } from "./RecordingLane";
import SupervisionNote from "./SupervisionNote";
import type { SupervisionNotice } from "./supervision";
import { OUTSIDE_WORDS, PROVIDER_PLACE, refusalWords, returnedWords } from "./refusals";
import { maskDigit, pausableFromCode, pauseLineFromToken, type Pausable, type RecordingView } from "./recording-pause";
import { CONSULT_OUTSIDE_WORDS, CONSULT_UNAVAILABLE, CONSULT_WORDS, consultEndedLine, consultEndedMyPart, consultHeadline, consultHolds, consultOpen, consultsOutside, consultUnavailableReason, consultWrapsUp, ownerLost, startedView, type ConsultView } from "./consult";

/** Plan 03 P5: the wrap-up's "Call back later" picker loads only when an outcome asks for it. */
const CallbackPicker = lazy(() => import("./CallbackPicker"));
/** Stage 5c: the consult's band loads only once a consult is under way. */
const ConsultBand = lazy(() => import("./ConsultBand"));
// Plan 05 A3: the wrap-up's AI draft, loaded only when a draft is coming.
const AiDraft = lazy(() => import("./AiDraft"));
/** What a dialled call returned: a worklist item (voicemail, missed call) or a callback booked at wrap-up (plan 03 P5). */
type ReturnKind = "voicemail" | "missed" | "callback";
const returnWords: Record<ReturnKind, string> = { voicemail: "voicemail", missed: "missed call", callback: "callback" };

type Phase = "Offline" | "Available" | "Connecting" | "On call" | "Wrap-up" | "Reconnecting";
type Session = { agentSessionId: string; generation: number };
/** The token route's response as the server sends it; `toDeviceCredential` fills `driver`. */
type DeviceToken = Omit<DeviceCredential, "driver"> & { driver?: DeviceCredential["driver"] };
type PendingOffline = { reason: string; byName: string };
/** Who took this console offline and why; `afterCall` when it was the queued request taking effect. */
type OfflineNotice = PendingOffline & { afterCall: boolean };
/**
 * The wrap-up's draft. `set` follows the call's direction (`lib/outbound/outcomes.ts`; absent = inbound, as drafts saved
 * before plan 03 P2). A call back carries its item's kind and "Mark the voicemail done": ticked when a person answered,
 * unticked for an answering machine, until the agent changes it herself (`markTouched`).
 * Stage 8b-2: `outcomes` is the call's own set as the server gave it (`GET /api/agent/outcome-set`) — a campaign's set, in the
 * version the call was dialled under; until it is read, the built-in set for `set` (`callSet`).
 */
type Wrapup = { interactionId: string; outcome: string; note: string; set?: OutcomeSet; outcomes?: CallOutcomeSet; callBack?: { kind: ReturnKind } | null;
  markDone?: boolean; markTouched?: boolean;
  /** Review F4 M4: an inbound caller asked not to be called again (their number goes on the client's do-not-call list). */
  optOut?: boolean;
  /** Plan 03 P5: the callback being booked ("Call back later", or an inbound Follow up with "Schedule a call back"). */
  booking?: Booking;
  /** Plan 05 A3: what the AI draft did on this wrap-up — ids and booleans only (the summary is never kept in the tab). */
  ai?: WrapupAiState };
/** A call this console dialled (plan 03): what it called, from which line, and — for a call back — which item. */
type Dialled = { to: string; line: { label: string | null; number: string } | null; typed: string; fromNumberId: string | null;
  item?: { id: string; kind: ReturnKind | "lead" | "power"; numberId?: string; listName?: string }; purpose?: DialPurpose };
/** Plan 03 P6: what a dialled call's wrap-up may mark done — a worklist item or a callback; a lead's Next lead closes it. */
const markable = (item: Dialled["item"]) => item && item.kind !== "lead" && item.kind !== "power" ? { kind: item.kind } : null;
/** The call details the console reads after a reload or a dropped leg (`GET /api/calls/[id]`). */
type CallFacts = { call: { state: string; direction?: "inbound" | "outbound"; outcome?: string | null; otherParty?: string | null; lineLabel?: string | null;
  lineNumber?: string | null; purpose?: DialPurpose | null; callBack?: { itemId: string; kind: ReturnKind } | null }; takenAway?: string | null };
const wrapupKey = "cape-console-wrapup";
/** The status pill's tone (canon 6): gold for what needs doing now (a call ringing, a wrap-up to save, a line or a
 * console to get back), info for a call under way, success for ready, quiet for offline. Never the accent. */
const STATUS_TONE: Record<string, ChipTone> = { Available: "success", Ringing: "warning", "Wrap-up": "warning", Reconnecting: "warning", Away: "warning",
  "On call": "info", Calling: "info", Joining: "info", Connecting: "info", Offline: "quiet" };
const availabilityKey = "cape-console-available";
/**
 * EC console watchdog: "Connecting" has a limit. Past it the browser never reached the call (a dead phone line — the
 * punt — or a join that never connected): the console says so, hands the caller back, and signs the line in again.
 */
export const CONNECT_LIMIT_MS = 20_000;
/**
 * Review 3a M8: a call this console dialled has a shorter limit — inside the engine's 10 s for the agent's join
 * (`AGENT_JOIN_LIMIT_SECONDS`, counted from the dial decision), so the console gives up before the engine does
 * rather than counting down a call that is already not being placed.
 */
export const OUTBOUND_CONNECT_LIMIT_MS = 8_000;
/** A line that drops is out of the offers at once, but only told to the server after this: a blip the line rides out
 * in a second or two should not send a caller to voicemail because nobody looked present (MW-2). */
const LINE_REPORT_DELAY_MS = 5_000;
/**
 * A single failed poll (a network blip — `Failed to fetch` on `net::ERR_NETWORK_CHANGED`) is retried silently by the
 * next tick; only this many in a row is worth the agent's attention (orchestrator ruling).
 */
export const POLL_FAILURES_BEFORE_ALERT = 2;
/** The call being taken or wrapped up, as this page measured it: the replay's buffer (`replay.ts`) and what the wrap-up
 * head says about it. Only ever one; freed at save, discard or the next call, and gone after a reload. */
type Measured = { interactionId: string; buffer: ReplayBuffer; label: string; caller: string };
/** The call just filed, for the filed card: the replay's small copy is kept as columns, the buffer itself is freed. */
type Filed = { interactionId: string; outcome: string; label: string; durationMs: number | null; holds: number; heldMs: number; columns: ReplayColumns | null };
/** The call kicker's mark (canon 6): gold while something needs doing (it rings, it is held), success while it is live. */
const KICKER_DOT: Record<string, DotTone> = { live: "success", consult: "info", ring: "attention", hold: "attention", join: "info", wait: "neutral", wrap: "neutral" };
const timesWord = (n: number) => n === 1 ? "once" : n === 2 ? "twice" : `${n} times`;
/** Stage 8b-2: the outcomes this wrap-up offers — the call's own set once read. Review I1: on an outbound call nothing until then
 * (no guess); an inbound call takes the built-in inbound set, the only one inbound uses. */
const callSet = (w: Pick<Wrapup, "set" | "outcomes">): CallOutcomeSet | null => shownSet(w.set, w.outcomes);
/** A set as a saved draft or the server gave it, checked enough to draw keys from (a draft from older code has none). */
function isCallSet(v: unknown): v is CallOutcomeSet {
  const s = v as CallOutcomeSet | null;
  return !!s && typeof s.id === "string" && (s.direction === "inbound" || s.direction === "outbound") && Array.isArray(s.groups) && s.groups.length > 0
    && s.groups.every(g => typeof g.code === "string" && typeof g.label === "string" && Array.isArray(g.outcomes)
      && g.outcomes.every(o => typeof o.code === "string" && typeof o.label === "string" && !!o.flags));
}
/** The call's own set (`GET /api/agent/outcome-set`), or null when it can't be read — the wrap-up then keeps the built-in. */
async function readCallSet(interactionId: string): Promise<CallOutcomeSet | null> {
  try {
    const response = await fetch(`/api/agent/outcome-set?interactionId=${encodeURIComponent(interactionId)}`, { credentials: "same-origin", cache: "no-store" });
    const body = response.ok ? await response.json() as { outcomeSet?: unknown } : null;
    return isCallSet(body?.outcomeSet) ? body.outcomeSet : null;
  } catch { return null; }
}

/** The agent's hold as the server sees it (`agentHold`): confirmed or not, and the cap's deadline on this page's clock. */
type HoldInfo = { confirmed: boolean; capDeadline: number | null };
/** `GET /api/agent/status`'s `hold` (`agentHold`): review F5 (I1) adds the latest Hold or Resume having failed. */
type ServerHold = { state: "requested" | "confirmed"; capInSeconds: number } | { state: "failed"; failed: "hold" }
  | { state: "failed"; failed: "resume"; confirmed: boolean; capInSeconds: number };
const HOLD_FAILED = "The caller couldn’t be put on hold, so they can still hear you. Press Hold to try again, or use Mute.";
const RESUME_FAILED = "Taking the caller off hold didn’t work, so they may still be on hold. Press Resume to try again.";
type Run = {
  abort: AbortController;
  /** The run's one AudioContext: the hold chime and the meters' taps. */
  audio: ConsoleAudio;
  release: () => void;
  phase: Phase;
  attempt: number;
  automatic: boolean;
  session?: Session;
  phone?: SoftphoneAdapter;
  call?: SoftphoneCall;
  /** Stage 5c: `consult` while a consult key's request (start, Hand over, Three-way, Back to caller, Leave) is in flight. */
  control?: "hold" | "transfer" | "consult";
  /** Stage 5c: when this console last changed a consult itself — a status read asked before then is out of date. */
  consultChangedAt?: number;
  /** Stage 5d: when this console last asked to pause or resume the recording — a status read asked before then is out of date. */
  recordingChangedAt?: number;
  /** Review F5 (I1): when this console last pressed Hold or Resume — a status read asked before then is out of date. */
  holdChangedAt?: number;
  endDuringTransfer?: () => void;
  declining?: string;
  offersVersion?: number;
  /** A lead's forced offline, queued on this session until the call and its wrap-up end. */
  pendingOffline?: PendingOffline | null;
  /** A lead took this session offline while a wrap-up save was in flight: who and why. */
  retired?: PendingOffline;
  /** The phone line dropped and the adapter is signing it in again: no offers, no accept, nothing that heartbeats. */
  lineDown?: boolean;
  /** Told the server the line is down (after `LINE_REPORT_DELAY_MS`), so it hears when it is back. */
  lineReported?: boolean;
  lineReport?: ReturnType<typeof setTimeout>;
  connectTimer?: ReturnType<typeof setTimeout>;
  lastPendingPoll?: number;
  /** Offer polls failed in a row (`POLL_FAILURES_BEFORE_ALERT`). */
  pollFailures?: number;
  poll?: ReturnType<typeof setInterval>;
  refreshTimer?: ReturnType<typeof setTimeout>;
  restoreTimer?: ReturnType<typeof setTimeout>;
};

/**
 * Busy, the console reads `/api/agent/status` every 5 s, and once a second (0.9 s) while a consult, a recording pause or
 * a supervision is open. Both are tested on the 1 s poll tick, whose ticks can land a hair under 1,000 ms apart: a 5,000
 * threshold then missed its fifth tick and read every 6 s (flake-browser-checks). 4,900 is a true 5 s.
 */
/** A call her assistant asked this console to place (`GET /api/agent/offers` `callRequest`). */
type AssistantCall = { id: string; to: string; purpose: DialPurpose; fromNumberId: string | null; fennecContactId: string | null };

export const STATUS_READ_MS = 4900, STATUS_READ_FAST_MS = 900;
export const statusReadDue = (now: number, last: number | undefined, fast: boolean) => now - (last ?? -Infinity) >= (fast ? STATUS_READ_FAST_MS : STATUS_READ_MS);

/**
 * CC-10 (a working day): the phone credential is renewed `REFRESH_LEAD_SECONDS` before it runs out — Twilio's dies at
 * exactly its TTL — and a renewal that fails (a network blip, a laptop waking before its Wi-Fi, the engine restarting on
 * a deploy) is tried again every `REFRESH_RETRY_MS` for `REFRESH_GIVE_UP_MS` before she is told. One failed renewal used
 * to take her offline at once, at worst once an hour. A short credential (only ever a check's) keeps the old 10 s lead.
 */
export const REFRESH_LEAD_SECONDS = 300, REFRESH_RETRY_MS = 5_000, REFRESH_GIVE_UP_MS = 120_000;
export const refreshDelayMs = (ttlSeconds: number) =>
  Math.max(1000, (ttlSeconds - (ttlSeconds > 2 * REFRESH_LEAD_SECONDS ? REFRESH_LEAD_SECONDS : 10)) * 1000);
/** When to try a failed renewal again (`Date.now()` clock: it counts a laptop's sleep), or null: give up and say so. */
export const refreshRetryIn = (failedSince: number, now: number): number | null => now - failedSince < REFRESH_GIVE_UP_MS ? REFRESH_RETRY_MS : null;
/** When the retry window opened: now for a first failure, or after a gap longer than the whole window between two tries —
 *  that was a sleep, not two minutes of trying, and the first try on waking (often before the Wi-Fi) must not be the last. */
export const refreshWindowFrom = (failedSince: number | null, lastTry: number, now: number) =>
  failedSince === null || now - lastTry > REFRESH_GIVE_UP_MS ? now : failedSince;

export function formatElapsed(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The browser's own refusals (a DOMException's name), in words; its legacy numeric code (9 for NotSupportedError) means nothing to an agent. */
const BROWSER_REFUSALS: Record<string, string> = {
  NotAllowedError: "Microphone permission was denied. Allow microphone access in your browser, then try again.",
  NotFoundError: "No microphone was found. Plug in your headset, then try again.",
  OverconstrainedError: "No microphone was found. Plug in your headset, then try again.",
  NotReadableError: "Your microphone can’t be opened: another app may be using it. Close that app, then try again.",
  NotSupportedError: "The browser won’t let the console use a microphone here. Allow the microphone for this site, or use a current Chrome, Edge or Firefox, then try again.",
};

export function formatSoftphoneError(error: unknown): string {
  if (error instanceof Error && BROWSER_REFUSALS[error.name]) return BROWSER_REFUSALS[error.name];
  if (typeof DOMException !== "undefined" && error instanceof DOMException) return error.message;
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string") {
    // An SDK error's code means something to support (31003); a server refusal's words already say it (review F5, I4).
    return "code" in error && !("refusal" in error) ? `${error.code}: ${error.message}` : error.message;
  }
  return "Unable to use the softphone. Please try again.";
}

const HOLD_UNAVAILABLE = "Hold isn't available on this line yet: the caller would still hear you. Use Mute instead.";
/** Stage 5c: the engine refused a consult this line's token had not marked off (a token from before the setting): the unproven copy. */
const CONSULT_UNAVAILABLE_FALLBACK = CONSULT_UNAVAILABLE.unproven;
/** Review E0 A1: why Hold is off for this credential's line, or null when it is offered. */
export function holdUnavailableReason(credential: DeviceCredential): string | null {
  return credential.holds === false ? HOLD_UNAVAILABLE : null;
}

/** One outcome key on the wrap-up (the radio covers it; its name is "N Word", or the word alone for a key-less outcome). A
 * group's first key carries the group's caption when the set has more than one: the built-in outbound set's Connected and
 * No contact, or a campaign set's own groups (stage 8b-2). */
function OutcomeKey({ k, start, span }: { k: WrapupKey; start: number; span: number }) {
  return <>
    {k.caption && <span className={styles.outcomeGroup} data-group={k.group} aria-hidden style={{ "--col": start, "--span": span } as CSSProperties}>{k.caption}</span>}
    <Radio value={k.code} className={`fx-radio-card ${styles.outcome}`} label={<>{k.key && <><Kbd>{k.key}</Kbd>{" "}</>}{k.label}</>} />
  </>;
}

export default function Softphone({ userId = "", visible = true, calm = false, worklistPage = false, onCallState, settings = false, playground = false }: {
  userId?: string; visible?: boolean; calm?: boolean;
  /** Whether she can open Settings (an admin): a refusal that names Settings → Provider then links it. */
  settings?: boolean;
  /** Cape runs inside the Foxden playground (`suiteHome`), which connects no carrier on purpose: no setup notice on
   *  arrival. A refusal she meets by pressing Go available still says why. */
  playground?: boolean;
  /** The Worklist page draws its own list; elsewhere off the console this one keeps a hidden list for the rail's count. */
  worklistPage?: boolean;
  /** Design pass Phase 7: whether a call is live (and held) — the rail's glyph on Console. State only, never levels. */
  onCallState?: (state: "live" | "held" | null) => void;
}) {
  const preflightKey = `cape-preflight:${userId}`;
  const checked = useRef<PreflightResult | null>(null);
  const [callbackCount, setCallbackCount] = useState<number | null>(null);
  const dueCallbacks = useCallbackCount();
  const [pendingOffline, setPendingOffline] = useState<PendingOffline | null>(null);
  /** Stage 5b: Away (missed calls) — the misses in a row that set it, from the offers poll; null when not away. */
  const [awayMisses, setAwayMisses] = useState<number | null>(null);
  const [offlineNotice, setOfflineNotice] = useState<OfflineNotice | null>(null);
  const [qualityWarning, setQualityWarning] = useState(false);
  /** The phone line dropped; the adapter is signing it in again (EC console watchdog). */
  const [line, setLine] = useState<{ reason: string } | null>(null);
  /** The provider says little sound is arriving from one side (Telnyx 31006/31005): a polite note in the call's slot. */
  const [quietLine, setQuietLine] = useState<{ side: "caller" | "mic"; at: number } | null>(null);
  /** Seconds left of the Connecting limit, shown while connecting. */
  const [connectLeft, setConnectLeft] = useState<number | null>(null);
  const draftKey = `${wrapupKey}:${userId}`;
  // The call this tab is on survives a reload, so a call that ends while the
  // page is gone still reaches wrap-up (it can no longer be offered).
  const callKey = `cape-console-call:${userId}`;
  const transferKey = `cape-console-transferred:${userId}`;
  const transferred = useRef(new Set<string>());
  /** The calls this console dialled (plan 03 P1): their connecting limit and give-up words are outbound's; plan 03 P2
   * draws their states, and ends one nobody answered with a result card instead of a wrap-up. */
  const dialled = useRef(new Map<string, Dialled>());
  /** The dialled calls the server has said were answered: only those get a wrap-up. */
  const answered = useRef(new Set<string>());
  /** The current dialled call's state, read once a second while it is up (`GET /api/agent/status` `outbound`). */
  const [outbound, setOutboundState] = useState<OutboundCall | null>(null);
  const outboundRef = useRef<OutboundCall | null>(null);
  const setOutbound = (next: OutboundCall | null) => { outboundRef.current = next; setOutboundState(next); };
  /** A dialled call that never connected: its result card (plan 03 P2), until Try again, Done or the next call. */
  const [ended, setEnded] = useState<(OutboundEnd & { retry: Dialled }) | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [dialling, setDialling] = useState(false);
  const connectLimitMs = dialling ? OUTBOUND_CONNECT_LIMIT_MS : CONNECT_LIMIT_MS;
  const restoringCall = useRef<string | null>(null);
  const transferButton = useRef<HTMLButtonElement | null>(null);
  const [heldAt, setHeldAt] = useState<number | null>(null);
  /** Whether the console shows the caller held, for the status read's closure (review F5, I1). */
  const heldRef = useRef(false);
  heldRef.current = heldAt !== null;
  const [holdUnavailable, setHoldUnavailable] = useState<string | null>(null);
  const [holdElapsed, setHoldElapsed] = useState(0);
  const [holdInfo, setHoldInfo] = useState<HoldInfo | null>(null);
  /** The last Hold click: the meters keep quiet about the caller while the hold reaches them. */
  const [holdClickedAt, setHoldClickedAt] = useState<number | null>(null);
  /** This line's levels were calibrated on real calls (Telnyx, EC 1a); Twilio's were not. */
  const [calibratedLevels, setCalibratedLevels] = useState(false);
  /** Plan 03 P1 rule 4: only a driver with evidence of outbound calls places them (Telnyx); Call back says so up front elsewhere. */
  const [placesCalls, setPlacesCalls] = useState(true);
  /** On Twilio the agent's outbound room plays the ringback itself (`lib/driver/twilio/ringback.ts`), from the dial. */
  const [lineRingsBack, setLineRingsBack] = useState(false);
  /** The speaker calls play through (remembered in this browser), and the "Test my headset" echo (Twilio). */
  const speakerKey = `cape-speaker:${userId}`;
  const speaker = useRef<string | null>(null);
  const [speakerId, setSpeakerId] = useState<string | null>(null);
  /** How loud the caller plays (Bastian: "their voice coming into my speakers could be louder"), remembered here;
   * in dB (a stored preset name still reads, at its dB). */
  const volumeKey = `cape-caller-volume:${userId}`;
  const callerVolume = useRef<number>(CALLER_VOLUME.initial);
  const [volumeChoice, setVolumeChoice] = useState<number>(CALLER_VOLUME.initial);
  const [soundTools, setSoundTools] = useState(false);
  const [echoing, setEchoing] = useState(false);
  const echoCall = useRef<SoftphoneCall | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [control, setControl] = useState<"hold" | "transfer" | "consult" | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);
  /**
   * Stage 5c (plan 04 Phase 2): the consult on this call, as the server last said (`GET /api/agent/status` `consult`) or
   * as this console just made it; why Consult is off on this line (the device token's `consult`); its sheet; and the line
   * the wrap-up says when a consult is what ended this agent's part ("The caller hung up during your consult").
   */
  const [consult, setConsultState] = useState<ConsultView | null>(null);
  const consultRef = useRef<ConsultView | null>(null);
  const setConsult = (next: ConsultView | null) => { consultRef.current = next; setConsultState(next); };
  const [consultUnavailable, setConsultUnavailable] = useState<string | null>(null);
  /** Stage 5f: whether this line's consult sheet also offers the approved outside numbers (the device token's `consultExternal`). */
  const [consultOutside, setConsultOutside] = useState(false);
  /**
   * Stage 5d (plan 04 Phase 3): the call's recording as the server last said (`GET /api/agent/status` `recording`) or as
   * this console just asked (Pause → pausing, Resume → resuming); what a refusal said this line can't do; a request in
   * flight; and the digits the keypad sent on this call, each masked if the recording was paused when it went.
   */
  const [recording, setRecordingState] = useState<RecordingView | null>(null);
  const recordingRef = useRef<RecordingView | null>(null);
  const setRecording = (next: RecordingView | null) => { recordingRef.current = next; setRecordingState(next); };
  const [recordingLock, setRecordingLock] = useState<Pausable | null>(null);
  // Review I4: what the engine's device token says of this LINE (`unproven`, `unsupported`) — for every call of the session.
  const [pauseLine, setPauseLine] = useState<Pausable | null>(null);
  // Review M5: a Pause on its way — a digit sent meanwhile is masked.
  const pausingRef = useRef(false);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [keypadSent, setKeypadSent] = useState<{ digit: string; masked: boolean }[]>([]);
  const togglePauseRef = useRef<(action?: "pause" | "resume") => Promise<void>>(async () => {});
  /** Stage 5e (plan 04 Phase 4, D3): a team lead monitoring this call, as the status read last said (`supervision`). */
  const [supervision, setSupervisionState] = useState<SupervisionNotice | null>(null);
  /** Plan 07 P4: her power run as the busy console's read says (`GET /api/agent/status` `power`): Pause power on a call. */
  const [power, setPower] = useState<PowerView | null>(null);
  const supervisionRef = useRef<SupervisionNotice | null>(null);
  const setSupervision = (next: SupervisionNotice | null) => { supervisionRef.current = next; setSupervisionState(next); };
  const [consultSheet, setConsultSheet] = useState(false);
  const consultButton = useRef<HTMLButtonElement | null>(null);
  const [wrapNote, setWrapNote] = useState<string | null>(null);
  /** Ruling I2: what ended a colleague's consult when she goes straight back to Available (said where the filed card goes). */
  const [consultReturn, setConsultReturn] = useState<string | null>(null);
  /** The colleagues' asks on the offer list now, by call: one that goes without her answer is said (`consultReturn`). */
  const consultAsks = useRef(new Map<string, string>());
  /** The call this console is on, for reads that resolve after a render (the status poll's closure is the first render's). */
  const callIdRef = useRef<string | null>(null);
  const [targetsKey, setTargetsKey] = useState(0);
  const [declining, setDeclining] = useState<string | null>(null);
  const active = useRef<Run | null>(null);
  const endedByMe = useRef(new Set<string>());
  /** The assistant's requests this console already dialled (or tried): each is dialled once. */
  const assistantCalls = useRef(new Set<string>());
  const [preflight, setPreflight] = useState<PreflightResult | "checking" | null>(null);
  /** Which pre-flight step failed: a blocked microphone is not a bad network. */
  const [preflightFault, setPreflightFault] = useState<"mic" | "media" | "setup" | null>(null);
  /** When the agent last became available (Date.now()), for the waiting band's clock. */
  const [waitingSince, setWaitingSince] = useState<number | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [keypad, setKeypad] = useState(false);
  const [wrapup, setWrapup] = useState<Wrapup | null>(null);
  /** Plan 05 A3: the wrap-up's AI draft as the status read last said (`draft`), for the call it was asked for. */
  const [aiDraft, setAiDraftState] = useState<{ interactionId: string; draft: WrapupDraft } | null>(null);
  const aiDraftRef = useRef<{ interactionId: string; draft: WrapupDraft } | null>(null);
  const wrapupRef = useRef<Wrapup | null>(null);
  /** Stage 8b-2: each call's own outcome set, as `GET /api/agent/outcome-set` gave it (read once per call). */
  const callSets = useRef(new Map<string, CallOutcomeSet>());
  /** Review I1: bumped to start the call's set read again (after a wrong_outcome_set whose re-read failed). */
  const [setReads, setSetReads] = useState(0);
  const [saving, setSaving] = useState(false);
  /** The engine refused the wrap-up as not this agent's call: the offer was accepted but the
   * browser never joined (first Telnyx browser answer). Retrying can never succeed,
   * so the agent may discard it rather than stay in Wrap-up. */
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
  /** Accept → her browser leg answered, for the record beside "connected in" (accept → her join confirmed). */
  const [answeredIn, setAnsweredIn] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [reconnectNeeded, setReconnectNeeded] = useState(false);
  const [reattaching, setReattaching] = useState(false);
  /**
   * Orchestrator ruling (the joining state): her browser leg answered and the server has not yet confirmed her
   * join. Still `Connecting` underneath (its limit and the never-joined handback are unchanged), but she and the caller
   * can already hear each other, so the call screen is drawn with Mute and Hang up live. Not on a re-attach.
   */
  const [joining, setJoining] = useState(false);
  const [reattachedAt, setReattachedAt] = useState<number | null>(null);
  const measured = useRef<Measured | null>(null);
  const [filed, setFiled] = useState<Filed | null>(null);
  /** Bumped after each wrap-up save: the Today strip reads again (`useToday`). */
  const [todayKey, setTodayKey] = useState(0);
  const today = useToday(todayKey);

  useEffect(() => {
    const saved = safeSession.get(preflightKey);
    if (saved === "pass" || saved === "pass_relay" || saved === "degraded") {
      checked.current = saved;
      setPreflight(saved);
    }
    // Bastian (live): a lone `online` event, a brief offline→online flap, or a `connection` type change (Wi-Fi↔cellular,
    // a VPN settling) is not a lost connection — but reacting to any of them dropped her to Offline, forced a fresh
    // sound test and said "your network changed" when nothing had. The one real condition is a sustained transport
    // loss, and the adapter's line watchdog (`onLine`) already catches that and takes her offline with a reason; a
    // genuine media fault on a live call still re-checks (the call `warning` handler). So the browser's flappy
    // network signals no longer invalidate the preflight — she goes available once per tab session.
  }, [preflightKey]);

  useEffect(() => {
    speaker.current = safeLocal.get(speakerKey) || null;
    setSpeakerId(speaker.current);
    callerVolume.current = callerVolumeDb(safeLocal.get(volumeKey));
    setVolumeChoice(callerVolume.current);
  }, [speakerKey, volumeKey]);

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
  }

  /** A 20-second echo of her own voice through the line a call uses; its sound report is filed like a call's.
   * ponytail: an offer that rings meanwhile rings as usual; the test is short and she stops it herself. */
  async function testHeadset() {
    const run = active.current;
    if (!run?.session || run.phase !== "Available" || run.call || echoCall.current) return;
    setEchoing(true);
    try {
      const probe = toDeviceCredential(await request<DeviceToken>(run, "/api/agent/device-token", { ...run.session, purpose: "preflight" }));
      const phone = createSoftphone(probe);
      if (!isActive(run) || !phone.echo) { setEchoing(false); return; }
      phone.setSpeaker?.(speaker.current);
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
      if (result === "fail") throw new Error("Pre-flight failed: no media received. Check your headset and connection, then retry the check.");
      checked.current = result;
      safeSession.set(preflightKey, result);
    } catch (failure) {
      // Driver parity: a line that cannot mint a pre-flight token is the server's setting, never her headset or network.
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

  /** A fresh wrap-up draft for this call: the outbound set for a call she dialled (or one that went out from here). */
  function draftFor(interactionId: string, outbound: { callBack: { kind: ReturnKind } | null } | null): Wrapup {
    return outbound ? { interactionId, outcome: "", note: "", set: "outbound", callBack: outbound.callBack } : { interactionId, outcome: "", note: "" };
  }
  function dialledDraft(interactionId: string): Wrapup {
    if (wrapupRef.current?.interactionId === interactionId) return wrapupRef.current;
    const meta = dialled.current.get(interactionId);
    return draftFor(interactionId, meta ? { callBack: markable(meta.item) } : null);
  }

  /**
   * A call found closed after a reload or a dropped leg (`GET /api/calls/[id]`): its wrap-up, in its direction's set —
   * or, for a call dialled from here that nobody answered (plan 03 P2), its result card and no wrap-up. Returns whether
   * there is a wrap-up to do.
   */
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
   * Plan 03 P2: a call she dialled has ended. Answered (the server said so): its wrap-up, in the outbound set. Never
   * answered: no wrap-up — the console is Available at once with the result card, filled in as soon as the server has
   * how it ended (the customer's final status can trail her own leg by a moment). Should that read say the call was in
   * fact answered (answered and gone inside one poll), the card gives way to the wrap-up.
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
    // Invalidate first: SDK teardown can synchronously emit call events.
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

  // A fresh install has no carrier: a manager hears so on arrival, with the link, not only after pressing Go available.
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
      // Stage 8b-2: a saved set that can't be drawn is dropped (the call's set is read again); the outcome must be one of it.
      const drawable = parsed && parsed.outcomes !== undefined && !isCallSet(parsed.outcomes) ? { ...parsed, outcomes: undefined } : parsed;
      // Review I1: an outbound draft with no set of its own keeps its note, never an outcome chosen without one.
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
          // Live: the automatic re-attach below takes it. Closed: wrap it up first — or, a call she dialled that nobody
          // answered (plan 03 P2), its result card.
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
    // An in-app link (the Rail's Calls) would take the agent away from the call's keys. The softphone lives in the
    // shell and stays mounted, so the caller is not held (review F5, M2: the words had said they would be).
    const guard = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || (link.target && link.target !== "_self")) return;
      const url = new URL(link.href, location.href);
      if (url.origin !== location.origin || url.pathname === location.pathname) return;
      // Recovery or a returned transfer can start while another page is open.
      if (!visible && url.pathname === "/console") return;
      event.preventDefault();
      event.stopPropagation();
      setError("Hang up before leaving the console: the call’s keys are only here.");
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

  // A new caller is ringing (a re-attach or a known returned transfer is taken without one).
  const ringingNew = phase === "Available" && !line && offers.some(offer => !offer.reattach);
  // The run's audio runs only while it has something to play — a ring, a call — and sleeps otherwise (EC 1b M4: a
  // running context costs ~1.7 % of a core while an agent waits). Waking needs no gesture once the page has had one.
  const audioWanted = ringingNew || phase === "Connecting" || phase === "On call" || (phase === "Reconnecting" && !!callId);
  useEffect(() => {
    const audio = active.current?.audio;
    if (!audio) return;
    if (audioWanted) audio.wake(); else audio.sleep();
  }, [audioWanted, phase]);
  // An offer rings with its own trill, never the ringback she hears on her own outbound calls (Bastian).
  const ring = useRinger({ ringing: ringingNew, audio: () => active.current?.audio, quiet: calm || reducedMotion, sound: "incoming" });
  // And reaches her when she is not looking: a desktop notice per caller, and the tab's title.
  const ringingOffers = useMemo(() => ringingNew ? offers.filter(offer => !offer.reattach) : [], [ringingNew, offers]);
  useOfferAlerts(ringingOffers, calm || reducedMotion);

  useEffect(() => {
    // The waiting band's clock: from the moment the agent became available, kept through a ring that was declined.
    if (phase === "Available") setWaitingSince(since => since ?? Date.now());
    else setWaitingSince(null);
  }, [phase]);

  useEffect(() => {
    if (!audioWanted) return;
    // An automatic re-attach starts the run's audio without a gesture, asleep: any click, tap or key wakes it (and the
    // meters, and a ring that could not sound). A touch activates the page only on its pointerup/touchend (review 1b
    // M2), so those are listened to too.
    const wake = () => active.current?.audio.wake();
    const events = ["pointerdown", "pointerup", "touchend", "click", "keydown"] as const;
    for (const name of events) window.addEventListener(name, wake, true);
    return () => { for (const name of events) window.removeEventListener(name, wake, true); };
  }, [audioWanted]);

  useEffect(() => {
    if (phase !== "Connecting") return;
    // The Connecting limit, counted down where the agent can see it (the timer that acts on it is the run's).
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
      // Review F5 (I4): a proxy's page during a deploy roll is not JSON; it reads as Cape not answering, not as a parse error.
      const data = await response.json().catch(() => null);
      if (!response.ok || data === null) {
        if (response.status === 409 && data?.code === "forced_offline" && isActive(run)) {
          // A lead took this session offline — at once, or the queued request
          // taking effect after the call and its wrap-up. Not an error: say
          // who and why. A save still in flight finishes first (it may be
          // what let the engine end the session), then goes offline itself.
          const asked = { reason: String(data.reason), byName: String(data.byName) };
          if (savingRef.current) run.retired = asked;
          else retire(run, asked);
        } else if (response.status === 409 && data?.code === "stale_session" && isActive(run)) {
          stop("This console was replaced by a newer one", true);
        }
        if (!data) throw Object.assign(new Error(refusalWords(response.ok ? 502 : response.status, undefined)), { refusal: true });
        throw Object.assign(new Error(refusalWords(response.status, data.code)), { code: data.code, detail: data.detail, set: data.set, refusal: true,
          // 0081: for an admin, a dial refusal says what to change and where.
          ...(typeof data.fix === "string" ? { fix: data.fix } : {}),
          // Plan 03 P5: a refused booking's reason (`callback_refused`).
          ...(typeof data.reason === "string" ? { reason: data.reason } : {}),
          // A call back's `already_claimed` names who has it; a callback's `already_taken` who is calling it.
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
      throw new Error("Microphone access is unavailable. Open the console over HTTPS in a supported browser.");
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
    } catch (micError) {
      if (isActive(run)) { setPreflight("fail"); setPreflightFault("mic"); }
      throw micError;
    }
    if (!isActive(run)) return;
    // Stage 5b (MS-5): a console resuming by itself keeps its Away; only a Go available starts afresh.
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
    /** When the renewal now being retried first failed (`refreshRetryIn`). */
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
    // An unregistered Device has no signaling/expiry event before its first call.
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
        // Stage 5c: while a consult is open the same read comes once a second — it carries the consult's state. Stage 5d: so
        // does an open recording pause (Pausing… → Recording paused once Telnyx reads it back).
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
          // Stage 5b: Take call — a lead pulled this caller to her own console, which takes it at once, as a return.
          const pulled = visible.find(offer => offer.assignment?.kind === "pull");
          if (pulled && !run.declining && !savingRef.current) { void accept(pulled); return; }
          // An empty list again is no change: the waiting console does not re-render on every 1 s poll.
          // Stage 5c: a colleague's ask that went from the list without her answer — withdrawn (the owner's call ended, or
          // she went back to the caller) or rung out — is said politely, once.
          for (const [id, fromName] of consultAsks.current) if (!visible.some(offer => offer.interactionId === id)) {
            consultAsks.current.delete(id);
            if (!run.declining) setConsultReturn(`${fromName}’s consult ended.`);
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
                  toast(`${asked.to} not called`, { tone: "danger", description: failure.code === "not_available" ? (failure.message ?? "Go available on the console to call.") : refusalText(failure.code, failure.detail) });
              });
          }
        }
      } catch (pollError) {
        // One failed poll is retried by the next tick, silently (a network change drops a fetch or two); a second in a
        // row clears the offers and says so.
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
        // Plan 05 A3: in wrap-up the call's AI draft rides this read — until it is ready, or nothing is coming.
        const draftFor = run.phase === "Wrap-up" ? wrapupRef.current?.interactionId ?? null : null;
        if (draftFor && !(aiDraftRef.current?.interactionId === draftFor && aiDraftRef.current.draft.state !== "pending")) query.set("wrapup", draftFor);
        const asked = performance.now();
        const result = await request<{ pendingOffline: PendingOffline | null; hold?: ServerHold | null;
          consult?: ConsultView | null; recording?: RecordingView | null; supervision?: SupervisionNotice | null }>(run, `/api/agent/status?${query}`);
        if (isActive(run)) {
          notePending(run, result.pendingOffline);
          // Plan 05 A3: the AI draft of the wrap-up it was asked for (an older server sends none).
          const draft = (result as { draft?: WrapupDraft }).draft, draftAsked = query.get("wrapup");
          if (draft && draftAsked) noteDraft(draftAsked, draft);
          // Stage 5d: the call's recording — only on a call, and never a read asked before this console's own Pause or Resume.
          if (result.recording !== undefined && callIdRef.current && asked >= (run.recordingChangedAt ?? -Infinity)
            && JSON.stringify(result.recording) !== JSON.stringify(recordingRef.current)) setRecording(result.recording);
          const hold = result.hold?.state === "failed" ? null : result.hold ?? null;
          if (result.consult !== undefined && asked >= (run.consultChangedAt ?? -Infinity)) noteConsult(run, result.consult, hold);
          // Stage 5e: who is monitoring this call — only on a call (an older server sends none).
          const watched = callIdRef.current ? result.supervision ?? null : null;
          if (JSON.stringify(watched) !== JSON.stringify(supervisionRef.current)) setSupervision(watched);
          // Plan 07 P4: her power run (an older server sends none).
          const run7 = (result as { power?: PowerView | null }).power;
          if (run7 !== undefined) setPower(current => JSON.stringify(current) === JSON.stringify(run7) ? current : run7);
          // Review F5 (I1): the latest Hold or Resume failed at the provider — never a read asked before her last press.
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
   * Review F5 (I1): the provider never took her Hold — the caller can hear her, so the hold she sees goes, and she is told;
   * or never took a Resume (hers, or a re-attach's) — the caller may still be on hold, so the hold comes back with Resume.
   * Said once: the read keeps saying so until she presses again, and by then the console already shows the truth.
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

  /** Stage 5b: "I'm back" — out of Away (missed calls), one key. */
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
   * The phone line (EC console watchdog). Down: out of the offers at once, the server told after 5 s, and the adapter
   * signs in again on its own (bounded). Up: back to taking calls. Lost: the retries gave up, so offline, saying why;
   * Go available starts a fresh sign-in.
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
      stop(`Your phone line dropped (${event.reason}) and didn’t come back after several tries. Check your connection, then choose Go available.`, true);
      // The run is gone, its requests with it: this one is sent on its own.
      if (session) void fetch("/api/agent/line", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...session, up: false, reason: event.reason }) }).catch(() => {});
    }
  }

  /**
   * The browser never reached the call it accepted: the Connecting limit ran out (`timedOut`, so the line itself is
   * suspect and is signed in again), or the call ended before it ever opened. The accept is handed back at once —
   * the caller is offered again rather than waiting out the join token and max wait — and the console says why.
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
    // Stage 5c (review, minor): a colleague's ask withdrawn while she was joining — the owner hung up or went back to the
    // caller — is no failure of hers: said politely where the filed card goes, never as an alert.
    if (offer.consult && !timedOut) setConsultReturn(`${offer.consult.fromName}’s consult ended before you joined.`);
    else setError(notConnected(offer, timedOut));
    changePhase(run, wrapupRef.current && !restoringCall.current ? "Wrap-up" : "Available");
    // Best effort: unreleased, the join token still lapses on its own within a minute.
    void request(run, "/api/agent/release", { ...run.session, interactionId: offer.interactionId, reason: run.lineDown ? "line-down" : "no-leg" }).catch(() => {});
    if (timedOut) run.phone?.reconnect("couldn’t connect a call");
  }

  function notConnected(offer: Offer, timedOut: boolean) {
    if (offer.consult) return `Couldn’t connect your phone line, so you didn’t join ${offer.consult.fromName}. We’re reconnecting your line now.`;
    return dialled.current.has(offer.interactionId)
      ? (timedOut ? "Couldn’t connect your phone line, so the call wasn’t placed. We’re reconnecting your line now." : "Your line didn’t connect, so the call wasn’t placed.")
      : offer.reattach
      ? (timedOut ? "Couldn’t connect your phone line to your call. We’re reconnecting your line and will try again." : "Your call didn’t reconnect. We’ll try again.")
      : timedOut ? "Couldn’t connect your phone line, so the caller went back to the queue. We’re reconnecting your line now."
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
      setError("This browser cannot lock the softphone to one tab. Use a supported browser over HTTPS.");
      return;
    }
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const run: Run = { abort: new AbortController(), audio: createConsoleAudio(), release, phase: "Offline", attempt: 0, automatic };
    active.current = run;
    // In the Go available gesture when there is one; an automatic start leaves it asleep until a click.
    run.audio.wake();
    // The same gesture asks for call notifications, once (Chrome asks only from one).
    if (!automatic && desktopPermission() === "default") void askForDesktopPermission().then(setNotificationPermission);
    setOfflineNotice(null);
    setStarting(true);
    if (automatic || reconnectNeeded) setPhase("Reconnecting");
    setError(null);
    void navigator.locks.request("cape-softphone", { ifAvailable: true }, async (lock) => {
      if (!isActive(run)) return;
      if (!lock) {
        stop("The console is already open in another tab. Use that tab, or close it and go available here.");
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

  /** `join`: plan 03 P1's dial pad — the join token comes from the dial decision, not an accept; everything after is the same. */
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
    // Her browser leg answered: the limit ran out on the server's confirmation, not on the line — said as a call that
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
    // Stage 5c: a colleague's consult is this console's as the one asked; a re-attach to her own call keeps the one it had.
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
      // CC-30: a call she dials keeps her microphone closed until the answer, so nothing on her computer turns the ring down (Twilio).
      const call = await run.phone.attach(joined.joinToken, { micAtAnswer: dialled.current.has(joined.interactionId) && !answered.current.has(joined.interactionId) });
      if (!isActive(run) || run.attempt !== attempt) {
        call.hangup();
        return;
      }
      run.call = call;
      // CC-44: at its end, what her browser measured of the call's sound is filed with it (never waited on).
      call.on("ended", () => fileAudioReport(joined.interactionId, call.audioReport?.() ?? null));
      if (answered.current.has(joined.interactionId)) call.openMic?.();
      // Orchestrator ruling: her browser leg answering is not her join. On Telnyx it is answered even when
      // Cape never received the agent-join fetch (lost in transit), and hung up 4 s later with nobody in the room — so
      // Connecting lasts until the server confirms her leg in the room (`leg`, on the status read), and the Connecting
      // limit still applies. "connected in" is accept → that confirmation.
      const legRead = async () => {
        const query = new URLSearchParams({ agentSessionId: run.session!.agentSessionId, generation: String(run.session!.generation), interactionId: joined.interactionId });
        return (await request<{ leg?: "joined" | "left" | null }>(run, `/api/agent/status?${query}`)).leg ?? null;
      };
      // When her browser leg answered: the call's clock and its replay start there, not at the confirmation.
      let answeredAt: number | null = null;
      const startMeasure = (at: number) => {
        // The replay starts with the call — a call she dialled, with its answer (plan 03 P2) — and a re-attach to the same
        // call carries on the same buffer.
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
        // The joining state: the call screen, Mute and Hang up live, until the server confirms her join (not on a re-attach,
        // whose caller stays held until then).
        if (offer.reattach !== true) {
          answeredAt = now;
          startMeasure(now);
          setConnectedAt(now);
          setJoining(true);
        }
        // At once, then once a second (the busy poll's pace, never faster), until confirmed or no longer connecting.
        void (async () => {
          while (isActive(run) && run.attempt === attempt && run.call === call && run.phase === "Connecting") {
            // "left": confirmed, and gone before this read — On call, and the leg's end takes it from there.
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
        // Stage 5d: the call's recording (can it pause? is it paused — say, by a colleague before a hand-over?) is read
        // about a second in, not at the 5 s mark: the recording lane is drawn from the first frame and fills from that read.
        run.lastPendingPoll = Math.min(run.lastPendingPoll ?? now, now - 4100);
        changePhase(run, "On call");
      };
      const onEnd = () => {
        if (!isActive(run) || run.call !== call) return;
        if (run.phase === "Connecting") {
          // Never opened: not a dropped call to recover, a connect that failed.
          if (!legAnswered) { giveUpConnecting(run, attempt, offer, false); return; }
          // Answered, not yet confirmed: whether she ever joined is the server's to say, by her leg — the same answer
          // for an agent, a lead or an admin (call detail's 404 never reaches the two who can read every call). Never
          // joined: handed back at once (the dead leg). Joined and already gone: a call that ended, as below.
          // She hung up while joining: her call, ended by her — the same as a hang-up on call, below.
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
          // Stage 5c (decision D1): a call that ended with its consult still open ended because the caller hung up.
          let said = consultSaid;
          const seen = consultRef.current;
          if (seen?.interactionId === joined.interactionId && consultOpen(seen)) {
            setConsult({ ...seen, state: "cancelled", closeReason: "caller-hung-up", resolvedAt: new Date().toISOString() });
            said = "The caller hung up during your consult.";
          }
          // Ruling I2: a colleague the caller never became hers goes back to Available — no wrap-up, nothing filed.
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
        // A disconnected browser leg does not mean the server-anchored call ended.
        // Wait for its projection or its re-attach offer before choosing wrap-up.
        // A stalled request must not outlive the window: the timer stops this
        // run (aborting its fetches) even while the loop is still awaiting.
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
              // Stage 5c: her line dropped mid-consult and the call has since passed to her colleague (or her part ended).
              if (consultRef.current?.interactionId === joined.interactionId) {
                const fresh = await readConsult(run).catch(() => undefined);
                if (!isActive(run) || run.attempt !== attempt) return;
                if (fresh && fresh.interactionId === joined.interactionId && consultEndedMyPart(fresh)) {
                  setConsult(fresh); finish(consultEndedLine(fresh)); return;
                }
              }
              // The founder's 1-hour hold cap moved the caller back to the queue: not this console's call any more.
              if (detail.takenAway === "hold-cap") {
                finish();
                setError("The caller was on hold for an hour, so they went back to the queue. Complete your wrap-up.");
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
              // Recovery follows a confirmed join only (a leg that ends before one is decided above, by her leg), so a
              // 404 here is a read that raced, never the "never joined" — and never shown as the raw code.
              if ((recoveryError as { code?: string }).code !== "not_found") setError(formatSoftphoneError(recoveryError));
            }
            await new Promise(resolve => setTimeout(resolve, 1000));
          }
          if (isActive(run) && run.attempt === attempt) stop("Could not reconnect to your call. Go available to check again.");
          } finally { clearTimeout(giveUp); }
        })();
        };
        // Stage 5c: in a consult the server may have ended this leg on purpose — the originator went back to the caller,
        // handed over, or the consult ran out — so ask it once before treating the leg as lost: never "Reconnecting".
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
        // Which warning it was, for the record (the harness keeps the console's warnings).
        console.warn(`Cape call warning ${warning?.code ?? "unknown"} ${warning?.name ?? ""} (${warning?.kind ?? "media"})`);
        // A quiet side is a fact about the sound, not the connection (Telnyx raises 31006 on a caller who is simply
        // silent): a polite note in the slot.
        if (warning?.kind === "quiet-caller" || warning?.kind === "quiet-mic") { setQuietLine({ side: warning.kind === "quiet-caller" ? "caller" : "mic", at: performance.now() }); return; }
        // Bastian: "when I click save it often takes quite a long time ... and ready the dialer again". A media
        // warning used to throw the headset check away, so Save re-ran it — Twilio's echo test is a fixed 20 s — before
        // the next call. Over Wi-Fi from Cape Town to Dublin a jitter or round-trip warning fires on most calls, so most
        // saves waited 20 s for a check that only re-measured the same distance. The warning is about this call: it is
        // said for this call and cleared with its wrap-up; a dead line is the line watchdog's (`onLine`), not this.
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

  /**
   * Plan 03 P1: the dial pad's call. The engine decides (`POST /api/agent/dial`: admission, the agent's room, the
   * attempt, a join token); a refusal throws with its reason for the pad to say. Then the console joins exactly as on
   * an accept — the customer is dialled once the agent is confirmed in her room.
   */
  async function dial(to: string, fromNumberId: string | null, purpose: DialPurpose = "service", fennec?: { contactId: string | null }, callRequestId?: string) {
    const run = active.current;
    if (!run?.session || !run.phone || run.phase !== "Available" || run.lineDown || run.declining)
      throw Object.assign(new Error("Go available to make a call."), { code: "not_available" });
    // Plan 06 P4: placed from Fennec's "Call with Cape" — the call lands on that contact (`source_ref`).
    const placed = await request<Placed>(run, "/api/agent/dial",
      { ...run.session, to, ...(fromNumberId ? { fromNumberId } : {}), purpose,
        ...(fennec ? { source: "fennec", sourceRef: fennec.contactId } : { source: "dialpad" }), ...(callRequestId ? { callRequestId } : {}) });
    connectDialled(placed, { to: placed.to, line: placed.line ?? null, typed: to, fromNumberId, purpose });
  }
  /**
   * Plan 03 P2: **Call back** on a worklist row — the item claimed and its caller dialled in one engine decision
   * (`POST /api/worklist/[id]/call-back`), from the line they called; then the same join as the dial pad's. A refusal
   * throws with its reason for the row to say.
   */
  async function callBack(item: CallBackItem) {
    const run = active.current;
    if (!run?.session || !run.phone || run.phase !== "Available" || run.lineDown || run.declining || pendingOffline)
      throw Object.assign(new Error("Go available on the console to call back."), { code: "not_available" });
    // Plan 03 P5: a callback booked at wrap-up is claimed and dialled by its own route; a worklist item by the item's.
    // Plan 03 P6: a lead from a list by its own route, with the number chosen on its Preview card.
    // Plan 07 P4: a power run's next call — the lead its countdown named, dialled by the engine's power step.
    const placed = await request<Placed>(run, item.kind === "callback" ? `/api/callbacks/${encodeURIComponent(item.id)}/call`
      : item.kind === "lead" ? `/api/leads/${encodeURIComponent(item.id)}/call`
      : item.kind === "power" ? "/api/agent/power/next"
      : `/api/worklist/${encodeURIComponent(item.id)}/call-back`, { ...run.session, ...(item.kind === "lead" ? { numberId: item.numberId } : {}),
        ...(item.kind === "power" ? { dial: true } : {}) });
    // Plan 07 P4: the power step's refusal is an answer (200), not an error — said by the strip, nothing joined.
    const refusedStep = placed as unknown as { status?: string; code?: string; detail?: string };
    if (refusedStep.status === "refused") throw Object.assign(new Error("Not dialled."), { code: refusedStep.code, detail: refusedStep.detail });
    connectDialled(placed, { to: placed.to, line: placed.line ?? null, typed: placed.to, fromNumberId: null,
      item: { id: item.id, kind: item.kind, ...(item.kind === "lead" || item.kind === "power" ? { numberId: item.numberId, listName: item.listName } : {}) } });
  }
  /** Plan 07 P4: a power run's request on this console's session; a refusal's body is returned too (it carries the run). */
  async function powerRequest(path: "/api/agent/power" | "/api/agent/power/next", body: Record<string, unknown>) {
    const run = active.current;
    if (!run?.session) throw Object.assign(new Error("Go available on the console to call."), { code: "not_available" });
    const response = await fetch(path, { method: "POST", credentials: "same-origin", cache: "no-store", signal: AbortSignal.any([run.abort.signal, AbortSignal.timeout(8000)]),
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...run.session, ...body }) });
    return { status: response.status, body: await response.json().catch(() => ({})) as Record<string, unknown> };
  }
  function connectDialled(placed: Placed, meta: Dialled) {
    dialled.current.set(placed.interactionId, meta);
    void accept({ interactionId: placed.interactionId, label: placed.to, waitingSince: new Date().toISOString(), reattach: false,
      numberLabel: meta.line?.label ?? "Outbound call", greeting: null, transfer: null, returned: null, callerNumber: placed.to }, async () => placed);
  }
  /** The result card's Try again: the same number from the same line — or, for a call back, the same item again. */
  async function retryEnded() {
    const last = ended;
    if (!last || retrying) return;
    setRetrying(true);
    try {
      if (last.retry.item) await callBack({ ...last.retry.item, callerNumber: last.to });
      else await dial(last.retry.typed, last.retry.fromNumberId, last.retry.purpose);
    } catch (failure) {
      // CC-32: the card keeps how the last call ended; why this one wasn't placed is a toast (as Callbacks and Preview say it).
      const f = failure as { code?: string; detail?: string; message?: string };
      toast(`${last.to} not called`, { tone: "danger", description: f.code === "not_available" ? (f.message ?? "Go available on the console to call.") : refusalText(f.code, f.detail) });
    } finally { setRetrying(false); }
  }
  /** Plan 03 P5: the callee's zone for the wrap-up's callback picker (`GET /api/agent/callback-zone`). */
  async function readCalleeZone(interactionId: string): Promise<CalleeZone> {
    const run = active.current;
    if (!run) throw Object.assign(new Error("offline"), { code: "offline" });
    return await request<CalleeZone>(run, `/api/agent/callback-zone?${new URLSearchParams({ interactionId })}`);
  }
  /** Plan 03 P5: a change to the callback being booked, merged into the current draft's. */
  function patchBooking(patch: Partial<Booking>) {
    const draft = wrapupRef.current;
    if (draft) updateWrapup({ ...draft, booking: { ...(draft.booking ?? NEW_BOOKING), ...patch } });
  }
  /** Plan 03 P3: the consent keys' write (`POST /api/agent/consent`). */
  async function recordConsent(interactionId: string, outcome: "given" | "refused"): Promise<ConsentRecord> {
    const run = active.current;
    if (!run) throw Object.assign(new Error("offline"), { code: "offline" });
    return (await request<{ record: ConsentRecord }>(run, "/api/agent/consent", { interactionId, outcome })).record;
  }
  /** Stage 3c review M8: what the call already holds, so the keys survive a reload (`GET /api/agent/consent`). */
  async function readConsent(interactionId: string): Promise<ConsentOnCall> {
    const run = active.current;
    if (!run) throw Object.assign(new Error("offline"), { code: "offline" });
    return await request<ConsentOnCall>(run, `/api/agent/consent?${new URLSearchParams({ interactionId })}`);
  }
  /** Stage 3c review I1: whether the number typed called this client recently (`GET /api/agent/dial-basis`). */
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
   * Stage 5c, ruling I2: a colleague's part in a consult ended before the caller was hers — Back to caller, she left, it
   * failed or the call ended. No wrap-up (the server would refuse it), no filed card, nothing on Today: straight back to
   * Available, with what happened said politely where the filed card goes (`said`; null keeps what is already there).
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

  /** Stage 5c: this console's part in a consult is over — the wrap-up when the caller was hers (I2), else Available. */
  function endConsultPart(run: Run, interactionId: string, view: ConsultView, said: string | null) {
    if (consultWrapsUp(view)) { setWrapNote(said); finishCall(run, interactionId); }
    else { setConsultReturn(said); finishCall(run, interactionId, false); }
  }

  function controlError(run: Run, interactionId: string, failure: unknown) {
    const code = (failure as { code?: string }).code;
    if (code === "call_ended") {
      finishCall(run, interactionId);
      setError("This call has ended. Complete its wrap-up.");
    } else if (code === "not_your_call") {
      finishCall(run, interactionId);
      setError("This call is no longer assigned to you. Complete your wrap-up.");
    } else if (code === "hold_unsupported") {
      setHoldUnavailable(HOLD_UNAVAILABLE);
    } else {
      setError(code === "target_unavailable" ? "That target is unavailable. Choose another target or cancel transfer."
        // tw-parity REVIEW-2 m6: an outside number Cape has no price for yet (looked up now, in the background).
        : code === "rate_unavailable" ? "Cape doesn’t know yet what a call to that country costs, so it wasn’t transferred. It is being looked up: try again in a few minutes."
        // An outside number's own refusals, each as it is (`outsideReason`): they all read "That target is unavailable" before.
        : OUTSIDE_WORDS[code ?? ""] ? `${OUTSIDE_WORDS[code!]} Transfer to a colleague or a queue instead.`
        : formatSoftphoneError(failure));
      // The picker reads its targets again, so the one refused shows as it now is.
      if (code === "target_unavailable") setTargetsKey(key => key + 1);
    }
  }

  async function toggleHold() {
    const run = active.current;
    // Stage 5c: while a consult is open the caller is on its hold; only the consult's own keys move them.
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
    // What the sheet said (a refused target) goes with it; it was about this transfer.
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

  // ------------------------------------------------------------------ stage 5c: consult, three-way, leave

  /** The consult as the server has it now (the same light status read the busy console makes). */
  async function readConsult(run: Run): Promise<ConsultView | null | undefined> {
    const query = new URLSearchParams({ agentSessionId: run.session!.agentSessionId, generation: String(run.session!.generation) });
    return (await request<{ consult?: ConsultView | null }>(run, `/api/agent/status?${query}`)).consult;
  }

  /**
   * The status read's consult. The caller's hold follows it: the originator's console shows the consult's hold (its dial,
   * the hatched lane) and, once it is over with the caller still held, the call is hers again with Resume; a colleague
   * the call passed to (handed over, or its originator's line dropped) takes that hold too. A consult that ended this
   * agent's part ends the call here at once, with its line on the wrap-up — never "Reconnecting".
   */
  function noteConsult(run: Run, next: ConsultView | null, hold: { state: "requested" | "confirmed"; capInSeconds: number } | null) {
    const id = callIdRef.current;
    if (!next) { setConsult(null); return; }
    if (!id || next.interactionId !== id) return;
    const now = performance.now();
    // The server's hold is the truth for the agent who has the caller: the originator during her consult (the console's own
    // optimistic hold stands until the first read has one), and whoever owns the call once it is over — a hold that never
    // took (`hold-failed`) or was lifted (Back to caller, a three-way, max seconds) leaves no Resume behind.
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

  /** The consult sheet's targets, kept so the band can name the colleague chosen. */
  const consultTargets = useRef<TransferTargets | null>(null);

  /** Consult: the caller goes on hold and the colleague rings (`POST /api/agent/consult`, 202). */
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
      // The consult holds the caller: the hold dial and the hatched lane, as Hold's, until the server says otherwise.
      setHoldClickedAt(now);
      setHeldAt(current => current ?? now);
      setHoldInfo(current => current ?? { confirmed: false, capDeadline: null });
      run.lastPendingPoll = now - 900;
    } catch (failure) {
      if (isActive(run) && run.call === call) {
        const code = (failure as { code?: string }).code;
        if (code === "consult_unproven") { setConsultUnavailable(consultUnavailable ?? CONSULT_UNAVAILABLE_FALLBACK); setConsultSheet(false); }
        else if (code === "consult_open") setError("A consult or transfer is already under way on this call.");
        else if (code === "target_unavailable") {
          setError(target.kind === "external" ? "That number can’t be called from this call. Choose another or cancel the consult."
            : "That colleague is unavailable. Choose another or cancel the consult.");
          setTargetsKey(key => key + 1);
        }
        // Stage 5f: an outside number's own refusals, said as they are.
        else if (code === "consult_external_unproven") { setConsultOutside(false); setError("Calling an outside number isn’t on for this line yet. Choose a colleague or cancel the consult."); }
        else if (code === "rate_unavailable") setError("Cape doesn’t know yet what a call to that country costs, so it wasn’t dialled. It is being looked up: try again in a few minutes.");
        else if (code && OUTSIDE_WORDS[code]) setError(`${OUTSIDE_WORDS[code]} Consult a colleague instead.`);
        else if (failure instanceof Error && failure.name === "TimeoutError") setError("The consult was not confirmed. Check the call before trying again.");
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

  /** Hand over (`complete`), Three-way (`conference`), Back to caller (`cancel`): the originator's three ways on. */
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
      if (code === "consult_closed") { setError("That consult has already ended."); run.lastPendingPoll = -Infinity; }
      else if (code === "not_connected") setError(`${view.withName} isn’t on the line yet. Wait for them, or go back to the caller.`);
      else if (code === "not_your_consult") setError("This consult isn’t yours to change.");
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

  /** Leave call: the colleague who was asked, or either agent in a three-way — the other keeps the caller (`POST /api/agent/leave`). */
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
      // Ruling I1/I2: the colleague who leaves before the caller was hers goes back to Available — the caller stays on
      // hold for the owner (whose line may be down) or with the owner; after a three-way it is a wrap-up as anyone's.
      const said = view.role === "target" && ownerLost(view) && !view.tookCall ? `You left the consult. The caller stays on hold for ${view.withName}.`
        : view.role === "target" && !view.tookCall ? "You left the consult."
        : view.state === "conferenced" ? (ownerLost(view) ? `You left the call. The caller stays on hold for ${view.withName}.` : `You left the call. ${view.withName} has the caller.`)
        : `You handed the caller to ${view.withName}.`;
      endConsultPart(run, interactionId, view, said);
    } catch (failure) {
      if (!isActive(run)) return;
      const code = (failure as { code?: string }).code;
      endedByMe.current.delete(interactionId);
      // Review I1: `not_shared` is a call with one agent left — the status read brings the call's own keys back. Nothing
      // is dropped or said here: dropping the consult view only to have the next read restore it made the keys flicker.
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

  /** Ruling I1: the owner's line is down — the colleague takes the caller and carries on herself (`take`). */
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
      // `consult_closed`: the owner came back, or the window ran out first — the status read says which.
      if (code === "consult_closed" || code === "not_connected") run.lastPendingPoll = -Infinity;
      else if (code === "not_your_consult") setError("This consult isn’t yours to change.");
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

  /** Plan 02 P1: the caller's history for the offer and the call — read once per call by `CallerHistory`, never on the poll. */
  function loadHistory(interactionId: string) {
    const run = active.current;
    if (!run?.session) return Promise.reject(new Error("Not signed in to the console."));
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
    // Never auto-re-attach a call this console chose to end, whatever the
    // server managed to record (`C0` B).
    if (interactionId) endedByMe.current.add(interactionId);
    void (async () => {
      // Tell the engine first: a deliberate hang-up ends the call for the
      // caller too, and must not look like a dropped leg (which would hold the
      // caller and offer the call straight back for automatic re-attach).
      // Bounded, so a slow server never traps the agent on the line.
      const endOnServer = async () => {
        if (!run?.session || !interactionId) return true;
        try {
          return await Promise.race([
            request(run, "/api/agent/hangup", { ...run.session, interactionId }).then(() => true),
            new Promise<boolean>(resolve => setTimeout(() => resolve(false), 1500)),
          ]);
        } catch (hangupError) {
          // `not_on_call`: the call is already over or another agent has it.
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

  /**
   * Plan 05 A3: the draft for this wrap-up, as the status read brought it. A suggestion outside the wrap-up's own set is
   * dropped. Ready, the wrap-up keeps its ids and booleans; and only where the §2.5 gate passed for that outcome
   * (`prefill`), an untouched wrap-up has it chosen — once, and the agent can change it.
   */
  function noteDraft(interactionId: string, next: WrapupDraft) {
    const current = wrapupRef.current;
    if (current?.interactionId !== interactionId) return;
    const draft: WrapupDraft = next.state === "ready" && next.hint && !outcomeIn(callSet(current), next.hint.outcome) ? { ...next, hint: null, prefill: false } : next;
    if (JSON.stringify(aiDraftRef.current) !== JSON.stringify({ interactionId, draft })) { aiDraftRef.current = { interactionId, draft }; setAiDraftState(aiDraftRef.current); }
    if (draft.state !== "ready") return;
    const ai: WrapupAiState = current.ai?.analysisId === draft.analysisId ? current.ai
      : { analysisId: draft.analysisId, hintOutcome: draft.hint?.outcome ?? null, hintShown: !!draft.hint, used: false, prefilled: false, summaryInserted: false };
    if (draft.prefill && draft.hint && !current.outcome && !ai.prefilled && !savingRef.current) {
      chooseOutcome({ ...current, ai: { ...ai, used: true, prefilled: true } }, draft.hint.outcome);
      return;
    }
    if (ai !== current.ai) updateWrapup({ ...current, ai });
  }
  /** "Use AI suggestion": the suggested outcome chosen, as if its key were pressed. */
  function takeSuggestion() {
    const current = wrapupRef.current, draft = aiDraftRef.current?.draft;
    if (!current?.ai || draft?.state !== "ready" || !draft.hint || savingRef.current) return;
    chooseOutcome({ ...current, ai: { ...current.ai, used: true } }, draft.hint.outcome);
  }
  /** "Insert summary": the draft's lines into the note, after anything the agent wrote — recorded only if a line went in. */
  function insertSummary() {
    const current = wrapupRef.current, draft = aiDraftRef.current?.draft;
    if (!current?.ai || draft?.state !== "ready" || savingRef.current) return;
    if (!summaryFits(current.note, draft.summary)) return; // no room for a whole line: nothing goes in, and nothing is claimed
    const note = noteWithSummary(current.note, draft.summary);
    updateWrapup({ ...current, note, ai: { ...current.ai, summaryInserted: true } });
  }

  /** An outcome chosen (a key or a click): a call back's "Mark the voicemail done" follows it until the agent sets it herself. */
  function chooseOutcome(draft: Wrapup, outcome: string) {
    const k = outcomeIn(callSet(draft), outcome);
    if (!k) return;
    updateWrapup({ ...draft, outcome, ...(draft.set === "outbound" && draft.callBack && !draft.markTouched ? { markDone: markDoneByDefault(k) } : {}) });
  }

  /** Stage 8b-2: the call's own set, once read, on its draft — an outcome chosen meanwhile that the set lacks is cleared. */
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
      // Plan 03 P5: a callback booked here goes with it, as the instant the callee's time names; Save waits for a valid one.
      const shown = callSet(draft);
      if (!shown) return;
      const due = bookingAsked(shown, draft.outcome, draft.booking) ? bookingDue(draft.booking) : null;
      if (due && "problem" in due) return;
      // The body is exactly what the engine takes: never the draft's own bookkeeping, and nothing this page measured.
      // Review I1: with the set and version she was shown, so the engine can refuse an outcome read under another meaning.
      sent = true;
      await request(run, "/api/agent/wrapup", { ...run.session, interactionId: draft.interactionId, outcome: draft.outcome,
        outcomeSetId: shown.id, outcomeSetVersion: shown.version, note: draft.note || undefined,
        ...(draft.set === "outbound" && draft.callBack ? { markDone: !!draft.markDone } : {}),
        ...(shown.direction === "inbound" && draft.optOut ? { optOut: true } : {}),
        ...(due ? { callback: { dueAt: due.dueAt, owner: draft.booking!.owner, requested: draft.booking!.requested } } : {}),
        // Plan 05 A3 (§2.5): ids and booleans only, so agreement with the hint can be measured.
        ...(draft.ai ? { ai: wrapupAiBody(draft.ai, draft.outcome) } : {}) });
      if (!isActive(run)) return;
      // CC-32: saved, said once; a callback booked with it is what the toast says instead (the filed card doesn't say it).
      if (due) toast("Callback booked", { tone: "success", description: `${dueWords({ dueAt: due.dueAt, zone: draft.booking!.zone! })} · ${draft.booking!.owner === "team" ? "for the team" : "yours"}` });
      else toast("Wrap-up saved", { tone: "success" });
      // Filed: the replay's buffer is freed now; the filed card keeps a small copy (and nothing leaves this page).
      const m = measured.current?.interactionId === draft.interactionId ? measured.current : null;
      const data = m?.buffer.data() ?? null, sum = data ? replaySummary(data) : null;
      const outcome = outcomeIn(shown, draft.outcome)?.label ?? "";
      const done: Filed = { interactionId: draft.interactionId, outcome, label: m?.label ?? "", durationMs: sum?.durationMs ?? null,
        holds: sum?.holds.length ?? 0, heldMs: sum?.heldMs ?? 0, columns: data && data.length ? replayColumns(data, 600) : null };
      freeMeasured();
      setTodayKey(key => key + 1);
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
        // Plan 03 P5: the engine refused the booking (the line is closed then, say): said inside the picker, not as an alert.
        if (refusal.code === "callback_refused") {
          updateWrapup({ ...draft, booking: { ...(draft.booking ?? NEW_BOOKING), refused: (refusal.reason ?? "past") as Booking["refused"] } });
          return;
        }
        // Plan 03 P2: the call's direction decides its set; a draft in the other one (a call handed over from an outbound
        // agent, say) switches to it, and the agent chooses again. Stage 8b-2: the call's own set is read again (a campaign's
        // set the first read missed); only if that fails does the draft switch to the other direction's built-in.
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
        // CC-32: the save refused is a toast; a check before it (the microphone, the network) stays the console's own banner.
        } else if (sent) toast("Wrap-up not saved", { tone: "danger", description: formatSoftphoneError(saveError) });
        else setError(formatSoftphoneError(saveError));
        if (refusal.code === "not_your_call") setNotJoined(true);
      }
    } finally { savingRef.current = false; setSaving(false); }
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
    if (!checked.current) { stop("Wrap-up discarded. Go available to check your connection again.", true); return; }
    changePhase(run, "Available");
  }

  function freeMeasured() {
    measured.current?.buffer.free();
    measured.current = null;
  }

  // Stage 5d: a new call (or none) starts with nothing known of its recording, and an empty keypad readout.
  useEffect(() => { setRecording(null); setRecordingLock(null); setKeypadSent([]); setSupervision(null); }, [callId]);

  function sendDigit(digit: string) {
    try { active.current?.call?.sendDigits(digit); }
    catch (digitError) { setError(formatSoftphoneError(digitError)); return; }
    // Stage 5d (`03` §1.5): a digit sent while the recording is paused is never shown — the readout says "•".
    // Review M5: masked too before the recording's state is known, and while a Pause is on its way.
    setKeypadSent(sent => [...sent, { digit, masked: maskDigit(recordingRef.current, pausingRef.current) }].slice(-24));
  }

  /**
   * Stage 5d (plan 04 Phase 3): Pause recording / Resume recording (`POST /api/agent/recording`, 202). The words follow
   * the server: Pausing… until its read-back says paused, Resuming… until the pause is gone; the status read comes once
   * a second meanwhile. A refusal that says this line or call can't pause locks the key with why.
   */
  async function togglePause(action?: "pause" | "resume") {
    const run = active.current;
    const view = recordingRef.current;
    const pause = view?.pause ?? null;
    const doing = action ?? (pause ? "resume" : "pause");
    if (!run?.session || !run.call || run.phase !== "On call" || !callId || pauseBusy || hangingUp) return;
    // Review I1: Pause may be asked again while it resumes (preemptive, the safe direction); a stuck Resume may be sent again.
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
      // Only a fact about the LINE locks the key; a refusal about the call (review C2) asks the server again at once.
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

  // Stage 8b-2: the call's own outcome set, read once per call — while she is on it, so the wrap-up opens on its keys, and for
  // a draft that has none yet (a reload; a call that ended before the read answered). Unread, the wrap-up keeps the built-in.
  const setFor = phase === "On call" && callId ? callId : wrapup && !wrapup.outcomes ? wrapup.interactionId : null;
  // Review I1: a failed read is tried again, 1 s, 2 s, 4 s … up to every 10 s, for as long as the call or its wrap-up is up.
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

  // The call's keys read this render's state, so the listener is swapped before the frame paints (a layout effect):
  // with a plain effect it was swapped after, and a key pressed as "On call" appeared reached the previous listener,
  // still ringing, and did nothing (Cape's browser checks, about one run in two under load).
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
      // Stage 1e: while the transfer sheet is open the call's keys are off (Mute stays — see CallKeys); Esc closes it.
      if ((transferOpen || consultSheet) && (key === "p" || key === "h" || key === "t" || key === "c")) { event.preventDefault(); return; }
      // Stage 5c: while a consult is open the caller is on its hold — P, T and C wait; H leaves a shared call (Leave call)
      // and does nothing on the originator's consult, whose way out is Back to caller.
      if (consultShown && (key === "p" || key === "t" || key === "c" || key === "h")) {
        event.preventDefault();
        if (key === "h" && consultShared) void leaveCall();
        return;
      }
      if (key === "p" && phase === "On call") { event.preventDefault(); void toggleHold(); }
      // Stage 5d: R pauses or resumes the recording (not under a sheet, and not while a consult's keys are the call's).
      if (key === "r" && phase === "On call" && !transferOpen && !consultSheet && !consultShown && !waitingAnswer) { event.preventDefault(); void togglePause(); }
      if (key === "t" && phase === "On call") { event.preventDefault(); openTransfer(); }
      if (key === "c" && phase === "On call" && !waitingAnswer) { event.preventDefault(); openConsult(); }
      if (key === "m" && (phase === "On call" || joiningShown || (phase === "Reconnecting" && callId))) { event.preventDefault(); toggleMute(); }
      if (key === "h" && (phase === "On call" || joiningShown || (phase === "Reconnecting" && callId))) { event.preventDefault(); hangUp(); }
      // Stage 8b-2: the call's own set's keys — 1–7 / 1–5 on the built-ins, a campaign set's own hotkeys otherwise.
      const picked = phase === "Wrap-up" && wrapup && !saving && /^[0-9a-z]$/.test(key) ? keyFor(wrapupKeys(callSet(wrapup)), key) : null;
      if (picked && wrapup) { event.preventDefault(); chooseOutcome(wrapup, picked.code); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Plan 03 P2: a call dialled from here — its state from the server once a second while it is up; the answer starts its
  // replay, restarts its clock (call time is from the answer) and gives the call its keys.
  const callUp = phase === "Connecting" || phase === "On call" || phase === "Reconnecting";
  const dialledId = callId && dialled.current.has(callId) ? callId : null;
  useEffect(() => {
    if (!dialledId || !callUp) return;
    let stopped = false;
    const tick = async () => {
      try {
        const next = await readOutbound();
        if (stopped || next?.interactionId !== dialledId) return;
        // Only a change re-renders the console (the read is once a second; the call's own clock already ticks).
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
  // The SA ringback in her headset while the callee's phone rings (no early media on the customer leg), on the same clock as the tape.
  // On Twilio the call's own audio already carries it from the dial, so the screen rings without a second tone.
  useRinger({ ringing: stage === "ringing" && phase === "On call", audio: () => active.current?.audio, quiet: calm || reducedMotion, tone: !lineRingsBack });
  const endsIn = stage === "connected" && outbound?.interactionId === dialledId && outbound.endsAt ? Date.parse(outbound.endsAt) - Date.now() : null;

  // The wrap-up's replay: this page's measurement of the call being wrapped up, if it has one (not after a reload).
  const wrapCall = useMemo(() => {
    const m = phase === "Wrap-up" && wrapup && measured.current?.interactionId === wrapup.interactionId ? measured.current : null;
    const data = m?.buffer.data();
    return m && data ? { data, summary: replaySummary(data), label: m.label, caller: m.caller } : null;
  }, [phase, wrapup?.interactionId]);

  // The joining state (ruling): her browser leg answered, her join not yet confirmed — the call screen, not "Connecting".
  const joiningShown = phase === "Connecting" && joining && !reattaching;
  // Stage 5c: the consult on this call. Open: the card is the consult's (its kicker, band, keys, the hatched lane).
  // Over with this console still on the call: its band says how it ended, until the server stops returning it (60 s).
  const consultHere = consult && consult.interactionId === callId && (phase === "On call" || phase === "Reconnecting") ? consult : null;
  const consultShown = consultOpen(consultHere);
  // Stage 5d: the open recording pause on this call (the band across the meters, the lane's words), as the server last said.
  const pauseHere = callId && (phase === "On call" || phase === "Reconnecting") ? recording?.pause ?? null : null;
  // Stage 5e: a lead monitoring this call, said in the same slot.
  const watchedHere = callId && (phase === "On call" || phase === "Reconnecting") ? supervision : null;
  const consultShared = consultShown && (consultHere?.state === "conferenced" || consultHere?.role === "target");
  const consultBandView = consultHere && (consultShown || (!consultEndedMyPart(consultHere) && consultEndedLine(consultHere))) ? consultHere : null;
  // The colleague asked holds no hold of her own, but the caller is on the consult's hold: her lane says so too.
  const targetHolds = consultHere?.role === "target" && consultHolds(consultHere);
  // A line that is down is not Available, whatever the run's phase: the pill says what the agent can expect.
  const status = phase === "Available" && line ? "Reconnecting"
    : phase === "Available" && awayMisses !== null && offers.length === 0 ? "Away"
    : phase === "Available" && offers.some(o => !o.reattach) ? "Ringing"
    // Never "On call" before the server confirms her join; a call she dialled is "Calling" until it is answered either way.
    : joiningShown ? (dialMeta ? "Calling" : "Joining")
    : phase === "Connecting" ? (reattaching ? "Reconnecting" : "Connecting")
    // Plan 03 P2: a call she dialled is "Calling" until it is answered.
    : phase === "On call" && waitingAnswer ? "Calling" : phase;

  const ringing = phase === "Available" && offers.length > 0;
  // An offer or a call owns the centre; the worklist steps aside to a count.
  const inCall = ringing || phase === "Connecting" || phase === "On call" || phase === "Wrap-up" || (phase === "Reconnecting" && !!callId);
  const worklistHidden = inCall || phase === "Reconnecting";
  const leaveRefused = phase === "Connecting" || phase === "On call" || phase === "Reconnecting";
  // The Today strip: whenever no call is ringing or live — waiting, offline and in wrap-up.
  const showToday = !!today && (!inCall || phase === "Wrap-up");
  const showFiled = !!filed && phase === "Available" && !inCall;
  // Plan 03 P2: a dialled call nobody answered — its result card takes the filed card's place (there is no wrap-up).
  const showEnded = !!ended && phase === "Available" && !inCall;
  // Ruling I2: a colleague's consult that ended before the caller was hers — said in the filed card's place, nothing filed.
  const showConsultReturn = !!consultReturn && phase === "Available" && !inCall && !showEnded;
  const quiet = calm || reducedMotion;
  // Stage 5d: the recording lane, its band and its notice, made once per change (and once a second only while a pause is
  // open, for its clock) — the meters are memoised, and a new element every console render would re-render them each tick.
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
    };
  }, [pauseHere, pauseSecond, pausable, pauseBusy, quiet, laneOff, consultShown, watchedHere]);
  // The hold dial reads the server's count where it has one (`capInSeconds`), this page's clock otherwise.
  const capLeft = heldAt !== null && holdInfo?.capDeadline != null ? (holdInfo.capDeadline - (heldAt + holdElapsed)) / 1000 : null;
  const heldSeconds = capLeft !== null ? Math.max(0, HOLD_CAP_SECONDS - capLeft) : holdElapsed / 1000;
  const preflightLabel = preflight === "checking" ? "Checking connection" : preflight === "fail" ? "Check failed" : preflight === "degraded" ? "Quality warning" : preflight ? "Headset checked" : "Headset check needed";
  const showPreflight = phase === "Offline" || preflight === "checking" || preflight === "fail" || (phase === "Available" && preflight === "degraded");
  // Plan 03 P5: the chip counts what is waiting to be called back — open worklist items and the callbacks due for her.
  const waitingBack = callbackCount === null ? null : callbackCount + (dueCallbacks ?? 0);
  const callbacks = waitingBack === null ? null : `${waitingBack} ${waitingBack === 1 ? "callback" : "callbacks"}`;
  const goKey = <Button variant="primary" size="touch" className={styles.goKey} disabled={preflight === "fail"} onClick={() => goAvailable()}>Go available</Button>;
  const checkedOk = preflight === "pass" || preflight === "pass_relay" || preflight === "degraded";
  // The waiting band: what the console is doing, and the one key that moves it on.
  const standby: StandbyState = phase === "Available" ? (pendingOffline ? "leaving" : line ? "line-down" : awayMisses !== null ? "away" : "ready")
    : phase === "Reconnecting" ? "reconnecting" : starting ? "starting" : "offline";

  // Plan 03 P2: whether a call may be placed now — the dial pad here, and a worklist row's Call back wherever it is drawn.
  const dialReady = phase === "Available" && !line && !pendingOffline && !ringing && !echoing;
  // Plan 06 P4: numbers handed over by Fennec’s "Call with Cape" window, answered by a console that is on (or on screen).
  // It says why a number waits — offline, or busy — so the window and the pad never tell an offline agent to finish a call.
  const fennecWait = dialWait(dialReady, phase);
  const fennecDial = useFennecDial({ hasSession: phase !== "Offline" || visible, wait: fennecWait });
  const dialWhy = dialReady ? null : phase === "Offline" ? "Go available on the console to call back." : line ? "Your phone line is reconnecting."
    : pendingOffline ? "You’re going offline after this, so no new calls." : ringing ? "Answer or decline the ringing call first."
    : phase === "Wrap-up" ? "Save your wrap-up first." : phase === "Available" ? null : "Finish your current call first.";
  const callBackRef = useRef(callBack);
  callBackRef.current = callBack;
  const stableCallBack = useCallback((item: CallBackItem) => callBackRef.current(item), []);
  const powerRef = useRef(powerRequest);
  powerRef.current = powerRequest;
  const stablePower = useCallback<PowerRequest>((path, body) => powerRef.current(path, body), []);
  /** Plan 07 P4: Pause power / Resume power on a power call (the Preview tab, and its strip, are hidden while she is on it). */
  async function powerKey(action: "pause" | "resume" | "stop") {
    const failed = (description: string) => toast(`Power dialling ${ACTED[action][1]}`, { tone: "danger", description });
    try {
      const { status, body } = await powerRequest("/api/agent/power", { action });
      if (body.power !== undefined) setPower(body.power as PowerView | null);
      if (status !== 200) failed(POWER_ACTION_WORDS[body.code as PowerActionRefusal] ?? "Couldn’t reach Cape. Try again.");
    } catch { failed("Couldn’t reach Cape. Try again."); }
  }
  const powerKeyRef = useRef(powerKey);
  powerKeyRef.current = powerKey;
  // Alt+P / Alt+X while the strip is hidden (on a call, in wrap-up): the strip's own keys, the same words.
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
  const padRef = useRef({ dial, readLines, readDialBasis });
  padRef.current = { dial, readLines, readDialBasis };
  const stableDial = useCallback((to: string, fromNumberId: string | null, purpose: DialPurpose) => padRef.current.dial(to, fromNumberId, purpose), []);
  const stableLines = useCallback(() => padRef.current.readLines(), []);
  const stableBasis = useCallback((to: string, fromNumberId: string | null) => padRef.current.readDialBasis(to, fromNumberId), []);
  useEffect(() => { publishConsoleDial({ ready: callBackReady, reason: callBackWhy, callBack: stableCallBack, power: stablePower,
    dial: stableDial, lines: stableLines, basis: stableBasis }); },
    [callBackReady, callBackWhy, stableCallBack, stablePower, stableDial, stableLines, stableBasis]);
  useEffect(() => () => publishConsoleDial(null), []);
  const callState = phase === "On call" || (phase === "Reconnecting" && !!callId) ? (heldAt !== null || targetHolds ? "held" : "live") : null;
  // Plan 03 P5: Save waits for a callback time the engine would take (the picker says what is wrong with it).
  const bookingCheck = phase === "Wrap-up" && wrapup && bookingAsked(callSet(wrapup), wrapup.outcome, wrapup.booking) ? bookingDue(wrapup.booking) : null;
  // Plan 05 A3: the AI draft of the wrap-up on screen, unless nothing is coming.
  const draftHere = phase === "Wrap-up" && wrapup && aiDraft?.interactionId === wrapup.interactionId && aiDraft.draft.state !== "none" ? aiDraft.draft : null;
  const bookingBlocks = !!bookingCheck && "problem" in bookingCheck;
  useEffect(() => { onCallState?.(callState); }, [callState, onCallState]);

  return <>
    {/* The top bar of every operator page (den canon v9, 7.8), the shell's own rather than a page's, so no trail (each page
        names itself in its head): the headset check, then the phone's state and what moves it (Help is in the rail's foot). The
        pill is the console's one role=status; it stays in sight on a phone. */}
    <TopBar
      sync={<Chip tone={preflight === "fail" ? "danger" : "quiet"} icon={<Headphones size={14} aria-hidden />} data-health={preflight ?? "none"}>{preflightLabel}</Chip>}
      actions={<>
        <Chip role="status" tone={STATUS_TONE[status] ?? "neutral"} data-phase={status} data-ringer={ringingNew || undefined}>{status}</Chip>
        {/* Review F5 (M2): while leaving is refused (connecting, on a call, reconnecting) the count stays in sight as words, not
            a link that could only ever be refused. */}
        {visible && worklistHidden && leaveRefused && callbacks && <Chip icon={<ListChecks size={14} aria-hidden />} title="Callbacks waiting: open the worklist after this call">{callbacks}</Chip>}
        {visible && worklistHidden && !leaveRefused && callbacks && <Link className={buttonClass({ size: "sm", variant: "ghost" })} href="/worklist" title="Open the worklist (not while you are on a call)"><ListChecks size={15} aria-hidden />{callbacks}</Link>}
        {!visible && (offers.length > 0 || phase !== "Offline") && <Link className={buttonClass({ size: "sm" })} href="/console">{offers.length > 0 ? "View waiting callers" : "Open console"}</Link>}
        {phase === "Available" && <Button size="sm" onClick={() => stop(null, true)}>Go offline</Button>}
        {/* On the console the band carries Go available as its primary key; elsewhere it stays up here. */}
        {phase === "Offline" && !visible && <Button variant="primary" disabled={starting || preflight === "fail"} onClick={() => goAvailable()}>{starting ? "Getting ready…" : "Go available"}</Button>}
        {starting && <Button size="sm" onClick={() => stop(null, true)}>Cancel</Button>}
      </>} />
    {/* Notes, never a second status: the pill above is the console's one. */}
    {line && phase !== "Available" && phase !== "Offline" && <Banner role="note" className={styles.band} icon={<WifiOff size={16} />} data-line="down">Reconnecting your phone line ({line.reason}). {phase === "Wrap-up" ? "You can finish this wrap-up meanwhile; no calls will ring until it’s back." : "No new calls will ring until it’s back."}</Banner>}
    {pendingOffline && phase !== "Offline" && <Banner role="note" className={styles.band} icon={<LogOut size={16} />}>{pendingOffline.byName} has asked you to go offline after this call: {pendingOffline.reason}</Banner>}
    {!visible && !worklistPage && <Worklist userId={userId} hidden onCount={setCallbackCount} />}
    {!visible && (error || preflight === "fail" || preflight === "checking") && <Banner tone="danger" live="assertive" className={styles.band} action={<Link href="/console">Open console to review</Link>}>{error || preflightLabel}</Banner>}
    {visible && <main className={`fx-page ${styles.page}`} data-mode={inCall ? "call" : "standby"}>
      {/* While the transfer sheet is open its own foot says what went wrong (TransferPicker `alert`): a band up here
          pushed the sheet's buttons below the fold at 1366×768. */}
      {error && !transferOpen && !consultSheet && <Alert tone="danger" live="assertive" title="Needs your attention"
        action={<>{settings && error.includes(PROVIDER_PLACE) && <Link className="fx-btn fx-btn-sm" href="/admin/provider">Open Provider settings</Link>}
          <Button size="sm" onClick={() => setError(null)} trailing={<Kbd aria-hidden>Esc</Kbd>}>Dismiss</Button></>}>{error}</Alert>}
      {qualityWarning && <Alert tone="warning" live="assertive" icon={<WifiOff size={16} />}>Call quality warning. Your connection is struggling, so this call may sound delayed or choppy.</Alert>}
      {inCall ? <div className={styles.stage}>
      <section className={`${styles.panel} ${phase === "Wrap-up" ? styles.wrapupPanel : ""} ${ringing ? styles.offerPanel : ""}`} aria-label="Softphone">
        {ringing && <OfferBand offers={offers} declining={declining} calm={quiet} audible={ring.audible} soundOff={ring.soundOff} loadHistory={loadHistory}
          onAccept={offer => void accept(offer)} onDecline={offer => void decline(offer)} />}
        {(phase === "Connecting" || phase === "On call" || (phase === "Reconnecting" && callId)) && <div className={styles.call} data-calm={quiet || undefined} data-joining={joiningShown || undefined}>
          <div className={styles.callHead}>
            <div className={styles.callWho}>
              {/* Plan 03 P2: a call she dialled says Calling … → Ringing → Connected (the real-call harness reads these words). */}
              {(() => { const tone = phase === "On call" ? (consultShown ? "consult" : waitingAnswer ? (stage === "ringing" ? "ring" : "wait") : heldAt !== null ? "hold" : "live") : joiningShown && !dialMeta ? "join" : "wait";
                return <h2 className={styles.callKicker} data-tone={tone}><Dot tone={KICKER_DOT[tone]} data-ringer={stage === "ringing" || undefined} />{phase === "Reconnecting" ? "Reconnecting to your call…"
                : consultShown && consultHere ? consultHeadline(consultHere)
                : phase === "Connecting" ? (reattaching ? "Reconnecting to your call…" : dialMeta ? "Calling …" : joiningShown ? "Joining the caller…" : "Connecting to caller…")
                : stage === "dialling" ? "Calling …" : stage === "ringing" ? "Ringing" : heldAt !== null ? "Call on hold" : stage === "connected" ? "Connected" : "Call in progress"}</h2>; })()}
              {phase === "Connecting" && !joiningShown && connectLeft !== null && <p className={styles.connectLimit} data-connect-left={connectLeft}>{reattaching ? "If your line doesn’t connect" : "If your phone line doesn’t connect"} within {connectLeft} s, {reattaching ? "we’ll try again" : dialling ? "the call isn’t placed" : "the caller goes back to the queue"}.</p>}
              {dialMeta ? <>
                <h3 className={`${styles.callBrand} ${styles.callNumber}`} data-caller-number>{dialMeta.to}</h3>
                <p className={styles.callMeta}>
                  <span className={styles.outLine}>Outbound{dialMeta.line && <> · from <b>{dialMeta.line.label ?? dialMeta.line.number}</b>{dialMeta.line.label && <span className={styles.callerNumber}>{dialMeta.line.number}</span>}</>}</span>
                  {dialMeta.item && <Chip>{dialMeta.item.kind === "power" ? `Power · ${dialMeta.item.listName ?? "campaign"}${power?.state === "paused" ? " · paused after this call" : ""}` : dialMeta.item.kind === "lead" ? (dialMeta.item.listName ? `List · ${dialMeta.item.listName}` : "From a list") : dialMeta.item.kind === "callback" ? "Scheduled callback" : `Returning a ${returnWords[dialMeta.item.kind]}`}</Chip>}
                  {dialMeta.item?.kind === "power" && powerOpen && <Button size="sm" aria-keyshortcuts="Alt+P"
                    onClick={() => void powerKey(powerOpen.state === "running" ? "pause" : "resume")}>{powerOpen.state === "running" ? "Pause power" : "Resume power"}</Button>}
                  {endsIn !== null && endsIn <= WARN_BEFORE_END_MS && <Chip tone="warning" role="note">This call ends at its {limitWords(outbound?.maxMinutes)} limit in {Math.max(0, Math.ceil(endsIn / 60_000))} min.</Chip>}
                </p>
              </> : currentOffer && <>
                <h3 className={styles.callBrand}>{currentOffer.numberLabel || "Unlabelled number"}</h3>
                <p className={styles.callMeta}>
                  <FennecContact contact={currentOffer.contact} />
                  <span className={styles.callerNumber} data-caller-number title={currentOffer.label ?? undefined}>{callerText(currentOffer, "Unknown caller")}</span>
                  {currentOffer.transfer && <Chip>Handed over by {currentOffer.transfer.fromName}</Chip>}
                  {currentOffer.returned && <Chip tone="info" role="note">{returnedWords(currentOffer.returned)}</Chip>}
                  {!consultShown && <span className={styles.greet}>Greeting <q>{currentOffer.greeting ?? "No greeting set"}</q></span>}
                </p>
              </>}
              {consultBandView && <Suspense fallback={null}><ConsultBand view={consultBandView} /></Suspense>}
            </div>
            {/* Connecting: the 20 s limit as a dial that drains, a step a second (the countdown's own render), in the hold dial's language. */}
            {phase === "Connecting" && !joiningShown && connectLeft !== null && <ProgressRing className={styles.connectDial} aria-hidden size="lg"
              value={connectLeft} max={connectLimitMs / 1000} readout={connectLeft} label="s to connect" />}
            {(phase === "On call" || phase === "Reconnecting" || joiningShown) && <div className={styles.clock} data-hold={heldAt !== null || undefined}>
              {heldAt !== null && <HoldDial heldSeconds={heldSeconds} capLeft={capLeft} confirmed={!!holdInfo?.confirmed} />}
              <div className={styles.callTime}><p className={styles.elapsed} aria-label={`${waitingAnswer ? "Ringing for" : "Call duration"} ${formatElapsed(elapsed)}`}>{formatElapsed(elapsed)}</p><span className={styles.clockSub}>{waitingAnswer ? "ringing" : "call time"}</span></div>
            </div>}
          </div>
          {/* Stage 1e: the transfer picker is a sheet over this part of the card; the head above stays in view. */}
          <div className={styles.callBody} data-sheet={transferOpen || consultSheet || undefined}>
          <CallMeters key={currentOffer?.interactionId} read={() => active.current?.call?.levels() ?? null}
            asleep={() => calibratedLevels && !active.current?.audio.running()} calibrated={calibratedLevels} calm={quiet}
            connecting={phase === "Connecting" && !joiningShown} reconnecting={phase === "Reconnecting"} connectedAt={connectedAt}
            muted={muted} held={heldAt !== null || targetHolds} holdConfirmed={!!holdInfo?.confirmed || targetHolds} holdClickedAt={holdClickedAt}
            consultWith={consultHere && consultHolds(consultHere) ? consultHere.withName : null}
            band={pauseNodes.band} notice={pauseNodes.notice} lane={pauseNodes.lane}
            quiet={phase === "On call" ? quietLine : null} outbound={(phase === "On call" || joiningShown) && waitingAnswer ? stage as "dialling" | "ringing" : null} onSample={(now, r) => {
              // The replay keeps what the meters measured on this call, the hold on the caller's lane and the mute on yours.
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
            onBackToCaller={() => void consultAction("cancel")} onLeave={() => void leaveCall()} />
          {joiningShown && !dialMeta && <p id="joining-note" className={styles.joiningNote} role="note">Hold, Transfer, Consult and Keypad come on once you’ve joined the caller.</p>}
          {(phase === "On call" || phase === "Reconnecting") && <CallerVolumeChoice id="caller-volume-call" volume={volumeChoice} onVolume={chooseVolume} />}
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
            {/* Stage 5d: under the keys, what was sent on this call; a digit sent while the recording was paused shows as "•". */}
            {keypad && <Keypad className={styles.keypad} keyLabel={digit => `Send digit ${digit}`} onKey={sendDigit}
              readout={keypadSent.length > 0 && <p className={styles.keypadSent} data-keypad-sent>Sent<span>{keypadSent.map(d => d.masked ? "•" : d.digit).join(" ")}</span></p>} />}
            {/* Plan 03 P3: what they said about sales calls, against this call's recording. */}
            {phase === "On call" && !waitingAnswer && !consultHolds(consultHere) && callId && <ConsentKey key={callId} interactionId={callId} record={recordConsent} read={readConsent} />}
          </>}
          {currentOffer && <CallContext interactionId={currentOffer.interactionId} load={loadHistory} />}
          </div>
        </div>}
        {phase === "Wrap-up" && wrapup && <form onSubmit={event => { event.preventDefault(); void saveWrapup(); }}>
          <div className={styles.wrapHead}>
            <div><p className={styles.callKicker} data-tone="wrap"><Dot />Call ended</p><h2 className={styles.wrapTitle}>Wrap-up</h2>
              <p className={styles.secondary}>{pendingOffline ? "Save to finish your shift. You won’t get another call." : "Choose an outcome before the next call. Your draft is saved in this tab."}</p>
              {wrapNote && <Alert tone="info" size="sm" role="note" live="off" className={styles.wrapNote} data-wrap-note>{wrapNote}</Alert>}</div>
            {wrapCall && <div className={styles.wrapSum}><b>{formatElapsed(wrapCall.summary.durationMs)}</b><span>{wrapCall.label}, {wrapCall.caller}</span></div>}
          </div>
          {/* The replay: from this page's own meters, so it is gone after a reload. The talk share is the agent's alone (D3). */}
          {wrapCall && wrapCall.summary.durationMs > 0 ? <>
            <Replay columns={n => replayColumns(wrapCall.data, n)} durationMs={wrapCall.summary.durationMs} labels runs={wrapCall.summary}
              label={`The whole call, ${shortTime(wrapCall.summary.durationMs)}: the caller's and your sound levels${wrapCall.summary.holds.length ? ", with the hold marked" : ""}`} />
            <p className={styles.replayKey}>
              {wrapCall.summary.youShare !== null && <><span><i data-lane="caller" />Caller talked <b>{100 - wrapCall.summary.youShare}%</b></span>
                <span><i data-lane="you" />You talked <b>{wrapCall.summary.youShare}%</b></span></>}
              {wrapCall.summary.holds.length > 0 && <span><i data-lane="hold" />Held {timesWord(wrapCall.summary.holds.length)}, <b>{shortTime(wrapCall.summary.heldMs)}</b></span>}
              {wrapCall.summary.mutes.length > 0 && <span><i data-lane="mute" />Muted {timesWord(wrapCall.summary.mutes.length)}, <b>{shortTime(wrapCall.summary.mutes.reduce((sum, m) => sum + m.ms, 0))}</b></span>}
            </p>
          </> : <p className={styles.replayGone}>{wrapCall ? "No sound was measured on this call." : "Replay isn’t kept after a reload."}</p>}
          {/* Anselm: how the call sounded, for the provider A/B test. Optional; it never holds up the save. */}
          {wrapup.interactionId && <CallRating interactionId={wrapup.interactionId} disabled={saving} />}
          {/* Plan 03 P2: an outbound call's two levels — Connected (1–5) and No contact (6–7) — on one row of keys. Stage 8b-2: the
              call's own set; a campaign's set on one row while it has up to seven outcomes, else each group on its own rows. */}
          {(() => {
            const set = callSet(wrapup), keys = wrapupKeys(set);
            // Review I1: an outbound call's own set not read yet — no keys from a guess; the read is retried (below).
            if (!set) return <div className={styles.outcomes} aria-busy="true" data-outcomes-loading><span className={styles.srOnly}>Loading outcomes…</span>
              {[0, 1, 2, 3, 4].map(i => <Skeleton key={i} className={styles.outcomeSkel} />)}</div>;
            const kind = set.builtin === "outbound-p2" ? "outbound" : set.builtin === "provisional-m1" ? "inbound" : "custom";
            const starts = new Map<string, number>(); keys.forEach((k, i) => { if (!starts.has(k.group)) starts.set(k.group, i + 1); });
            return <RadioCards className={styles.outcomes} disabled={saving} data-set={kind} data-wrap={kind === "custom" && keys.length > 7 || undefined}
              style={kind === "custom" ? { "--keys": Math.min(keys.length, 7) } as CSSProperties : undefined} name="outcome"
              {...set.direction === "outbound" ? { "aria-label": "Outcome" } : { legend: "Outcome (provisional set)" }}
              value={wrapup.outcome} onValueChange={code => chooseOutcome(wrapup, code)}>
              {keys.map(k => <OutcomeKey key={k.code} k={k} start={starts.get(k.group)!} span={keys.filter(x => x.group === k.group).length} />)}
            </RadioCards>;
          })()}
          {/* Plan 03 P5: when, and who calls — "Call back later" always books one; an inbound Follow up when ticked below. */}
          {bookingAsked(callSet(wrapup), wrapup.outcome, wrapup.booking) && <Suspense fallback={null}><CallbackPicker interactionId={wrapup.interactionId}
            booking={wrapup.booking ?? NEW_BOOKING} disabled={saving} onChange={patchBooking} loadZone={readCalleeZone} /></Suspense>}
          {/* Plan 05 A3: with an AI draft coming, the note shares its row with it — the wrap-up grows no taller (1366×768 still fits). */}
          {draftHere ? <div className={aiDraftStyles.noteRow}>
            <div className={aiDraftStyles.noteCol}>
              <div className={aiDraftStyles.noteHead}><label className="fx-label" htmlFor="wrapup-note">Note (optional)</label>
                {draftHere.state === "ready" && (() => { const room = summaryFits(wrapup.note, draftHere.summary);
                  return <Button type="button" size="sm" disabled={saving || !!wrapup.ai?.summaryInserted || !room} onClick={insertSummary}>
                    {wrapup.ai?.summaryInserted ? "Summary inserted" : room ? "Insert summary" : "No room in the note"}</Button>; })()}</div>
              <Textarea id="wrapup-note" maxLength={500} rows={2} value={wrapup.note} disabled={saving} onValueChange={note => updateWrapup({ ...wrapup, note })} />
            </div>
            <Suspense fallback={null}><AiDraft draft={draftHere} chosen={wrapup.outcome} used={!!wrapup.ai?.used} disabled={saving} onUse={takeSuggestion} /></Suspense>
          </div>
          : <Field label="Note (optional)" className={styles.note}><Textarea maxLength={500} rows={2} value={wrapup.note} disabled={saving} onValueChange={note => updateWrapup({ ...wrapup, note })} /></Field>}
          <div className={styles.wrapActions}><span className={styles.counter}>{wrapup.note.length}/500 characters</span>
          {wrapup.set === "outbound" && wrapup.callBack && <Checkbox className={styles.markDone} checked={!!wrapup.markDone} disabled={saving}
            onCheckedChange={markDone => updateWrapup({ ...wrapup, markDone, markTouched: true })} label={`Mark the ${returnWords[wrapup.callBack.kind]} done`} />}
          {callSet(wrapup)?.direction === "inbound" && outcomeIn(callSet(wrapup), wrapup.outcome)?.flags.callback && <Checkbox className={styles.markDone} checked={!!wrapup.booking?.on}
            disabled={saving} onCheckedChange={on => patchBooking({ on })} label="Schedule a call back" />}
          {callSet(wrapup)?.direction === "inbound" && <Checkbox className={styles.markDone} checked={!!wrapup.optOut} disabled={saving}
            onCheckedChange={optOut => updateWrapup({ ...wrapup, optOut })} label="Asked not to be called" />}
          <span className={styles.wrapButtons}><Button variant="primary" size="touch" type="submit" className={styles.saveKey} disabled={!wrapup.outcome || saving || bookingBlocks}>{saving ? "Saving…" : pendingOffline ? "Save and go offline" : "Save and go available"}</Button>
          {notJoined && <Button type="button" size="touch" disabled={saving} onClick={discardWrapup}>Discard wrap-up</Button>}</span></div>
        </form>}
        {connectedIn !== null && phase !== "Wrap-up" && !ringing && <p className={styles.telemetry} data-answered-in={answeredIn ?? undefined}>connected in {connectedIn} ms{reattachedAt !== null && <> · Re-attached {reattachedAt} ms after page load</>}</p>}
      </section>
      </div>
      : <Standby state={standby} waitingSince={waitingSince}
          progress={standby === "starting" ? (preflight === "checking" ? 1 / 3 : checkedOk ? 2 / 3 : 0.06) : null}
          heading={phase === "Available" ? (pendingOffline ? "Wrap-up saved" : line ? "Reconnecting your phone line…" : awayMisses !== null ? `You missed ${awayMisses} calls in a row` : "Waiting for calls")
            : phase === "Reconnecting" ? (starting && !restoringCall.current ? "Reconnecting…" : "Reconnecting to your call…") : starting ? "Getting you ready…" : wrapup ? "You have a wrap-up to finish" : "You’re offline"}
          aside={phase === "Offline" && !starting ? goKey : standby === "away" ? <Button variant="primary" size="touch" className={styles.goKey} onClick={() => void comeBack()}>I’m back</Button> : null}>
          {phase === "Available" ? (pendingOffline ? <p className={styles.secondary}>You’ll go offline in a moment, as {pendingOffline.byName} asked. No new calls will ring.</p>
            : line ? <p className={styles.secondary} aria-live="polite">Your phone line dropped ({line.reason}). No calls will ring until it’s back, usually a few seconds. Go offline to stop.</p>
            : awayMisses !== null ? <p className={styles.secondary} aria-live="polite">Calls offered to you rang out, so you’re set to Away and no calls ring here. Your team lead has been told. Press I’m back when you’re ready.</p>
            : <><p className={styles.secondary}>Calls ring here and in your headset. Keep this tab open.</p>
              <SoundTest speaker={speakerId} onSpeaker={soundTools ? chooseSpeaker : null} volume={volumeChoice} onVolume={chooseVolume} testing={echoing} onTest={soundTools ? () => void testHeadset() : null}
                onStop={() => echoCall.current?.hangup()} disabled={ringing} /></>)
          : reconnectNeeded && !starting ? <p className={styles.secondary}><span>Click to reconnect</span> · choose Go available.</p>
          : <p className={styles.secondary}>{starting ? "Checking your headset and connection." : wrapup ? "Go available to save it, then take your next call." : "Put on your headset, then choose Go available. Callbacks can be worked while you’re offline."}</p>}
          {offlineNotice && phase === "Offline" && <OfflineNote {...offlineNotice} />}
        </Standby>}
      {/* Filed: a polite live region with no role (the console keeps one role=status), always mounted so it is announced.
          Plan 03 P2: the result card of a dialled call nobody answered is said in the same region. */}
      <div className={styles.filedRow} data-shown={showFiled || showEnded || showConsultReturn || undefined} data-calm={quiet || undefined} data-result={showEnded || undefined}>
        <div className={showEnded ? styles.resultSlot : styles.filedCard} aria-live="polite">{showEnded ? <ResultCard end={ended} />
          : showConsultReturn ? <><Users aria-hidden /><div data-consult-return><b>{consultReturn}</b><span>No wrap-up: the caller wasn’t yours.</span></div></>
          : showFiled && <><Check aria-hidden data-filed-check /><div><b>Filed as {filed.outcome}</b>
          <span>{[filed.label, filed.durationMs !== null && formatElapsed(filed.durationMs)].filter(Boolean).join(", ")}</span></div></>}</div>
        {showEnded && <ResultBody end={ended} busy={retrying} onRetry={() => void retryEnded()} onDone={() => setEnded(null)} />}
        {!showEnded && !showConsultReturn && showFiled && <div className={styles.filedCall}>
          {filed.columns && filed.durationMs ? <Replay columns={n => resampleColumns(filed.columns!, n)} durationMs={filed.durationMs} labels={false} /> : null}
          <p className={styles.filedNote}><span>{filed.holds > 0 ? `Held ${timesWord(filed.holds)}, ${shortTime(filed.heldMs)}` : filed.columns ? "Not held" : "Replay isn’t kept after a reload"}</span>
            {showToday && <span>Added to today below</span>}</p>
        </div>}
      </div>
      {/* `cape-dial-from` (line by destination): a line remembered under the old key was chosen when the pad had
          no Automatic, so it starts afresh on Automatic rather than pinning every call to that line. */}
      <DialPad available={dialReady} onDial={dial} lines={readLines} basis={readDialBasis} lineKey={`cape-dial-from:${userId}`}
        fennec={fennecDial.request} onFennecDone={fennecDial.clear} fennecWait={fennecWait === "offline" ? "Go available to make this call." : dialWhy ?? "Finish this call first."} />
      <Worklist userId={userId} hidden={worklistHidden} onCount={setCallbackCount} />
      {/* The worklist is the work, so it comes before the headset checks and Today. The checks open by themselves when one is running or has failed; a calm offline console folds them. */}
      {showPreflight && (preflight === "checking" || preflight === "fail" || preflight === "degraded" || starting) ? <PreflightChecks preflight={preflight} fault={preflightFault} micLevel={micLevel} label={preflightLabel} starting={starting}
        onRetry={preflight === "fail" ? () => { setPreflight(null); setPreflightFault(null); goAvailable(); } : null} />
        : showPreflight && <details><summary>Headset checks</summary><PreflightChecks preflight={preflight} fault={preflightFault} micLevel={micLevel} label={preflightLabel} starting={starting}
          onRetry={null} /></details>}
      {showToday ? <TodayStrip day={today} fresh={showFiled ? filed.interactionId : null} calm={quiet} /> : today === undefined && !inCall && <TodaySkeleton />}
      <footer className={styles.footer}>
        <div className={styles.shortcuts} aria-label="Keyboard shortcuts">{[["A","Accept"],["M","Mute"],["P","Hold"],["T","Transfer"],["C","Consult"],["R","Pause recording"],["H","Hang up"],[phase === "Wrap-up" && wrapup && callSet(wrapup) ? keysWords(wrapupKeys(callSet(wrapup))) : "1–5","Outcome"],["Esc","Dismiss"]].map(([key,label]) => <span key={label}><Kbd>{key}</Kbd>{label}</span>)}</div>
        <div className={styles.notification}><Bell size={15} aria-hidden />
        {notificationPermission === "default" && <Button size="sm" onClick={() => { void askForDesktopPermission().then(setNotificationPermission); }}>Enable call notifications</Button>}
        {notificationPermission === "denied" && <span>Call notifications are blocked in browser settings.</span>}
        {notificationPermission === "granted" && <span>{desktopNotices.enabled ? "Background call notifications enabled" : "Call notifications are turned off in the bell’s settings."}</span>}
        {notificationPermission === "unsupported" && <span>Keep the console visible to see incoming calls.</span>}
        </div>
      </footer>
    </main>}
  </>;
}
