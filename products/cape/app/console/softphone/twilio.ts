import type { Call, Device } from "@twilio/voice-sdk";
import type { CallWarning, DeviceCredential, LineEvent, PreflightResult, SoftphoneAdapter, SoftphoneCall } from "./types";
import { twilioVolumeToDb } from "../levels";
import { watchQuality } from "./quality";
import { type AudioProcessorLike, createLeveller } from "./leveller";
import { holdMic, type MicSlot, openMic } from "./held-mic";

const loadSdk = () => import("@twilio/voice-sdk");

/**
 * Opus first: the SDK's default is PCMU, which has no loss concealment, so on a long browser leg every lost packet is a gap the
 * agent hears. The headset check offers the same order, so it measures the codec the call will use.
 */
const CODECS = ["opus", "pcmu"] as Call.Codec[];

type Report = {
  samples: unknown[];
  warnings: unknown[];
  isTurnRequired?: boolean;
  stats?: { rtt: { average: number }; jitter: { average: number } };
  totals?: { packetsLost: number; packetsReceived: number };
};

export function classifyPreflight(report: Report): PreflightResult {
  if (!report.samples.length || !report.stats || !report.totals || report.totals.packetsReceived <= 0) return "fail";
  const loss = report.totals.packetsLost / (report.totals.packetsReceived + report.totals.packetsLost);
  if (report.warnings.length || report.stats.rtt.average >= 150 || report.stats.jitter.average >= 30 || loss >= 0.01) return "degraded";
  return report.isTurnRequired ? "pass_relay" : "pass";
}

async function runPreflight(credential: DeviceCredential, signal: AbortSignal): Promise<PreflightResult> {
  const { Device } = await loadSdk();
  return new Promise<PreflightResult>((resolve, reject) => {
    const test = Device.runPreflight(credential.token, { ...(credential.edge ? { edge: credential.edge } : {}), codecPreferences: CODECS, fakeMicInput: true, logLevel: "silent", signalingTimeoutMs: 8000 });
    let settled = false;
    const finish = (result?: PreflightResult, error?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      test.stop();
      if (error) reject(error); else resolve(result!);
    };
    const abort = () => finish(undefined, new DOMException("Cancelled", "AbortError"));
    // The SDK's echo test alone runs a fixed 20 s (ECHO_TEST_DURATION) after
    // registration, so the ceiling sits above that plus signaling.
    const timeout = setTimeout(() => finish(undefined, new Error("Pre-flight timed out. Check your connection and retry the check.")), 35000);
    signal.addEventListener("abort", abort, { once: true });
    test.on("completed", (report) => finish(classifyPreflight(report)));
    test.on("failed", (error) => finish(undefined, error));
    if (signal.aborted) abort();
  });
}

/** The Device's own errors that mean its signalling connection is gone (31009 no transport, 53000/53001 signalling), not a call's. */
const LINE_ERRORS = new Set([31009, 53000, 53001]);
/** Twilio's call warnings by name (`CallWarning`): a constant level is a silent side, not a fault. */
function twilioWarning(name: unknown): CallWarning {
  const n = typeof name === "string" ? name : "unknown";
  return { code: n, name: n, kind: n === "constant-audio-output-level" ? "quiet-caller" : n === "constant-audio-input-level" ? "quiet-mic" : "media" };
}

/**
 * The call's RTCPeerConnection. The SDK (2.18) exposes none; this is its private `_mediaHandler.version.pc`. An SDK that moves it
 * leaves the report empty, nothing worse.
 */
const peerOf = (call: Call) => (call as unknown as { _mediaHandler?: { version?: { pc?: RTCPeerConnection } } })._mediaHandler?.version?.pc;

/**
 * Plays the call through the speaker she picked: Windows can move its default output. The SDK lists the outputs a moment after a
 * Device is made and `set` refuses an id it has not listed yet, hence the short retry; one that never appears keeps the default.
 */
function level(made: Device, leveller: AudioProcessorLike) {
  try { void made.audio?.addProcessor(leveller, true).catch(() => {}); } catch { }
}

async function useSpeaker(made: Device, id: string | null): Promise<void> {
  if (!made.audio?.isOutputSelectionSupported) return;
  for (let tries = 0; tries < 10; tries++) {
    try { await made.audio.speakerDevices.set(id ?? "default"); return; } catch { await new Promise(resolve => setTimeout(resolve, 200)); }
  }
}

function wrapCall(call: Call, onClosed: () => void, slot: MicSlot | null = null, context: () => AudioContext | null = () => null,
  speaker: () => string | null = () => null, chosenMic: () => string | null = () => null): SoftphoneCall {
  const micTrack = () => slot?.held?.track() ?? peerOf(call)?.getSenders().find(s => s.track?.kind === "audio")?.track;
  // The SDK reports both sides' volume about every 50 ms; the console reads the latest pair on its own clock.
  let volume: { input: number; output: number } | null = null;
  call.on("volume", (input: number, output: number) => { volume = { input, output }; });
  let quality: ReturnType<typeof watchQuality> | null = null;
  call.on("accept", () => {
    quality ??= watchQuality(() => peerOf(call), micTrack, context, speaker,
      { remote: () => call.getRemoteStream()?.getAudioTracks()[0], chosenMic });
  });
  for (const name of ["disconnect", "cancel", "reject"] as const) call.on(name, () => { quality?.stop(); slot?.held?.close(); onClosed(); });
  return {
    status: () => {
      const status = call.status();
      return status === "open" ? "open" : status === "closed" ? "closed" : "connecting";
    },
    mute: on => call.mute(on),
    isMuted: () => call.isMuted(),
    sendDigits: digits => call.sendDigits(digits),
    hangup: () => call.disconnect(),
    audioReport: () => quality?.report() ?? null,
    microphone: () => micTrack()?.label || null,
    levels: () => volume ? { local: twilioVolumeToDb(volume.input), remote: twilioVolumeToDb(volume.output) } : { local: null, remote: null },
    on: (event, listener) => {
      // The SDK ends a call three ways; the console treats them alike.
      if (event === "ended") for (const name of ["disconnect", "cancel", "reject"] as const) call.on(name, () => listener());
      // A silent microphone is the point while it is held.
      else if (event === "warning") call.on("warning", (name: string) => { if (!(slot && !slot.open && name === "constant-audio-input-level")) listener(twilioWarning(name)); });
      else call.on(event, listener);
    },
    openMic: () => {
      if (!slot || slot.open) return;
      slot.open = true;
      // She cannot be heard without it: a microphone that fails to open is the call's error, as at the dial.
      slot.held?.open().catch(error => call.emit("error", error));
    },
  };
}

