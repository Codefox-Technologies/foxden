import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JOIN_DESTINATION as DRIVER_JOIN_DESTINATION, JOIN_HEADER as DRIVER_JOIN_HEADER } from "@/lib/driver/telnyx/agent-join-receipt";

type Listener = (...args: unknown[]) => void;
class Events {
  events: Record<string, Listener[]> = {};
  on(name: string, fn: Listener) { (this.events[name] ||= []).push(fn); return this; }
  off(name: string, fn: Listener) { this.events[name] = (this.events[name] || []).filter(f => f !== fn); return this; }
  emit(name: string, ...args: unknown[]) { for (const fn of [...(this.events[name] || [])]) fn(...args); }
}
const sdk = vi.hoisted(() => ({ clients: [] as unknown[], onConnect: "ready" as "ready" | "error" | "silent" }));

vi.mock("@telnyx/webrtc", () => {
  class FakeCall {
    id: string; state = "new"; muted = false; digits: string[] = []; hungUp = 0;
    localStream: unknown = null; remoteStream: unknown = null;
    constructor(public options: Record<string, unknown>) { this.id = `call-${Math.random()}`; }
    get isAudioMuted() { return this.muted; }
    muteAudio() { this.muted = true; }
    unmuteAudio() { this.muted = false; }
    dtmf(d: string) { this.digits.push(d); }
    async hangup() { this.hungUp++; }
  }
  class TelnyxRTC extends Events {
    calls: FakeCall[] = []; disconnected = 0; remoteElement: unknown = null; sessionid = ""; punted = false; autoReconnect = true;
    iceServers = [{ urls: "stun:stun.telnyx.com:3478" }];
    constructor(public options: Record<string, unknown>) { super(); sdk.clients.push(this); }
    async connect() {
      queueMicrotask(() => {
        if (sdk.onConnect === "ready") { this.login(); this.emit("telnyx.ready"); }
        else if (sdk.onConnect === "error") this.emit("telnyx.error", new Error("login refused"));
      });
    }
    /**
     * 2.27.10's `_login`, as far as sessions go: a new client logs in with the session id the tab stored at
     * its last login if that is under 90 s old, stores its own, and Telnyx punts the older socket on that session.
     */
    login() {
      const storage = (globalThis as { sessionStorage?: Storage }).sessionStorage;
      const stored = storage?.getItem("telnyx-voice-sdk-session-id"), at = Number(storage?.getItem("telnyx-voice-sdk-session-id-stored-at"));
      this.sessionid = stored && Date.now() - at <= 90_000 ? stored : `sess-${sdk.clients.indexOf(this)}`;
      for (const other of sdk.clients as TelnyxRTC[]) if (other !== this && other.sessionid === this.sessionid && !other.disconnected) other.punted = true;
      storage?.setItem("telnyx-voice-sdk-session-id", this.sessionid);
      storage?.setItem("telnyx-voice-sdk-session-id-stored-at", String(Date.now()));
    }
    async disconnect() { this.disconnected++; this.autoReconnect = false; }
    hasAutoReconnect() { return this.autoReconnect; }
    /** 2.27.10 on `telnyx_rtc.punt`: `serverDisconnect()` — its reconnect off, every call purged, then the socket closes. */
    punt() {
      this.autoReconnect = false;
      for (const c of this.calls) this.update(c, "purge");
      this.emit("telnyx.socket.close", { event: { code: 1000, reason: "", wasClean: true }, socketGeneration: 1 });
    }
    newCall(options: Record<string, unknown>) { const c = new FakeCall(options); this.calls.push(c); return c; }
    update(call: FakeCall, state: string) { call.state = state; this.emit("telnyx.notification", { type: "callUpdate", call }); }
  }
  return { TelnyxRTC };
});

const { createTelnyxSoftphone, classifyIce, JOIN_HEADER, JOIN_DESTINATION, SDK_SESSION_KEYS, REREGISTER_DELAYS_MS, opusFirst } = await import("./telnyx");
type LineEvent = import("./types").LineEvent;
const credential = { driver: "telnyx" as const, token: "a.b.c", identity: "gencredX", ttlSeconds: 3600, edge: null };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const client = (i = 0) => sdk.clients[i] as any;

