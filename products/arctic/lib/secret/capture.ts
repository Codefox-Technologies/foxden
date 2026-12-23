/**
 * The tab and the microphone are transcribed here in a Web Worker, and only sealed words are saved. No audio
 * and no text leave the browser in the clear, and nothing here may log either.
 * A module-level store, because closing a dialog or changing page must not end a capture.
 */
import { useSyncExternalStore } from "react";
import { withBasePath } from "@codefox/shared/http/base-path";
import { TAB_MAX_SEC, TAB_SAMPLE_RATE, type TabChannel } from "../tab-capture/contract";
import { chooseTab, tabCaptureSupported, TabCaptureError } from "../tab-capture/capture";
import { FRAME, Segmenter, type Utterance } from "../tab-capture/speech";
import { newSecretId, type SecretBody, type SecretHead, type SecretLine } from "./contract";
import { deleteSecretMeeting, registerCaptureBusy, saveSecretMeeting, SecretError, touchSecretVault } from "./client";
import { buildLine, byStart, defaultTitle, int16ToFloat32, isMicEcho } from "./lines";
import type { AsrIn, AsrOut } from "./asr-worker";

export interface SecretCaptureState {
  /** `loading`: the model is downloading or starting. */
  phase: "idle" | "loading" | "live" | "finishing";
  meetingId: string | null;
  elapsedSec: number;
  hasMic: boolean;
  micOn: boolean;
  /** 0 to 1 while the model downloads, null otherwise. */
  modelProgress: number | null;
  pending: number;
  lineCount: number;
  /** The last sealed save failed (offline): kept in memory and retried. */
  behind: boolean;
  problem: string | null;
}

const IDLE: SecretCaptureState = {
  phase: "idle",
  meetingId: null,
  elapsedSec: 0,
  hasMic: false,
  micOn: false,
  modelProgress: null,
  pending: 0,
  lineCount: 0,
  behind: false,
  problem: null,
};

let state = IDLE;
const listeners = new Set<() => void>();

function set(change: Partial<SecretCaptureState>): void {
  state = { ...state, ...change };
  for (const l of listeners) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useSecretCapture(): SecretCaptureState {
  return useSyncExternalStore(subscribe, () => state, () => IDLE);
}

export function secretCaptureSupported(): boolean {
  return tabCaptureSupported() && typeof Worker !== "undefined" && typeof crypto !== "undefined" && !!crypto.subtle;
}

const NO_MIC = "Your microphone can't be used here. Allow it for this site in your browser, or turn the microphone off here.";
const LOCKED = "Unlock your encrypted meetings first.";
const SAVE_EVERY_MS = 15_000;
const RETRY_MS = 5_000;

let worker: Worker | null = null;
let modelReady: Promise<void> | null = null;
const waitingFor = new Map<string, (text: string) => void>();

function onWorker(e: MessageEvent<AsrOut>, done: () => void, fail: (err: Error) => void): void {
  const m = e.data;
  if (m.type === "progress") {
    if (m.total > 0) set({ modelProgress: Math.min(1, m.loaded / m.total) });
  } else if (m.type === "ready") {
    set({ modelProgress: null });
    done();
  } else if (m.type === "error") {
    fail(new SecretError(`The speech model could not start: ${m.message}`));
  } else {
    const resolve = waitingFor.get(m.id);
    waitingFor.delete(m.id);
    resolve?.(m.text);
  }
}

/** Safe to call again. */
function loadModel(): Promise<void> {
  if (modelReady) return modelReady;
  const w = new Worker(new URL("./asr-worker.ts", import.meta.url), { type: "module" });
  worker = w;
  modelReady = new Promise<void>((done, fail) => {
    w.onmessage = (e: MessageEvent<AsrOut>) => onWorker(e, done, fail);
    w.onerror = () => fail(new SecretError("The speech model could not start in this browser."));
    w.postMessage({ type: "load", basePath: withBasePath("/").replace(/\/$/, "") } satisfies AsrIn);
  });
  modelReady.catch(() => {
    // A failed start may be tried again.
    w.terminate();
    if (worker === w) worker = null;
    modelReady = null;
    set({ modelProgress: null });
  });
  return modelReady;
}

/** Safe to call again. */
export function preloadSecretModel(): void {
  if (!secretCaptureSupported()) return;
  set({ modelProgress: state.modelProgress ?? 0 });
  loadModel().catch(() => undefined);
}

function transcribe(audio: Float32Array<ArrayBuffer>): Promise<string> {
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    waitingFor.set(id, resolve);
    worker?.postMessage({ type: "transcribe", id, audio } satisfies AsrIn, [audio.buffer]);
  });
}

