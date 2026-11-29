import type { Call, Device } from "@twilio/voice-sdk";
import type { CallWarning, DeviceCredential, LineEvent, PreflightResult, SoftphoneAdapter, SoftphoneCall } from "./types";
import { twilioVolumeToDb } from "../levels";
import { watchQuality } from "./quality";
import { type AudioProcessorLike, createLeveller } from "./leveller";

/** The only file that touches the Twilio Voice JS SDK (loaded on demand). */
const loadSdk = () => import("@twilio/voice-sdk");

/**
 * Opus first, PCMU as the fallback. The SDK's default is the reverse, and PCMU has no loss concealment
 * of its own: on a lossy or long browser leg (an agent in South Africa reaches the Dublin edge over the public
 * internet) every lost packet is a gap the agent hears. Opus carries forward error correction at half the bandwidth,
 * and it is what Twilio recommends. The phone side stays narrowband either way; this is the agent's own leg only.
 * The headset check offers the same order, so it measures the codec the call will use.
 */
const CODECS = ["opus", "pcmu"] as Call.Codec[];

/**
 * CC-30: on a call she dials, the agent's microphone opens at the answer, not at the dial. On Bastian's
 * PC (Windows, Chrome, a wired USB headset) every sound turns quiet as soon as a page opens the microphone — with
 * Chrome's call processing off, and with Windows set to do nothing during calls — so the ring the line plays from the
 * dial reached him barely audible, while the same ring with no microphone open is loud. Until the answer the call
 * sends silence; then the headset is opened with the constraints the SDK asked for and fed into the same track, so
 * nothing is renegotiated and mute keeps working. Only where the microphone is already allowed (no prompt at the
 * answer) and Web Audio runs; anywhere else the microphone opens at the dial, as before.
 */
export type HeldMic = { stream: MediaStream; open(): Promise<void>; close(): void; track(): MediaStreamTrack | null };

const allowed = async () => {
  try { return (await navigator.permissions.query({ name: "microphone" as PermissionName })).state === "granted"; } catch { return false; }
};

export async function holdMic(constraints: MediaStreamConstraints): Promise<HeldMic | null> {
  if (typeof AudioContext === "undefined" || !(await allowed())) return null;
  const context = new AudioContext();
  // ponytail: 0.5 s is ample for a context the page may start; one it may not stays suspended, so open at the dial.
  await Promise.race([context.resume().catch(() => {}), new Promise(resolve => setTimeout(resolve, 500))]);
  if (context.state !== "running") { void context.close().catch(() => {}); return null; }
  const line = context.createMediaStreamDestination();
  let mic: MediaStream | null = null, closed = false, opening: Promise<void> | null = null;
  return {
    stream: line.stream,
    open: () => opening ??= (async () => {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      if (closed) { stream.getTracks().forEach(track => track.stop()); return; }
      mic = stream;
      context.createMediaStreamSource(stream).connect(line);
    })(),
    close: () => {
      closed = true;
      mic?.getTracks().forEach(track => track.stop());
      void context.close().catch(() => {});
    },
    // CC-44: the headset itself, not the line it feeds (which is what the call sends from).
    track: () => mic?.getAudioTracks()[0] ?? null,
  };
}

/** One call's microphone, held until the answer: `held` once the SDK has asked for it, `open` once the console has. */
type MicSlot = { held: HeldMic | null; open: boolean };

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
export function twilioWarning(name: unknown): CallWarning {
  const n = typeof name === "string" ? name : "unknown";
  return { code: n, name: n, kind: n === "constant-audio-output-level" ? "quiet-caller" : n === "constant-audio-input-level" ? "quiet-mic" : "media" };
}

/**
 * CC-44: the call's RTCPeerConnection. The SDK (2.18) exposes none; it is its private `_mediaHandler.version.pc`
 * (`lib/twilio/call.ts`, `rtc/peerconnection.ts`). An SDK that moves it leaves the report empty, nothing worse.
 */
const peerOf = (call: Call) => (call as unknown as { _mediaHandler?: { version?: { pc?: RTCPeerConnection } } })._mediaHandler?.version?.pc;

/**
 * Plays the call through the speaker she picked. With a USB hub that also drives a screen, Windows can move
 * its default output, so Cape no longer just follows it. The SDK lists the outputs a moment after a Device is made and
 * `set` refuses an id it has not listed yet, hence the short retry; one that never appears (unplugged) keeps the default.
 */
