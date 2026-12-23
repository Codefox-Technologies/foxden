import type { Call, INotification, TelnyxRTC } from "@telnyx/webrtc";
import type { CallLevels, CallWarning, DeviceCredential, LineEvent, PreflightResult, SoftphoneAdapter, SoftphoneCall, SoftphoneCallEvent } from "./types";
import { dbfsFromSamples } from "../levels";
import { createLeveller } from "./leveller";
import { giveBack, takeAnalyser, watchQuality } from "./quality";
import { type HeldMic, holdMic } from "./held-mic";

/**
 * The only file that touches the Telnyx WebRTC SDK. `attach` places one call to a fixed, non-numeric destination with the join
 * token in the `X-Cape-Join` SIP header; the credential connection parks it and asks our agent-join URL. So the adapter never
 * dials a number, and it never registers to receive calls.
 */
const loadSdk = () => import("@telnyx/webrtc");

/** Must equal `JOIN_HEADER` in `lib/driver/telnyx/agent-join-receipt.ts` (the browser cannot import the driver; a unit test pins them together). */
export const JOIN_HEADER = "X-Cape-Join";
/** Not a number: the connection parks the call whatever it names, and nothing should ever route it. */
export const JOIN_DESTINATION = "cape-agent-join";
const READY_TIMEOUT_MS = 10_000;
const ICE_TIMEOUT_MS = 5_000;
/**
 * The wait before each sign-in attempt after the line dropped, then `lost`. A punt never comes back by itself (the SDK's
 * `serverDisconnect()` turns its reconnect off), and the SDK's own reconnect for an ordinary drop is unbounded in practice.
 */
export const REREGISTER_DELAYS_MS = [500, 2_000, 4_000, 8_000, 15_000] as const;
/** 2.27.10's `LOW_LOCAL_AUDIO` / `LOW_INBOUND_AUDIO`: "little sound from this side", raised on a silent caller too. */
const QUIET_WARNINGS: Record<number, CallWarning["kind"]> = { 31005: "quiet-mic", 31006: "quiet-caller" };

const ENDED = new Set(["hangup", "destroy", "purge"]);

export interface TelnyxEnvironment {
  RTCPeerConnection?: typeof RTCPeerConnection;
  document?: Document;
  userActivated?: () => boolean;
  audioContext?: () => AudioContext | null;
  sessionStorage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  leveller?: () => Leveller;
}
type Leveller = ReturnType<typeof createLeveller>;

export function defaults(): TelnyxEnvironment {
  const g = globalThis as Partial<typeof globalThis>;
  let storage: Storage | undefined;
  try { storage = g.sessionStorage; } catch { }
  return {
    RTCPeerConnection: g.RTCPeerConnection,
    document: g.document,
    userActivated: () => !g.navigator || !("userActivation" in g.navigator) || (g.navigator as Navigator & { userActivation: { hasBeenActive: boolean } }).userActivation.hasBeenActive,
    sessionStorage: storage,
    leveller: () => createLeveller(),
  };
}

/**
 * Where the SDK (2.27.10) keeps a tab's reconnect session. For 90 s after any login, a new client in the same tab logs in with
 * that id, and Telnyx punts the older socket with no reconnect and no error event, so a pre-flight probe would silently kill the
 * live client. A unit test pins these names to the installed SDK.
 */
export const SDK_SESSION_KEYS = ["telnyx-voice-sdk-session-id", "telnyx-voice-sdk-session-id-stored-at"] as const;

function callWarning(event: unknown): CallWarning {
  const warning = (event as { warning?: { code?: unknown; name?: unknown } } | undefined)?.warning;
  const code = Number(warning?.code);
  return { code: Number.isFinite(code) ? String(code) : "unknown", name: typeof warning?.name === "string" ? warning.name : "unknown",
    kind: QUIET_WARNINGS[code] ?? "media" };
}

