/** A module-level store, because closing a dialog or changing page must not end a capture. */
import { useSyncExternalStore } from "react";
import { withBasePath } from "@codefox/shared/http/base-path";
import {
  TAB_HEARTBEAT_MS,
  TAB_MAX_SEC,
  TAB_SAMPLE_RATE,
  tabAudioQuery,
  type StartTabCaptureRequest,
  type StartTabCaptureResponse,
  type TabBeatRequest,
  type TabCaptureResponse,
  type TabChannel,
} from "./contract";
import { FRAME, Segmenter, toWav, type Utterance } from "./speech";

export interface TabCaptureState {
  /** `finishing`: the sound has stopped, and the last of it is still being sent. */
  phase: "idle" | "live" | "finishing";
  meetingId: string | null;
  elapsedSec: number;
  hasMic: boolean;
  micOn: boolean;
  /** Arctic cannot be reached or is busy: what is heard is kept here and sent later. */
  behind: boolean;
  problem: string | null;
}

const IDLE: TabCaptureState = {
  phase: "idle",
  meetingId: null,
  elapsedSec: 0,
  hasMic: false,
  micOn: false,
  behind: false,
  problem: null,
};

let state = IDLE;
const listeners = new Set<() => void>();

function set(change: Partial<TabCaptureState>): void {
  state = { ...state, ...change };
  for (const l of listeners) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useTabCapture(): TabCaptureState {
  return useSyncExternalStore(subscribe, () => state, () => IDLE);
}

/** Only Chromium on a computer hands a page another tab's sound. */
export function tabCaptureSupported(): boolean {
  if (typeof navigator === "undefined" || typeof AudioWorkletNode === "undefined") return false;
  if (!navigator.mediaDevices || !("getDisplayMedia" in navigator.mediaDevices)) return false;
  return "userAgentData" in navigator && !(navigator.userAgentData as { mobile?: boolean }).mobile;
}

/** Said to the person as it is. */
export class TabCaptureError extends Error {}

const NO_SOUND = 'That tab was shared without its sound. Choose the meeting\'s tab again and turn on "Also share tab audio".';
const NO_MIC = "Your microphone can't be used here. Allow it for this site in your browser, or turn the microphone off here.";
const SERVER_ENDED = "The meeting was ended, so transcribing stopped.";
const TOO_FAR_BEHIND = "The server couldn't be reached for a long time, so transcribing stopped. Keep this page open to save what was heard.";

/** In seconds, about 75 MB: past this the capture stops rather than lose any. */
const MAX_UNSENT_SEC = 40 * 60;
const RETRY_MS = 5_000;
const REQUEST_TIMEOUT_MS = 70_000;
/** An utterance the decoder fails on this often is the problem itself, and is let go. */
const MAX_DECODE_FAILURES = 3;

interface Queued extends Utterance {
  id: string;
  failures: number;
}

/** One capture's working parts. Null when idle. */
interface Session {
  meetingId: string;
  streams: MediaStream[];
  mic: MediaStream | null;
  context: AudioContext;
  segmenters: Partial<Record<TabChannel, Segmenter>>;
  /** Held until the tab's overlapping words have gone first, so the server can tell an echo. */
  micWaiting: Utterance[];
  queue: Queued[];
  sending: boolean;
  nextAt: number;
  lastSentAt: number;
  /** Every sound is in the queue. */
  heardAll: boolean;
  timer: ReturnType<typeof setInterval>;
}

let session: Session | null = null;
let starting = false;

const stopStreams = (streams: readonly MediaStream[]) => streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));

export async function chooseTab(): Promise<MediaStream> {
  const options = {
    // The browser requires a picture; nothing reads it, so keep it small.
    video: { displaySurface: "browser", width: { max: 160 }, height: { max: 90 }, frameRate: { max: 1 } },
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false },
    selfBrowserSurface: "exclude",
    surfaceSwitching: "include",
    systemAudio: "exclude",
    monitorTypeSurfaces: "exclude",
  } as DisplayMediaStreamOptions;
  const stream = await navigator.mediaDevices.getDisplayMedia(options);
  if (stream.getAudioTracks().length === 0) {
    stopStreams([stream]);
    throw new TabCaptureError(NO_SOUND);
  }
  return stream;
}