/** The caller's voice is levelled before it plays (`leveller.ts`); a Device that refuses it plays as before. */
function level(made: Device, leveller: AudioProcessorLike) {
  try { void made.audio?.addProcessor(leveller, true).catch(() => {}); } catch { /* plays as before */ }
}

async function useSpeaker(made: Device, id: string | null): Promise<void> {
  if (!made.audio?.isOutputSelectionSupported) return;
  for (let tries = 0; tries < 10; tries++) {
    try { await made.audio.speakerDevices.set(id ?? "default"); return; } catch { await new Promise(resolve => setTimeout(resolve, 200)); }
  }
}

function wrapCall(call: Call, onClosed: () => void, slot: MicSlot | null = null, context: () => AudioContext | null = () => null,
  speaker: () => string | null = () => null): SoftphoneCall {
  // The SDK reports both sides' volume about every 50 ms; the console reads the latest pair on its own clock.
  let volume: { input: number; output: number } | null = null;
  call.on("volume", (input: number, output: number) => { volume = { input, output }; });
  // CC-44: from the answer, what the browser does to the call's sound; the microphone is the held headset (CC-30), else
  // the track the call sends.
  let quality: ReturnType<typeof watchQuality> | null = null;
  call.on("accept", () => {
    quality ??= watchQuality(() => peerOf(call), () => slot?.held?.track() ?? peerOf(call)?.getSenders().find(s => s.track?.kind === "audio")?.track, context, speaker);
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
    levels: () => volume ? { local: twilioVolumeToDb(volume.input), remote: twilioVolumeToDb(volume.output) } : { local: null, remote: null },
    on: (event, listener) => {
      // The SDK ends a call three ways; the console treats them alike.
      if (event === "ended") for (const name of ["disconnect", "cancel", "reject"] as const) call.on(name, () => listener());
      // A silent microphone is the point while it is held (CC-30), not a fault to report.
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
  /** One leveller for every Device this line makes, so a volume change reaches the call in progress. */
  const leveller = createLeveller();
  const live = new Set<SoftphoneCall>();
  const errorListeners: Array<(detail?: unknown) => void> = [], expiryListeners: Array<() => void> = [];
  const lineListeners: Array<(event: LineEvent) => void> = [];
  /** The next call's microphone slot (CC-30), taken by the SDK's first request for a microphone. */
  let pending: MicSlot | null = null;
  const getUserMedia = async (constraints: MediaStreamConstraints) => {
    const slot = pending;
    pending = null;
    if (slot && !slot.open) slot.held = await holdMic(constraints);
    return slot?.held && !slot.open ? slot.held.stream : navigator.mediaDevices.getUserMedia(constraints);
  };
  const tell = (event: LineEvent) => { for (const listener of lineListeners) listener(event); };
  function create(Sdk: typeof Device, next: DeviceCredential): Device {
    const made = new Sdk(next.token, {
      ...(next.edge === null ? {} : { edge: next.edge }),
      closeProtection: true,
      codecPreferences: CODECS,
      getUserMedia,
      // No incoming grant/register (SP-2).
      logLevel: "silent",
    });
    made.on("error", (error: unknown, call?: Call) => {
      if (made !== device) return;
      if (LINE_ERRORS.has(Number((error as { code?: unknown })?.code))) dropped(`signalling lost (${(error as { code: unknown }).code})`);
      // CC-10: a signalling error the SDK ties to one call (it names the call, and that Call emits nothing itself) is the
      // call's: the console ends that call and she stays Available, as on Telnyx — never the whole console offline.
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
   * A Device that is never registered (SP-2) keeps no connection between calls: a new one is the whole of signing
   * in again, and there is nothing to retry. A call in progress keeps the old Device until it ends.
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
      }, slot, () => sdk?.audioContext ?? null, () => speaker);
      live.add(wrapped);
      return wrapped;
    },
    setSpeaker(id) {
      speaker = id;
      if (device) void useSpeaker(device, id);
    },
    setCallerVolume: next => leveller.setVolume(next),
    async echo(probe) {
      const { Device } = await loadSdk();
      const test = new Device(probe.token, { ...(probe.edge === null ? {} : { edge: probe.edge }), codecPreferences: CODECS, logLevel: "silent" });
      level(test, leveller);
      await useSpeaker(test, speaker);
      return wrapCall(await test.connect(), () => test.destroy(), null, () => Device.audioContext ?? null, () => speaker);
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