function closeReason(phone: TelnyxRTC, detail: unknown): string {
  if (!phone.hasAutoReconnect()) return "signed out by the phone service";
  const event = (detail as { event?: { code?: unknown } } | undefined)?.event ?? detail as { code?: unknown } | undefined;
  return typeof event?.code === "number" ? `connection closed (${event.code})` : "connection closed";
}
function errorReason(event: unknown): string {
  const error = (event as { error?: unknown } | undefined)?.error ?? event;
  const message = typeof (error as { message?: unknown })?.message === "string" ? (error as { message: string }).message
    : typeof error === "string" ? error : "the phone service reported an error";
  const code = (error as { code?: unknown })?.code;
  return typeof code === "number" || typeof code === "string" ? `${message} (${code})` : message;
}

function setSessionAside(storage: TelnyxEnvironment["sessionStorage"]): (probe: TelnyxRTC) => void {
  if (!storage) return () => {};
  const saved = SDK_SESSION_KEYS.map(key => { try { return storage.getItem(key); } catch { return null; } });
  for (const key of SDK_SESSION_KEYS) try { storage.removeItem(key); } catch { }
  return probe => {
    try {
      // Only the probe's own login is undone: anything newer is the live client's (its reconnect stamps it).
      const current = storage.getItem(SDK_SESSION_KEYS[0]);
      if (current !== null && current !== probe.sessionid) return;
      SDK_SESSION_KEYS.forEach((key, i) => { const value = saved[i]; if (value === null) storage.removeItem(key); else storage.setItem(key, value); });
    } catch { }
  };
}

/** Before a sign-in that must not inherit the tab's last session. */
function forgetSession(storage: TelnyxEnvironment["sessionStorage"]) {
  for (const key of SDK_SESSION_KEYS) try { storage?.removeItem(key); } catch { }
}

function connectClient(client: TelnyxRTC, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      client.off("telnyx.ready", onReady);
      client.off("telnyx.error", onError);
      if (error) reject(error); else resolve();
    };
    const onReady = () => finish();
    const onError = (event: unknown) => finish(event instanceof Error ? event : new Error("The phone service refused the sign-in."));
    const abort = () => finish(new DOMException("Cancelled", "AbortError"));
    const timer = setTimeout(() => finish(new Error("Could not reach the phone service. Check your connection and retry.")), READY_TIMEOUT_MS);
    client.on("telnyx.ready", onReady);
    client.on("telnyx.error", onError);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    void client.connect().catch(finish);
  });
}

/**
 * Which ICE candidates this network can get from Telnyx's own STUN/TURN servers. A candidate is evidence of reachability, not of
 * media quality.
 */
async function gatherIce(Peer: typeof RTCPeerConnection, iceServers: RTCIceServer[], signal: AbortSignal): Promise<Set<string>> {
  const pc = new Peer({ iceServers });
  const types = new Set<string>();
  try {
    pc.createDataChannel("cape-preflight");
    const done = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, ICE_TIMEOUT_MS);
      const abort = () => { clearTimeout(timer); reject(new DOMException("Cancelled", "AbortError")); };
      signal.addEventListener("abort", abort, { once: true });
      pc.onicecandidate = event => {
        if (event.candidate?.type) types.add(event.candidate.type);
        else if (!event.candidate) { clearTimeout(timer); signal.removeEventListener("abort", abort); resolve(); }
      };
    });
    await pc.setLocalDescription(await pc.createOffer());
    await done;
    return types;
  } finally { pc.close(); }
}

/**
 * A reflexive candidate means UDP reaches Telnyx's STUN → `pass`; only a relay candidate means media will need TURN →
 * `pass_relay`; neither → `fail`. Never `degraded`: that needs media measured on a call, and the SDK's diagnostic call would be
 * parked and handed to our own agent-join route.
 */
export function classifyIce(types: Set<string>): PreflightResult {
  if (types.has("srflx") || types.has("prflx")) return "pass";
  return types.has("relay") ? "pass_relay" : "fail";
}