interface Session {
  id: string;
  title: string;
  startedAt: string;
  streams: MediaStream[];
  mic: MediaStream | null;
  context: AudioContext;
  segmenters: Partial<Record<TabChannel, Segmenter>>;
  /** Held until the tab's overlapping words have gone first, so an echo can be told. */
  micWaiting: Utterance[];
  lines: SecretLine[];
  inFlight: number;
  /** Every sound is with the model. */
  heardAll: boolean;
  dirty: boolean;
  saving: boolean;
  lastSaveAt: number;
  nextSaveAt: number;
  timer: ReturnType<typeof setInterval>;
}

let session: Session | null = null;
let starting = false;
registerCaptureBusy(() => state.phase !== "idle");

const stopStreams = (streams: readonly MediaStream[]) => streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));

const headOf = (s: Session, done: boolean): SecretHead => ({
  title: s.title,
  startedAt: s.startedAt,
  durationSec: state.elapsedSec,
  state: done ? "done" : "live",
});

/** A failure keeps it in memory for the next try. */
async function save(s: Session, done: boolean): Promise<boolean> {
  if (s.saving) return false;
  s.saving = true;
  const count = s.lines.length;
  try {
    const body: SecretBody = { lines: byStart(s.lines), notes: "" };
    await saveSecretMeeting(s.id, headOf(s, done), body);
    touchSecretVault();
    s.lastSaveAt = Date.now();
    s.dirty = s.lines.length !== count;
    if (state.behind) set({ behind: false });
    return true;
  } catch (err) {
    if (err instanceof SecretError && err.message === LOCKED) set({ problem: LOCKED });
    s.nextSaveAt = Date.now() + RETRY_MS;
    if (!state.behind) set({ behind: true });
    return false;
  } finally {
    s.saving = false;
  }
}

/** Call from a click: the browser's tab chooser needs one. Null when the person closed it. */
export async function startSecretCapture(opts: { title?: string; mic: boolean }): Promise<{ id: string } | null> {
  if (session || starting) throw new SecretError("A meeting is already being captured from this page.");
  starting = true;
  const streams: MediaStream[] = [];
  let context: AudioContext | null = null;
  let saved = false;
  const id = newSecretId();
  try {
    let tab: MediaStream;
    try {
      tab = await chooseTab();
    } catch (err) {
      if (err instanceof DOMException && err.name === "NotAllowedError") return null;
      if (err instanceof TabCaptureError) throw new SecretError(err.message);
      throw err;
    }
    streams.push(tab);
    let mic: MediaStream | null = null;
    if (opts.mic) {
      try {
        mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch {
        throw new SecretError(NO_MIC);
      }
      streams.push(mic);
    }

    const now = new Date();
    const title = opts.title?.trim() || defaultTitle(now);
    const startedAt = now.toISOString();
    // First, because it tells at once whether the vault is open, before anything is downloaded.
    try {
      await saveSecretMeeting(id, { title, startedAt, durationSec: 0, state: "live" }, { lines: [], notes: "" });
      saved = true;
      touchSecretVault();
    } catch (err) {
      if (err instanceof SecretError && err.message === LOCKED) throw err;
      // Offline: kept and retried.
    }

    set({ ...IDLE, phase: "loading", meetingId: id, modelProgress: state.modelProgress ?? 0 });
    await loadModel();
    set({ modelProgress: null });

    context = new AudioContext({ sampleRate: TAB_SAMPLE_RATE });
    await context.audioWorklet.addModule(withBasePath("/tab-capture/frames.js"));
    begin({ id, title, startedAt, streams, tab, mic, context, saved });
    return { id };
  } catch (err) {
    stopStreams(streams);
    void context?.close();
    if (saved) void deleteSecretMeeting(id).catch(() => undefined);
    set({ ...IDLE });
    throw err;
  } finally {
    starting = false;
  }
}

function begin(o: { id: string; title: string; startedAt: string; streams: MediaStream[]; tab: MediaStream; mic: MediaStream | null; context: AudioContext; saved: boolean }): void {
  const { context, tab, mic } = o;
  const s: Session = {
    id: o.id,
    title: o.title,
    startedAt: o.startedAt,
    streams: o.streams,
    mic,
    context,
    segmenters: {},
    micWaiting: [],
    lines: [],
    inFlight: 0,
    heardAll: false,
    dirty: !o.saved,
    saving: false,
    lastSaveAt: Date.now(),
    nextSaveAt: 0,
    // Also driven by the sound (onBlock), because a background tab's timers slow to one a minute.
    timer: setInterval(() => void tick(s), 1_000),
  };
  session = s;
  set({ ...IDLE, phase: "live", meetingId: s.id, hasMic: !!mic, micOn: !!mic, behind: !o.saved });

  for (const [channel, stream] of [["tab", tab], ["mic", mic]] as const) {
    if (!stream) continue;
    s.segmenters[channel] = new Segmenter(channel);
    const node = new AudioWorkletNode(context, "arctic-frames", { numberOfOutputs: 0 });
    node.port.onmessage = (e: MessageEvent<Float32Array>) => onBlock(s, channel, e.data);
    context.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(node);
  }

  // "Stop sharing", or the meeting's tab closing, ends the capture.
  for (const t of tab.getTracks()) t.addEventListener("ended", () => session === s && stopSecretCapture());
  mic?.getAudioTracks()[0]?.addEventListener("ended", () => {
    if (session === s && state.phase === "live") set({ hasMic: false, micOn: false });
  });
  window.addEventListener("beforeunload", warnBeforeLeaving);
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
    if (sec >= TAB_MAX_SEC) stopSecretCapture();
    void tick(s);
  }
}