/** A minimal RTCPeerConnection that reports the candidate types it is given, then end-of-candidates. */
function fakePeer(types: string[]) {
  return class {
    onicecandidate: ((e: { candidate: { type: string } | null }) => void) | null = null;
    closed = false;
    constructor(public config: RTCConfiguration) {}
    createDataChannel() { return {}; }
    async createOffer() { return {}; }
    async setLocalDescription() {
      queueMicrotask(() => { for (const type of types) this.onicecandidate?.({ candidate: { type } }); this.onicecandidate?.({ candidate: null }); });
    }
    close() { this.closed = true; }
  } as unknown as typeof RTCPeerConnection;
}

beforeEach(() => { sdk.clients.length = 0; sdk.onConnect = "ready"; });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("telnyx softphone adapter", () => {
  it("logs in with the minted JWT and waits for the gateway before it is ready", async () => {
    const phone = createTelnyxSoftphone({});
    await phone.init(credential);
    expect(client().options).toEqual({ login_token: "a.b.c" });
  });

  it("init fails with the gateway's refusal, and a destroy before init leaves no client", async () => {
    sdk.onConnect = "error";
    await expect(createTelnyxSoftphone({}).init(credential)).rejects.toThrow(/login refused/);
    sdk.onConnect = "ready"; sdk.clients.length = 0;
    const phone = createTelnyxSoftphone({});
    const pending = phone.init(credential);
    phone.destroy();
    await pending;
    expect(sdk.clients).toHaveLength(0);
  });

  it("attaches with the join token in the X-Cape-Join header to a non-number, never dialling a number (SP-1)", async () => {
    const phone = createTelnyxSoftphone({});
    await phone.init(credential);
    await phone.attach("join-1");
    expect(client().calls[0].options).toMatchObject({ destinationNumber: JOIN_DESTINATION, audio: true, video: false,
      customHeaders: [{ name: "X-Cape-Join", value: "join-1" }] });
    // No caller id is chosen: Telnyx passes it through as From/FromSipUri (inbox 479), and nothing trusts it.
    expect(client().calls[0].options).not.toHaveProperty("callerNumber");
    expect(client().calls[0].options).not.toHaveProperty("callerName");
    expect(JOIN_DESTINATION).not.toMatch(/\d/);
    expect(JOIN_HEADER).toBe(DRIVER_JOIN_HEADER);
    expect(JOIN_DESTINATION).toBe(DRIVER_JOIN_DESTINATION);
  });

  it("maps call state: active → accept once; recovering → reconnecting → reconnected; hangup → ended once", async () => {
    const phone = createTelnyxSoftphone({});
    await phone.init(credential);
    const call = await phone.attach("join-1");
    const seen: string[] = [];
    for (const e of ["accept", "ended", "reconnecting", "reconnected"] as const) call.on(e, () => seen.push(e));
    const fake = client().calls[0];
    expect(call.status()).toBe("connecting");
    client().update(fake, "trying"); client().update(fake, "early");
    expect(call.status()).toBe("connecting");
    client().update(fake, "active"); client().update(fake, "active");
    expect(call.status()).toBe("open");
    client().update(fake, "recovering"); client().update(fake, "recovering"); client().update(fake, "active");
    client().update(fake, "hangup"); client().update(fake, "destroy");
    expect(call.status()).toBe("closed");
    expect(seen).toEqual(["accept", "reconnecting", "reconnected", "ended"]);
  });

  it("ignores another call's updates; a call that never answered ends without accept", async () => {
    const phone = createTelnyxSoftphone({});
    await phone.init(credential);
    const call = await phone.attach("join-1");
    const seen: string[] = [];
    call.on("accept", () => seen.push("accept")); call.on("ended", () => seen.push("ended"));
    client().emit("telnyx.notification", { type: "callUpdate", call: { id: "someone-else", state: "active" } });
    expect(call.status()).toBe("connecting");
    client().update(client().calls[0], "hangup");
    expect(seen).toEqual(["ended"]);
  });

  it("controls: mute, digits, hangup; call errors and warnings reach the call's listeners", async () => {
    const phone = createTelnyxSoftphone({});
    await phone.init(credential);
    const call = await phone.attach("join-1");
    const fake = client().calls[0];
    call.mute(true); expect(call.isMuted()).toBe(true);
    call.mute(false); expect(call.isMuted()).toBe(false);
    call.sendDigits("5#"); expect(fake.digits).toEqual(["5#"]);
    const errors: unknown[] = [], warnings: unknown[] = [];
    call.on("error", e => errors.push(e)); call.on("warning", w => warnings.push(w));
    client().emit("telnyx.error", { callId: fake.id, error: "media" });
    client().emit("telnyx.error", { callId: "other", error: "not ours" });
    client().emit("telnyx.warning", { callId: fake.id, warning: { code: 31003, name: "HIGH_PACKET_LOSS" } });
    // Review E0 C1: a session-level warning (the login token nearing expiry) is not this call's quality.
    client().emit("telnyx.warning", { warning: { code: 2 } });
    client().emit("telnyx.warning", { callId: "other", warning: { code: 3 } });
    // EC queue: a silent caller (31006) or a quiet mic (31005) is little sound on that side, not a broken line.
    client().emit("telnyx.warning", { callId: fake.id, warning: { code: 31006, name: "LOW_INBOUND_AUDIO" } });
    client().emit("telnyx.warning", { callId: fake.id, warning: { code: 31005, name: "LOW_LOCAL_AUDIO" } });
    client().emit("telnyx.warning", { callId: fake.id });
    expect(errors).toEqual(["media"]);
    expect(warnings).toEqual([{ code: "31003", name: "HIGH_PACKET_LOSS", kind: "media" }, { code: "31006", name: "LOW_INBOUND_AUDIO", kind: "quiet-caller" },
      { code: "31005", name: "LOW_LOCAL_AUDIO", kind: "quiet-mic" }, { code: "unknown", name: "unknown", kind: "media" }]);
    call.hangup(); expect(fake.hungUp).toBe(1);
  });

  it("updateCredential keeps the new token for reconnects; destroy disconnects", async () => {
    const phone = createTelnyxSoftphone({});
    await phone.init(credential);
    phone.updateCredential({ ...credential, token: "d.e.f" });
    expect(client().options.login_token).toBe("d.e.f");
    phone.destroy();
    expect(client().disconnected).toBe(1);
  });

  describe("the phone line (EC console watchdog)", () => {
    async function signedIn(env: Parameters<typeof createTelnyxSoftphone>[0] = {}) {
      const phone = createTelnyxSoftphone(env);
      await phone.init(credential);
      vi.useFakeTimers();
      const line: LineEvent[] = [], errors: unknown[] = [];
      phone.on("line", e => line.push(e));
      phone.on("error", e => errors.push(e));
      return { phone, line, errors };
    }
    const close = (i: number, code = 1006) => client(i).emit("telnyx.socket.close", { event: { code, reason: "", wasClean: false }, socketGeneration: 1 });

    it("a socket that closes on its own is the line down; the adapter signs in again on a fresh client, and calls go out on it", async () => {
      const { phone, line, errors } = await signedIn();
      close(0);
      expect(line).toEqual([{ state: "down", reason: "connection closed (1006)" }]);
      expect(client(0).disconnected).toBe(1); // let go, its own reconnect with it
      await expect(phone.attach("join-x")).rejects.toThrow(/reconnecting/);
      await vi.advanceTimersByTimeAsync(REREGISTER_DELAYS_MS[0]);
      expect(sdk.clients).toHaveLength(2);
      expect(client(1).options).toEqual({ login_token: "a.b.c" });
      expect(line.at(-1)).toEqual({ state: "up" });
      await phone.attach("join-2");
      expect(client(1).calls).toHaveLength(1);
      // The dropped client's late events change nothing.
      close(0); client(0).emit("telnyx.error", { error: { message: "late" } });
      expect(line).toHaveLength(2);
      expect(errors).toEqual([]);
    });

    it("a punt (the 8 Oct flake: Telnyx signs the client out, no reconnect, no error) is the line down too, and signs in on a fresh session", async () => {
      const store = new Map<string, string>();
      const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)),
        removeItem: (k: string) => void store.delete(k) } as Storage;
      vi.stubGlobal("sessionStorage", storage);
      const { line } = await signedIn({ sessionStorage: storage });
      const punted = client(0).sessionid;
      client(0).punt();
      expect(line).toEqual([{ state: "down", reason: "signed out by the phone service" }]);
      await vi.advanceTimersByTimeAsync(REREGISTER_DELAYS_MS[0]);
      expect(client(1).sessionid).not.toBe(punted);
      expect(line.at(-1)).toEqual({ state: "up" });
    });

    it("a session-level error (a lost registration) is the line down, not a console error", async () => {
      const { line, errors } = await signedIn();
      client(0).emit("telnyx.error", { error: { code: -32002, message: "Gateway state: FAILED" }, sessionId: "s" });
      expect(line).toEqual([{ state: "down", reason: "Gateway state: FAILED (-32002)" }]);
      expect(errors).toEqual([]);
      await vi.advanceTimersByTimeAsync(REREGISTER_DELAYS_MS[0]);
      expect(line.at(-1)).toEqual({ state: "up" });
    });

    it("retries are bounded: after the last refused sign-in the line is lost, and nothing more is tried", async () => {
      const { line } = await signedIn();
      sdk.onConnect = "error";
      close(0);
      for (const ms of REREGISTER_DELAYS_MS) await vi.advanceTimersByTimeAsync(ms);
      expect(sdk.clients).toHaveLength(1 + REREGISTER_DELAYS_MS.length);
      expect(sdk.clients.slice(1).every(c => (c as { disconnected: number }).disconnected === 1)).toBe(true);
      expect(line).toEqual([{ state: "down", reason: "connection closed (1006)" }, { state: "lost", reason: "connection closed (1006)" }]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sdk.clients).toHaveLength(1 + REREGISTER_DELAYS_MS.length);
    });

    it("on a call, a socket drop is left to the SDK's own recovery; signs in again only once the call is over", async () => {
      const { phone, line } = await signedIn();
      await phone.attach("join-1");
      const fake = client(0).calls[0];
      client(0).update(fake, "active");
      close(0);
      expect(line).toEqual([{ state: "down", reason: "connection closed (1006)" }]);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(sdk.clients).toHaveLength(1); // the call's own client is kept
      client(0).emit("telnyx.ready"); // the SDK reconnected
      expect(line.at(-1)).toEqual({ state: "up" });
      close(0);
      client(0).update(fake, "hangup"); // still down when the call ends
      await vi.advanceTimersByTimeAsync(REREGISTER_DELAYS_MS[0]);
      expect(sdk.clients).toHaveLength(2);
      expect(line.map(e => e.state)).toEqual(["down", "up", "down", "up"]);
    });

    it("a punt on a call ends the call (purged) and signs in again at once", async () => {
      const { phone, line } = await signedIn();
      const call = await phone.attach("join-1");
      const ended: string[] = [];
      call.on("ended", () => ended.push("ended"));
      client(0).update(client(0).calls[0], "active");
      client(0).punt();
      expect(ended).toEqual(["ended"]);
      await vi.advanceTimersByTimeAsync(REREGISTER_DELAYS_MS[0]);
      expect(sdk.clients).toHaveLength(2);
      expect(line.map(e => e.state)).toEqual(["down", "up"]);
    });

    it("reconnect() (the console's Connecting limit) drops a line that looks up and signs in again; destroy stops a retry", async () => {
      const { phone, line } = await signedIn();
      phone.reconnect("couldn't connect a call");
      expect(line).toEqual([{ state: "down", reason: "couldn't connect a call" }]);
      expect(client(0).disconnected).toBe(1);
      await vi.advanceTimersByTimeAsync(REREGISTER_DELAYS_MS[0]);
      expect(line.at(-1)).toEqual({ state: "up" });
      phone.reconnect("again");
      phone.destroy();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sdk.clients).toHaveLength(2);
    });
  });

  it("levels: analysers on the call's own streams in the console's context; null until open, while suspended, and after the end", async () => {
    const stream = (name: string) => ({ name, getAudioTracks: () => [{}] });
    const nodes: Array<{ kind: string; stream?: unknown; disconnected: number }> = [];
    const level: Record<string, number> = { local: 0.5, remote: 0 };
    const audio = {
      state: "running",
      createMediaStreamSource(s: { name: string }) { const n = { kind: "source", stream: s, disconnected: 0, connect: (a: { from?: string }) => { a.from = s.name; }, disconnect() { n.disconnected++; } }; nodes.push(n); return n; },
      createAnalyser() {
        const n = { kind: "analyser", fftSize: 2048, from: "", disconnected: 0, disconnect() { n.disconnected++; },
          getFloatTimeDomainData(buf: Float32Array) { buf.fill(level[n.from] ?? 0); } };
        nodes.push(n); return n;
      },
    };
    let context: typeof audio | null = audio;
    const phone = createTelnyxSoftphone({ audioContext: () => context as unknown as AudioContext });
    await phone.init(credential);
    const call = await phone.attach("join-1");
    const fake = client().calls[0];
    fake.localStream = stream("local"); fake.remoteStream = stream("remote");
    expect(call.levels()).toEqual({ local: null, remote: null }); // not open yet
    client().update(fake, "active");
    expect(call.levels()).toEqual({ local: expect.closeTo(-6.02, 1), remote: -Infinity });
    expect(nodes.filter(n => n.kind === "source").map(n => (n.stream as { name: string }).name)).toEqual(["local", "remote"]);
    expect(nodes.filter(n => n.kind === "analyser").map(n => (n as unknown as { fftSize: number }).fftSize)).toEqual([512, 512]);
    call.levels();
    expect(nodes).toHaveLength(4); // built once, read again
    audio.state = "suspended";
    expect(call.levels()).toEqual({ local: null, remote: null });
    audio.state = "running"; context = null;
    expect(call.levels()).toEqual({ local: null, remote: null });
    context = audio;
    client().update(fake, "hangup");
    expect(nodes.filter(n => n.kind === "source").every(n => n.disconnected === 1)).toBe(true);
    expect(call.levels()).toEqual({ local: null, remote: null });
  });

  it("levels: a call's analysers go back to the context's pool when it ends — a connected AnalyserNode is never freed while its context lives", async () => {
    // Renderer memory: Chromium keeps every AnalyserNode that was ever fed by a source until the AudioContext
    // closes (~300 KB each, disconnected or not), and the console keeps one context for the whole run. So the analysers
    // are the context's, a pair reused call after call; only the sources (one per stream) are made per call.
    const stream = (name: string) => ({ name, getAudioTracks: () => [{}] });
    const made = { sources: 0, analysers: 0 };
    const sources: Array<{ disconnected: number }> = [];
    const context = () => ({
      state: "running",
      createMediaStreamSource() { made.sources++; const n = { disconnected: 0, connect() {}, disconnect() { n.disconnected++; } }; sources.push(n); return n; },
      createAnalyser() { made.analysers++; return { fftSize: 2048, disconnect() { throw new Error("a pooled analyser stays connected to nothing and is never disconnected"); }, getFloatTimeDomainData() {} }; },
    });
    let audio = context();
    const phone = createTelnyxSoftphone({ audioContext: () => audio as unknown as AudioContext });
    await phone.init(credential);
    const take = async () => {
      const call = await phone.attach("join");
      const fake = client().calls.at(-1)!;
      fake.localStream = stream("local"); fake.remoteStream = stream("remote");
      client().update(fake, "active");
      call.levels();
      return fake;
    };
    for (let i = 0; i < 3; i++) client().update(await take(), "hangup");
    expect(made).toEqual({ sources: 6, analysers: 2 });
    expect(sources.every(n => n.disconnected === 1)).toBe(true);
    // Two calls at once (a re-attach overlapping the old leg) never share an analyser: their sound would add up.
    const a = await take(), b = await take();
    expect(made.analysers).toBe(4);
    client().update(a, "hangup"); client().update(b, "hangup");
    client().update(await take(), "hangup");
    expect(made.analysers).toBe(4);
    // A new context (Go offline, then available again) has a pool of its own.
    audio = context();
    client().update(await take(), "hangup");
    expect(made.analysers).toBe(6);
  });

  it("audio is suspended until the page has had a user gesture", () => {
    expect(createTelnyxSoftphone({ userActivated: () => false }).audioSuspended()).toBe(true);
    expect(createTelnyxSoftphone({ userActivated: () => true }).audioSuspended()).toBe(false);
  });

  it("pre-flight: a separate login with the pre-flight credential, then ICE against Telnyx's servers; the probe is always disconnected", async () => {
    const phone = createTelnyxSoftphone({ RTCPeerConnection: fakePeer(["host", "srflx", "relay"]) });
    await expect(phone.preflight({ ...credential, token: "p.p.p" }, new AbortController().signal)).resolves.toBe("pass");
    expect(client().options).toEqual({ login_token: "p.p.p" });
    expect(client().calls).toHaveLength(0); // no diagnostic call: it would reach our own agent-join route
    expect(client().disconnected).toBe(1);
    await expect(createTelnyxSoftphone({ RTCPeerConnection: fakePeer(["host", "relay"]) }).preflight(credential, new AbortController().signal)).resolves.toBe("pass_relay");
    await expect(createTelnyxSoftphone({ RTCPeerConnection: fakePeer(["host"]) }).preflight(credential, new AbortController().signal)).resolves.toBe("fail");
  });

  it("pre-flight never takes over the live client's Telnyx session: the SDK would reuse it, and Telnyx would punt the live socket", async () => {
    // Flake: a call warning invalidated pre-flight; the wrap-up's re-check logged in within 90 s of the live
    // client's login, reused its session, and Telnyx punted the live client — the next accept never reached Telnyx.
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k) } as Storage;
    vi.stubGlobal("sessionStorage", storage);
    try {
      const env = { RTCPeerConnection: fakePeer(["srflx"]), sessionStorage: storage };
      // First sign-in: the probe runs before the live client exists, and leaves it no session to inherit.
      await createTelnyxSoftphone(env).preflight({ ...credential, token: "p.p.p" }, new AbortController().signal);
      expect(store.has("telnyx-voice-sdk-session-id")).toBe(false);
      const live = createTelnyxSoftphone(env);
      await live.init(credential);
      const liveSession = client(1).sessionid;
      expect(liveSession).not.toBe(client(0).sessionid);
      // A re-check while the live client is signed in (wrap-up after a warning, or right after a reload).
      await expect(createTelnyxSoftphone(env).preflight({ ...credential, token: "p.p.p" }, new AbortController().signal)).resolves.toBe("pass");
      expect(client(2).sessionid).not.toBe(liveSession);
      expect(client(1).punted).toBe(false);
      // The live client's own reconnect still finds its session.
      expect(store.get("telnyx-voice-sdk-session-id")).toBe(liveSession);
    } finally { vi.unstubAllGlobals(); }
  });

  it("the SDK still keeps its reconnect session under the keys pre-flight sets aside (an upgrade that renames them must fail here)", () => {
    const bundle = readFileSync(join(process.cwd(), "node_modules/@telnyx/webrtc/lib/bundle.mjs"), "utf8");
    for (const key of SDK_SESSION_KEYS) expect(bundle).toContain(`"${key}"`);
  });

  it("pre-flight fails when the gateway refuses the login, and can be cancelled", async () => {
    sdk.onConnect = "error";
    await expect(createTelnyxSoftphone({ RTCPeerConnection: fakePeer(["srflx"]) }).preflight(credential, new AbortController().signal)).rejects.toThrow(/login refused/);
    expect(client().disconnected).toBe(1);
    sdk.onConnect = "silent";
    const abort = new AbortController();
    const pending = createTelnyxSoftphone({ RTCPeerConnection: fakePeer(["srflx"]) }).preflight(credential, abort.signal);
    abort.abort();
    await expect(pending).rejects.toThrow(/Cancelled/);
  });

  it("classifies ICE honestly: never degraded without a media measurement", () => {
    expect(classifyIce(new Set(["srflx"]))).toBe("pass");
    expect(classifyIce(new Set(["prflx", "relay"]))).toBe("pass");
    expect(classifyIce(new Set(["relay"]))).toBe("pass_relay");
    expect(classifyIce(new Set(["host"]))).toBe("fail");
    expect(classifyIce(new Set())).toBe("fail");
  });

  it("CC-45: the caller plays levelled from the answer, the SDK's element muted; a new stream after recovery is levelled again; the end restores it", async () => {
    const made: unknown[] = [];
    const doc = { body: { appendChild: (el: unknown) => made.push(el) },
      createElement: () => ({ autoplay: false, hidden: false, muted: false, srcObject: null as unknown, play: async () => {} }) };
    const opened: string[] = [], closed: string[] = [], volumes: number[] = [];
    const leveller = {
      createProcessedStream: async (s: { id: string }) => { opened.push(s.id); return { id: `levelled-${s.id}` }; },
      destroyProcessedStream: async (s: { id: string }) => { closed.push(s.id); },
      setVolume: (v: number) => { volumes.push(v); },
    };
    const phone = createTelnyxSoftphone({ document: doc as unknown as Document, leveller: () => leveller as never });
    await phone.init(credential);
    const sdkAudio = made[0] as { muted: boolean };
    await phone.attach("join-1");
    const fake = client().calls[0];
    const stream = (id: string) => ({ id, getAudioTracks: () => [{}] });
    fake.remoteStream = stream("a");
    client().update(fake, "active");
    await vi.waitFor(() => expect(sdkAudio.muted).toBe(true));
    const out = made[1] as { srcObject: { id: string } | null };
    expect(out.srcObject).toEqual({ id: "levelled-a" });
    client().update(fake, "active"); // the same stream: not levelled twice
    fake.remoteStream = stream("b");
    client().update(fake, "recovering"); client().update(fake, "active");
    await vi.waitFor(() => expect(out.srcObject).toEqual({ id: "levelled-b" }));
    expect(opened).toEqual(["a", "b"]);
    phone.setCallerVolume?.(12);
    expect(volumes).toEqual([12]);
    client().update(fake, "hangup");
    await vi.waitFor(() => expect(closed).toEqual(["levelled-a", "levelled-b"]));
    expect(sdkAudio.muted).toBe(false);
    expect(out.srcObject).toBeNull();
  });

  it("CC-45: a stream the leveller cannot take plays as received through the SDK's element, never muted", async () => {
    const made: { muted: boolean }[] = [];
    const doc = { body: { appendChild: (el: { muted: boolean }) => made.push(el) }, createElement: () => ({ muted: false, play: async () => {} }) };
    const leveller = { createProcessedStream: async (s: unknown) => s, destroyProcessedStream: async () => {}, setVolume: () => {} };
    const phone = createTelnyxSoftphone({ document: doc as unknown as Document, leveller: () => leveller as never });
    await phone.init(credential);
    await phone.attach("join-1");
    const fake = client().calls[0];
    fake.remoteStream = { id: "a", getAudioTracks: () => [{}] };
    client().update(fake, "active");
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(made).toHaveLength(1);
    expect(made[0].muted).toBe(false);
  });
});

describe("opusFirst (27 Nov 2026: the Telnyx leg offers Opus first, as the Twilio leg does)", () => {
  const codec = (mimeType: string) => ({ mimeType, clockRate: mimeType === "audio/opus" ? 48000 : 8000 });
  it("puts Opus first and PCMU second, and drops the rest", () => {
    expect(opusFirst([codec("audio/PCMU"), codec("audio/G722"), codec("audio/opus"), codec("audio/CN")])!.map(c => c.mimeType))
      .toEqual(["audio/opus", "audio/PCMU"]);
  });
  it("leaves the SDK's default where the browser lists neither, or nothing", () => {
    expect(opusFirst([codec("audio/G722")])).toBeNull();
    expect(opusFirst(undefined)).toBeNull();
    expect(opusFirst([])).toBeNull();
  });
});
