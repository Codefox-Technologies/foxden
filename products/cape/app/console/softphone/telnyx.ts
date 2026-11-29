import type { Call, INotification, TelnyxRTC } from "@telnyx/webrtc";
import type { CallLevels, CallWarning, DeviceCredential, LineEvent, PreflightResult, SoftphoneAdapter, SoftphoneCall, SoftphoneCallEvent } from "./types";
import { dbfsFromSamples } from "../levels";
import { createLeveller } from "./leveller";
import { watchQuality } from "./quality";

/**
 * The only file that touches the Telnyx WebRTC SDK (`@telnyx/webrtc`, loaded
 * on demand like the Twilio one). Slice 3, DR §3 G1 option A.
 *
 * `attach` places ONE call: to a fixed, non-numeric destination, carrying the
 * join token in the `X-Cape-Join` SIP header. The credential connection parks
 * every call its credentials place and asks our agent-join URL what to do; that
 * route answers with the conference join only for a live join token minted for
 * this session. So the adapter never dials a number (SP-1), and the client
 * never registers to receive calls: `login_token` + `connect()` opens the
 * signalling socket that `newCall` needs, nothing rings it (SP-2 in spirit —
 * agents are not callable).
 */
const loadSdk = () => import("@telnyx/webrtc");

/** Must equal `JOIN_HEADER` in `lib/driver/telnyx/agent-join-receipt.ts` (the browser cannot import the driver; a unit test pins them together). */
export const JOIN_HEADER = "X-Cape-Join";
/** Not a number: the connection parks the call whatever it names, and nothing should ever route it. */
export const JOIN_DESTINATION = "cape-agent-join";
const READY_TIMEOUT_MS = 10_000;
const ICE_TIMEOUT_MS = 5_000;
/**
 * Signing in again after the line dropped (EC console watchdog): the wait before each attempt, then `lost`. About
 * 30 s of waiting in all, plus each attempt's own 10 s sign-in limit. A punt never comes back by itself (the SDK's
 * `serverDisconnect()` turns its reconnect off), and the SDK's own reconnect for an ordinary drop is unbounded in
 * practice (10 tries, up to 30 s apart) — so off a call the adapter owns this, with a known end.
 */
export const REREGISTER_DELAYS_MS = [500, 2_000, 4_000, 8_000, 15_000] as const;
/** 2.27.10's `LOW_LOCAL_AUDIO` / `LOW_INBOUND_AUDIO`: "little sound from this side", raised on a silent caller too. */
const QUIET_WARNINGS: Record<number, CallWarning["kind"]> = { 31005: "quiet-mic", 31006: "quiet-caller" };

/** The SDK's call states (`Call.state`, lower-case names of its `State` enum). */
const ENDED = new Set(["hangup", "destroy", "purge"]);

/** Browser APIs the adapter needs, injectable for tests. */
export interface TelnyxEnvironment {
  RTCPeerConnection?: typeof RTCPeerConnection;
  document?: Document;
  userActivated?: () => boolean;
  /** The console run's one AudioContext (`app/console/audio.ts`), for the level taps; null or suspended = can't measure. */
  audioContext?: () => AudioContext | null;
  /** The tab's storage, where the SDK keeps its reconnect session (`SDK_SESSION_KEYS`). */
  sessionStorage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  /** CC-45: what levels and turns up the caller's voice (`leveller.ts`); absent, the caller plays as received. */
  leveller?: () => Leveller;
}
type Leveller = ReturnType<typeof createLeveller>;

/** The browser's own APIs (the console adds its `audioContext`). */
export function defaults(): TelnyxEnvironment {
  const g = globalThis as Partial<typeof globalThis>;
  let storage: Storage | undefined;
  try { storage = g.sessionStorage; } catch { /* Storage blocked: the SDK cannot reuse a session either. */ }
  return {
    RTCPeerConnection: g.RTCPeerConnection,
    document: g.document,
    userActivated: () => !g.navigator || !("userActivation" in g.navigator) || (g.navigator as Navigator & { userActivation: { hasBeenActive: boolean } }).userActivation.hasBeenActive,
    sessionStorage: storage,
    leveller: () => createLeveller(),
  };
}