function heard(s: Session, u: Utterance): void {
  if (u.channel === "mic") s.micWaiting.push(u);
  else toModel(s, u);
  set({ pending: s.inFlight + s.micWaiting.length });
}

function releaseMic(s: Session): void {
  const tabOpen = s.segmenters.tab?.openSince ?? Infinity;
  while (s.micWaiting.length > 0 && s.micWaiting[0].end <= tabOpen) toModel(s, s.micWaiting.shift()!);
  set({ pending: s.inFlight + s.micWaiting.length });
}

function toModel(s: Session, u: Utterance): void {
  s.inFlight++;
  void transcribe(int16ToFloat32(u.audio)).then((text) => {
    s.inFlight--;
    const line = buildLine(`ln_${crypto.randomUUID().replace(/-/g, "")}`, u.channel, u.start, u.end, text);
    if (line && !isMicEcho(line, s.lines)) {
      s.lines.push(line);
      s.dirty = true;
      set({ lineCount: s.lines.length });
    }
    set({ pending: s.inFlight + s.micWaiting.length });
    void tick(s);
  });
}

async function tick(s: Session): Promise<void> {
  if (session !== s || s.saving) return;
  const now = Date.now();
  if (s.heardAll && s.inFlight === 0 && s.micWaiting.length === 0) {
    if (now < s.nextSaveAt) return;
    if (await save(s, true)) end(s, state.problem);
    return;
  }
  if (s.dirty && now >= s.nextSaveAt && now - s.lastSaveAt >= SAVE_EVERY_MS) await save(s, false);
}

/** What was already heard is still transcribed and saved. */
export function stopSecretCapture(): void {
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
    for (const u of s.micWaiting.splice(0)) toModel(s, u);
    void tick(s);
  }, 300);
}

export function setSecretCaptureMic(on: boolean): void {
  if (!session?.mic) return;
  for (const t of session.mic.getAudioTracks()) t.enabled = on;
  set({ micOn: on });
}

export function dismissSecretCaptureProblem(): void {
  set({ problem: null });
}

function end(s: Session, problem: string | null): void {
  if (session !== s) return;
  session = null;
  clearInterval(s.timer);
  stopStreams(s.streams);
  if (s.context.state !== "closed") void s.context.close();
  window.removeEventListener("beforeunload", warnBeforeLeaving);
  set({ ...IDLE, problem });
}

function warnBeforeLeaving(e: BeforeUnloadEvent): void {
  e.preventDefault();
  e.returnValue = "";
}

/** Empty while this tab is not capturing `id`. */
export function useSecretLiveLines(id: string): SecretLine[] {
  return useSyncExternalStore(
    subscribe,
    () => (session && session.id === id ? liveSnapshot(session, state.lineCount) : EMPTY),
    () => EMPTY,
  );
}

const EMPTY: SecretLine[] = [];
let snapshot: { id: string; count: number; lines: SecretLine[] } | null = null;
/** A stable array until a line is added, as useSyncExternalStore needs. */
function liveSnapshot(s: Session, count: number): SecretLine[] {
  if (!snapshot || snapshot.id !== s.id || snapshot.count !== count) snapshot = { id: s.id, count, lines: byStart(s.lines) };
  return snapshot.lines;
}