type Listener = (detail?: unknown) => void;

/**
 * Taps on the call's own streams, never connected to an output, so nothing is heard twice. Built on the first read, rebuilt if a
 * stream or the context changes, `null` while the context is missing or suspended. The analysers are pooled per context
 * (`quality.ts` `takeAnalyser`).
 */
function levelTaps(context: () => AudioContext | null) {
  type Tap = { stream: MediaStream; audio: AudioContext; source: MediaStreamAudioSourceNode; analyser: AnalyserNode; buffer: Float32Array<ArrayBuffer> };
  const taps: { local?: Tap; remote?: Tap } = {};
  const drop = (key: "local" | "remote") => {
    const tap = taps[key];
    taps[key] = undefined;
    if (!tap) return;
    try { tap.source.disconnect(); } catch { }
    giveBack(tap.audio, tap.analyser);
  };
  const read = (key: "local" | "remote", stream: MediaStream | null | undefined): number | null => {
    const audio = context();
    if (!audio || audio.state !== "running" || !stream?.getAudioTracks().length) return null;
    let tap = taps[key];
    if (!tap || tap.stream !== stream || tap.audio !== audio) {
      drop(key);
      try {
        const source = audio.createMediaStreamSource(stream), analyser = takeAnalyser(audio);
        source.connect(analyser);
        tap = taps[key] = { stream, audio, source, analyser, buffer: new Float32Array(analyser.fftSize) };
      } catch { return null; }
    }
    tap.analyser.getFloatTimeDomainData(tap.buffer);
    return dbfsFromSamples(tap.buffer);
  };
  return {
    read: (call: Call, local: MediaStream | null | undefined = call.localStream): CallLevels => ({ local: read("local", local), remote: read("remote", call.remoteStream) }),
    close: () => { drop("local"); drop("remote"); },
  };
}

/**
 * A Web Audio track reports a `deviceId` that no device list holds, so the SDK's device watcher (2.28) takes the held line for an
 * unplugged microphone and opens the default one. Hiding that id and its group leaves the watcher nothing to bind to.
 */
export function unwatched(stream: MediaStream): MediaStream {
  const line = stream.getAudioTracks()[0];
  if (line) {
    const settings = line.getSettings.bind(line);
    line.getSettings = () => { const own: MediaTrackSettings = { ...settings() }; delete own.deviceId; delete own.groupId; return own; };
  }
  return stream;
}

function sink(element: HTMLAudioElement | undefined, id: string | null) {
  const out = element as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | undefined;
  try { void out?.setSinkId?.(id ?? "").catch(() => {}); } catch { }
}