/** Call from a click: the browser's tab chooser needs one. Null when the person closed it. */
export async function startTabCapture(
  options: StartTabCaptureRequest & { mic: boolean },
): Promise<StartTabCaptureResponse["meeting"] | null> {
  if (session || starting) throw new TabCaptureError("A meeting is already being transcribed from this page.");
  starting = true;
  const streams: MediaStream[] = [];
  let context: AudioContext | null = null;
  try {
    let tab: MediaStream;
    try {
      tab = await chooseTab();
    } catch (err) {
      if (err instanceof DOMException && err.name === "NotAllowedError") return null;
      throw err;
    }
    streams.push(tab);
    let mic: MediaStream | null = null;
    if (options.mic) {
      try {
        mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch {
        throw new TabCaptureError(NO_MIC);
      }
      streams.push(mic);
    }
    context = new AudioContext({ sampleRate: TAB_SAMPLE_RATE });
    await context.audioWorklet.addModule(withBasePath("/tab-capture/frames.js"));

    const res = await fetch("/api/meetings/tab", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: options.title, visibility: options.visibility } satisfies StartTabCaptureRequest),
    });
    const body = (await res.json().catch(() => ({}))) as Partial<StartTabCaptureResponse> & { error?: string };
    if (!res.ok || !body.meeting) throw new TabCaptureError(body.error ?? "Couldn't start the meeting. Try again.");

    begin(body.meeting.id, streams, tab, mic, context);
    return body.meeting;
  } catch (err) {
    stopStreams(streams);
    void context?.close();
    throw err;
  } finally {
    starting = false;
  }
}

function begin(meetingId: string, streams: MediaStream[], tab: MediaStream, mic: MediaStream | null, context: AudioContext): void {
  const s: Session = {
    meetingId,
    streams,
    mic,
    context,
    segmenters: {},
    micWaiting: [],
    queue: [],
    sending: false,
    nextAt: 0,
    lastSentAt: Date.now(),
    heardAll: false,
    // Also driven by the sound (onBlock), because a background tab's timers slow to one a minute.
    timer: setInterval(() => void send(s), 1_000),
  };
  session = s;
  set({ ...IDLE, phase: "live", meetingId, hasMic: !!mic, micOn: !!mic });

  for (const [channel, stream] of [["tab", tab], ["mic", mic]] as const) {
    if (!stream) continue;
    s.segmenters[channel] = new Segmenter(channel);
    const node = new AudioWorkletNode(context, "arctic-frames", { numberOfOutputs: 0 });
    node.port.onmessage = (e: MessageEvent<Float32Array>) => onBlock(s, channel, e.data);
    context.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(node);
  }

  // "Stop sharing", or the meeting's tab closing, ends the meeting.
  for (const t of tab.getTracks()) t.addEventListener("ended", () => session === s && stopTabCapture());
  // Unplugged: the meeting goes on without it.
  mic?.getAudioTracks()[0]?.addEventListener("ended", () => {
    if (session === s && state.phase === "live") set({ hasMic: false, micOn: false });
  });
  window.addEventListener("beforeunload", warnBeforeLeaving);
  window.addEventListener("pagehide", leave);
  // Waking from sleep can leave the audio paused.
  context.addEventListener("statechange", () => {
    if (session === s && state.phase === "live" && context.state !== "running" && context.state !== "closed") void context.resume();
  });
  void context.resume();
}

function onBlock(s: Session, channel: TabChannel, block: Float32Array): void {
  const segmenter = s.segmenters[channel];
  if (session !== s || s.heardAll || !segmenter) return;
  for (let i = 0; i + FRAME <= block.length; i += FRAME) {
    const u = segmenter.push(block.subarray(i, i + FRAME));
    if (u) heard(s, u);
  }
  releaseMic(s);
  if (channel !== "tab") return;
  const sec = Math.floor(segmenter.now);
  if (sec !== state.elapsedSec) {
    set({ elapsedSec: sec });
    if (sec >= TAB_MAX_SEC) stopTabCapture();
    void send(s);
  }
}

function heard(s: Session, u: Utterance): void {
  if (u.channel === "mic") s.micWaiting.push(u);
  else enqueue(s, u);
}

function releaseMic(s: Session): void {
  const tabOpen = s.segmenters.tab?.openSince ?? Infinity;
  while (s.micWaiting.length > 0 && s.micWaiting[0].end <= tabOpen) enqueue(s, s.micWaiting.shift()!);
}