export function createTwilioSoftphone(): SoftphoneAdapter {
  let sdk: typeof Device | undefined;
  let device: Device | undefined;
  let destroyed = false;
  let credential: DeviceCredential | undefined;
  let down: string | null = null;
  let speaker: string | null = null;
  let mic: string | null = null;
  /** One leveller for every Device this line makes, so a volume change reaches the call in progress. */
  const leveller = createLeveller();
  const live = new Set<SoftphoneCall>();
  const errorListeners: Array<(detail?: unknown) => void> = [], expiryListeners: Array<() => void> = [];
  const lineListeners: Array<(event: LineEvent) => void> = [];
  let pending: MicSlot | null = null;
  const getUserMedia = async (constraints: MediaStreamConstraints) => {
    const slot = pending;
    pending = null;
    if (slot && !slot.open) slot.held = await holdMic(constraints, mic);
    return slot?.held && !slot.open ? slot.held.stream : openMic(constraints, mic);
  };
  const tell = (event: LineEvent) => { for (const listener of lineListeners) listener(event); };
  function create(Sdk: typeof Device, next: DeviceCredential): Device {
    const made = new Sdk(next.token, {
      ...(next.edge === null ? {} : { edge: next.edge }),
      closeProtection: true,
      codecPreferences: CODECS,
      getUserMedia,
      // No incoming grant/register.
      logLevel: "silent",
    });
    made.on("error", (error: unknown, call?: Call) => {
      if (made !== device) return;
      if (LINE_ERRORS.has(Number((error as { code?: unknown })?.code))) dropped(`signalling lost (${(error as { code: unknown }).code})`);
      // A signalling error the SDK ties to one call is the call's: the console ends that call and she stays Available,
      // never the whole console offline.
      else if (call) { if (call.status() !== "closed") call.emit("error", error); }
      else for (const listener of errorListeners) listener(error);
    });
    level(made, leveller);
    if (speaker !== null) void useSpeaker(made, speaker);
    made.on("tokenWillExpire", () => { if (made === device) for (const listener of expiryListeners) listener(); });
    return made;
  }
  function dropped(reason: string) {
    if (down !== null) return;
    down = reason;
    tell({ state: "down", reason });
    if (!live.size) recreate();
  }
  /**
   * A Device that is never registered keeps no connection between calls: a new one is the whole of signing in again. A call in
   * progress keeps the old Device until it ends.
   */
  function recreate() {
    if (destroyed || !sdk || !credential) return;
    device?.destroy();
    live.clear();
    device = create(sdk, credential);
    down = null;
    tell({ state: "up" });
  }
  return {
    async init(next) {
      credential = next;
      const { Device } = await loadSdk();
      if (destroyed) return;
      sdk = Device;
      device = create(Device, next);
    },
    preflight: runPreflight,
    async attach(joinToken, options) {
      if (!device) throw new Error("The softphone is not ready.");
      const slot: MicSlot | null = options?.micAtAnswer ? { held: null, open: false } : null;
      pending = slot;
      const wrapped: SoftphoneCall = wrapCall(await device.connect({ params: { joinToken } }), () => {
        live.delete(wrapped);
        if (down !== null && !live.size) recreate();
      }, slot, () => sdk?.audioContext ?? null, () => speaker, () => mic);
      live.add(wrapped);
      return wrapped;
    },
    setSpeaker(id) {
      speaker = id;
      if (device) void useSpeaker(device, id);
    },
    setCallerVolume: next => leveller.setVolume(next),
    setMicrophone(id) { mic = id; },
    async echo(probe) {
      const { Device } = await loadSdk();
      const test = new Device(probe.token, { ...(probe.edge === null ? {} : { edge: probe.edge }), codecPreferences: CODECS, logLevel: "silent",
        getUserMedia: (constraints: MediaStreamConstraints) => openMic(constraints, mic) });
      level(test, leveller);
      await useSpeaker(test, speaker);
      return wrapCall(await test.connect(), () => test.destroy(), null, () => Device.audioContext ?? null, () => speaker, () => mic);
    },
    updateCredential: next => { credential = next; device?.updateToken(next.token); },
    audioSuspended: () => !!sdk?.audioContext && sdk.audioContext.state !== "running",
    on(event: string, listener: (detail: never) => void) {
      if (event === "error") errorListeners.push(listener as (detail?: unknown) => void);
      else if (event === "line") lineListeners.push(listener as (detail: LineEvent) => void);
      else expiryListeners.push(listener as () => void);
    },
    reconnect(reason) {
      if (destroyed) return;
      if (down === null) tell({ state: "down", reason });
      down = reason;
      recreate();
    },
    destroy() {
      destroyed = true;
      device?.destroy();
    },
  };
}