function wrapCall(client: TelnyxRTC, call: Call, context: () => AudioContext | null, onClosed: () => void,
  level?: (remote: MediaStream) => Promise<() => void>,
  devices: { speaker: () => string | null; mic: () => string | null } = { speaker: () => null, mic: () => null },
  held: HeldMic | null = null): SoftphoneCall {
  const listeners: Partial<Record<SoftphoneCallEvent, Listener[]>> = {};
  const emit = (event: SoftphoneCallEvent, detail?: unknown) => { for (const listener of listeners[event] ?? []) listener(detail); };
  let status: "connecting" | "open" | "closed" = "connecting";
  let recovering = false;
  const taps = levelTaps(context);
  let levelledFrom: MediaStream | null = null;
  let unlevel: Promise<() => void> = Promise.resolve(() => {});
  const relevel = () => {
    const remote = call.remoteStream;
    if (!level || !remote || remote === levelledFrom) return;
    levelledFrom = remote;
    unlevel = unlevel.then(release => { release(); return level(remote); }).catch(() => () => {});
  };
  // A held call sends silence until `openMic`. Before it the sent side has no microphone to read, so nothing is filed
  // as quiet.
  let micOpen = false, heldStream: MediaStream | undefined;
  const micTrack = () => held ? held.track() : call.localStream?.getAudioTracks()[0];
  const micStream = () => {
    const track = held?.track();
    if (!track) return call.localStream;
    if (heldStream?.getAudioTracks()[0] !== track) heldStream = new MediaStream([track]);
    return heldStream;
  };
  let quality: ReturnType<typeof watchQuality> | null = null;
  const onNotification = (notification: INotification) => {
    if (notification.type !== "callUpdate" || notification.call?.id !== call.id || status === "closed") return;
    const state = notification.call.state;
    if (state === "active") {
      relevel();
      if (recovering) { recovering = false; emit("reconnected"); }
      else if (status === "connecting") {
        status = "open";
        quality = watchQuality(() => call.peer?.instance, micTrack, context, devices.speaker,
          { remote: () => call.remoteStream?.getAudioTracks()[0], chosenMic: devices.mic });
        emit("accept");
      }
    } else if (state === "recovering") {
      if (!recovering) { recovering = true; emit("reconnecting"); }
    } else if (ENDED.has(state)) {
      status = "closed";
      void unlevel.then(release => release());
      quality?.stop();
      taps.close();
      held?.close();
      client.off("telnyx.notification", onNotification);
      client.off("telnyx.warning", onWarning);
      client.off("telnyx.error", onError);
      onClosed();
      emit("ended");
    }
  };
  // Only this call's warnings: a session-level one is not call quality. A silent microphone is the point while it is
  // held.
  const onWarning = (event: { callId?: string } | undefined) => {
    if (status === "closed" || event?.callId !== call.id) return;
    const warning = callWarning(event);
    if (!(held && !micOpen && warning.kind === "quiet-mic")) emit("warning", warning);
  };
  const onError = (event: { callId?: string; error?: unknown } | undefined) => {
    if (status !== "closed" && event?.callId === call.id) emit("error", event.error ?? event);
  };
  client.on("telnyx.notification", onNotification);
  client.on("telnyx.warning", onWarning);
  client.on("telnyx.error", onError);
  return {
    status: () => status,
    mute: on => (on ? call.muteAudio() : call.unmuteAudio()),
    isMuted: () => call.isAudioMuted,
    sendDigits: digits => call.dtmf(digits),
    hangup: () => { void call.hangup().catch(() => {}); },
    levels: () => status === "open" ? taps.read(call, micStream()) : { local: null, remote: null },
    audioReport: () => quality?.report() ?? null,
    microphone: () => micTrack()?.label || null,
    on: (event, listener) => { (listeners[event] ||= []).push(listener); },
    openMic: () => {
      if (!held || micOpen) return;
      micOpen = true;
      // She cannot be heard without it: a microphone that fails to open is the call's error, as at the dial.
      held.open().catch(error => emit("error", error));
    },
  };
}

