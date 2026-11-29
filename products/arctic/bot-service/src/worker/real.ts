import { existsSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { type ChildProcess } from "node:child_process";
import { type BrowserContext, type Page } from "playwright";
import { config } from "../config.js";
import { startXvfb, waitForDisplay } from "../display.js";
import {
  copyAccountSession,
  launchProfile,
  profileHasSession,
  importProfileFromMaster,
} from "../profile.js";
import { markZoomSignedIn } from "./join/zoom.js";
import { markTeamsSignedIn, teamsDisableVideoEffects } from "./join/teams.js";
import { joinModuleFor, type JoinModule } from "./join/index.js";
import type { ReceiveVideoResult } from "./join/types.js";
import { releaseAfter, sleep, withTimeout, withTimeoutResult } from "./async.js";
import { formatUsageLine, startUsageMeter } from "./usage.js";
import { startAudioCapture } from "./audio.js";
import { CAP_MS, UNITS_DIR } from "./chunker.js";
import { startFullAudioCapture } from "./fullAudio.js";
import { captureDebugShot, captureJoinFailure, pruneDebugDir } from "./debugArtifacts.js";
import { runTranscriptionLoop } from "./transcribe.js";
import { startSpeakerTracker } from "./speakerTrack.js";
import { createCaptionLane, type CaptionLane } from "./captionLane.js";
import { keepCaptionsOn } from "./captionKeeper.js";
import {
  installVirtualCamera,
  pushCameraBeat,
  pushCameraPresent,
  pushCameraPresentation,
  pushCameraState,
  pageHasVirtualCamera,
  readVirtualCameraDiagnostics,
  readVirtualCameraSenderDiagnostics,
  readVirtualCameraDeepDiagnostics,
} from "./camera.js";
import {
  startScreenRecording,
  newRecordingId,
  type RecordingResult,
  type ScreenRecording,
} from "./record.js";
import {
  agentActionKind,
  classifyCommand,
  createBeatVerb,
  linkReply,
  runChatCommandLoop,
} from "./chatCommands.js";
import type { BeatVerb, CommandKind } from "./chatCommands.js";
import { buildRecordingNotice, buildReminderPost, buildTenantGreeting, chatHelpFor } from "./chatGreeting.js";
import {
  installMeetCsrcProbe,
  type MeetCsrcProbeHandle,
} from "./join/meetCsrcProbe.js";
import {
  formatMeetVideoLine,
  installMeetCsrcCapture,
  readMeetVideoStats,
  type MeetCsrcCaptureHandle,
  type MeetVideoStats,
} from "./join/meetCsrcCapture.js";
import { createCsrcSpeaker, type CsrcSpeaker } from "./csrcSpeaker.js";
import { installMeetProtoIdentity } from "./join/meetProtoIdentity.js";
import { watchMeetDevice } from "./join/meetDeviceSignal.js";
import { createProtoSpeaker, type ProtoSpeaker } from "./protoSpeaker.js";
import { installMeetAudioDemux } from "./join/meetAudioDemux.js";
import {
  startParticipantAudioLane,
  type ParticipantAudioLane,
} from "./demux/lane.js";
import { getTranscriber } from "./stt/index.js";
import { createTranscriptMerger, type TranscriptMerger } from "./merge.js";
import {
  CSRC_TRACE_DIRECTORY,
  createCsrcTopologyTrace,
  type CsrcTopologyTraceRecorder,
} from "./csrcTrace.js";
import { requestChatReply } from "../callbacks.js";
import { BOT_NAME, BRAND_NAME, SELF_NAMES, handleForBrand } from "../brand.js";
import type {
  BotSpec,
  EndReason,
  MeetDeviceSnapshot,
  ParticipantsInfo,
  Platform,
  TranscriptHealth,
  WorkerCallbacks,
} from "../types.js";

/**
 * Which meeting pages need their CSP stripped at browser launch.
 *
 * Meet only needs it for the optional participant-audio WebSocket. The guest
 * platforms need it while camera beats are enabled: their media/img policy
 * rejects the assets that carry the tile's beat clips and endpoint cards —
 * the loopback HTTP URLs Meet uses, and the inlined `data:` URLs they get
 * instead (§4: a strict `media-src` refuses those too).
 */
export function shouldBypassMeetingCSP(
  platform: Platform,
  participantAudioEnabled: boolean,
  guestCameraBeatsEnabled: boolean,
): boolean {
  return (
    (usesGuestProfile(platform) && guestCameraBeatsEnabled) ||
    (platform === "google_meet" && participantAudioEnabled)
  );
}

/**
 * Which platforms the bot joins as an anonymous GUEST, with no account of its
 * own — so nothing of the bot's Google session may travel with it.
 *
 * Meet is the exception: it joins signed in, out of the persistent profile the
 * Connect flow fills. A guest platform gets a throwaway profile per meeting —
 * for Zoom, seeded with a copy of the bot's Zoom account when one is connected
 * (Connect → Zoom), and for Teams with a copy of its Microsoft 365 account
 * (Connect → Teams), neither of which is ever the Google profile —
 * instead, which also keeps it off the shared profile dir Chromium locks (the
 * Connect flow refuses while that lock is held).
 */
export function usesGuestProfile(platform: Platform): boolean {
  return platform === "teams" || platform === "zoom";
}

/**
 * The browser every platform joins in: Google Chrome stable, the one image
 * ships no other. Teams rejects video without H.264, and Zoom's web client
 * negotiates it with most clients, which is why both moved to branded Chrome
 * first. Meet followed, off Playwright 1.49's Chromium 131: a
 * year without security fixes on the browser that renders untrusted pages,
 * and older than any version Google supports for Meet or sign-in. The lab
 * measured the same CPU for both.
 */
export function browserChannelFor(_platform: Platform): "chrome" {
  return "chrome";
}

/**
 * The pages allowed past Chrome's Local Network Access gate to this container's
 * loopback (profile.ts allowLoopback): Meet's, whose participant-audio
 * WebSocket and beat clips are served from 127.0.0.1. Teams and Zoom get their
 * clips inlined and need no loopback, so they get no grant.
 */
export function loopbackOriginsFor(platform: Platform): string[] {
  return platform === "google_meet" ? ["https://meet.google.com"] : [];
}

/**
 * The camera tile's resting paint rate on each platform (#1462, see
 * CameraPageOpts.idleFps). Meet paints a resting tile at 5 fps instead of 15;
 * Teams and Zoom keep painting every tick (undefined), exactly as before.
 */
export function cameraIdleFpsFor(platform: Platform): number | undefined {
  return platform === "google_meet" ? 5 : undefined;
}

/**
 * Should this call stop taking in participants' video (#1463)? Meet is asked
 * for audio only; Teams and Zoom stop drawing their video tiles
 * (join/videoTiles.ts). Only where Settings leave it on (videoSaverEnabled),
 * and never while a recording wants the participants' video: `recordVideo`
 * records from the start, and `recording` is any recording this call has
 * started or asked for, which puts the video back first.
 */
export function shouldReceiveAudioOnly(opts: {
  platform: Platform;
  enabled: boolean;
  recordVideo: boolean;
  recording: boolean;
}): boolean {
  const supported = opts.platform === "google_meet" || opts.platform === "teams" || opts.platform === "zoom";
  return supported && opts.enabled && !opts.recordVideo && !opts.recording;
}

/** Whether Settings leave this platform's video saving on: BOT_MEET_AUDIO_ONLY
 * for Meet, BOT_HIDE_VIDEO_TILES for Teams and Zoom. Both on unless set to 0. */
export function videoSaverEnabled(
  platform: Platform,
  settings: { meetAudioOnly: boolean; hideVideoTiles: boolean },
): boolean {
  if (platform === "google_meet") return settings.meetAudioOnly;
  if (platform === "teams" || platform === "zoom") return settings.hideVideoTiles;
  return false;
}

/**
 * Close the context's idle about:blank tabs, keeping `keep` (#1462). A
 * persistent context opens with one tab that never navigates, and the meeting
 * runs in a page of its own, so that tab is a renderer kept alive for nothing.
 * `keep` is itself still about:blank when this runs, hence the identity check.
 * Best-effort and bounded; returns how many it closed.
 */
export async function closeIdleBlankPages(
  context: Pick<BrowserContext, "pages">,
  keep: Page,
): Promise<number> {
  let pages: Page[];
  try {
    pages = context.pages();
  } catch {
    return 0;
  }
  let closedCount = 0;
  for (const p of pages) {
    if (p === keep) continue;
    try {
      if (p.isClosed() || p.url() !== "about:blank") continue;
    } catch {
      continue;
    }
    const ok = await withTimeoutResult(
      Promise.resolve().then(() => p.close()).then(() => true),
      2_000,
      false,
    );
    if (ok) closedCount += 1;
  }
  return closedCount;
}

/** How the meeting page was lost under a live call (see watchPageLoss). */
export type PageLoss = "crash" | "browser-closed";

/**
 * Report, at most once, that the meeting page was lost (#1462): its renderer
 * crashed, or the browser went away. A crashed page is NOT closed, so
 * autoLeaveWatcher's isClosed() check never fires and every later read just
 * fails, which it takes for an unreadable pill: the bot would sit on a dead
 * page until the 4 h cap. The returned function detaches both listeners;
 * teardown runs it before context.close(), so our own close is never reported.
 */
export function watchPageLoss(
  page: Pick<Page, "on" | "off">,
  context: Pick<BrowserContext, "on" | "off">,
  onLost: (why: PageLoss) => void,
): () => void {
  let armed = true;
  const report = (why: PageLoss): void => {
    if (!armed) return;
    armed = false;
    onLost(why);
  };
  const onCrash = (): void => report("crash");
  const onClose = (): void => report("browser-closed");
  page.on("crash", onCrash);
  context.on("close", onClose);
  return () => {
    armed = false;
    page.off("crash", onCrash);
    context.off("close", onClose);
  };
}

/**
 * One `[receiveVideo]` line per attempt: the bot id, then codes and numbers
 * only. Besides the setter's outcomes, "timeout" is a bound the bot stopped
 * waiting at, and "skipped-recording" a call the setting was on for but
 * BOT_RECORD_VIDEO turned off.
 */
export function formatReceiveVideoLine(
  botId: string,
  why: string,
  r: {
    mode: ReceiveVideoResult["mode"];
    outcome: ReceiveVideoResult["outcome"] | "timeout" | "skipped-recording";
    ms: number;
  },
): string {
  return `[receiveVideo] bot=${botId} why=${why} mode=${r.mode} outcome=${r.outcome} ms=${r.ms}`;
}

/**
 * How long a recording start waits for Auto to come back (#1463). The app's
 * record button gives the bot 5 s (`controlRecording` in lib/bot.ts; a test
 * in real.test.ts holds the two together), and start() still has to begin the
 * segment and report it inside that, so this wait, the page lock's queue
 * included, stays well under it. A restore that runs out of time carries on
 * and logs its own outcome; the recording does not wait for it.
 */
export const RECORDING_RESTORE_MS = 3_500;

/** Bound on closing the recorder's last WAV before the final flush. */
export const FINALIZE_RECORDER_MS = 20_000;
/** Bound on stopping the participant-audio lane (its own pool drain is 45 s). */
export const LANE_STOP_MS = 60_000;
/**
 * How long the call's end waits for the transcript to finish, after the bot
 * has left. Teardown deletes the chunk directory, so anything still unread
 * when this runs out is lost and the summary runs on a transcript missing its
 * closing minutes. It must therefore cover both bounds above plus the last
 * chunk's STT request; a test in real.test.ts holds it there. The value lives
 * in config because the server's force-end backstop is measured from it too.
 */
export const FINAL_DRAIN_MS = config.finalDrainMs;

/** Present in a Meet profile while it may hold Audio only (#1463). */
const AUDIO_ONLY_MARKER = ".meet-audio-only";

/** Does this profile say an earlier call may have left it on Audio only? */
export function profileMayBeAudioOnly(profileDir: string): boolean {
  return existsSync(joinPath(profileDir, AUDIO_ONLY_MARKER));
}

/**
 * Keep the profile's Audio only marker in step with the control (#1463):
 * written before an apply clicks, removed once Auto is confirmed (or once the
 * next call's carried restore has had its try). Meet keeps Receive resolution
 * in the profile, and a call can end where no restore can run: the host ended
 * it or removed the bot (the page is on Meet's end screen, which has no
 * Settings), or the bot died. The marker is what lets the next Meet call on
 * this replica put Auto back. It lives inside the profile so it travels with
 * it: a Connect publish carries it, and an import that replaces a replica's
 * profile replaces its marker too. Best-effort.
 */
export function rememberAudioOnly(profileDir: string, mayBeAudioOnly: boolean): void {
  const marker = joinPath(profileDir, AUDIO_ONLY_MARKER);
  try {
    if (mayBeAudioOnly) writeFileSync(marker, new Date().toISOString());
    else rmSync(marker, { force: true });
  } catch (err) {
    console.warn("[profile] audio-only marker update failed:", err instanceof Error ? err.message : err);
  }
}

/**
 * Meet's receive resolution for one call (#1463), as real.ts drives it: one
 * "audio-only" apply after captions, and "auto" put back when a recording
 * starts, before the bot leaves, and at the start of a call whose profile an
 * earlier call may have left on Audio only (`carried`).
 *
 * The click-through opens Meet's More options menu and a Settings dialog, and
 * the chat loop (every 2 s) and roster scrape (every 30 s) click and press
 * Escape on the same page, which would close that dialog under it. So every
 * page-driving step shares one FIFO lock, `withPage` (lockPageDrivers hands it
 * to those loops). A holder that never settles releases it after `maxHoldMs`,
 * so a wedged page delays the others but never strands them. real.ts creates
 * this only when the call could apply audio-only or the profile carries it,
 * so a default box runs its loops unlocked, exactly as before.
 */
export interface ReceiveVideoControl {
  /** Apply "audio-only" once per call, if `allowed()` still holds on its turn. Bounded. */
  apply(): Promise<void>;
  /**
   * A recording was asked for: no apply from now on (one still waiting for
   * its turn stands down), and Auto goes back if audio-only may be set,
   * bounded by `recordingRestoreMs`. Null when there is nothing to wait for,
   * so a start without audio-only stays synchronous.
   */
  forRecording(): Promise<void> | null;
  /**
   * Put "auto" back if audio-only may be set. Bounded, never throws.
   * "carried" is for a profile an earlier call left on Audio only; it is that
   * marker's one retry, so one that cannot confirm Auto drops the marker and
   * warns. "leave" runs once and ends the call for this control: no apply
   * after it, even when there was nothing to restore.
   */
  restore(why: "carried" | "leave"): Promise<void>;
  /** True while an apply is pending or audio-only may be set and not yet restored. */
  mayBeAudioOnly(): boolean;
  withPage<T>(fn: () => Promise<T>): Promise<T>;
}

export function createReceiveVideoControl(opts: {
  botId: string;
  set: (mode: ReceiveVideoResult["mode"]) => Promise<ReceiveVideoResult>;
  /** Re-read on the apply's turn: false once a recording is on, or the call is ending. */
  allowed: () => boolean;
  /** The profile may already hold Audio only, left there by an earlier call. */
  carried?: boolean;
  /** Persist whether audio-only may be set (rememberAudioOnly). */
  remember?: (mayBeAudioOnly: boolean) => void;
  log?: (line: string) => void;
  warn?: (line: string) => void;
  /** The setter's own worst case is about 14 s; the apply waits a little longer. */
  applyMs?: number;
  restoreMs?: number;
  recordingRestoreMs?: number;
  maxHoldMs?: number;
}): ReceiveVideoControl {
  const log = opts.log ?? ((line: string) => console.log(line));
  const warn = opts.warn ?? ((line: string) => console.warn(line));
  const remember = opts.remember ?? (() => {});
  const applyMs = opts.applyMs ?? 15_000;
  const restoreMs = opts.restoreMs ?? 6_000;
  const recordingRestoreMs = opts.recordingRestoreMs ?? RECORDING_RESTORE_MS;
  const maxHoldMs = opts.maxHoldMs ?? 15_000;

  let tail: Promise<void> = Promise.resolve();
  const withPage = <T>(fn: () => Promise<T>): Promise<T> => {
    const turn = tail.then(() => fn());
    // Registered after `turn`, so the hold clock starts when fn does.
    tail = tail.then(() => withTimeout(turn, maxHoldMs));
    return turn;
  };

  // "applying" covers an apply still queued or running, so a restore waits
  // behind it on the lock instead of racing it.
  let state: "idle" | "applying" | "audio-only" | "restored" = opts.carried ? "audio-only" : "idle";
  const mayBeAudioOnly = () => state === "applying" || state === "audio-only";
  let applying: Promise<void> | null = null;
  let leaving: Promise<void> | null = null;
  // Latched before anything is awaited, so an apply still waiting for its
  // turn on the page sees them and stands down: a recording wins, and a call
  // that is leaving (an abort right after admission included) never applies.
  let recordingWanted = false;
  let left = false;

  const attempt = async (mode: ReceiveVideoResult["mode"], why: string) => {
    const r = await opts.set(mode).catch((): ReceiveVideoResult => ({ mode, outcome: "error", ms: 0 }));
    log(formatReceiveVideoLine(opts.botId, why, r));
    return r.outcome;
  };
  // A bound that runs out lets the caller go on; the turn itself carries on
  // and logs its own outcome when it lands.
  const bounded = async (turn: Promise<void>, ms: number, why: string, mode: ReceiveVideoResult["mode"]) => {
    const inTime = await withTimeoutResult(turn.then(() => true), ms, false);
    if (!inTime) log(formatReceiveVideoLine(opts.botId, why, { mode, outcome: "timeout", ms }));
  };

  const restoreTurn = (why: "recording" | "carried" | "leave", ms: number): Promise<void> =>
    bounded(
      withPage(async () => {
        if (!mayBeAudioOnly()) return;
        const outcome = await attempt("auto", why);
        // Anything short of a confirmed Auto leaves it to the next restore,
        // and the profile's marker to the next call.
        if (outcome === "applied" || outcome === "already") {
          state = "restored";
          remember(false);
        } else if (why === "carried") {
          // Except on a carried restore: this call is the one the marker was
          // left for. A click-through that cannot confirm Auto here (Meet
          // moved a control, or the value does not read back) would fail the
          // same way on every later call, two click-throughs each with the
          // setting off, so the marker goes and a person is asked to look.
          // This call's leave restore still tries once more.
          remember(false);
          warn(
            `[receiveVideo] bot=${opts.botId} why=carried outcome=${outcome}: gave up on the profile's ` +
              "Audio only marker; set Receive resolution to Auto by hand",
          );
        }
      }).catch(() => {}),
      ms,
      why,
      "auto",
    );

  return {
    apply() {
      if (applying) return applying;
      if (left || recordingWanted) return Promise.resolve();
      // A carried profile stays possibly audio-only if this apply stands
      // down or changes nothing.
      const before = state;
      state = "applying";
      applying = bounded(
        withPage(async () => {
          if (left || recordingWanted || !opts.allowed()) {
            state = before;
            return;
          }
          // Before the click: a call that ends mid-click leaves the marker.
          remember(true);
          const outcome = await attempt("audio-only", "join");
          // "not-verified" clicked the option without reading it back, and
          // "error" may have stopped anywhere, so both count as possibly set:
          // restoring a profile that is already on Auto only costs a read.
          // A "no-*" stopped before the option, so nothing changed.
          state =
            outcome === "applied" || outcome === "already" || outcome === "not-verified" || outcome === "error"
              ? "audio-only"
              : before;
          if (!mayBeAudioOnly()) remember(false);
        }).catch(() => {}),
        applyMs,
        "join",
        "audio-only",
      );
      return applying;
    },
    forRecording() {
      recordingWanted = true;
      return mayBeAudioOnly() ? restoreTurn("recording", recordingRestoreMs) : null;
    },
    restore(why) {
      if (why === "leave") left = true;
      if (!mayBeAudioOnly()) return Promise.resolve();
      if (why === "carried") return restoreTurn(why, restoreMs);
      leaving ??= restoreTurn(why, restoreMs);
      return leaving;
    },
    mayBeAudioOnly,
    withPage,
  };
}

/**
 * `mod` with the in-call steps that click through the meeting UI (chat read
 * and send, the roster scrape, the captions retry) taken through `withPage`,
 * so they never interleave with a receive-resolution click-through. Every
 * other method passes through as is; one the module lacks stays absent.
 */
export function lockPageDrivers(
  mod: JoinModule,
  withPage: <T>(fn: () => Promise<T>) => Promise<T>,
): JoinModule {
  return {
    ...mod,
    ...(mod.readChat ? { readChat: (page: Page) => withPage(() => mod.readChat!(page)) } : {}),
    ...(mod.sendChat
      ? { sendChat: (page: Page, text: string) => withPage(() => mod.sendChat!(page, text)) }
      : {}),
    ...(mod.enumerateParticipants
      ? { enumerateParticipants: (page: Page) => withPage(() => mod.enumerateParticipants!(page)) }
      : {}),
    ...(mod.enableCaptions
      ? { enableCaptions: (page: Page) => withPage(() => mod.enableCaptions!(page)) }
      : {}),
  };
}

/**
 * Human-clickable link to this meeting's transcript. The app is a client-side
 * SPA keyed off `?meeting=<id>` (see app/page.tsx).
 *
 * Origin must be the **public** app URL — never the callback origin. In prod
 * the callback URL is an internal Docker hostname (e.g. `http://app:3000`) so
 * the bot-service can reach the app without going through nginx; posting that
 * URL into a meeting chat is exactly the bug this function has to avoid.
 * `spec.appUrl` is threaded from the app at dispatch for that reason; only
 * fall back to `callbackUrl.origin` for dev / legacy dispatches where the two
 * are the same.
 */
function meetingLink(spec: BotSpec): string {
  // 1) Precomputed nice URL from the app (canonical) — `<appUrl>/m/<slug>`.
  //    Slug logic lives in lib/utils.ts:slugForMeeting; the bot just posts
  //    the value as-is so slug rules never drift between the two codebases.
  if (spec.shareUrl) return spec.shareUrl;

  // 2) Older dispatches with only appUrl → the legacy `?meeting=<id>` form.
  //    Still resolves in the SPA (see app/page.tsx:meetingIdFromUrl).
  const appOrigin = normalizeOrigin(spec.appUrl);
  if (!appOrigin) {
    // 3) Truly ancient dispatch — no appUrl at all. `callbackUrl.origin` is
    //    the internal Docker hostname in prod, exactly the bug this function
    //    has to avoid. Loud warn so ops catch it before a user reports a
    //    broken chat link.
    console.warn(
      "[bot] meetingLink: shareUrl AND appUrl missing: falling back to callback origin; set APP_URL on the app",
      { botId: spec.botId, meetingId: spec.meetingId, callbackUrl: spec.callbackUrl }
    );
  }
  const origin = appOrigin || callbackOrigin(spec.callbackUrl);
  return origin ? `${origin}/?meeting=${spec.meetingId}` : "the app";
}

function normalizeOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

function callbackOrigin(callbackUrl: string): string | null {
  try {
    return new URL(callbackUrl).origin;
  } catch {
    return null;
  }
}

/**
 * Recording state machine surfaced to the chat handler. `state()` is a snapshot
 * of what the worker's recording is doing right now, `start()` and `stop()` are
 * the two verbs the user can drive it with. Kept as a thin interface so real.ts
 * owns the ffmpeg lifecycle and chatCommands stays pure.
 */
export type RecordingState = "off" | "recording" | "stopped";
export interface RecordingController {
  state(): RecordingState;
  start(): Promise<{ ok: boolean; note: string }>;
  stop(): Promise<{ ok: boolean; note: string }>;
}

/**
 * Resolve one Arctic chat command to a reply. help/leave/link and the
 * recording-control commands are answered locally; everything else asks the
 * app, which owns the transcript + AI.
 *
 * A word that matches no verb is NOT an error: it goes to the app's free-form
 * agent, which reads the message against the transcript and either answers it
 * outright or names one of the verbs below for this worker to run. So "@arctic
 * can you drop off now" leaves the call, and "@arctic what did Sam agree to?"
 * gets answered — without either phrasing having to be a keyword.
 *
 * `requestLeave` triggers the SAME graceful shutdown auto-leave already uses
 * (aborts the in-call loop) — the reply is sent before that teardown lands,
 * since runChatCommandLoop sends it right after this resolves.
 */
async function handleChatCommand(
  spec: BotSpec,
  command: string,
  arg: string,
  requestLeave: () => void,
  rec: RecordingController,
  beat: BeatVerb
): Promise<string> {
  // The beat gate is read from the verb itself, so the classifier and the
  // handler below can never disagree about whether it exists. The help table is
  // not asked: a gated verb is dispatchable but never listed — see
  // UNADVERTISED_VERBS in chatGreeting.ts. Nor does the agent path below list
  // it: `agentActionKind` cannot return "beat", so the only door to the verb is
  // someone typing the word they were never told.
  const kind = classifyCommand(command, arg, { beat: beat.enabled });
  if (kind !== "unknown") return runCommandKind(kind, spec, command, arg, requestLeave, rec, beat);

  const said = `${command} ${arg}`.trim();
  console.log(`[chatCommands] no verb matched: asking the agent (${said.length} chars)`);
  const answer = await requestChatReply(spec.callbackUrl, spec.botId, "agent", said);
  if (!answer) return `Sorry, I couldn't work that one out. Try "@${handleForBrand(spec.brandName)} help".`;
  const asked = agentActionKind(answer.action);
  console.log(`[chatCommands] agent resolved to action="${answer.action ?? "none"}" kind="${asked}"`);
  // An action runs through the SAME handlers a typed verb does, and answers in
  // their words — the model chooses what happens, never how it's worded or
  // carried out.
  if (asked === "unknown") return answer.reply;
  return runCommandKind(asked, spec, command, arg, requestLeave, rec, beat);
}

/** Run one already-classified command kind. Split out so the agent path (above) reuses it. */
async function runCommandKind(
  kind: CommandKind,
  spec: BotSpec,
  command: string,
  arg: string,
  requestLeave: () => void,
  rec: RecordingController,
  beat: BeatVerb
): Promise<string> {
  const handle = handleForBrand(spec.brandName);
  switch (kind) {
    case "help":
      return chatHelpFor(handle);
    case "leave":
      requestLeave();
      return "Leaving the call now: the recording and transcript will be in the app shortly.";
    case "rejoin": {
      // App must confirm the fresh dispatch BEFORE this worker leaves — if this
      // worker aborts first, the app has already lost the botId it uses to look
      // up the meeting, so the replacement dispatch would fail with no context.
      // No fresh bot returned → do NOT leave (better one bot in the call than
      // none), and surface the reason plainly rather than pretending it worked.
      const answer = await requestChatReply(spec.callbackUrl, spec.botId, "rejoin", "");
      if (!answer?.reply) return "Sorry, I couldn't rejoin right now: the app didn't answer.";
      requestLeave();
      return answer.reply;
    }
    case "link":
      // Both audiences are named — see linkReply. Private meetings are
      // owner-only and typically calendar-sourced; manual dispatches are
      // internal (org-visible) by default (see lib/schema.sql).
      return linkReply(meetingLink(spec), spec.visibility);
    case "record-start": {
      const result = await rec.start();
      return result.note;
    }
    case "record-stop": {
      const result = await rec.stop();
      return result.note;
    }
    case "record-status": {
      switch (rec.state()) {
        case "recording":
          return `🔴 Recording is ON. Say "@${handle} stop recording" to stop it.`;
        case "stopped":
          return `⏹️ Recording is stopped. Say "@${handle} start recording" to resume.`;
        default:
          return `Recording is off for this call. Say "@${handle} start recording" to turn it on.`;
      }
    }
    case "app": {
      const answer = await requestChatReply(spec.callbackUrl, spec.botId, command, arg);
      return answer?.reply || "Sorry, I couldn't reach the app to answer that right now.";
    }
    // The verb, not the typed word: this kind is also reached from the agent
    // path ("anything we should know before we start?"), which has no command
    // word to forward.
    case "raise": {
      const answer = await requestChatReply(spec.callbackUrl, spec.botId, "raise", "");
      return answer?.reply || "Sorry, I couldn't reach the app to check that right now.";
    }
    // Reachable ONLY from `classifyCommand` with the gate open — the other
    // caller, the agent path, routes through `agentActionKind`, which cannot
    // return "beat". With the gate shut the word classifies as unknown and goes
    // to the agent like any other typo, which is why an unlisted verb stays
    // undiscoverable rather than merely unwritten-down.
    case "beat":
      return beat.run();
    default:
      // Unreachable: "unknown" is routed to the agent before we get here.
      return chatHelpFor(handle);
  }
}

/** When the first `[meetVideo]` line is read, counted from admission (#1462). */
const MEET_VIDEO_FIRST_READ_MS = 60_000;
/** Speaker-timeline cadence where the DOM is the only lane (Teams, Zoom). */
const DOM_ONLY_SPEAKER_POLL_MS = 500;

/**
 * The label of a `[meetVideo]` read (#1462). A final read with no open
 * connection left comes after Meet closed them (the host ended the call, or
 * removed the bot), so it is labelled `final-ended` and never taken for the
 * call's steady state.
 */
export function meetVideoReadLabel(when: "60s" | "final", stats: Pick<MeetVideoStats, "pcs">): string {
  return when === "final" && stats.pcs === 0 ? "final-ended" : when;
}

/**
 * Real worker — drives a headless Chromium to join one meeting, captures the
 * call audio via a PulseAudio sink, transcribes it through the stack's `stt`
 * service, and streams segments back. This is the brittle, infra-heavy part: it
 * needs the Docker image (Chromium + pulseaudio + ffmpeg) and is verified on the
 * VPS against real meetings, not in CI.
 */
export async function runRealWorker(
  spec: BotSpec,
  cb: WorkerCallbacks,
  signal: AbortSignal
): Promise<void> {
  const mod: JoinModule = joinModuleFor(spec.platform);

  // Every call leaves an -end screenshot, so the host's ./bot-debug only grows.
  // Not awaited: it never rejects, and a join must not wait on a directory scan.
  void pruneDebugDir(config.debugDir).then(({ removed, freedBytes }) => {
    if (removed > 0) console.log(`[${spec.botId}] debug dir pruned: ${removed} files, ${freedBytes} bytes`);
  });

  // Undo steps, each pushed by its resource the moment that resource is acquired
  // and unwound in reverse, so a throw anywhere in setup tears down exactly what
  // exists rather than leaking it. LIFO is also what encodes the teardown order:
  // Xvfb is taken first and so dies last, the recorder is taken last (in-call)
  // and so stops first, before Chromium closes.
  const teardown: Array<() => void | Promise<void>> = [];
  let csrcProbe: MeetCsrcProbeHandle | null = null;
  let csrcCapture: MeetCsrcCaptureHandle | null = null;
  let csrcSpeaker: CsrcSpeaker | null = null;
  let csrcTrace: CsrcTopologyTraceRecorder | null = null;
  let protoSpeaker: ProtoSpeaker | null = null;
  let audioLane: ParticipantAudioLane | null = null;
  let transcriptMerger: TranscriptMerger | null = null;
  // Meet only: caption lines first, speech to text where they did not reach.
  let captionLane: CaptionLane | null = null;

  // Screen recording. A call can produce MANY recordings: auto-start plus every
  // "@arctic start recording" / UI record toggle opens a fresh SEGMENT, each its
  // own `${botId}-${recordingId}.mp4`, each published to the app as its own
  // recording. `recording` is the CURRENTLY-running recorder (null when stopped);
  // `currentSegment` is its id + start clock so we can publish it with the right
  // duration. stop() is memoized, so the path awaiting it for the result and the
  // teardown stack calling it to guarantee ffmpeg dies resolve to the same file.
  let recording: ScreenRecording | null = null;
  let currentSegment: { id: string; startedAt: number } | null = null;
  // True once ANY segment has been started this call — lets state() tell
  // "stopped" (recorded then stopped) apart from "off" (never recorded).
  let everStarted = false;

  // Settles when the transcription loop has finished, final flush included.
  // Null until the loop starts: before then there is no transcript to wait for.
  let transcriptionSettled: Promise<unknown> | null = null;
  // What each audio chunk came to (transcribe.ts onChunkOutcome). Sent with
  // the terminal status, so a call with no transcript says why in the app.
  const health: TranscriptHealth = { speech: 0, noSpeech: 0, silence: 0, lost: 0 };

  let closing: Promise<void> | null = null;
  // When the transcript drain gives up: FINAL_DRAIN_MS after cleanup began.
  // Every bound on cleanup is measured from its start, so the time leave(),
  // lane.stop() and context.close() take comes out of the drain instead of
  // running past those bounds.
  let drainDeadline = 0;
  /**
   * The one teardown path — success, abort and setup failure all converge here.
   * Idempotent: a second invocation joins the first rather than starting again,
   * so the end path's "done" still waits out a teardown an abort began (its
   * transcript drain included). `page` is passed only where the bot is really
   * in the call and should leave it before the browser dies.
   */
  const cleanup = (page?: Page): Promise<void> =>
    (closing ??= (async () => {
      drainDeadline = Date.now() + FINAL_DRAIN_MS;
      try {
        if (page) await mod.leave(page).catch(() => {});
      } finally {
        while (teardown.length) {
          const undo = teardown.pop()!;
          try {
            await undo();
          } catch {
            /* a wedged resource must never strand the ones underneath it */
          }
        }
      }
    })());

  // Abort (DELETE /bots/:id) → closing the browser interrupts any pending join.
  const onAbort = () => void cleanup();

  try {
    // What this meeting costs the box (#1462): one replica runs one meeting,
    // so its cgroup's cpu and memory ARE the meeting's. Started before the
    // first resource and pushed first, so it unwinds last: the line covers
    // every release, Chromium's included, and nothing after cleanup (the
    // final recording publish and status callbacks). Never throws; a box
    // without cgroup v2 files logs no line at all.
    const usage = startUsageMeter();
    teardown.push(() => {
      const summary = usage.stop();
      if (!summary) return;
      console.log(formatUsageLine(spec.botId, spec.platform, summary));
      // The same numbers to the app (bot_usage), queued behind the terminal
      // status so they can never hold it up (callbacks.ts).
      cb.usage?.(summary);
    });

    // Drive the meeting browser on a virtual display. Meet uses the persistent
    // Google profile below; Teams overrides it with a fresh anonymous one. The
    // browser must be headful because Google rejects signed-in sessions in
    // headless Chromium. This display is shared by every join on the box, so
    // leaking it blocks all later joins until someone restarts the container:
    // it is acquired before any per-bot resource and released after.
    const xvfb: ChildProcess = startXvfb(config.meetingDisplay, config.meetingScreen);
    teardown.push(() => {
      xvfb.kill("SIGTERM");
    });
    await waitForDisplay(config.meetingDisplay);

    const audio = await startAudioCapture(spec.botId);
    captionLane = createCaptionLane({
      enabled: config.meetCaptionsPrimary,
      platform: spec.platform,
      canRead: !!mod.readCaptions,
      emit: cb.transcript,
      captureStartMs: audio.captureStartMs,
      // A speech-to-text line with no measured end is estimated at the widest unit.
      segmentSeconds: CAP_MS / 1000,
    });
    // Where speech to text and the participant-audio lane send finished lines.
    const sttSink = captionLane ? captionLane.sink : cb.transcript;
    // Continuous full-call audio for the app's post-meeting re-transcribe pass
    // (ARC-165). A second ffmpeg on the same monitor, independent of the chunk
    // invocation; null when the install turned the pass off (BOT_FULL_RETRANSCRIBE).
    const fullAudio = startFullAudioCapture(spec.botId, audio.sinkName);
    // Pushed before the entry below, so it unwinds after audio.stop(): by then
    // an ffmpeg that died mid-call is known, however the call ended.
    teardown.push(() => {
      if (audio.stoppedUnexpectedlyAt) cb.onCaptureStopped?.(audio.stoppedUnexpectedlyAt);
    });
    // Finalize the FLAC and hand it to the app as one `recording` event with
    // kind "fullAudio", through the same outbox as every callback: because this
    // entry runs inside cleanup(), the event is queued (and delivered in order)
    // BEFORE the terminal status below, so the app already holds the file path
    // when "done" starts the end-of-meeting work. Every end path comes through
    // here (normal end, abort, failure), since cleanup is the one shared exit.
    // A call where no chunk ever reached STT has a file with nothing in it the
    // pass could find either; it is removed rather than published, because no
    // meeting will ever reference it and the orphan sweep only trusts a
    // meeting's own pointers.
    teardown.push(async () => {
      if (!fullAudio) return;
      const file = await fullAudio.finalize();
      if (!file) return;
      const reachedStt = health.speech + health.noSpeech + health.lost > 0;
      if (!reachedStt) {
        rmSync(file.path, { force: true });
        return;
      }
      await cb
        .recording({
          recordingId: file.recordingId,
          startedAt: file.startedAt,
          durationSec: file.durationSec,
          sizeBytes: file.sizeBytes,
          kind: "fullAudio",
          captureSkewMs: Math.max(0, file.startedAtMs - audio.captureStartMs),
        })
        .catch(() => {});
    });
    // audio.stop() deletes the chunk directory, so it waits for the transcript
    // first. Pushed this early, it unwinds after leave() and context.close():
    // the bot is out of the call while its last chunks go through STT, on the
    // normal end, an abort and a failure alike. It waits until drainDeadline,
    // not FINAL_DRAIN_MS from here.
    teardown.push(() => {
      if (!transcriptionSettled) return audio.stop();
      const leftAt = Date.now();
      return releaseAfter(transcriptionSettled, Math.max(0, drainDeadline - leftAt), async (inTime) => {
        if (inTime) {
          const secs = Math.round((Date.now() - leftAt) / 1000);
          console.log(`[${spec.botId}] final flush settled ${secs}s after leaving`);
        } else {
          const files = await readdir(audio.chunkDir).catch(() => []);
          const units = await readdir(joinPath(audio.chunkDir, UNITS_DIR)).catch(() => []);
          const left = files.filter((f) => /^chunk-\d+\.wav$/.test(f)).length
            + units.filter((f) => /^unit-\d+\.wav$/.test(f)).length;
          console.warn(`[${spec.botId}] transcript drain timed out after ${FINAL_DRAIN_MS}ms; ${left} chunk(s) unread`);
        }
        if (captionLane) {
          console.log(`[${spec.botId}] transcript-captions ${JSON.stringify(await captionLane.flush())}`);
        }
        if (health.lost) console.warn(`[${spec.botId}] ${health.lost} transcript chunk(s) lost to STT failures`);
        console.log(`[${spec.botId}] transcript-health ${JSON.stringify(health)}`);
        cb.detail?.({ transcriptHealth: { ...health } });
        await audio.stop();
      });
    });

    // Pull the latest signed-in profile from the shared master if a re-auth
    // happened on another instance since this one last ran. The guest
    // platforms deliberately use a fresh anonymous profile and must not touch
    // this account state.
    if (!usesGuestProfile(spec.platform)) await importProfileFromMaster();

    // Whether a guest join is refused is the host org's setting (Meet safety
    // settings → Domain), which defaults to allowing participants who aren't
    // signed in on non-Education Workspace — so this may well work. It is not
    // what we have exercised, though, so warn rather than reassure: every join
    // we have confirmed end-to-end used a signed-in profile.
    if (spec.platform === "google_meet" && !profileHasSession()) {
      console.warn(
        `[${spec.botId}] no Google session (empty profile at ${config.profileDir}): will try to join as a guest, ` +
          `which the host's org may refuse and a host must admit. Settings → Connect bot account to join signed in.`
      );
    }

    // The guest joins are deliberately anonymous. Never let one inherit
    // Microsoft, Zoom or other session state from the persistent Google profile
    // used by Meet — and never let one hold that profile's Chromium lock.
    const guestProfileDir = usesGuestProfile(spec.platform)
      ? await mkdtemp(joinPath(tmpdir(), `recall-${spec.platform}-profile-`))
      : undefined;
    if (guestProfileDir) {
      teardown.push(() => rm(guestProfileDir, { recursive: true, force: true }));
    }
    // Hosts that only admit signed-in Zoom users send a guest to Zoom's sign-in
    // page. With a Zoom account connected, the join carries its session instead.
    const zoomSignedIn =
      spec.platform === "zoom" &&
      guestProfileDir !== undefined &&
      profileHasSession("zoom") &&
      (await copyAccountSession("zoom", guestProfileDir));
    // An organization that signed the bot into its own Microsoft 365 tenant
    // (Connect → Teams) has it join as that member — no "Unverified" badge, no
    // anonymous-join policy. Without one, Teams stays the anonymous guest join.
    const teamsSignedIn =
      spec.platform === "teams" &&
      guestProfileDir !== undefined &&
      profileHasSession("teams") &&
      (await copyAccountSession("teams", guestProfileDir));

    // Routes the call audio into our dedicated PulseAudio sink.
    const context = await launchProfile({
      headless: false,
      display: config.meetingDisplay,
      audioSink: audio.sinkName,
      // Meet's participant-audio WebSocket uses loopback URLs the meeting page
      // CSP would otherwise block; the guest platforms' camera-beat media is
      // inlined and still needs the same bypass to play (see the helper).
      bypassCSP: shouldBypassMeetingCSP(
        spec.platform,
        config.participantAudioEnabled,
        config.cameraEnabled && config.cameraBeatsEnabled,
      ),
      // Microsoft explicitly detects and governs external meeting bots. Do not
      // hide Playwright/Chromium's automation signal on Teams; admission policy,
      // not fingerprint evasion, is the product path.
      discloseAutomation: spec.platform === "teams",
      // Playwright's bundled open-source Chromium omits licensed H.264, which
      // both guest platforms' clients need (see browserChannelFor).
      channel: browserChannelFor(spec.platform),
      loopbackOrigins: loopbackOriginsFor(spec.platform),
      profileDir: guestProfileDir,
      extraArgs: [
        "--use-fake-ui-for-media-stream", // auto-grant mic/cam prompts
        "--autoplay-policy=no-user-gesture-required",
      ],
    });
    teardown.push(() => context.close());

    // Branded camera tile: patch getUserMedia in this context before the
    // MEETING page exists (the context's initial about:blank tab never
    // navigates), so the meeting page's first device probe already sees the
    // canvas camera.
    if (config.cameraEnabled) {
      // The motion library is additive: BOT_CAMERA_BEATS=0 (or a dir with no
      // clips in it) passes nothing to route, and the tile is the static one.
      await installVirtualCamera(
        context,
        config.brandImage,
        config.brandTileDir,
        config.cameraBeatsEnabled ? config.cameraBeatsDir : "",
        config.selfOrigin,
        // The strict camera lifecycle (see camera.ts `teamsCompatibility`).
        // Zoom opts into it for the same reason Teams does: its web client
        // asks for the microphone and the camera in ONE getUserMedia call,
        // and a box with no audio input would otherwise lose the branded
        // tile along with the microphone it never had. It also inlines the
        // beat assets rather than fetching them over loopback.
        spec.platform === "teams" || spec.platform === "zoom",
        // The targeted presentation primitive is installed into the PAGE only
        // where it is enabled, so a default box's tile has no register/present
        // at all rather than a pair of functions that refuse.
        config.cameraPresentationEnabled,
        // This dispatch's tenant identity, when the app sent one. Absent for
        // every single-tenant install, which keeps the shipped tile exactly as
        // it was.
        {
          image: spec.botImage ?? null,
          // A dispatched name equal to this box's own default is not a
          // rename — an env-white-labelled install must keep its shipped tile.
          name: spec.botName === BOT_NAME ? null : spec.botName,
          product: spec.brandName === BRAND_NAME ? null : spec.brandName,
          byline: spec.byline,
        },
        cameraIdleFpsFor(spec.platform),
      );
    }

    // Listen only once the stack is complete, so an unwind can never race an
    // acquisition still in flight. An abort raised *during* setup won't fire a
    // listener attached after the fact (AbortSignal doesn't replay), so it needs
    // the explicit check — otherwise a cancelled bot would still go on to join.
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      await cleanup();
      return;
    }

    const page = await context.newPage();
    if (zoomSignedIn) markZoomSignedIn(page);
    if (teamsSignedIn) markTeamsSignedIn(page);
    // The initial about:blank tab has done its job: the camera's init script
    // is on the context, which the meeting page above already has, so closing
    // the tab only frees its renderer (#1462).
    const blankTabs = await closeIdleBlankPages(context, page);
    if (blankTabs > 0) console.log(`[${spec.botId}] closed ${blankTabs} idle about:blank tab(s)`);

    // A renderer crash or a vanished browser ends the call the way a closed
    // page does in autoLeaveWatcher: stop the loop, then the normal end path
    // flushes what was transcribed. Until the loop exists the loss is only
    // remembered; it is acted on the moment the loop starts. Our own teardown
    // is never a loss: `closing` is set before it starts, and the listeners are
    // detached before context.close().
    let pageLost: PageLoss | null = null;
    let endCallOnPageLoss = (): void => {};
    teardown.push(
      watchPageLoss(page, context, (why) => {
        if (closing) return;
        pageLost = why;
        console.warn(`[${spec.botId}] meeting page lost (${why}); ending the call`);
        endCallOnPageLoss();
      }),
    );

    // Meet's answer to this browser's device registration, for the terminal
    // status to carry: on a refused join it is the one number that says
    // whether Google took the bot for a bot. join/meet.ts logs and quotes the
    // same answer; this second listener is as passive as that one. The first
    // answer is the one a join is judged on, unless it could not be read.
    if (spec.platform === "google_meet") {
      let device: MeetDeviceSnapshot | null = null;
      watchMeetDevice(page, ({ status, flag }) => {
        if (device && device.flag !== null) return;
        device = { httpStatus: status, flag };
        cb.detail?.({ meetDevice: device });
      });
    }

    // Register the Meet receiver hook BEFORE meet.join() performs its first
    // page.goto; Meet creates its RTCPeerConnections during navigation. The
    // Phase-0 probe remains an operator diagnostic and is mutually exclusive
    // with the production capture so two constructor proxies never compete.
    if (spec.platform === "google_meet") {
      if (config.csrcProbeEnabled) {
        csrcProbe = await installMeetCsrcProbe(page, { botId: spec.botId });
        teardown.push(() => csrcProbe?.stop());
      } else {
        csrcSpeaker = createCsrcSpeaker();
        if (config.protoIdentityEnabled) {
          // Phase 4: deterministic identity from Meet's protobuf announcements.
          // Advisory like every lane — install failure logs and continues.
          protoSpeaker = createProtoSpeaker();
          const protoIdentity = await installMeetProtoIdentity(page, {
            onSnapshot: (snapshot) => {
              protoSpeaker?.observeSnapshot(snapshot);
              // Local-canary decode forensics: raw payloads land in debugDir
              // (never logs — they contain roster names).
              if (config.protoDebugEnabled && (snapshot.debugRaw || snapshot.debugInflated)) {
                void writeFile(
                  joinPath(config.debugDir, `proto-raw-${spec.botId}.json`),
                  JSON.stringify(
                    { debugRaw: snapshot.debugRaw ?? [], debugInflated: snapshot.debugInflated ?? [] },
                    null,
                    2
                  )
                ).catch(() => {});
              }
            },
            warn: (message) => console.warn(`[${spec.botId}] ${message}`),
            ...(config.protoDebugEnabled ? { debugRawSamples: 4 } : {}),
          });
          teardown.push(() => protoIdentity.stop());
          // Count-only diagnostics (never names/ids): zero announcedStreams
          // after a full call means the protobuf schema drifted — fail loudly.
          teardown.push(() => {
            if (!protoSpeaker) return;
            console.log(
              `[${spec.botId}] proto-identity ${JSON.stringify(protoSpeaker.diagnostics())}`,
            );
          });
        }
        // Phase 3: per-participant audio demux. Requires proto identity to
        // route frames — without it every frame would drop as unannounced, so
        // the lane simply isn't started (validateConfig flags the pairing).
        // Advisory end to end: any failure here logs and the chunked path
        // continues untouched. Installed BEFORE the capture so the page tap
        // global exists when the capture announces its first receiver.
        if (config.participantAudioEnabled && protoSpeaker) {
          // One transcript from two lanes: the merger holds each mixed chunk
          // until the lane utterances touching it settle, then emits the lane's
          // per-person lines in place of the mixed words they cover.
          const merger = createTranscriptMerger({
            emit: sttSink,
            captureStartMs: audio.captureStartMs,
          });
          try {
            const laneCaptions = captionLane;
            const lane = await startParticipantAudioLane({
              token: randomUUID(),
              // Meet's captions first: an utterance they carry is not transcribed.
              ...(laneCaptions ? { captionsCover: (a: number, b: number) => laneCaptions.covers(a, b) } : {}),
              identity: protoSpeaker,
              transcribe: getTranscriber(),
              sink: merger,
              captureStartMs: audio.captureStartMs,
              sttConcurrency: config.demux.sttConcurrency,
              utterance: config.demux,
              warn: (message) => console.warn(`[${spec.botId}] ${message}`),
            });
            audioLane = lane;
            transcriptMerger = merger;
            // Diagnostics pushed BEFORE stop so LIFO runs stop() first and the
            // one count-only line prints final numbers.
            teardown.push(() => {
              console.log(
                `[${spec.botId}] participant-audio ${JSON.stringify(lane.diagnostics())}`
              );
              console.log(
                `[${spec.botId}] transcript-merge ${JSON.stringify(merger.diagnostics())}`
              );
            });
            // Bounded like beforeFinalFlush's stop. Teardown can get here
            // first (an abort, or a final flush still waiting on STT), and the
            // transcript drain's deadline is already running by then.
            teardown.push(() => withTimeout(lane.stop(), LANE_STOP_MS));
            const demuxTap = await installMeetAudioDemux(page, {
              wsUrl: lane.wsUrl,
              warn: (message) => console.warn(`[${spec.botId}] ${message}`),
            });
            teardown.push(() => demuxTap.stop());
          } catch (err) {
            console.warn(
              `[${spec.botId}] participant-audio lane unavailable; chunked path continues:`,
              err instanceof Error ? err.message : err
            );
            audioLane = null;
            // Nothing will ever claim through it; release its timer.
            void merger.flush();
          }
        }
        if (config.csrcTraceEnabled) {
          let traceSetupFailed = false;
          try {
            csrcTrace = createCsrcTopologyTrace({
              enabled: true,
              traceDir: joinPath(
                config.debugDir,
                CSRC_TRACE_DIRECTORY,
              ),
            });
          } catch {
            // A diagnostic must never prevent the production capture/model from
            // starting. The fixed trace directory contains enough evidence for
            // an operator to distinguish an existing one-shot claim.
            traceSetupFailed = true;
            console.warn(
              `[${spec.botId}] CSRC topology trace unavailable; attribution continues`,
            );
          }
          if (!csrcTrace && !traceSetupFailed) {
            console.warn(
              `[${spec.botId}] CSRC topology trace not armed; one-shot claim already exists`,
            );
          }
          if (csrcTrace) {
            // Pushed before capture so LIFO teardown drains the page binding
            // first, then seals the complete event prefix.
            teardown.push(() => {
              try {
                csrcTrace?.finish(Date.now());
              } catch {
                /* tracing is advisory */
              }
            });
          }
        }
        csrcCapture = await installMeetCsrcCapture(page, {
          onBatch: (batch) => {
            // Trace first so its event order is identical to what the model saw.
            // Keep the calls isolated: trace I/O can never suppress attribution.
            try {
              csrcTrace?.recordBatch(batch);
            } catch {
              /* tracing is advisory */
            }
            csrcSpeaker?.ingest(batch);
            protoSpeaker?.observeBatch(batch);
          },
          // The capture emits bounded, count-only health messages. Prefix with
          // the bot id, never a meeting URL, name, receiver id or raw CSRC.
          warn: (message) => console.warn(`[${spec.botId}] ${message}`),
        });
        teardown.push(() => csrcCapture?.stop());
      }
    }

    await cb.status("joining");
    try {
      // Report intermediate join progress (e.g. waiting for host admission) live.
      // Awaited inside join so progress can't arrive after the in_call status.
      // The signal lets a cancelled join bail out of its own loop, rather than
      // polling a page cleanup() is concurrently closing until its own deadline.
      await mod.join(page, spec, (s) => cb.status(s), signal);
    } catch (err) {
      await captureJoinFailure(page, spec.botId, signal);
      throw err;
    }
    if (signal.aborted) return;
    await cb.status("in_call");

    // What Meet's video costs this bot (#1462/#1463), read twice: ~60 s after
    // admission, once the receive-resolution choice below has settled, and
    // from the final in-call state. The counters are cumulative (a connection
    // Meet closed keeps what it last reported), so the gap between the two
    // lines is the call's steady state; a call Meet ended reads `final-ended`.
    // Best-effort and numbers only; no line when the CSRC capture is not
    // installed.
    const logMeetVideo = async (when: "60s" | "final"): Promise<void> => {
      const stats = await readMeetVideoStats(page);
      if (stats) console.log(formatMeetVideoLine(spec.botId, meetVideoReadLabel(when, stats), stats));
    };
    const meetVideoTimer =
      spec.platform === "google_meet"
        ? setTimeout(() => {
            if (!closing && !signal.aborted) void logMeetVideo("60s");
          }, MEET_VIDEO_FIRST_READ_MS)
        : undefined;
    let meetVideoFinal: Promise<void> | null = null;
    const logFinalMeetVideo = (): Promise<void> => {
      clearTimeout(meetVideoTimer);
      if (spec.platform !== "google_meet") return Promise.resolve();
      meetVideoFinal ??= logMeetVideo("final");
      return meetVideoFinal;
    };

    // Both guest platforms run the strict camera lifecycle, and both are
    // verified against live meetings rather than in CI — so log what the tile
    // actually did on each of them, not only on Teams.
    if (config.cameraEnabled && spec.platform === "google_meet") {
      await ensureMeetCameraOn(page, spec.botId);
    }
    if (config.cameraEnabled && spec.platform === "teams") {
      // Background: it waits for Teams to settle, and nothing else waits on it.
      void ensureTeamsCameraSending(page, spec.botId, signal).catch(() => {});
    }
    if (config.cameraEnabled) {
      const camera = await readVirtualCameraDiagnostics(page);
      const sender = await readVirtualCameraSenderDiagnostics(page);
      console.log(
        `[${spec.botId}] ${spec.platform} virtual-camera ${JSON.stringify({
          camera: camera ?? { version: 1, available: false },
          sender: sender ?? { available: false },
        })}`,
      );
    }
    // "recording" is emitted further down, only AFTER startScreenRecording()
    // actually spawns ffmpeg. Emitting it here — seconds before the recorder
    // exists (the chat greeting below sleeps 2–6s first) — showed the app's
    // red REC badge while nothing was being captured, and pinned a lying
    // status if the recorder then failed to start. The badge must track the
    // recorder, not the intent to record.

    // The tile's beat, on demand. Two callers share this one push: the gated
    // "@arctic beat" chat verb below, and POST /debug/camera-beat via the
    // handle (wired further down). Bounded like pushRecState — page.evaluate
    // can hang on a wedged page, and neither the chat loop nor an operator's
    // HTTP request may hang with it. Both fire a STING, the same kind the
    // 10-minute timer plays, so a debug trigger shows what a real call gets.
    const pushBeat = (kind: "join" | "sting"): Promise<boolean> =>
      withTimeoutResult(pushCameraBeat(page, kind), 2000, false);
    const beatVerb = createBeatVerb({
      // The ONE place "does this verb exist here" is decided: a camera-off box
      // has no tile to morph, so the verb doesn't exist there either and reads
      // as an unknown command. Live or not, it is never listed in help or the
      // greeting (UNADVERTISED_VERBS) — enabling is not advertising.
      enabled: config.cameraEnabled && config.cameraChatBeatEnabled,
      fireBeat: pushBeat,
    });

    // Greet + advertise commands the moment the bot lands in the call, so
    // participants discover "@arctic ..." without having to be told out-of-band.
    // Best-effort by design: a locked-down / unreadable chat panel must not end
    // the meeting; transcription and auto-leave proceed either way.
    //
    // Small pre-wait: Meet's toolbar animates in for ~1–2s after the join lands,
    // and openChatPanel needs it visible to click the toggle. Log both branches
    // so a live run confirms whether the greeting actually made it out.
    // The recording notice (ARC-75) goes first, as its own message, and the
    // greeting only after it has landed — so a chat that shows the greeting
    // has shown the notice. Same best-effort posture: a host-locked chat
    // gets neither, and the call goes on — but the app is told, so the
    // meeting's owner can say it out loud instead.
    const notice = buildRecordingNotice(spec.recordingNotice, spec.brandName);
    let noticeSent = !notice;
    if (mod.sendChat) {
      // Meet's in-call UI (toolbar, sidebar, chat handlers) loads async after
      // admission — the first attempt at 2s often races that mount. Retry
      // once after another ~4s if the first send doesn't land. Longer waits
      // exist but this is a delay before the greeting appears in chat; more
      // than ~10s starts feeling like the bot missed the moment entirely.
      const attempts = [2000, 4000];
      for (let i = 0; i < attempts.length; i++) {
        await sleep(attempts[i], signal);
        if (signal.aborted) break;
        try {
          if (!noticeSent) {
            noticeSent = await mod.sendChat(page, notice);
            if (noticeSent) {
              console.log(`[${spec.botId}] recording notice posted (attempt ${i + 1})`);
            } else {
              if (i === attempts.length - 1) {
                console.warn(
                  `[${spec.botId}] recording notice NOT delivered after ${attempts.length} attempts (chat unavailable)`
                );
              }
              continue;
            }
          }
          const greeting = buildTenantGreeting(config.recordVideo, spec.brandName, handleForBrand(spec.brandName));
          const sent = await mod.sendChat(page, greeting);
          if (sent) {
            console.log(`[${spec.botId}] chat greeting posted (attempt ${i + 1})`);
            // Whatever the owner parked for this call, as its own message so it
            // reads as content rather than a footnote on the greeting. Same
            // best-effort posture: a chat that swallows it must not end the
            // meeting, and it is only ever posted after the greeting landed.
            const reminderPost = buildReminderPost(spec.reminders ?? []);
            if (reminderPost) {
              try {
                const posted = await mod.sendChat(page, reminderPost);
                console.log(
                  `[${spec.botId}] ${spec.reminders?.length} reminder(s) ${posted ? "posted" : "not delivered"}`
                );
              } catch (err) {
                console.warn(
                  `[${spec.botId}] reminder post failed:`,
                  err instanceof Error ? err.message : err
                );
              }
            }
            break;
          }
          if (i === attempts.length - 1) {
            console.warn(`[${spec.botId}] chat greeting not delivered after ${attempts.length} attempts (chat unavailable)`);
          }
        } catch (err) {
          console.warn(
            `[${spec.botId}] chat greeting attempt ${i + 1} failed:`,
            err instanceof Error ? err.message : err
          );
        }
      }
    }
    if (notice && !signal.aborted) await cb.notice?.(noticeSent).catch(() => {});

    // Bounded tile-state push: page.evaluate can hang on a wedged page, and
    // two callers below sit on shutdown paths — the cosmetic tile update must
    // never stall the recorder or teardown beyond 500ms.
    const pushRecState = (recording: boolean): Promise<unknown> =>
      Promise.race([
        pushCameraState(page, { recording }),
        new Promise((r) => setTimeout(r, 500)),
      ]);

    // Open a fresh recording segment: a new id, its own mp4, its own start clock.
    // Callers own the "already recording" guard (this always starts a new one).
    const beginSegment = (): void => {
      const id = newRecordingId();
      recording = startScreenRecording(spec.botId, config.meetingDisplay, audio.sinkName, id);
      currentSegment = { id, startedAt: Date.now() };
      everStarted = true;
      // Reflect on the camera tile (● REC). Fire-and-forget: the tile is
      // cosmetic and must never delay or fail the recorder itself.
      void pushRecState(true);
    };

    // Stop the running segment and finalize its mp4 to disk, WITHOUT publishing.
    // Returns the segment + its finalized file (or null if nothing was running or
    // nothing usable was written). Nulls out the current-segment state so the
    // teardown closure below and a racing stop() both see "no live recorder".
    const finalizeSegment = async (): Promise<{
      seg: { id: string; startedAt: number };
      finalized: RecordingResult;
    } | null> => {
      if (!recording || !currentSegment) return null;
      const rec = recording;
      const seg = currentSegment;
      recording = null;
      currentSegment = null;
      // Awaited (bounded) so the tile's REC clears before ffmpeg finalization
      // starts, without a wedged page ever stalling the stop path.
      await pushRecState(false);
      const finalized = await rec.stop().catch(() => null);
      return finalized ? { seg, finalized } : null;
    };

    // Publish ONE finalized segment to the app as its own recording (keyed by
    // recordingId + startedAt so the app lists them in order, and one that
    // arrives twice dedups).
    const publishSegment = async (
      seg: { id: string; startedAt: number },
      finalized: RecordingResult,
    ): Promise<void> => {
      const durationSec = Math.max(1, Math.round((Date.now() - seg.startedAt) / 1000));
      await cb
        .recording({
          recordingId: finalized.recordingId,
          startedAt: new Date(seg.startedAt).toISOString(),
          durationSec,
          sizeBytes: finalized.sizeBytes,
        })
        .catch(() => {});
    };

    // Mid-call stop: finalize + publish immediately so the user sees the segment
    // in the app right away, without waiting for the meeting to end. Each stop
    // publishes exactly its own segment, so a call's recordings never overwrite
    // or shadow each other. Never throws.
    const stopAndPublishSegment = async (): Promise<void> => {
      const pending = await finalizeSegment();
      if (pending) await publishSegment(pending.seg, pending.finalized);
    };

    // ONE teardown entry, above context.close() in the stack so it unwinds first:
    // ffmpeg has to finalize while Chromium is still showing the call, or the last
    // frames are a blank display. It stops whichever segment is running at the
    // time (mutable `recording`); a segment already stopped-and-published via chat
    // leaves `recording === null`, so this is a no-op for it. Pushed once, up
    // front, so a chat-only first start (BOT_RECORD_VIDEO off) is covered too.
    teardown.push(async () => {
      // Clear the tile's ● REC BEFORE finalizing: ffmpeg can take seconds and
      // Chromium is still visible for that window, so the push is awaited (a
      // discarded promise loses that race) — bounded, so a hung page can't
      // stall teardown. Page may already be closed; pushCameraState swallows it.
      await pushRecState(false);
      await recording?.stop().catch(() => {});
    });

    // Less participant video while nothing records it (#1463): Meet's receive
    // resolution, or Teams' and Zoom's hidden tiles. Meet keeps the choice in
    // the profile every bot shares (and a Connect re-auth publishes), so the
    // profile carries a marker while it may hold Audio only (rememberAudioOnly).
    // The control exists when this call could apply audio-only, or when the
    // marker says an earlier call could not put Auto back (Meet ended that
    // call under the bot, or the bot died); otherwise a default box keeps its
    // chat and roster loops unlocked. Applied once below, after captions;
    // restored by start() further down and before leaving.
    const carriedAudioOnly = spec.platform === "google_meet" && profileMayBeAudioOnly(config.profileDir);
    const receiveVideoGate = () =>
      shouldReceiveAudioOnly({
        platform: spec.platform,
        enabled: videoSaverEnabled(spec.platform, config),
        recordVideo: config.recordVideo,
        recording: recording !== null || everStarted,
      });
    const receiveVideo: ReceiveVideoControl | null =
      mod.setReceiveVideo && (receiveVideoGate() || carriedAudioOnly)
        ? createReceiveVideoControl({
            botId: spec.botId,
            set: (mode) => mod.setReceiveVideo!(page, mode),
            // Read on the apply's turn. Never on a call that is ending: an
            // abort during captions starts teardown while this flow carries
            // on, and Audio only clicked then would outlive the page.
            allowed: () => receiveVideoGate() && !closing && !signal.aborted && !loop.signal.aborted,
            carried: carriedAudioOnly,
            // Only Meet's choice outlives the page, in the shared profile.
            remember:
              spec.platform === "google_meet"
                ? (mayBeAudioOnly) => rememberAudioOnly(config.profileDir, mayBeAudioOnly)
                : undefined,
          })
        : null;
    const pageMod = receiveVideo ? lockPageDrivers(mod, receiveVideo.withPage) : mod;
    // The setting on with BOT_RECORD_VIDEO also on is a quiet no-op otherwise:
    // say so, so an operator can tell it from a click-through that broke.
    if (mod.setReceiveVideo && videoSaverEnabled(spec.platform, config) && config.recordVideo) {
      console.log(
        formatReceiveVideoLine(spec.botId, "join", { mode: "audio-only", outcome: "skipped-recording", ms: 0 }),
      );
    }
    // The backstop for abort and error paths, which never reach the explicit
    // calls near the end (both are memoized, so on the normal path this is a
    // no-op). It sits above context.close() in the stack, so the page is
    // still in the call: video first, then Auto back.
    teardown.push(async () => {
      await logFinalMeetVideo();
      await receiveVideo?.restore("leave");
    });
    // A carried profile this call will not apply audio-only to gets Auto back
    // now, before anything records (BOT_RECORD_VIDEO starts just below).
    if (receiveVideo && carriedAudioOnly && !receiveVideoGate()) {
      await receiveVideo.restore("carried");
    }

    // Optional Loom-style screen recording: grab the display + call audio into an
    // MP4 for the whole call. Gated by BOT_RECORD_VIDEO by default; the
    // recordingController below also lets a chat participant toggle it live
    // (@arctic stop recording / start recording).
    if (config.recordVideo) {
      beginSegment();
      // NOW it's true — the recorder is running. This is the only auto-start
      // path that reports "recording"; a start failure above throws before we
      // ever claim it (chat-start has its own truthful emission).
      await cb.status("recording").catch(() => {});
    }

    // Recording state exposed to chat commands + the UI toggle. The controller
    // mediates the ffmpeg lifecycle so chatCommands.ts stays pure. Every start
    // opens a NEW segment (its own file); every stop finalizes and publishes that
    // segment immediately, so the user sees each recording in the app right away
    // — no waiting for the meeting to end, and no segment ever overwrites another.
    const rec: RecordingController = {
      state: () => {
        if (recording) return "recording";
        // everStarted distinguishes "recorded then stopped" from "never recorded".
        return everStarted ? "stopped" : "off";
      },
      async start() {
        if (recording) {
          return { ok: false, note: "🔴 Already recording." };
        }
        // Recording wins (#1463): no audio-only apply from here on, and a call
        // on audio-only gets Auto back before the first frame. Bounded by
        // RECORDING_RESTORE_MS, under the app button's own timeout, and a
        // restore that fails or runs out of time never stops the recording;
        // whatever is still audio-only is restored again before leaving.
        // Without audio-only nothing is awaited, so this stays the
        // synchronous start it always was.
        const restoring = receiveVideo?.forRecording();
        if (restoring) {
          await restoring;
          // A second start (chat and the app button) may have won meanwhile.
          if (recording) return { ok: false, note: "🔴 Already recording." };
        }
        try {
          beginSegment();
          await cb.status("recording").catch(() => {});
          console.log(`[${spec.botId}] recording started (new segment)`);
          return { ok: true, note: "🔴 Recording started." };
        } catch (err) {
          console.warn(
            `[${spec.botId}] chat-start recording failed:`,
            err instanceof Error ? err.message : err
          );
          return {
            ok: false,
            note: "Sorry, I couldn't start recording. The transcript is still going.",
          };
        }
      },
      async stop() {
        if (!recording) {
          return {
            ok: false,
            note: everStarted
              ? "Recording is already stopped for this call."
              : "Recording is off for this call: nothing to stop.",
          };
        }
        await stopAndPublishSegment();
        await cb.status("in_call").catch(() => {});
        console.log(`[${spec.botId}] recording stopped (segment saved)`);
        return {
          ok: true,
          note: "⏹️ Recording stopped. The transcript keeps going: the video so far is saved.",
        };
      },
    };

    // Hand the recorder toggle up to the orchestrator so an app request
    // (POST /bots/:id/recording, driven by the UI's start/stop button) can
    // control it — the same rec.start()/stop() the Arctic chat commands use.
    // Available only now that we're in-call and `rec` exists; before this the
    // handle has no controlRecording and the endpoint 409s.
    cb.onRecordingControl?.(async (action) => {
      const res = action === "start" ? await rec.start() : await rec.stop();
      return { ...res, state: rec.state() };
    });

    // Same handoff for the tile's beat trigger — it lets POST /debug/camera-beat
    // replay the motion without waiting out the sting timer. Only when there is
    // a tile at all; on a camera-off box the handle keeps no beat and the
    // endpoint simply doesn't count this meeting.
    if (config.cameraEnabled) cb.onCameraBeat?.(pushBeat);

    // The targeted presentation control, on the boxes that enable it. Bounded
    // like every other page call from here — but NOT swallowed: unlike a beat,
    // an operator is waiting to be told whether a clip is about to play in
    // front of their meeting, so both halves report what the page said.
    if (config.cameraEnabled && config.cameraPresentationEnabled) {
      cb.onCameraPresent?.({
        register: (p) => pushCameraPresentation(page, p),
        present: (id) => pushCameraPresent(page, id),
      });
    }

    // The join beat: the tile's one scripted moment, played now that admission
    // is confirmed and the greeting has landed. Fire-and-forget on purpose —
    // it is a flourish, and nothing below it (least of all the recorder) may
    // wait on a page.evaluate. The page itself declines if it can't play.
    if (config.cameraEnabled) void pushCameraBeat(page, "join");

    // Run transcription + an auto-leave watcher until stop or the call empties.
    const loop = new AbortController();
    const stopLoop = () => loop.abort();
    // Why the call ended, for "done" to report. The first cause wins: a Stop
    // that lands while the bot is already leaving an empty room changes
    // nothing about why it left.
    let endReason: EndReason | null = null;
    const endCall = (why: EndReason): void => {
      endReason ??= why;
      stopLoop();
    };
    signal.addEventListener("abort", () => endCall("stopped"), { once: true });
    // An abort raised before this listener existed does not replay; without
    // this the closing page would end the loop and be reported as page_lost.
    if (signal.aborted) endCall("stopped");
    // A rejection anywhere below must stop speaker/roster/chat timers before
    // capture drains and the topology trace is sealed. On the normal path the
    // explicit loop.abort() below makes this teardown entry an idempotent no-op.
    teardown.push(stopLoop);
    endCallOnPageLoss = () => endCall("page_lost");
    if (pageLost) endCall("page_lost");

    // Turn on Meet's live captions — they carry the real speaker name, which the
    // tracker reads for attribution (Google's own diarization, immune to Meet's
    // obfuscated class names). Best-effort (the impl swallows its own errors);
    // a failure just leaves activeSpeaker on its tile fallback. Once, up front,
    // on the locked module: a recording asked for while captions are coming
    // up restores Auto through Settings, and captions click and press keys.
    await pageMod.enableCaptions?.(page);

    // Audio only (#1463), once, before the tracker and the chat and roster
    // loops start, so nothing else is driving the page while it clicks through
    // Settings. The gate is read again on its turn: a recording asked for in
    // the meantime wins, and a call already ending (abort, page lost) never
    // applies. Bounded; it never re-applies after a restore.
    await receiveVideo?.apply();

    // Poll the meeting UI's active-speaker signal (~1-2 Hz) so each 15s chunk
    // can be attributed to whoever actually dominated it (not whoever was
    // speaking at the instant the chunk finished). Same lifetime as the loop.
    // `onStuck` fires once if ~25s pass with no speaker resolved at all — logs
    // WHY (region/badge/tile counts) and re-tries captions, so a stale Meet
    // selector surfaces as a clear log line instead of a call full of "Speaker".
    const speakerTracker = startSpeakerTracker({
      page,
      mod,
      signal: loop.signal,
      ...(csrcSpeaker ? { csrc: csrcSpeaker } : {}),
      ...(protoSpeaker ? { proto: protoSpeaker } : {}),
      ...(csrcTrace
        ? {
            onDomObservation: (observation) =>
              csrcTrace?.recordDom(observation),
            onAttributionQuery: (startMs: number, endMs: number) =>
              csrcTrace?.recordQuery(startMs, endMs),
          }
        : {}),
      onStuck: () => diagnoseSpeakerAttribution(page, pageMod, spec.botId, spec.platform),
      // Teams and Zoom have only the DOM lane, so its cadence is their word
      // resolution: at 1 Hz most words carry no reading and inherit the last
      // one. Meet's identity comes from the proto and CSRC lanes, and the CSRC
      // model's DOM evidence is tuned to the default cadence, so it keeps it.
      ...(spec.platform === "google_meet"
        ? {}
        : { intervalMs: DOM_ONLY_SPEAKER_POLL_MS, stuckAfter: 50 }),
    });

    if (captionLane && pageMod.readCaptions) {
      const readCaptions = pageMod.readCaptions.bind(pageMod);
      const read = pageMod.enableCaptions
        ? keepCaptionsOn(() => readCaptions(page), {
            enable: () => pageMod.enableCaptions!(page),
            log: (msg) => console.log(`[${spec.botId}] ${msg}`),
          })
        : () => readCaptions(page);
      captionLane.start(read, loop.signal);
    }

    const transcription = runTranscriptionLoop({
      chunkDir: audio.chunkDir,
      quantumSeconds: audio.quantumSeconds,
      signal: loop.signal,
      captureStartMs: audio.captureStartMs,
      attributionBetween: speakerTracker.attributionBetween,
      // Legacy single-sample fallback for the window's edges / a cold tracker.
      getSpeaker: () => mod.activeSpeaker(page),
      // Phase 3: the participant-audio lane's utterances replace the mixed
      // words inside their spans, through the merger (see merge.ts). Before
      // the final flush the lane is stopped (flush + bounded drain) so the
      // last chunks merge against settled lane results; the teardown entry
      // then reuses the same memoized stop.
      // Runs once, between the watch loop ending and the final flush.
      // Finalizing the recorder here is what makes the LAST chunk readable:
      // ffmpeg's segment muxer patches a wav's header only on close, so a
      // flush that races it hands STT a half-written file ("Invalid data
      // found when processing input") and the closing seconds of the meeting
      // go missing. audio.stop() would also delete the chunk dir, so it stays
      // in teardown — this only closes the file.
      beforeFinalFlush: async () => {
        await withTimeout(audio.finalize(), FINALIZE_RECORDER_MS).catch(() => {});
        if (audioLane) await withTimeout(audioLane.stop(), LANE_STOP_MS).catch(() => {});
      },
      ...(transcriptMerger ? { merger: transcriptMerger } : {}),
      // A failed chunk's retries stop at the drain deadline, which only
      // exists once cleanup has begun.
      drainDeadline: () => drainDeadline,
      onChunkOutcome: (outcome) => {
        if (outcome === "speech") health.speech += 1;
        else if (outcome === "no_speech") health.noSpeech += 1;
        else if (outcome === "silence") health.silence += 1;
        else health.lost += 1;
      },
      // Meet's captions first: a unit they carry is not sent to STT at all.
      ...(captionLane
        ? { captionsCover: (a: number, b: number, w: string) => captionLane!.coversUnit(a, b, w) }
        : {}),
      onSegment: sttSink,
    });
    transcriptionSettled = transcription;

    // In-meeting Arctic chat commands. A side activity like the recording
    // below, not a life-cycle determinant like transcription/auto-leave, so it
    // stays out of the race: its own hang or early exit must never end the call.
    const chatCommands = runChatCommandLoop({
      page,
      mod: pageMod,
      signal: loop.signal,
      runCommand: (command, arg) =>
        handleChatCommand(spec, command, arg, () => endCall("stopped"), rec, beatVerb),
      // A tenant-branded call answers to its own name as well ("@acmemeet",
      // "@acme meet"); the install's handle and aliases always work.
      triggerWords: spec.brandName ? [handleForBrand(spec.brandName), spec.brandName] : [],
      // Persist ordinary participant chat into the meeting record (#502).
      // Fire-and-forget: cb.chat never rejects (a failed POST is logged),
      // and chat must never gate the call lifecycle.
      onChat: (msg) =>
        void cb.chat({
          // The module's dedup key embeds the full line text — hash it down to
          // a short stable id so the app's (meeting_id, msg_id) key stays
          // bounded while a line reported twice still collides.
          id: `chat_${createHash("sha256").update(msg.id).digest("hex").slice(0, 16)}`,
          // "participant" is readChat's placeholder for an unattributed line,
          // not a name — the app stores those senderless.
          ...(msg.sender && msg.sender !== "participant" ? { sender: msg.sender } : {}),
          text: msg.text,
          at: msg.at ?? new Date().toISOString(),
        }),
    });

    // Periodic roster scrape — reports newly-seen names to the app so it can
    // reconcile them against `invitedAttendees` and auto-seed speaker labels.
    // Same lifetime as transcription: aborted when the meeting ends. Never
    // throws (see enumerateParticipantsLoop); a failed scrape just returns [].
    const rosterLoop = enumerateParticipantsLoop({
      page,
      mod: pageMod,
      signal: loop.signal,
      botId: spec.botId,
      selfName: [...SELF_NAMES, spec.botName],
      onNames: (info) => cb.participants(info),
    });

    // A bot that is first in posts the recording notice to an empty room, and
    // the people who arrive later never see it. Post it once more when the
    // first of them does. Fire-and-forget, through the page lock like any
    // other chat send; it must never hold up the watcher.
    const repostNotice = (): void => {
      if (!notice || !noticeSent || !pageMod.sendChat) return;
      void pageMod.sendChat(page, notice).then(
        (sent) =>
          console.log(`[${spec.botId}] recording notice re-posted for the first arrival (${sent ? "delivered" : "not delivered"})`),
        () => {},
      );
    };

    await Promise.race([transcription, autoLeaveWatcher(page, mod, loop.signal, endCall, repostNotice)]);
    loop.abort();
    // Capture the final in-call state before leave() can navigate to Meet's end
    // screen. The teardown entry is intentionally retained as an idempotent
    // backstop for abort/error paths.
    await csrcProbe?.stop();
    await logFinalMeetVideo();
    // Snapshot the final screen (why the call ended) for diagnosis, then tear down
    // with hard timeouts so a stalled transcription/cleanup can never hang the
    // worker — a hung worker would hold its concurrency slot indefinitely.
    await captureDebugShot(page, `${spec.botId}-end`).catch(() => {});
    // A short head start while still in the call. Whatever is left drains
    // after leave(), in audio.stop()'s teardown entry, so the bot never
    // lingers in the meeting for its own transcript.
    await withTimeout(transcription.catch(() => {}), 15_000);
    await withTimeout(chatCommands.catch(() => {}), 5_000);
    // Final roster scrape — catches late-joiners who arrived between the last
    // interval tick and the call ending. Bounded so a wedged panel can't stall
    // teardown. The loop's own abort has already fired; we call the reader
    // directly, and its inner rescue-all returns [] on any error. Locked: on
    // an abort, teardown's Auto restore is already clicking through Settings,
    // and a scrape outliving its bound still runs ahead of the restore below.
    await withTimeout(
      finalRosterScrape(page, pageMod, spec.botId, [...SELF_NAMES, spec.botName], cb.participants).catch(() => {}),
      5_000,
    );
    await withTimeout(rosterLoop.catch(() => {}), 2_000);
    // Auto back before leave(), which lands on Meet's end screen where there
    // is no Settings to open; every loop that drives the page is done by now,
    // or queued ahead of this on the page lock.
    // A call Meet ended under the bot (host ended it, bot removed) is on that
    // screen already, so this cannot confirm Auto: the profile's marker stays
    // and the next Meet call on this replica restores it.
    await receiveVideo?.restore("leave");
    // Stop the page sampler before leave/context teardown, then write exactly
    // one count-only lane summary. This makes DOM fallback visible in normal
    // calls without logging participant names, CSRCs or meeting data.
    await csrcCapture?.stop();
    // Serialize explicitly: Node's default object formatter collapses the
    // nested shared-learning rejection counters to "[Object]" in Docker logs.
    // The diagnostics contract is numeric/count-only, so one JSON line remains
    // privacy-safe while making every conservative gate observable.
    const diagnosticsAtMs = Date.now();
    const speakerDiagnostics =
      speakerTracker.diagnostics(diagnosticsAtMs);
    try {
      csrcTrace?.finish(diagnosticsAtMs, speakerDiagnostics);
    } catch {
      /* tracing is advisory */
    }
    console.log(
      `[${spec.botId}] speaker attribution health ` +
        JSON.stringify(speakerDiagnostics),
    );
    // Finalize the still-running segment (if any) while Chromium is still up, so
    // its last frames aren't a blank display, THEN tear down, THEN publish — the
    // publish is a network POST and must not delay releasing the browser/display.
    // Segments the user already stopped mid-call published themselves at stop
    // time; this only handles the final one left rolling when the call ended.
    const pendingFinal = await finalizeSegment();
    // Cleanup includes the transcript drain (it gives up FINAL_DRAIN_MS after
    // cleanup began), so "done", which starts the notes, goes out only once
    // the last lines have.
    await withTimeout(cleanup(page), FINAL_DRAIN_MS + 20_000);
    if (pendingFinal) await publishSegment(pendingFinal.seg, pendingFinal.finalized);
    if (endReason) cb.detail?.({ endReason });
    await cb.status("done");
  } catch (err) {
    await cleanup();
    throw err;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Called once per call if ~25s elapse with no speaker ever resolved — i.e. every
 * transcript line is heading for the "Speaker" fallback. Logs COUNTS ONLY (never
 * names) explaining which layer missed: no caption region means captions never
 * came up; badges=0 with a region means Meet renamed the speaker badge; tiles=0
 * means the participant-tile selector is stale. Then it re-tries enableCaptions,
 * since the most common cause is captions simply never turning on. Best-effort.
 */
async function diagnoseSpeakerAttribution(
  page: Page,
  mod: JoinModule,
  botId: string,
  platform: BotSpec["platform"]
): Promise<void> {
  try {
    const read = await mod.speakerDiagnostics?.(page).catch(() => null);
    // Name the file a maintainer actually has to open for THIS platform.
    const selectorHome =
      platform === "zoom"
        ? "Zoom may have renamed the caption author (zoomSpeaker.ts ZOOM_SPEAKER_SELECTORS)."
        : platform === "teams"
          ? "Teams may have renamed the caption author (teamsSpeaker.ts TEAMS_SPEAKER_SELECTORS)."
          : "Meet may have renamed the caption speaker badge (meetSpeaker.ts SPEAKER_SELECTORS).";
    console.warn(
      `[${botId}] speaker attribution stuck (~25s, no speaker) → every line will read "Speaker". ` +
        (read
          ? `captionRegion=${read.regionFound} badges=${read.badgeCount} tiles=${read.tileCount} ` +
            `rosterNames=${read.rosterNameCount} lastStrategy=${read.strategy}. ` +
            (!read.regionFound
              ? "No caption region: captions likely never enabled; re-trying."
              : read.badgeCount === 0
                ? `Region but no badges: ${selectorHome}`
                : "Badges present but unreadable: inspect the caption DOM.")
          : "speakerDiagnostics unavailable.") +
        " See the -speaker debug screenshot."
    );
    await captureDebugShot(page, `${botId}-speaker`).catch(() => {});
    // Recovery: captions failing to enable is the usual cause — try once more.
    await mod.enableCaptions?.(page).catch(() => {});
  } catch {
    /* diagnostic only — must never disturb the call */
  }
}

/**
 * Interval that scrapes the participant roster every ~30s while in-call and
 * forwards newly-seen names to the app. Fires only when the UNION of names
 * seen so far actually grew — repeat scrapes of a stable roster are silent, so
 * the app doesn't repeatedly patch the meeting doc for no change.
 *
 * Race-condition guards:
 *  - `running` flag: skip a tick when the previous scrape is still in flight,
 *    so a slow panel-open on tick N doesn't get double-launched on tick N+1
 *    (would race the panel-close). Prevents the "N-scrapes overlapping"
 *    failure that would try to open and close the same dialog simultaneously.
 *  - The reader itself is try/catch'd inside enumerateMeetParticipants and
 *    returns [] on any DOM/page error — the loop is impossible to crash.
 *  - `page.isClosed()` gate: don't try to touch a torn-down Chromium after
 *    cleanup has started.
 *  - The interval is cleared on signal.abort and again on the module exit
 *    (finally block), so the two abort paths (loop-abort and setup-error) both
 *    tear it down.
 */
function enumerateParticipantsLoop({
  page,
  mod,
  signal,
  botId,
  selfName,
  onNames,
}: {
  page: Page;
  mod: JoinModule;
  signal: AbortSignal;
  botId: string;
  /** The bot's own display name, dropped from the roster so it isn't logged as
   * an attendee (it's present for the whole call). */
  selfName: readonly string[];
  onNames: (info: ParticipantsInfo) => Promise<void>;
}): Promise<void> {
  return new Promise<void>((resolve) => {
    if (!mod.enumerateParticipants) return resolve();
    if (signal.aborted) return resolve();

    // 30s is the soft cadence — enough to catch a join/leave promptly without
    // spamming the panel open/close every few seconds.
    const PERIOD_MS = 30_000;
    // The last roster we SENT, so a stable roster stays silent but any change —
    // a join OR a leave — emits a fresh snapshot for the app to diff.
    let lastSent: string[] = [];
    let running = false;

    const tick = async () => {
      // Non-overlap guard: if a previous scrape is still in flight (roster
      // panel slow to open/close, or evaluate hanging), skip this tick rather
      // than launching a second scrape that would race the first's cleanup.
      if (running || signal.aborted || page.isClosed()) return;
      running = true;
      try {
        const present = normalizeRoster(await mod.enumerateParticipants!(page), selfName);
        // Every good scrape also feeds the module's chat-sender roster (#502),
        // change or no change — attribution wants names, not diffs.
        if (present.length > 0) mod.noteRoster?.(page, present);
        // Skip an empty scrape: the bot is always in a real roster, so empty
        // means the read failed — not that everyone left. Don't let it look
        // like a mass exit, and don't overwrite lastSent (so the next good
        // scrape re-emits). Emit only when the roster actually changed.
        if (present.length > 0 && !sameRoster(present, lastSent) && !signal.aborted) {
          lastSent = present;
          try {
            await onNames({ present, capturedAt: new Date().toISOString() });
          } catch (err) {
            // Callback POST failed — log the count only, never the names.
            console.warn(
              `[${botId}] participants callback failed:`,
              err instanceof Error ? err.message : err,
            );
          }
        }
      } catch {
        // Belt-and-braces: enumerateMeetParticipants already rescues, but a
        // future implementation might not, and the interval must not die.
      } finally {
        running = false;
      }
    };

    const timer = setInterval(() => void tick(), PERIOD_MS);
    // Fire once immediately-ish so the app sees the initial roster without
    // waiting a full period. A small delay lets Meet's roster finish
    // hydrating after the join lands.
    const first = setTimeout(() => void tick(), 5_000);

    const stop = () => {
      clearInterval(timer);
      clearTimeout(first);
      signal.removeEventListener("abort", stop);
      resolve();
    };
    signal.addEventListener("abort", stop, { once: true });
  });
}

/**
 * One-shot final roster scrape at end-of-call — catches late-joiners who
 * arrived between the last interval tick and the meeting ending. Runs after
 * the loop has been aborted, on the still-live page. Never throws.
 */
async function finalRosterScrape(
  page: Page,
  mod: JoinModule,
  botId: string,
  selfName: readonly string[],
  onNames: (info: ParticipantsInfo) => Promise<void>,
): Promise<void> {
  if (!mod.enumerateParticipants) return;
  if (page.isClosed()) return;
  try {
    const present = normalizeRoster(await mod.enumerateParticipants(page), selfName);
    if (present.length === 0) return;
    await onNames({ present, capturedAt: new Date().toISOString() });
  } catch (err) {
    console.warn(
      `[${botId}] final roster scrape failed:`,
      err instanceof Error ? err.message : err,
    );
  }
}

/** Trim, drop empties + the bot's own name, and dedupe a raw roster scrape into
 * the current present set. Case-insensitive on the self-name comparison.
 *
 * Takes every label the bot can appear under, not one: a signed-in Meet join
 * shows the Google account's name while Teams and Zoom show the typed BOT_NAME
 * (see BOT_ACCOUNT_NAME). Missing its own row is not cosmetic — the bot would
 * enter its own attendance stream and auto-leave would never fire, because the
 * roster is never empty of "other" people. */
export function normalizeRoster(names: string[], selfName: string | readonly string[]): string[] {
  const selves = new Set(
    (typeof selfName === "string" ? [selfName] : selfName)
      .map(comparableRosterName)
      .filter(Boolean),
  );
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const key = raw.trim();
    if (!key) continue;
    // Teams decorates anonymous/federated names with parenthesized identity
    // tags ("(Guest)", "(External)"). Compare the undecorated forms so the
    // bot cannot enter its own attendance stream or distort alone detection.
    if (selves.has(comparableRosterName(key))) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

function comparableRosterName(name: string): string {
  // At most 256 characters: the pattern below is quadratic on a long name.
  return name
    .slice(0, 256)
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Order-insensitive set equality of two rosters. */
function sameRoster(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  for (const x of a) if (!setB.has(x)) return false;
  return true;
}

/**
 * Leave automatically once the bot has been alone in the call for a while.
 * Exported for the vitest suite. Every pill read is logged ON CHANGE — on the
 * 2026-08-14 live call the pill was unreadable for the whole meeting, the timer
 * never armed, and the logs couldn't say so; the next occurrence must be
 * diagnosable from `docker logs | grep autoLeave` alone.
 *
 * Until anyone else has been seen, the grace is leaveWhenNoOneJoinedSec, not
 * leaveWhenAloneSec: a bot sent at the start time is often first in, and 30 s
 * of an empty room is not the meeting ending. `onOthersArrived` fires once,
 * when the first other person shows up after the bot was seen alone. `stop`
 * is told why the call is over, which "done" reports to the app.
 */
export async function autoLeaveWatcher(
  page: Page,
  mod: JoinModule,
  signal: AbortSignal,
  stop: (reason: EndReason) => void,
  onOthersArrived?: () => void
): Promise<void> {
  let aloneSince: number | null = null;
  let confirmedAlone = 0;
  let lastLoggedCount: number | null | undefined;
  // Sticky: once anyone else has been in the call, an empty room means it ended.
  let sawOthers = false;
  let sawAlone = false;
  while (!signal.aborted) {
    // If the bot's page is gone (kicked, crashed, call closed), leave at once.
    if (page.isClosed()) return stop("page_lost");
    // Meet's post-call screen ("Return to home screen" / "Rejoin" / rate prompt)
    // hides the people-count pill, so participantCount reads UNKNOWN forever and
    // the count path below never arms. Detect the end screen directly and stop —
    // otherwise the bot polls a dead page until the hard cap, holding a slot and
    // spamming openChatPanel failures. Optional per platform; falls through when
    // unimplemented.
    if (await mod.callEnded?.(page).catch(() => false)) {
      console.log("[autoLeave] end-screen detected: ending the call");
      return stop("call_ended");
    }
    const count = await mod.participantCount(page).catch(() => null);
    if (count !== lastLoggedCount) {
      console.log(`[autoLeave] participantCount=${count ?? "unknown"}`);
      lastLoggedCount = count;
    }
    if (count === null) {
      // Couldn't read the count — treat as UNKNOWN, never "alone". This was the
      // silent early-leave bug: a single scrape miss ended a live meeting.
      confirmedAlone = 0;
      aloneSince = null;
    } else if (count <= 1) {
      // Require a couple of consecutive *confirmed* solo reads before arming, so
      // a transient blip can't trip the timer.
      confirmedAlone += 1;
      sawAlone = true;
      aloneSince ??= Date.now();
      const graceSec = sawOthers ? config.leaveWhenAloneSec : config.leaveWhenNoOneJoinedSec;
      if (confirmedAlone >= 2 && Date.now() - aloneSince > graceSec * 1000) {
        const reason = sawOthers ? "alone" : "no_one_joined";
        console.log(`[autoLeave] reason=${reason}: alone for ${graceSec}s+, leaving the call`);
        return stop(reason);
      }
    } else {
      if (!sawOthers) {
        sawOthers = true;
        if (sawAlone) onOthersArrived?.();
      }
      confirmedAlone = 0;
      aloneSince = null;
    }
    await sleep(5000, signal);
  }
}

/**
 * A signed-in Teams join (the full client) never publishes a camera it opened
 * itself: the full client routes the camera through its video-effects
 * pipeline, which never settles on this GPU-less box, so the track never
 * reaches a sender (Acme: switch ON, videoSendersCurrent 0, the
 * room saw the "NT" avatar; cycling the switch only greyed it out). So the
 * signed-in join goes in camera-off (join/teams.ts), and here, once in the
 * call, effects are switched off first and the camera turned on ONCE. The
 * guest client is already sending by the time this looks and is left alone.
 */
async function ensureTeamsCameraSending(
  page: Page,
  botId: string,
  signal: AbortSignal,
): Promise<void> {
  const sending = async (): Promise<boolean> =>
    ((await readVirtualCameraSenderDiagnostics(page))?.videoSendersCurrent ?? 0) > 0;
  const toggle = page
    .locator('[data-tid="calling-toolbar"] [data-tid="toggle-video"], #video-button, [data-inp="video-button"]')
    .first();
  const switchState = (): Promise<string> =>
    toggle
      .evaluate((el) => {
        const v = el.getAttribute("aria-pressed") ?? el.getAttribute("aria-checked");
        if (v === "true" || v === "false") return v === "true" ? "on" : "off";
        const label = (el.getAttribute("aria-label") ?? "").toLowerCase();
        if (label.includes("turn camera off")) return "on";
        if (label.includes("turn camera on")) return "off";
        return "unknown";
      })
      .catch(() => "unknown");
  // Only ever switch it ON. An "on" switch with nothing sent is the stuck
  // state this exists to avoid; clicking it would only turn the camera off.
  const switchOn = async (): Promise<string> => {
    const state = await switchState();
    if (state !== "off") return state;
    if (await toggle.isVisible({ timeout: 1000 }).catch(() => false)) {
      await toggle.click({ timeout: 2000 }).catch(() => {});
    } else {
      await page.keyboard.press("Control+Shift+O").catch(() => {});
    }
    return state;
  };
  const waitSending = async (seconds: number): Promise<boolean> => {
    for (let i = 0; i < seconds && !signal.aborted; i++) {
      if (await sending()) return true;
      await sleep(1000, signal).catch(() => {});
    }
    return false;
  };

  // Teams can add the sender a moment after admission; don't touch a tile
  // that was about to appear on its own.
  await sleep(5000, signal).catch(() => {});
  if (signal.aborted) return;
  if (!(await sending())) {
    if (!(await pageHasVirtualCamera(page))) {
      console.warn(`[${botId}] teams camera left alone: virtual camera not live`);
      return;
    }
    const effects = await teamsDisableVideoEffects(page);
    console.log(`[${botId}] teams video effects ${JSON.stringify(effects)}`);
    const state = await switchOn();
    if (await waitSending(10)) {
      console.log(`[${botId}] teams camera sending (switch was ${state})`);
    } else {
      const deep = await readVirtualCameraDeepDiagnostics(page);
      const sender = await readVirtualCameraSenderDiagnostics(page);
      console.warn(
        `[${botId}] teams camera still not sending (switch was ${state}, effects ${JSON.stringify(effects)}) ${JSON.stringify({ sender: sender ?? { available: false }, ...(deep as object) })}`,
      );
    }
  }

  // For the rest of the call. A reconnect or a call Teams rebuilds brings a
  // fresh, unpatched effects manager and can drop the camera; re-patching is
  // idempotent per manager, so do it every pass and put the camera back on.
  // Logged on change only.
  let wasSending = await sending();
  while (!signal.aborted) {
    await sleep(TEAMS_CAMERA_WATCH_MS, signal).catch(() => {});
    if (signal.aborted || page.isClosed()) return;
    const effects = await teamsDisableVideoEffects(page);
    let now = await sending();
    if (!now && (await pageHasVirtualCamera(page))) {
      const state = await switchOn();
      now = await waitSending(10);
      if (!now && wasSending) {
        console.warn(`[${botId}] teams camera stopped sending (switch ${state}, effects ${JSON.stringify(effects)})`);
      }
    }
    if (now && !wasSending) console.log(`[${botId}] teams camera sending again`);
    wasSending = now;
  }
}

/** How often the in-call Teams camera watch re-checks (ensureTeamsCameraSending). */
const TEAMS_CAMERA_WATCH_MS = 30_000;

/**
 * Meet joins with the camera off even though the green room clicked it on:
 * live calls read videoRequests=0 at admission, i.e. Meet never
 * asked the page for video. So once in the call, turn it on from the toolbar
 * (Ctrl+E when the button is unreadable) and check that Meet actually asked.
 * Only when the virtual camera is verifiably live, never the real webcam.
 */
async function ensureMeetCameraOn(page: Page, botId: string): Promise<void> {
  const requests = async (): Promise<number> =>
    (await readVirtualCameraDiagnostics(page))?.videoRequests ?? 0;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if ((await requests()) > 0) {
      if (attempt > 1) console.log(`[${botId}] meet camera on after ${attempt - 1} attempt(s)`);
      return;
    }
    if (!(await pageHasVirtualCamera(page))) {
      console.warn(`[${botId}] meet camera left off: virtual camera not live`);
      return;
    }
    const on = page.locator('[aria-label*="Turn on camera" i]').first();
    if (await on.isVisible({ timeout: 1000 }).catch(() => false)) {
      await on.click({ timeout: 2000 }).catch(() => {});
    } else if (!(await page.locator('[aria-label*="Turn off camera" i]').first().isVisible({ timeout: 300 }).catch(() => false))) {
      await page.keyboard.press("Control+e").catch(() => {});
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  const n = await requests();
  console.log(`[${botId}] meet camera ${n > 0 ? "on after 3 attempts" : "still not requested by Meet (videoRequests=0)"}`);
}