/**
 * Where 2.27.10 keeps a tab's reconnect session: the last login's session id and when it was stored. For 90 s
 * after any login, a *new* client in the same tab logs in with that id, and Telnyx punts the older socket on it
 * (`telnyx_rtc.punt` → the SDK's `serverDisconnect()`: no reconnect, no error event). Pre-flight's probe is such a
 * client, so a re-check soon after the live client signed in (a wrap-up after a call warning, a reload) killed the
 * live client silently and the next accept never reached Telnyx (the harness flake). A unit test pins these
 * names to the installed SDK.
 */
export const SDK_SESSION_KEYS = ["telnyx-voice-sdk-session-id", "telnyx-voice-sdk-session-id-stored-at"] as const;

/** Hide the tab's reconnect session from a probe that is about to log in; the returned function puts it back. */
/** What a call warning means (`CallWarning`); the SDK sends `{ warning: { code, name, … }, callId }`. */
export function callWarning(event: unknown): CallWarning {
  const warning = (event as { warning?: { code?: unknown; name?: unknown } } | undefined)?.warning;
  const code = Number(warning?.code);
  return { code: Number.isFinite(code) ? String(code) : "unknown", name: typeof warning?.name === "string" ? warning.name : "unknown",
    kind: QUIET_WARNINGS[code] ?? "media" };
}

/** Why the line dropped, in words the console can show. A client whose own reconnect is off was signed out (a punt). */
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
  for (const key of SDK_SESSION_KEYS) try { storage.removeItem(key); } catch { /* Nothing stored to reuse. */ }
  return probe => {
    try {
      // Only the probe's own login is undone: anything newer is the live client's (its reconnect stamps it).
      const current = storage.getItem(SDK_SESSION_KEYS[0]);
      if (current !== null && current !== probe.sessionid) return;
      SDK_SESSION_KEYS.forEach((key, i) => { const value = saved[i]; if (value === null) storage.removeItem(key); else storage.setItem(key, value); });
    } catch { /* Storage went away: nothing left to restore. */ }
  };
}

/** Before a sign-in that must not inherit the tab's last session (`register`): forget it. */
function forgetSession(storage: TelnyxEnvironment["sessionStorage"]) {
  for (const key of SDK_SESSION_KEYS) try { storage?.removeItem(key); } catch { /* Nothing stored to reuse. */ }
}

/** Log in and wait for the gateway's `telnyx.ready` — the registration half of pre-flight, and `init`'s. */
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
 * Which ICE candidates this network can get from Telnyx's own STUN/TURN
 * servers (the list the SDK itself uses, `client.iceServers`). A candidate is
 * evidence of reachability, not of media quality — see `classifyIce`.
 */