export function createTelnyxSoftphone(environment: TelnyxEnvironment = defaults()): SoftphoneAdapter {
  let client: TelnyxRTC | undefined;
  let audio: HTMLAudioElement | undefined;
  let destroyed = false;
  let credential: DeviceCredential | undefined;
  let Sdk: typeof TelnyxRTC | undefined;
  let line: "up" | "down" | "lost" = "up";
  let downReason = "";
  let registering = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const live = new Set<SoftphoneCall>();
  const leveller = environment.leveller?.();
  /** The SDK's own element keeps the stream as received, muted meanwhile. */
  let levelledOut: HTMLAudioElement | undefined;
  let speaker: string | null = null, mic: string | null = null;
  async function level(remote: MediaStream): Promise<() => void> {
    const doc = environment.document;
    if (!leveller || !doc || !audio || !remote.getAudioTracks().length) return () => {};
    const processed = await leveller.createProcessedStream(remote);
    if (processed === remote) return () => {};
    if (!levelledOut) {
      levelledOut = doc.createElement("audio");
      levelledOut.autoplay = true;
      levelledOut.hidden = true;
      sink(levelledOut, speaker);
      doc.body.appendChild(levelledOut);
    }
    const out = levelledOut, sdkAudio = audio;
    out.srcObject = processed;
    // Muted only once the levelled copy plays: a page that blocks it keeps the caller heard as received.
    try { await out.play(); sdkAudio.muted = true; } catch { out.srcObject = null; void leveller.destroyProcessedStream(processed); return () => {}; }
    return () => {
      if (out.srcObject === processed) out.srcObject = null;
      sdkAudio.muted = false;
      void leveller.destroyProcessedStream(processed);
    };
  }
  const lineListeners: Array<(event: LineEvent) => void> = [];
  const tell = (event: LineEvent) => { for (const listener of lineListeners) listener(event); };

  /** From sign-in on, a session-level error or a socket the console did not close is the line dropping, never a call's. */
  function watch(phone: TelnyxRTC) {
    phone.on("telnyx.error", (event: { callId?: string; error?: unknown } | undefined) => { if (!event?.callId) dropped(phone, errorReason(event)); });
    phone.on("telnyx.socket.close", (detail: unknown) => dropped(phone, closeReason(phone, detail)));
    // The SDK's own reconnect, left to run while a call is up, came back.
    phone.on("telnyx.ready", () => { if (phone === client && line === "down" && !registering) { line = "up"; tell({ state: "up" }); } });
  }
  function dropped(phone: TelnyxRTC, reason: string) {
    if (destroyed || phone !== client || line !== "up") return;
    line = "down";
    downReason = reason;
    tell({ state: "down", reason });
    // On a call the SDK keeps the call across a socket drop and reconnects by itself (the call says "recovering"); a new
    // client now would end it. Once the call is over, or the SDK has given up (as on a punt), sign in again.
    if (live.size && phone.hasAutoReconnect()) return;
    register();
  }
  /** Let the dropped client go and sign in on a fresh one, a fresh session too: the old one may be the session Telnyx punted. */
  function register() {
    if (registering || destroyed) return;
    registering = true;
    const old = client;
    client = undefined;
    live.clear();
    if (old) void old.disconnect().catch(() => {});
    let attempt = 0;
    const next = () => {
      if (destroyed) return;
      if (attempt >= REREGISTER_DELAYS_MS.length) { registering = false; line = "lost"; tell({ state: "lost", reason: downReason }); return; }
      retry = setTimeout(() => void once(), REREGISTER_DELAYS_MS[attempt++]);
    };
    const once = async () => {
      if (destroyed || !credential || !Sdk) return;
      forgetSession(environment.sessionStorage);
      const phone = new Sdk({ login_token: credential.token });
      if (audio) phone.remoteElement = audio;
      try { await connectClient(phone); } catch { void phone.disconnect().catch(() => {}); next(); return; }
      if (destroyed) { void phone.disconnect().catch(() => {}); return; }
      client = phone;
      registering = false;
      line = "up";
      watch(phone);
      tell({ state: "up" });
    };
    next();
  }

  return {
    async init(next) {
      credential = next;
      const { TelnyxRTC } = await loadSdk();
      if (destroyed) return;
      Sdk = TelnyxRTC;
      const phone = new TelnyxRTC({ login_token: next.token });
      client = phone;
      if (environment.document) {
        audio = environment.document.createElement("audio");
        audio.autoplay = true;
        audio.hidden = true;
        sink(audio, speaker);
        environment.document.body.appendChild(audio);
        phone.remoteElement = audio;
      }
      await connectClient(phone);
      if (destroyed) { void phone.disconnect().catch(() => {}); return; }
      watch(phone);
    },
    async preflight(probeCredential: DeviceCredential, signal: AbortSignal) {
      const Peer = environment.RTCPeerConnection;
      if (!Peer) throw new Error("This browser cannot place calls.");
      const { TelnyxRTC } = await loadSdk();
      const probe = new TelnyxRTC({ login_token: probeCredential.token });
      // A fresh session of its own: reusing the live client's would get the live client punted.
      const restore = setSessionAside(environment.sessionStorage);
      try {
        await connectClient(probe, signal);
        return classifyIce(await gatherIce(Peer, probe.iceServers, signal));
      } finally {
        void probe.disconnect().catch(() => {});
        restore(probe);
      }
    },
    async attach(joinToken, options) {
      const notReady = () => new Error(registering ? "Your phone line is reconnecting." : "The softphone is not ready.");
      if (!client) throw notReady();
      // A call she dials starts on a silent line and opens her microphone at the answer (`held-mic.ts`), with what the
      // SDK itself would ask for. Null where that cannot be: open at the dial.
      const held = options?.micAtAnswer ? await holdMic({ audio: true, video: false }, mic) : null;
      if (!client) { held?.close(); throw notReady(); }
      // No caller id: Telnyx passes the page's choice through, so the server trusts none; the token joins.
      const preferred = opusFirst(globalThis.RTCRtpReceiver?.getCapabilities?.("audio")?.codecs);
      // The SDK looks the chosen microphone up before it opens it, and opens the default if it is gone (2.28's `micId`).
      // A ready-made `localStream` is used as it is: the SDK opens no microphone, mutes its track, and stops it at the end.
      const call = client.newCall({ destinationNumber: JOIN_DESTINATION, audio: true, video: false,
        ...(held ? { localStream: unwatched(held.stream) } : mic ? { micId: mic } : {}),
        ...(preferred ? { preferred_codecs: preferred as never } : {}),
        customHeaders: [{ name: JOIN_HEADER, value: joinToken }], ...(audio ? { remoteElement: audio } : {}) });
      const wrapped: SoftphoneCall = wrapCall(client, call, () => environment.audioContext?.() ?? null, () => {
        live.delete(wrapped);
        if (line === "down" && !live.size) register();
      }, level, { speaker: () => speaker, mic: () => mic }, held);
      live.add(wrapped);
      return wrapped;
    },
    setCallerVolume: (db: number) => leveller?.setVolume(db),
    setSpeaker(id) {
      speaker = id;
      sink(audio, id);
      sink(levelledOut, id);
    },
    // From the next call: the one in progress keeps the microphone it opened.
    setMicrophone(id) { mic = id; },
    updateCredential(next) {
      credential = next;
      // No token swap on a live client: the SDK re-reads its options when the socket reconnects.
      if (client) (client.options as { login_token?: string }).login_token = next.token;
    },
    // Audio plays through an element; without a user gesture the browser blocks it.
    audioSuspended: () => !!environment.userActivated && !environment.userActivated(),
    on(event: string, listener: (detail: never) => void) {
      if (event === "line") lineListeners.push(listener as (detail: LineEvent) => void);
      // Nothing is an "error" here: a session's errors are the line's (`watch`), a call's are the call's.
      // Telnyx has no expiry event; the console's own refresh timer covers it (`ttlSeconds`).
    },
    reconnect(reason) {
      if (destroyed || registering) return;
      if (line === "up") { line = "down"; tell({ state: "down", reason }); }
      downReason = reason;
      register();
    },
    destroy() {
      destroyed = true;
      clearTimeout(retry);
      if (client) void client.disconnect().catch(() => {});
      audio?.remove();
    },
  };
}

/**
 * Opus first, PCMU as the fallback, as on Twilio (`twilio.ts` CODECS). Null where the browser lists neither: the SDK's default
 * then stands.
 */
type Codec = { mimeType: string; clockRate: number; channels?: number; sdpFmtpLine?: string };
export function opusFirst(codecs: readonly Codec[] | undefined): Codec[] | null {
  if (!codecs?.length) return null;
  const rank = (c: Codec) => { const m = c.mimeType.toLowerCase(); return m === "audio/opus" ? 0 : m === "audio/pcmu" ? 1 : -1; };
  const kept = codecs.filter(c => rank(c) >= 0).sort((a, b) => rank(a) - rank(b));
  return kept.length ? kept : null;
}
