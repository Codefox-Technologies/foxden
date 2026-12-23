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
import { buildRecordingNotice, buildTenantGreeting, chatHelpFor } from "./chatGreeting.js";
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
 * Meet needs it for the participant-audio WebSocket. The guest platforms need it while beats are on: their
 * media policy refuses both loopback and `data:` clips.
 */
function shouldBypassMeetingCSP(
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
 * Joins with no account of its own, so nothing of the bot's Google session may travel with it. A guest gets a
 * throwaway profile per meeting, seeded with the bot's Zoom or Microsoft account when one is connected, which
 * also keeps it off the shared Google profile that Chromium locks.
 */
function usesGuestProfile(platform: Platform): boolean {
  return platform === "teams" || platform === "zoom";
}

/**
 * Google Chrome for every platform: Teams and Zoom need H.264, and an old Chromium goes without security
 * fixes.
 */
export function browserChannelFor(_platform: Platform): "chrome" {
  return "chrome";
}

/**
 * Meet's only: its participant-audio WebSocket and clips are on 127.0.0.1. Teams and Zoom get theirs inlined,
 * so they get no grant.
 */
function loopbackOriginsFor(platform: Platform): string[] {
  return platform === "google_meet" ? ["https://meet.google.com"] : [];
}

/** Meet paints a resting tile at 5 fps; Teams and Zoom paint every tick (undefined). */
function cameraIdleFpsFor(platform: Platform): number | undefined {
  return platform === "google_meet" ? 5 : undefined;
}

/**
 * Never while a recording wants the participants' video: `recording` covers any this call has started or asked
 * for.
 */
function shouldReceiveAudioOnly(opts: {
  platform: Platform;
  enabled: boolean;
  recordVideo: boolean;
  recording: boolean;
}): boolean {
  const supported = opts.platform === "google_meet" || opts.platform === "teams" || opts.platform === "zoom";
  return supported && opts.enabled && !opts.recordVideo && !opts.recording;
}

/** On unless set to 0: BOT_MEET_AUDIO_ONLY for Meet, BOT_HIDE_VIDEO_TILES for Teams and Zoom. */
function videoSaverEnabled(
  platform: Platform,
  settings: { meetAudioOnly: boolean; hideVideoTiles: boolean },
): boolean {
  if (platform === "google_meet") return settings.meetAudioOnly;
  if (platform === "teams" || platform === "zoom") return settings.hideVideoTiles;
  return false;
}

/**
 * A persistent context opens with a tab that is never used, and its renderer costs memory. `keep` is
 * about:blank too at this point, so compare identity. Best effort and bounded.
 */
async function closeIdleBlankPages(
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

type PageLoss = "crash" | "browser-closed";

/**
 * Reported at most once. A crashed page is not closed, so autoLeaveWatcher's isClosed() never fires and the
 * bot would sit on a dead page until the cap. Teardown detaches the listeners before context.close(), so our
 * own close is never reported.
 */
function watchPageLoss(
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
 * Codes and numbers only. "timeout" is where the bot stopped waiting; "skipped-recording" is a call
 * BOT_RECORD_VIDEO turned it off for.
 */
function formatReceiveVideoLine(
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
 * The app's record button gives the bot 5 s (`controlRecording` in lib/bot.ts), and the segment must still
 * start inside that, so this stays well under it. The recording does not wait for a restore that runs over.
 */
const RECORDING_RESTORE_MS = 3_500;

export const FINALIZE_RECORDER_MS = 20_000;
/** The lane's own pool drain is 45 s. */
export const LANE_STOP_MS = 60_000;
/**
 * Teardown deletes the chunk directory, so what is unread when this runs out is lost. It must cover both
 * bounds above plus the last chunk's STT request. In config, because the server's force-end is measured from
 * it too.
 */
export const FINAL_DRAIN_MS = config.finalDrainMs;

/** In a Meet profile while it may hold Audio only. */
const AUDIO_ONLY_MARKER = ".meet-audio-only";

function profileMayBeAudioOnly(profileDir: string): boolean {
  return existsSync(joinPath(profileDir, AUDIO_ONLY_MARKER));
}

/**
 * Written before an apply clicks, removed once Auto is confirmed. Meet keeps the setting in the profile, and a
 * call can end where nothing can restore it (the host ended it, the bot died), so the next Meet call here puts
 * Auto back. It lives in the profile, so a publish or an import carries it.
 */
function rememberAudioOnly(profileDir: string, mayBeAudioOnly: boolean): void {
  const marker = joinPath(profileDir, AUDIO_ONLY_MARKER);
  try {
    if (mayBeAudioOnly) writeFileSync(marker, new Date().toISOString());
    else rmSync(marker, { force: true });
  } catch (err) {
    console.warn("[profile] audio-only marker update failed:", err instanceof Error ? err.message : err);
  }
}

/**
 * One "audio-only" after captions, and "auto" again when a recording starts, before leaving, and at the start
 * of a call whose profile was left on it (`carried`).
 * The chat and roster loops click and press Escape on the same page and would close the Settings dialog, so
 * every step that drives the page takes one FIFO lock, `withPage`. A holder that never settles releases it
 * after `maxHoldMs`.
 */
interface ReceiveVideoControl {
  /** Once per call, if `allowed()` still holds on its turn. Bounded. */
  apply(): Promise<void>;
  /**
   * No apply from now on, and Auto goes back if needed, bounded by `recordingRestoreMs`. Null when there is
   * nothing to wait for.
   */
  forRecording(): Promise<void> | null;
  /**
   * Bounded, never throws. "carried" is the marker's one retry: when Auto cannot be confirmed it drops the
   * marker and warns. "leave" runs once, and no apply follows it.
   */
  restore(why: "carried" | "leave"): Promise<void>;
  /** Also true while an apply is pending. */
  mayBeAudioOnly(): boolean;
  withPage<T>(fn: () => Promise<T>): Promise<T>;
}

function createReceiveVideoControl(opts: {
  botId: string;
  set: (mode: ReceiveVideoResult["mode"]) => Promise<ReceiveVideoResult>;
  /** Read again on the apply's turn: false once a recording is on, or the call is ending. */
  allowed: () => boolean;
  carried?: boolean;
  remember?: (mayBeAudioOnly: boolean) => void;
  log?: (line: string) => void;
  warn?: (line: string) => void;
  /** The setter's own worst case is about 14 s. */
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
    // After `turn`, so the hold clock starts when fn does.
    tail = tail.then(() => withTimeout(turn, maxHoldMs));
    return turn;
  };

  // "applying" covers a queued apply, so a restore waits behind it on the lock.
  let state: "idle" | "applying" | "audio-only" | "restored" = opts.carried ? "audio-only" : "idle";
  const mayBeAudioOnly = () => state === "applying" || state === "audio-only";
  let applying: Promise<void> | null = null;
  let leaving: Promise<void> | null = null;
  // Set before anything is awaited, so an apply still waiting for its turn sees them and stands down.
  let recordingWanted = false;
  let left = false;

  const attempt = async (mode: ReceiveVideoResult["mode"], why: string) => {
    const r = await opts.set(mode).catch((): ReceiveVideoResult => ({ mode, outcome: "error", ms: 0 }));
    log(formatReceiveVideoLine(opts.botId, why, r));
    return r.outcome;
  };
  // When the bound runs out the caller goes on; the turn carries on and logs its own outcome.
  const bounded = async (turn: Promise<void>, ms: number, why: string, mode: ReceiveVideoResult["mode"]) => {
    const inTime = await withTimeoutResult(turn.then(() => true), ms, false);
    if (!inTime) log(formatReceiveVideoLine(opts.botId, why, { mode, outcome: "timeout", ms }));
  };

  const restoreTurn = (why: "recording" | "carried" | "leave", ms: number): Promise<void> =>
    bounded(
      withPage(async () => {
        if (!mayBeAudioOnly()) return;
        const outcome = await attempt("auto", why);
        // Anything short of a confirmed Auto leaves it to the next restore, and the marker to the next call.
        if (outcome === "applied" || outcome === "already") {
          state = "restored";
          remember(false);
        } else if (why === "carried") {
          // Except on a carried restore: a click-through that fails here would fail on every later call too, so the
          // marker goes and a person is asked to look. This call's leave restore still tries once more.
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
      // It stays possibly audio-only if this apply changes nothing.
      const before = state;
      state = "applying";
      applying = bounded(
        withPage(async () => {
          if (left || recordingWanted || !opts.allowed()) {
            state = before;
            return;
          }
          // Before the click, so a call that ends mid-click leaves the marker.
          remember(true);
          const outcome = await attempt("audio-only", "join");
          // "not-verified" and "error" count as possibly set: restoring a profile already on Auto only costs a read. A
          // "no-*" stopped before the option.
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

/** The steps that click through the page, taken through `withPage`. A method the module lacks stays absent. */
function lockPageDrivers(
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
 * The public app address, never the callback's: in production that is an internal Docker host, and this link
 * is posted into the meeting chat.
 */
function meetingLink(spec: BotSpec): string {
  // Posted as it is: slug rules live in the app (lib/utils.ts slugForMeeting).
  if (spec.shareUrl) return spec.shareUrl;

  const appOrigin = normalizeOrigin(spec.appUrl);
  if (!appOrigin) {
    // No appUrl: callbackUrl.origin is an internal host in production, so warn loudly.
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

type RecordingState = "off" | "recording" | "stopped";
export interface RecordingController {
  state(): RecordingState;
  start(): Promise<{ ok: boolean; note: string }>;
  stop(): Promise<{ ok: boolean; note: string }>;
}

/**
 * A word that matches no verb goes to the app's agent, which answers or names a verb for this worker to run.
 * `requestLeave` is the graceful shutdown auto-leave uses; the reply is sent before that lands.
 */
async function handleChatCommand(
  spec: BotSpec,
  command: string,
  arg: string,
  requestLeave: () => void,
  rec: RecordingController,
  beat: BeatVerb
): Promise<string> {
  // The gate is read from the verb itself, so the classifier and the handler cannot disagree. The verb is never
  // listed, and the agent cannot name it.
  const kind = classifyCommand(command, arg, { beat: beat.enabled });
  if (kind !== "unknown") return runCommandKind(kind, spec, command, arg, requestLeave, rec, beat);

  const said = `${command} ${arg}`.trim();
  console.log(`[chatCommands] no verb matched: asking the agent (${said.length} chars)`);
  const answer = await requestChatReply(spec.callbackUrl, spec.botId, "agent", said, spec.callbackSecret, spec.callbackHost);
  if (!answer) return `Sorry, I couldn't work that one out. Try "@${handleForBrand(spec.brandName)} help".`;
  const asked = agentActionKind(answer.action);
  console.log(`[chatCommands] agent resolved to action="${answer.action ?? "none"}" kind="${asked}"`);
  // An action runs through the handlers a typed verb uses: the model chooses what happens, never how.
  if (asked === "unknown") return answer.reply;
  return runCommandKind(asked, spec, command, arg, requestLeave, rec, beat);
}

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
      // The app must confirm the new dispatch before this worker leaves: it finds the meeting by this bot's id. No
      // new bot means do not leave: one bot in the call is better than none.
      const answer = await requestChatReply(spec.callbackUrl, spec.botId, "rejoin", "", spec.callbackSecret, spec.callbackHost);
      if (!answer?.reply) return "Sorry, I couldn't rejoin right now: the app didn't answer.";
      requestLeave();
      return answer.reply;
    }
    case "link":
      // Both audiences are named (linkReply).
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
      const answer = await requestChatReply(spec.callbackUrl, spec.botId, command, arg, spec.callbackSecret, spec.callbackHost);
      return answer?.reply || "Sorry, I couldn't reach the app to answer that right now.";
    }
    // Reached only through `classifyCommand` with the gate open: the agent path cannot return "beat".
    case "beat":
      return beat.run();
    default:
      // Unreachable: "unknown" goes to the agent before this.
      return chatHelpFor(handle);
  }
}

const MEET_VIDEO_FIRST_READ_MS = 60_000;
const DOM_ONLY_SPEAKER_POLL_MS = 500;

/**
 * With no open connection left, Meet had already closed them: labelled `final-ended`, never taken for the
 * call's steady state.
 */
function meetVideoReadLabel(when: "60s" | "final", stats: Pick<MeetVideoStats, "pcs">): string {
  return when === "final" && stats.pcs === 0 ? "final-ended" : when;
}

export async function runRealWorker(
  spec: BotSpec,
  cb: WorkerCallbacks,
  signal: AbortSignal
): Promise<void> {
  const mod: JoinModule = joinModuleFor(spec.platform);

  // Not awaited: it never rejects, and a join must not wait on a directory scan.
  void pruneDebugDir(config.debugDir).then(({ removed, freedBytes }) => {
    if (removed > 0) console.log(`[${spec.botId}] debug dir pruned: ${removed} files, ${freedBytes} bytes`);
  });

  // Undo steps, pushed as each resource is acquired and run in reverse, so a throw tears down exactly what
  // exists. The order matters: Xvfb first in and last out, the recorder stopped before Chromium closes.
  const teardown: Array<() => void | Promise<void>> = [];
  let csrcProbe: MeetCsrcProbeHandle | null = null;
  let csrcCapture: MeetCsrcCaptureHandle | null = null;
  let csrcSpeaker: CsrcSpeaker | null = null;
  let csrcTrace: CsrcTopologyTraceRecorder | null = null;
  let protoSpeaker: ProtoSpeaker | null = null;
  let audioLane: ParticipantAudioLane | null = null;
  let transcriptMerger: TranscriptMerger | null = null;
  let captionLane: CaptionLane | null = null;

  // The running recorder, null when stopped. A call can make many segments, each its own
  // `${botId}-${recordingId}.mp4`. stop() is memoized, so both callers get the same file.
  let recording: ScreenRecording | null = null;
  let currentSegment: { id: string; startedAt: number } | null = null;
  let everStarted = false;

  // Null until the loop starts: before that there is no transcript to wait for.
  let transcriptionSettled: Promise<unknown> | null = null;
  // Sent with the terminal status, so a call with no transcript can say why.
  const health: TranscriptHealth = { speech: 0, noSpeech: 0, silence: 0, lost: 0 };

  let closing: Promise<void> | null = null;
  // Counted from the start of cleanup, so the time leave() and the rest take comes out of the drain.
  let drainDeadline = 0;
  /**
   * The one teardown path. Idempotent: a second call joins the first, so "done" still waits out a teardown an
   * abort began. Pass `page` only when the bot is in the call and should leave it.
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

  // Closing the browser interrupts a pending join.
  const onAbort = () => void cleanup();

  try {
    // First in, so it unwinds last and covers every release. Never throws.
    const usage = startUsageMeter();
    teardown.push(() => {
      const summary = usage.stop();
      if (!summary) return;
      console.log(formatUsageLine(spec.botId, spec.platform, summary));
      // Queued behind the terminal status, so it can never hold that up (callbacks.ts).
      cb.usage?.(summary);
    });

    // Headful, because Google rejects signed-in sessions in headless Chromium. Every join shares this display, so
    // leaking it blocks all later joins: acquired before any per-bot resource and released after.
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
      // For a line with no measured end: the widest unit.
      segmentSeconds: CAP_MS / 1000,
    });
    const sttSink = captionLane ? captionLane.sink : cb.transcript;
    // Null when the install turned the re-transcribe pass off.
    const fullAudio = startFullAudioCapture(spec.botId, audio.sinkName, spec.recordingsDir);
    // Pushed before the entry below, so it unwinds after audio.stop(), when an ffmpeg that died mid-call is known.
    teardown.push(() => {
      if (audio.stoppedUnexpectedlyAt) cb.onCaptureStopped?.(audio.stoppedUnexpectedlyAt);
    });
    // Inside cleanup(), so the event is queued before the terminal status and the app has the file when "done"
    // starts the end-of-meeting work. When no chunk ever reached STT the file is removed instead: no meeting would
    // point at it.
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
    // audio.stop() deletes the chunk directory, so it waits for the transcript. Pushed this early it unwinds after
    // leave() and context.close(), so the bot is out of the call while its last chunks go through STT. Waits until
    // drainDeadline.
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

    // A sign-in on another instance may be newer. Guest platforms must not touch this account.
    if (!usesGuestProfile(spec.platform)) await importProfileFromMaster();

    // The host org may refuse a guest, and every join we have confirmed was signed in: so warn.
    if (spec.platform === "google_meet" && !profileHasSession()) {
      console.warn(
        `[${spec.botId}] no Google session (empty profile at ${config.profileDir}): will try to join as a guest, ` +
          `which the host's org may refuse and a host must admit. Settings → Connect bot account to join signed in.`
      );
    }

    // Never let a guest inherit the Google profile's session, or hold its Chromium lock.
    const guestProfileDir = usesGuestProfile(spec.platform)
      ? await mkdtemp(joinPath(tmpdir(), `recall-${spec.platform}-profile-`))
      : undefined;
    if (guestProfileDir) {
      teardown.push(() => rm(guestProfileDir, { recursive: true, force: true }));
    }
    const zoomSignedIn =
      spec.platform === "zoom" &&
      guestProfileDir !== undefined &&
      profileHasSession("zoom") &&
      (await copyAccountSession("zoom", guestProfileDir));
    // For an organization that signed the bot into its own tenant; without an account Teams stays a guest join.
    const teamsSignedIn =
      spec.platform === "teams" &&
      guestProfileDir !== undefined &&
      profileHasSession("teams") &&
      (await copyAccountSession("teams", guestProfileDir));

    const context = await launchProfile({
      headless: false,
      display: config.meetingDisplay,
      audioSink: audio.sinkName,
      // See shouldBypassMeetingCSP.
      bypassCSP: shouldBypassMeetingCSP(
        spec.platform,
        config.participantAudioEnabled,
        config.cameraEnabled && config.cameraBeatsEnabled,
      ),
      // Never hide the automation signal on Teams: admission is the host's decision, and evasion is not our way in.
      discloseAutomation: spec.platform === "teams",
      // Playwright's bundled open-source Chromium omits licensed H.264, which
      // both guest platforms' clients need (see browserChannelFor).
      channel: browserChannelFor(spec.platform),
      loopbackOrigins: loopbackOriginsFor(spec.platform),
      profileDir: guestProfileDir,
      extraArgs: [
        "--use-fake-ui-for-media-stream", // Grants the microphone and camera prompts.
        "--autoplay-policy=no-user-gesture-required",
      ],
    });
    teardown.push(() => context.close());

    // Before the meeting page exists, so its first device probe sees the canvas camera.
    if (config.cameraEnabled) {
      await installVirtualCamera(
        context,
        config.brandImage,
        config.brandTileDir,
        config.cameraBeatsEnabled ? config.cameraBeatsDir : "",
        config.selfOrigin,
        // Zoom needs it as Teams does: both ask for microphone and camera in one getUserMedia call, and a box with no
        // audio input would lose the tile too. It also inlines the beat clips.
        spec.platform === "teams" || spec.platform === "zoom",
        // Absent on a single-tenant install, which keeps the shipped tile.
        {
          image: spec.botImage ?? null,
          // This box's own default name is not a rename: an install branded by env keeps its tile.
          name: spec.botName === BOT_NAME ? null : spec.botName,
          product: spec.brandName === BRAND_NAME ? null : spec.brandName,
          byline: spec.byline,
        },
        cameraIdleFpsFor(spec.platform),
      );
    }

    // Listen only once the stack is complete, so an unwind cannot race an acquisition. AbortSignal does not
    // replay, so an abort during setup needs the explicit check.
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      await cleanup();
      return;
    }

    const page = await context.newPage();
    if (zoomSignedIn) markZoomSignedIn(page);
    if (teamsSignedIn) markTeamsSignedIn(page);
    // The camera's init script is on the context, so closing this tab only frees its renderer.
    const blankTabs = await closeIdleBlankPages(context, page);
    if (blankTabs > 0) console.log(`[${spec.botId}] closed ${blankTabs} idle about:blank tab(s)`);

    // Ends the call as a closed page does. Until the loop exists the loss is only remembered. `closing` is set
    // before our own teardown, which is never a loss.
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

    // On a refused join, the one number that says whether Google took the bot for a bot. The first readable answer
    // counts.
    if (spec.platform === "google_meet") {
      let device: MeetDeviceSnapshot | null = null;
      watchMeetDevice(page, ({ status, flag }) => {
        if (device && device.flag !== null) return;
        device = { httpStatus: status, flag };
        cb.detail?.({ meetDevice: device });
      });
    }

    // Before the first navigation, when Meet makes its connections. The probe and the capture are never both
    // installed: two constructor proxies would compete.
    if (spec.platform === "google_meet") {
      if (config.csrcProbeEnabled) {
        csrcProbe = await installMeetCsrcProbe(page, { botId: spec.botId });
        teardown.push(() => csrcProbe?.stop());
      } else {
        csrcSpeaker = createCsrcSpeaker();
        if (config.protoIdentityEnabled) {
          // An install failure logs and carries on.
          protoSpeaker = createProtoSpeaker();
          const protoIdentity = await installMeetProtoIdentity(page, {
            onSnapshot: (snapshot) => {
              protoSpeaker?.observeSnapshot(snapshot);
              // Raw payloads go to debugDir, never to logs: they contain roster names.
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
          // Counts only, never names or ids. No announced streams after a full call means Meet's schema changed.
          teardown.push(() => {
            if (!protoSpeaker) return;
            console.log(
              `[${spec.botId}] proto-identity ${JSON.stringify(protoSpeaker.diagnostics())}`,
            );
          });
        }
        // Needs the proto identity to route frames. Any failure logs and the chunked path carries on. Before the
        // capture, so the page tap exists when it announces its first receiver.
        if (config.participantAudioEnabled && protoSpeaker) {
          const merger = createTranscriptMerger({
            emit: sttSink,
            captureStartMs: audio.captureStartMs,
          });
          try {
            const laneCaptions = captionLane;
            const lane = await startParticipantAudioLane({
              token: randomUUID(),
              // An utterance the captions carry is not transcribed.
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
            // Pushed before stop, so stop() runs first and the line has final numbers.
            teardown.push(() => {
              console.log(
                `[${spec.botId}] participant-audio ${JSON.stringify(lane.diagnostics())}`
              );
              console.log(
                `[${spec.botId}] transcript-merge ${JSON.stringify(merger.diagnostics())}`
              );
            });
            // Bounded: teardown can get here first, with the transcript drain's deadline already running.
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
            // Nothing will claim through it: release its timer.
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
            // A diagnostic must never stop the production capture.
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
            // Before the capture, so teardown drains the page binding first and then seals the trace.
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
            // Trace first, in the order the model sees events. Kept apart, so a trace failure never stops attribution.
            try {
              csrcTrace?.recordBatch(batch);
            } catch {
              /* tracing is advisory */
            }
            csrcSpeaker?.ingest(batch);
            protoSpeaker?.observeBatch(batch);
          },
          // The bot id only, never a meeting URL, name, receiver id or raw CSRC.
          warn: (message) => console.warn(`[${spec.botId}] ${message}`),
        });
        teardown.push(() => csrcCapture?.stop());
      }
    }

    await cb.status("joining");
    try {
      // Awaited inside join, so progress cannot arrive after the in_call status. The signal lets a cancelled join
      // stop rather than poll a page cleanup() is closing.
      await mod.join(page, spec, (s) => cb.status(s), signal);
    } catch (err) {
      await captureJoinFailure(page, spec.botId, signal);
      throw err;
    }
    if (signal.aborted) return;
    await cb.status("in_call");

    // Read about 60 s after admission and at the end; the counters are cumulative, so the difference is the call's
    // steady state. Numbers only.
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

    if (config.cameraEnabled && spec.platform === "google_meet") {
      await ensureMeetCameraOn(page, spec.botId);
    }
    if (config.cameraEnabled && spec.platform === "teams") {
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
    // "recording" is sent further down, only after ffmpeg has started: the badge must track the recorder, not the
    // intent.

    // Bounded: page.evaluate can hang on a wedged page, and neither the chat loop nor a request may hang with it.
    const pushBeat = (kind: "join" | "sting"): Promise<boolean> =>
      withTimeoutResult(pushCameraBeat(page, kind), 2000, false);
    const beatVerb = createBeatVerb({
      // The one place that decides whether this verb exists. Never listed in help or the greeting.
      enabled: config.cameraEnabled && config.cameraChatBeatEnabled,
      fireBeat: pushBeat,
    });

    // Best effort: a locked chat must not end the meeting. The recording notice goes first, as its own message,
    // and the greeting only after it landed, so a chat that shows the greeting has shown the notice. When the
    // notice cannot be posted the app is told, so the owner can say it aloud.
    const notice = buildRecordingNotice(spec.recordingNotice, spec.brandName);
    let noticeSent = !notice;
    if (mod.sendChat) {
      // Meet's chat loads after admission, so retry once.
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

    // Bounded: two callers are on shutdown paths, and a wedged page must not stall them.
    const pushRecState = (recording: boolean): Promise<unknown> =>
      Promise.race([
        pushCameraState(page, { recording }),
        new Promise((r) => setTimeout(r, 500)),
      ]);

    // The caller checks that nothing is recording.
    const beginSegment = (): void => {
      const id = newRecordingId();
      recording = startScreenRecording(spec.botId, config.meetingDisplay, audio.sinkName, id, spec.recordingsDir);
      currentSegment = { id, startedAt: Date.now() };
      everStarted = true;
      // Not awaited: the tile must never delay or fail the recorder.
      void pushRecState(true);
    };

    // Null when nothing usable was written. Clears the current segment, so teardown and a racing stop() both see
    // no recorder.
    const finalizeSegment = async (): Promise<{
      seg: { id: string; startedAt: number };
      finalized: RecordingResult;
    } | null> => {
      if (!recording || !currentSegment) return null;
      const rec = recording;
      const seg = currentSegment;
      recording = null;
      currentSegment = null;
      // Awaited, so REC clears before ffmpeg finalizes; bounded, so a wedged page cannot stall the stop.
      await pushRecState(false);
      const finalized = await rec.stop().catch(() => null);
      return finalized ? { seg, finalized } : null;
    };

    // One that arrives twice is dropped by its recordingId.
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

    // Never throws.
    const stopAndPublishSegment = async (): Promise<void> => {
      const pending = await finalizeSegment();
      if (pending) await publishSegment(pending.seg, pending.finalized);
    };

    // Unwinds before context.close(): ffmpeg must finalize while Chromium still shows the call, or the last frames
    // are blank. It stops whichever segment is running then. Pushed up front, so a recording first started from
    // chat is covered.
    teardown.push(async () => {
      // Awaited: Chromium is still visible while ffmpeg finalizes. Bounded, so a hung page cannot stall teardown.
      await pushRecState(false);
      await recording?.stop().catch(() => {});
    });

    // Created only when this call could apply audio-only, or the profile's marker says an earlier call could not
    // put Auto back; otherwise the loops run without the lock.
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
            // Never on a call that is ending: an Audio only clicked then would outlive the page.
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
    // Say so, so an operator can tell this from a click-through that broke.
    if (mod.setReceiveVideo && videoSaverEnabled(spec.platform, config) && config.recordVideo) {
      console.log(
        formatReceiveVideoLine(spec.botId, "join", { mode: "audio-only", outcome: "skipped-recording", ms: 0 }),
      );
    }
    // For abort and error paths, which never reach the explicit calls. Above context.close(), so the page is still
    // in the call: video first, then Auto.
    teardown.push(async () => {
      await logFinalMeetVideo();
      await receiveVideo?.restore("leave");
    });
    // Gets Auto back now, before anything records.
    if (receiveVideo && carriedAudioOnly && !receiveVideoGate()) {
      await receiveVideo.restore("carried");
    }

    if (config.recordVideo) {
      beginSegment();
      // True only now: the recorder is running.
      await cb.status("recording").catch(() => {});
    }

    const rec: RecordingController = {
      state: () => {
        if (recording) return "recording";
        return everStarted ? "stopped" : "off";
      },
      async start() {
        if (recording) {
          return { ok: false, note: "🔴 Already recording." };
        }
        // Recording wins: no apply from here on, and Auto goes back before the first frame, bounded by
        // RECORDING_RESTORE_MS. A failed restore never stops the recording.
        const restoring = receiveVideo?.forRecording();
        if (restoring) {
          await restoring;
          // A second start (chat and the app's button) may have won meanwhile.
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

    // Only now that the bot is in the call; before this the endpoint answers 409.
    cb.onRecordingControl?.(async (action) => {
      const res = action === "start" ? await rec.start() : await rec.stop();
      return { ...res, state: rec.state() };
    });

    if (config.cameraEnabled) cb.onCameraBeat?.(pushBeat);

    // Not awaited: nothing below may wait on a page.evaluate.
    if (config.cameraEnabled) void pushCameraBeat(page, "join");

    const loop = new AbortController();
    const stopLoop = () => loop.abort();
    // The first cause wins.
    let endReason: EndReason | null = null;
    const endCall = (why: EndReason): void => {
      endReason ??= why;
      stopLoop();
    };
    signal.addEventListener("abort", () => endCall("stopped"), { once: true });
    // An abort before this listener does not replay, and the closing page would be reported as page_lost.
    if (signal.aborted) endCall("stopped");
    // A throw below must stop the timers before the capture drains and the trace is sealed.
    teardown.push(stopLoop);
    endCallOnPageLoss = () => endCall("page_lost");
    if (pageLost) endCall("page_lost");

    // On the locked module: a recording asked for meanwhile restores Auto through Settings, and captions click and
    // press keys too.
    await pageMod.enableCaptions?.(page);

    // Before the tracker and the loops start, so nothing else drives the page. The gate is read again on its turn.
    // Never applies again after a restore.
    await receiveVideo?.apply();

    // `onStuck` fires once after about 25s with no speaker at all: it logs why and tries captions again.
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
      // Teams and Zoom have only the DOM, so its cadence is their word resolution. Meet keeps the default, which the
      // CSRC model is tuned to.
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
      // For the window's edges and a cold tracker.
      getSpeaker: () => mod.activeSpeaker(page),
      // The lane stops first, so the last chunks merge with settled results. Finalizing the recorder makes the last
      // chunk readable: ffmpeg writes a wav's header only on close. Not audio.stop(), which would delete the chunk
      // dir.
      beforeFinalFlush: async () => {
        await withTimeout(audio.finalize(), FINALIZE_RECORDER_MS).catch(() => {});
        if (audioLane) await withTimeout(audioLane.stop(), LANE_STOP_MS).catch(() => {});
      },
      ...(transcriptMerger ? { merger: transcriptMerger } : {}),
      // Exists only once cleanup has begun.
      drainDeadline: () => drainDeadline,
      onChunkOutcome: (outcome) => {
        if (outcome === "speech") health.speech += 1;
        else if (outcome === "no_speech") health.noSpeech += 1;
        else if (outcome === "silence") health.silence += 1;
        else health.lost += 1;
      },
      ...(captionLane
        ? { captionsCover: (a: number, b: number, w: string) => captionLane!.coversUnit(a, b, w) }
        : {}),
      onSegment: sttSink,
    });
    transcriptionSettled = transcription;

    // Outside the race: its hang or early exit must never end the call.
    const chatCommands = runChatCommandLoop({
      page,
      mod: pageMod,
      signal: loop.signal,
      runCommand: (command, arg) =>
        handleChatCommand(spec, command, arg, () => endCall("stopped"), rec, beatVerb),
      // The tenant's own name works too; the install's handle and aliases always do.
      triggerWords: spec.brandName ? [handleForBrand(spec.brandName), spec.brandName] : [],
      // cb.chat never rejects, and chat must never gate the call.
      onChat: (msg) =>
        void cb.chat({
          // The module's key holds the whole line, so hash it to a short id.
          id: `chat_${createHash("sha256").update(msg.id).digest("hex").slice(0, 16)}`,
          // readChat's placeholder, not a name.
          ...(msg.sender && msg.sender !== "participant" ? { sender: msg.sender } : {}),
          text: msg.text,
          at: msg.at ?? new Date().toISOString(),
        }),
    });

    const rosterLoop = enumerateParticipantsLoop({
      page,
      mod: pageMod,
      signal: loop.signal,
      botId: spec.botId,
      selfName: [...SELF_NAMES, spec.botName],
      onNames: (info) => cb.participants(info),
    });

    // A bot that is first in posts the notice to an empty room, so post it once more when the first person
    // arrives. Never holds up the watcher.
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
    // Before leave(), which can navigate to the end screen. The teardown entry stays for abort and error paths.
    await csrcProbe?.stop();
    await logFinalMeetVideo();
    // Hard timeouts, so a stalled cleanup can never hold the concurrency slot.
    await captureDebugShot(page, `${spec.botId}-end`).catch(() => {});
    // What is left drains after leave(), so the bot never lingers in the meeting for its transcript.
    await withTimeout(transcription.catch(() => {}), 15_000);
    await withTimeout(chatCommands.catch(() => {}), 5_000);
    // Catches people who joined since the last tick. Bounded, and on the page lock: on an abort, teardown is
    // already clicking through Settings.
    await withTimeout(
      finalRosterScrape(page, pageMod, spec.botId, [...SELF_NAMES, spec.botName], cb.participants).catch(() => {}),
      5_000,
    );
    await withTimeout(rosterLoop.catch(() => {}), 2_000);
    // Before leave(), which lands on a screen with no Settings. When Meet ended the call this cannot confirm Auto,
    // so the marker stays for the next call.
    await receiveVideo?.restore("leave");
    // One counts-only line, with no names, CSRCs or meeting data.
    await csrcCapture?.stop();
    // Node's formatter would print the nested counters as "[Object]". Counts only, so safe to log.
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
    // Finalize while Chromium is up, tear down, then publish: a network call must not delay releasing the browser.
    const pendingFinal = await finalizeSegment();
    // Cleanup includes the transcript drain, so "done", which starts the notes, goes out only after the last
    // lines.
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
 * Counts only, never names. No region: captions never came up. No badges in a region: Meet renamed the badge.
 * No tiles: the tile selector is stale. Then it tries captions again, the usual cause.
 */
async function diagnoseSpeakerAttribution(
  page: Page,
  mod: JoinModule,
  botId: string,
  platform: BotSpec["platform"]
): Promise<void> {
  try {
    const read = await mod.speakerDiagnostics?.(page).catch(() => null);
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
    await mod.enableCaptions?.(page).catch(() => {});
  } catch {
  }
}

/**
 * Skips a tick while a scrape is still running: two would open and close the same panel at once. Never touches
 * the page after cleanup has started.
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
  selfName: readonly string[];
  onNames: (info: ParticipantsInfo) => Promise<void>;
}): Promise<void> {
  return new Promise<void>((resolve) => {
    if (!mod.enumerateParticipants) return resolve();
    if (signal.aborted) return resolve();

    const PERIOD_MS = 30_000;
    // So a stable roster stays silent, and any join or leave sends a new snapshot.
    let lastSent: string[] = [];
    let running = false;

    const tick = async () => {
      // A second scrape would race the first one's cleanup.
      if (running || signal.aborted || page.isClosed()) return;
      running = true;
      try {
        const present = normalizeRoster(await mod.enumerateParticipants!(page), selfName);
        // Changed or not: chat attribution wants names.
        if (present.length > 0) mod.noteRoster?.(page, present);
        // The bot is always in a real roster, so an empty one is a failed read, not everybody leaving. Keep lastSent,
        // so the next good read is sent.
        if (present.length > 0 && !sameRoster(present, lastSent) && !signal.aborted) {
          lastSent = present;
          try {
            await onNames({ present, capturedAt: new Date().toISOString() });
          } catch (err) {
            // The count only, never the names.
            console.warn(
              `[${botId}] participants callback failed:`,
              err instanceof Error ? err.message : err,
            );
          }
        }
      } catch {
        // The interval must not die, whatever the reader does.
      } finally {
        running = false;
      }
    };

    const timer = setInterval(() => void tick(), PERIOD_MS);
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

/** Never throws. */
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

/**
 * Compares every label the bot can appear under. Miss its own row and the bot is an attendee, and auto-leave
 * never fires.
 */
function normalizeRoster(names: string[], selfName: string | readonly string[]): string[] {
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
    // Teams adds "(Guest)" and "(External)" to names: compare without them.
    if (selves.has(comparableRosterName(key))) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

function comparableRosterName(name: string): string {
  // At most 256 characters: the pattern below is quadratic.
  return name
    .slice(0, 256)
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sameRoster(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  for (const x of a) if (!setB.has(x)) return false;
  return true;
}

/**
 * Every count is logged when it changes, so an unreadable one can be diagnosed from the log. Until somebody
 * else has been seen the wait is leaveWhenNoOneJoinedSec: a bot sent at the start time is often first in.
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
  // Stays true: after that, an empty room means the call ended.
  let sawOthers = false;
  let sawAlone = false;
  while (!signal.aborted) {
    if (page.isClosed()) return stop("page_lost");
    // The end screen hides the people count, so the path below never arms: stop here instead.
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
      // Not readable means unknown, never "alone": one failed read must not end a live meeting.
      confirmedAlone = 0;
      aloneSince = null;
    } else if (count <= 1) {
      // Two reads in a row, so a blip cannot start the timer.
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
 * The full Teams client sends the camera through its video effects, which never settle without a GPU. So a
 * signed-in join goes in camera-off (join/teams.ts), and here effects are turned off first and the camera on
 * once. The guest client is already sending.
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
  // Only ever turn it on: "on" with nothing sent is the stuck state, and a click would turn it off.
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

  // Teams can add the sender a moment after admission.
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

  // For the rest of the call: a reconnect brings a fresh effects manager and can drop the camera. Patching again
  // is harmless.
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

const TEAMS_CAMERA_WATCH_MS = 30_000;

/**
 * Meet can join with the camera off although the green room turned it on, so turn it on from the toolbar and
 * check that Meet asked for video. Only when the virtual camera is verified live, never the real webcam.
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