export async function gatherIce(Peer: typeof RTCPeerConnection, iceServers: RTCIceServer[], signal: AbortSignal): Promise<Set<string>> {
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
 * The honest mapping from what this check can see (DR §3 row 8): a reflexive
 * candidate means UDP reaches Telnyx's STUN → `pass`; only a relay candidate
 * means media will need TURN → `pass_relay`; neither means no media path →
 * `fail`. It never says `degraded`: that needs media measured on a call, and
 * the SDK's diagnostic call (`runPreCall`, `PreCallDiagnosis`) dials a Telnyx
 * test number that our parked credential connection would hand to our own
 * agent-join route instead.
 */
export function classifyIce(types: Set<string>): PreflightResult {
  if (types.has("srflx") || types.has("prflx")) return "pass";
  return types.has("relay") ? "pass_relay" : "fail";
}

type Listener = (detail?: unknown) => void;

/**
 * The meters' taps (EC §3, measured in stage 1a): an AnalyserNode (fftSize 512,
 * never connected to an output, so nothing is heard twice) on the call's own
 * `localStream` and `remoteStream`, read as RMS dBFS when the console asks. 1a
 * showed the remote tap does not depend on the hidden `<audio>` playing. A tap
 * is built on the first read once the call has its streams, rebuilt if a stream
 * or the context changes, and `null` while the context is missing or suspended
 * (an automatic re-attach has no gesture to start it).
 *
 * The analysers belong to the context, not the call (renderer memory): Chromium keeps an AnalyserNode that a
 * source ever fed for as long as its context lives — about 300 KB each, disconnected or not — and the console keeps
 * one context for the whole run, so a fresh pair per call grew the renderer ~0.6 MB a call. A call takes free
 * analysers from its context's pool and gives them back when its tap is dropped; only the sources are made per call.
 * A pooled analyser stays fed by nothing (it reads zeros while the context runs) until the next source connects.
 */
const analyserPools = new WeakMap<AudioContext, AnalyserNode[]>();
function takeAnalyser(audio: AudioContext): AnalyserNode {
  const pool = analyserPools.get(audio);
  const analyser = pool?.pop() ?? audio.createAnalyser();
  analyser.fftSize = 512;
  return analyser;
}
function giveBack(audio: AudioContext, analyser: AnalyserNode) {
  let pool = analyserPools.get(audio);
  if (!pool) analyserPools.set(audio, pool = []);
  pool.push(analyser);
}

function levelTaps(context: () => AudioContext | null) {
  type Tap = { stream: MediaStream; audio: AudioContext; source: MediaStreamAudioSourceNode; analyser: AnalyserNode; buffer: Float32Array<ArrayBuffer> };
  const taps: { local?: Tap; remote?: Tap } = {};
  const drop = (key: "local" | "remote") => {
    const tap = taps[key];
    taps[key] = undefined;
    if (!tap) return;
    try { tap.source.disconnect(); } catch { /* Already gone with its context. */ }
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
    read: (call: Call): CallLevels => ({ local: read("local", call.localStream), remote: read("remote", call.remoteStream) }),
    close: () => { drop("local"); drop("remote"); },
  };
}

function wrapCall(client: TelnyxRTC, call: Call, context: () => AudioContext | null, onClosed: () => void,
  level?: (remote: MediaStream) => Promise<() => void>): SoftphoneCall {
  const listeners: Partial<Record<SoftphoneCallEvent, Listener[]>> = {};
  const emit = (event: SoftphoneCallEvent, detail?: unknown) => { for (const listener of listeners[event] ?? []) listener(detail); };
  let status: "connecting" | "open" | "closed" = "connecting";
  let recovering = false;
  const taps = levelTaps(context);
  // CC-45: the caller's stream as it plays, levelled; levelled again if a recovery brings a new stream.
  let levelledFrom: MediaStream | null = null;
  let unlevel: Promise<() => void> = Promise.resolve(() => {});
  const relevel = () => {
    const remote = call.remoteStream;
    if (!level || !remote || remote === levelledFrom) return;
    levelledFrom = remote;
    unlevel = unlevel.then(release => { release(); return level(remote); }).catch(() => () => {});
  };
  // CC-44: from the answer, what the browser does to the call's sound (the SDK's own peer connection and microphone).
  let quality: ReturnType<typeof watchQuality> | null = null;
  const onNotification = (notification: INotification) => {
    if (notification.type !== "callUpdate" || notification.call?.id !== call.id || status === "closed") return;
    const state = notification.call.state;
    if (state === "active") {
      relevel();
      if (recovering) { recovering = false; emit("reconnected"); }
      else if (status === "connecting") {
        status = "open";
        quality = watchQuality(() => call.peer?.instance, () => call.localStream?.getAudioTracks()[0], context);
        emit("accept");
      }
    } else if (state === "recovering") {
      if (!recovering) { recovering = true; emit("reconnecting"); }
    } else if (ENDED.has(state)) {
      status = "closed";
      void unlevel.then(release => release());
      quality?.stop();
      taps.close();
      client.off("telnyx.notification", onNotification);
      client.off("telnyx.warning", onWarning);
      client.off("telnyx.error", onError);
      onClosed();
      emit("ended");
    }
  };
  // Only this call's warnings: a session-level one (e.g. the login token nearing expiry) is not call quality (E0 C1).
  const onWarning = (event: { callId?: string } | undefined) => { if (status !== "closed" && event?.callId === call.id) emit("warning", callWarning(event)); };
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
    levels: () => status === "open" ? taps.read(call) : { local: null, remote: null },
    audioReport: () => quality?.report() ?? null,
    on: (event, listener) => { (listeners[event] ||= []).push(listener); },
  };
}