function enqueue(s: Session, u: Utterance): void {
  s.queue.push({ ...u, id: `tab_${crypto.randomUUID().replace(/-/g, "")}`, failures: 0 });
  if (state.phase === "live" && s.queue.reduce((n, q) => n + q.end - q.start, 0) > MAX_UNSENT_SEC) {
    set({ problem: TOO_FAR_BEHIND });
    stopTabCapture();
  }
  void send(s);
}

const beat = (s: Session, done: boolean, keepalive = false) =>
  fetch(`/api/meetings/${s.meetingId}/tab`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ elapsedSec: state.elapsedSec, ...(done ? { done } : {}) } satisfies TabBeatRequest),
    keepalive,
    ...(keepalive ? {} : { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
  });

const sendAudio = (s: Session, u: Queued) =>
  fetch(
    `/api/meetings/${s.meetingId}/tab/audio?${tabAudioQuery({ id: u.id, channel: u.channel, t: u.start, tEnd: u.end, elapsedSec: state.elapsedSec })}`,
    { method: "POST", headers: { "Content-Type": "audio/wav" }, body: toWav(u.audio), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
  );

/** In order and one at a time; with nothing waiting, a heartbeat when due, or the end. */
async function send(s: Session): Promise<void> {
  if (session !== s || s.sending) return;
  s.sending = true;
  try {
    while (session === s && Date.now() >= s.nextAt) {
      const next = s.queue[0];
      const done = !next && s.heardAll;
      if (!next && !done && Date.now() - s.lastSentAt < TAB_HEARTBEAT_MS) return;

      const res = await (next ? sendAudio(s, next) : beat(s, done)).catch(() => null);
      // Deleted meanwhile, or no longer this person's.
      if (res?.status === 404) return end(s, done ? state.problem : SERVER_ENDED);
      // The rest must not wait for ever behind audio that is refused or fails to decode.
      const refused = !!res && (res.status === 502 || res.status === 400 || res.status === 413);
      const letGo = next && refused && ++next.failures >= MAX_DECODE_FAILURES;
      if (!res?.ok && !letGo) {
        s.nextAt = Date.now() + Math.max(RETRY_MS, Number(res?.headers.get("retry-after")) * 1000 || 0);
        if (!state.behind) set({ behind: true });
        return;
      }
      if (next) s.queue.shift();
      s.lastSentAt = Date.now();
      if (state.behind) set({ behind: false });
      if (done) return end(s, state.problem);
      const ended = res?.ok && ((await res.json().catch(() => null)) as TabCaptureResponse | null)?.ended;
      if (ended && state.phase === "live") {
        set({ problem: SERVER_ENDED });
        stopTabCapture();
      }
    }
  } finally {
    s.sending = false;
  }
}

/** What was already heard is still sent, then the meeting ends. */
export function stopTabCapture(): void {
  const s = session;
  if (!s || state.phase !== "live") return;
  set({ phase: "finishing" });
  // The audio thread hands over a block every quarter second: let the last one through.
  setTimeout(() => {
    stopStreams(s.streams);
    void s.context.close();
    for (const channel of ["tab", "mic"] as const) {
      const u = s.segmenters[channel]?.close();
      if (u) heard(s, u);
    }
    releaseMic(s);
    s.heardAll = true;
    void send(s);
  }, 300);
}

export function setTabCaptureMic(on: boolean): void {
  if (!session?.mic) return;
  for (const t of session.mic.getAudioTracks()) t.enabled = on;
  set({ micOn: on });
}

export function dismissTabCaptureProblem(): void {
  set({ problem: null });
}

function end(s: Session, problem: string | null): void {
  if (session !== s) return;
  session = null;
  clearInterval(s.timer);
  stopStreams(s.streams);
  if (s.context.state !== "closed") void s.context.close();
  window.removeEventListener("beforeunload", warnBeforeLeaving);
  window.removeEventListener("pagehide", leave);
  set({ ...IDLE, problem });
}

function warnBeforeLeaving(e: BeforeUnloadEvent): void {
  e.preventDefault();
  e.returnValue = "";
}

/** The page is really going away: end the meeting with what the server has. */
function leave(): void {
  if (session) void beat(session, true, true);
}