export function createTelnyxSoftphone(environment: TelnyxEnvironment = defaults()): SoftphoneAdapter {
  let client: TelnyxRTC | undefined;
  let audio: HTMLAudioElement | undefined;
  let destroyed = false;
  let credential: DeviceCredential | undefined;
  /** The SDK's class, kept from `init` for signing in again. */
  let Sdk: typeof TelnyxRTC | undefined;
  /** The line as the console was last told; `registering` while the adapter is signing in again. */
  let line: "up" | "down" | "lost" = "up";
  let downReason = "";
  let registering = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  /** Calls not yet closed, on the current client. */
  const live = new Set<SoftphoneCall>();
  const leveller = environment.leveller?.();
  /** CC-45: where the levelled caller plays; the SDK's own element keeps the stream as received, muted meanwhile. */
  let levelledOut: HTMLAudioElement | undefined;
  async function level(remote: MediaStream): Promise<() => void> {
    const doc = environment.document;
    if (!leveller || !doc || !audio || !remote.getAudioTracks().length) return () => {};
    const processed = await leveller.createProcessedStream(remote);
    if (processed === remote) return () => {}; // could not level: the SDK's element plays it as received
    if (!levelledOut) {
      levelledOut = doc.createElement("audio");
      levelledOut.autoplay = true;
      levelledOut.hidden = true;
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

  /** From sign-in on, a session-level error or a socket the console did not close is the line dropping — never a call's. */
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
    // On a call the SDK keeps the call across a socket drop and reconnects by itself (the call says "recovering");
    // a new client now would end it. Once the call is over — or the SDK has given up, as on a punt — sign in again.
    if (live.size && phone.hasAutoReconnect()) return;
    register();
  }
  /** Let the dropped client go and sign in on a fresh one, a fresh session too: the old one may be the session Telnyx punted. */
  function register() {
    if (registering || destroyed) return;
    registering = true;
    const old = client;
    client = undefined;
    live.clear(); // its calls went with it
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
      // The SDK plays the remote party through a media element it is given.
      if (environment.document) {
        audio = environment.document.createElement("audio");
        audio.autoplay = true;
        audio.hidden = true;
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
    async attach(joinToken) {
      if (!client) throw new Error(registering ? "Your phone line is reconnecting." : "The softphone is not ready.");
      // No caller id: Telnyx passes the page's choice through (inbox 479), so the server trusts none; the token joins.
      const preferred = opusFirst(globalThis.RTCRtpReceiver?.getCapabilities?.("audio")?.codecs);
      const call = client.newCall({ destinationNumber: JOIN_DESTINATION, audio: true, video: false, ...(preferred ? { preferred_codecs: preferred as never } : {}),
        customHeaders: [{ name: JOIN_HEADER, value: joinToken }], ...(audio ? { remoteElement: audio } : {}) });
      const wrapped: SoftphoneCall = wrapCall(client, call, () => environment.audioContext?.() ?? null, () => {
        live.delete(wrapped);
        if (line === "down" && !live.size) register();
      }, level);
      live.add(wrapped);
      return wrapped;
    },
    setCallerVolume: (db: number) => leveller?.setVolume(db),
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
 * Opus first, PCMU as the fallback, as the Twilio leg has had
 * (`twilio.ts` CODECS), so a test of the two providers compares their routes, not two codecs on the agent's own leg.
 * The browser's own capabilities, reordered; null where the browser lists neither (the SDK's default then stands).
 */
type Codec = { mimeType: string; clockRate: number; channels?: number; sdpFmtpLine?: string };
export function opusFirst(codecs: readonly Codec[] | undefined): Codec[] | null {
  if (!codecs?.length) return null;
  const rank = (c: Codec) => { const m = c.mimeType.toLowerCase(); return m === "audio/opus" ? 0 : m === "audio/pcmu" ? 1 : -1; };
  const kept = codecs.filter(c => rank(c) >= 0).sort((a, b) => rank(a) - rank(b));
  return kept.length ? kept : null;
}
