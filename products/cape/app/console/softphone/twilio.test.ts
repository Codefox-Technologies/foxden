import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (...args: unknown[]) => void;
class Events {
  events: Record<string, Listener[]> = {};
  on(name: string, fn: Listener) { (this.events[name] ||= []).push(fn); return this; }
  emit(name: string, ...args: unknown[]) { for (const fn of this.events[name] || []) fn(...args); }
}
const sdk = vi.hoisted(() => ({ devices: [] as unknown[], preflights: [] as unknown[], audioState: "running", gum: false }));

vi.mock("@twilio/voice-sdk", () => {
  class FakeCall extends Events {
    phase = "connecting"; muted = false; digits: string[] = []; disconnected = 0;
    status() { return this.phase; }
    mute(on: boolean) { this.muted = on; }
    isMuted() { return this.muted; }
    sendDigits(d: string) { this.digits.push(d); }
    disconnect() { this.disconnected++; }
  }
  class Device extends Events {
    updates: string[] = []; destroyed = false; connects: unknown[] = []; call?: FakeCall;
    constructor(public token: string, public options: object) { super(); sdk.devices.push(this); }
    static runPreflight(token: string, options: object) {
      const test = Object.assign(new Events(), { token, options, stopped: 0, stop() { test.stopped++; } });
      sdk.preflights.push(test);
      return test;
    }
    static get audioContext() { return { state: sdk.audioState }; }
    updateToken(token: string) { this.updates.push(token); }
    stream?: unknown;
    async connect(options: unknown) {
      this.connects.push(options);
      // The SDK asks for the microphone through the Device's getUserMedia option (only where a test says so).
      if (sdk.gum) this.stream = await (this.options as { getUserMedia: (c: unknown) => Promise<unknown> }).getUserMedia({ audio: true });
      return (this.call = new FakeCall());
    }
    destroy() { this.destroyed = true; }
  }
  return { Device };
});

const { createTwilioSoftphone } = await import("./twilio");
const credential = { driver: "twilio" as const, token: "tok-1", identity: "agent-1", ttlSeconds: 3600, edge: null };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const device = (i = 0) => sdk.devices[i] as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const preflightTest = () => sdk.preflights.at(-1) as any;

beforeEach(() => { sdk.devices.length = 0; sdk.preflights.length = 0; sdk.audioState = "running"; });
afterEach(() => vi.useRealTimers());

describe("twilio softphone adapter", () => {
  it("creates the Device exactly as the console did, Opus before PCMU, and never registers it", async () => {
    const phone = createTwilioSoftphone();
    await phone.init(credential);
    expect(device().token).toBe("tok-1");
    const getUserMedia = expect.any(Function);
    expect(device().options).toEqual({ closeProtection: true, codecPreferences: ["opus", "pcmu"], getUserMedia, logLevel: "silent" });
    await createTwilioSoftphone().init({ ...credential, edge: "dublin" });
    expect(device(1).options).toEqual({ edge: "dublin", closeProtection: true, codecPreferences: ["opus", "pcmu"], getUserMedia, logLevel: "silent" });
  });

  it("does not create a Device when destroyed before init finished", async () => {
    const phone = createTwilioSoftphone();
    const pending = phone.init(credential);
    phone.destroy();
    await pending;
    expect(sdk.devices).toHaveLength(0);
  });

  it("attaches with the join token only, and maps call controls and state", async () => {
    const phone = createTwilioSoftphone();
    await phone.init(credential);
    const call = await phone.attach("join-1");
    expect(device().connects).toEqual([{ params: { joinToken: "join-1" } }]);
    expect(call.status()).toBe("connecting");
    device().call.phase = "open"; expect(call.status()).toBe("open");
    device().call.phase = "reconnecting"; expect(call.status()).toBe("connecting");
    device().call.phase = "closed"; expect(call.status()).toBe("closed");
    call.mute(true); expect(call.isMuted()).toBe(true);
    call.sendDigits("5"); expect(device().call.digits).toEqual(["5"]);
    call.hangup(); expect(device().call.disconnected).toBe(1);
  });

  it("levels: the latest volume pair as dBFS (caller = output, agent = input), null before the first event", async () => {
    const phone = createTwilioSoftphone();
    await phone.init(credential);
    const call = await phone.attach("join-1");
    expect(call.levels()).toEqual({ local: null, remote: null });
    device().call.emit("volume", 0.5, 1);
    device().call.emit("volume", 0, 0.25);
    expect(call.levels()).toEqual({ local: -100, remote: -82.5 });
  });

  it("folds disconnect, cancel and reject into ended and passes the other events through", async () => {
    const phone = createTwilioSoftphone();
    await phone.init(credential);
    const call = await phone.attach("join-1");
    const seen: string[] = [];
    for (const event of ["accept", "ended", "reconnecting", "reconnected", "warning", "error"] as const) call.on(event, detail => seen.push(detail === undefined ? event : `${event}:${String(detail)}`));
    for (const name of ["accept", "disconnect", "cancel", "reject", "reconnecting", "reconnected"]) device().call.emit(name);
    device().call.emit("error", "31003");
    expect(seen).toEqual(["accept", "ended", "ended", "ended", "reconnecting", "reconnected", "error:31003"]);
    // Warnings by meaning (EC queue): a constant level is a silent side, anything else the media path.
    const warnings: unknown[] = [];
    call.on("warning", w => warnings.push(w));
    for (const name of ["high-rtt", "constant-audio-output-level", "constant-audio-input-level"]) device().call.emit("warning", name);
    expect(warnings).toEqual([{ code: "high-rtt", name: "high-rtt", kind: "media" },
      { code: "constant-audio-output-level", name: "constant-audio-output-level", kind: "quiet-caller" },
      { code: "constant-audio-input-level", name: "constant-audio-input-level", kind: "quiet-mic" }]);
  });

  it("forwards device errors and expiry, updates the credential and reports suspended audio", async () => {
    const phone = createTwilioSoftphone();
    await phone.init(credential);
    const errors: unknown[] = []; let expiring = 0;
    phone.on("error", e => errors.push(e));
    phone.on("credentialWillExpire", () => expiring++);
    device().emit("error", "boom"); device().emit("tokenWillExpire", device());
    expect([errors, expiring]).toEqual([["boom"], 1]);
    phone.updateCredential({ ...credential, token: "tok-2" });
    expect(device().updates).toEqual(["tok-2"]);
    expect(phone.audioSuspended()).toBe(false);
    sdk.audioState = "suspended";
    expect(phone.audioSuspended()).toBe(true);
    phone.destroy();
    expect(device().destroyed).toBe(true);
  });
});

describe("twilio phone line (EC console watchdog)", () => {
  it("a signalling error is the line down: a new Device (the whole of signing in, unregistered) and the line up; other errors still reach the console", async () => {
    const phone = createTwilioSoftphone();
    await phone.init(credential);
    const line: unknown[] = [], errors: unknown[] = []; let expiring = 0;
    phone.on("line", e => line.push(e)); phone.on("error", e => errors.push(e)); phone.on("credentialWillExpire", () => expiring++);
    phone.updateCredential({ ...credential, token: "tok-2" });
    device().emit("error", { code: 53000, message: "Signaling connection error" });
    expect(line).toEqual([{ state: "down", reason: "signalling lost (53000)" }, { state: "up" }]);
    expect(device(0).destroyed).toBe(true);
    expect(device(1).token).toBe("tok-2");
    expect(errors).toEqual([]);
    device(0).emit("error", { code: 53000 }); device(0).emit("tokenWillExpire"); // the old Device is gone
    device(1).emit("error", { code: 31000, message: "boom" }); device(1).emit("tokenWillExpire");
    expect([line.length, errors, expiring]).toEqual([2, [{ code: 31000, message: "boom" }], 1]);
    await phone.attach("join-2");
    expect(device(1).connects).toHaveLength(1);
  });

  it("CC-10: a Device error that names a call is that call's error, never the console's (which would take her offline)", async () => {
    const phone = createTwilioSoftphone();
    await phone.init(credential);
    const errors: unknown[] = [], callErrors: unknown[] = [], line: unknown[] = [];
    phone.on("error", e => errors.push(e)); phone.on("line", e => line.push(e));
    const call = await phone.attach("join-1");
    call.on("error", e => callErrors.push(e));
    const refused = { code: 31480, message: "Temporarily unavailable" };
    device().emit("error", refused, device().call);
    expect([callErrors, errors, line]).toEqual([[refused], [], []]);
    device().call.phase = "closed";
    device().emit("error", refused, device().call); // a call already gone has nothing left to end
    expect([callErrors.length, errors]).toEqual([1, []]);
    device().emit("error", { code: 31000, message: "boom" }); // no call named: still the console's
    expect(errors).toEqual([{ code: 31000, message: "boom" }]);
  });

  it("a call in progress keeps its Device until it ends; reconnect() makes a new one", async () => {
    const phone = createTwilioSoftphone();
    await phone.init(credential);
    const line: Array<{ state: string }> = [];
    phone.on("line", e => line.push(e));
    await phone.attach("join-1");
    device().emit("error", { code: 31009 });
    expect([line.map(e => e.state), sdk.devices.length]).toEqual([["down"], 1]);
    device().call.emit("disconnect");
    expect([line.map(e => e.state), sdk.devices.length]).toEqual([["down", "up"], 2]);
    phone.reconnect("couldn't connect a call");
    expect([line.map(e => e.state), sdk.devices.length]).toEqual([["down", "up", "down", "up"], 3]);
  });
});

describe("CC-30: the microphone opens at the answer on a call she dials", () => {
  type Track = { stopped: boolean; stop(): void };
  let opened: Array<{ constraints: unknown; tracks: Track[] }>, contexts: FakeContext[], permission: string, refuse: boolean;
  class FakeContext {
    state = "suspended"; closed = false; line = { stream: { id: "silence" } }; fed: unknown[] = [];
    constructor() { contexts.push(this); }
    async resume() { this.state = "running"; }
    async close() { this.closed = true; }
    createMediaStreamDestination() { return this.line; }
    createMediaStreamSource(stream: unknown) { return { connect: (to: unknown) => { if (to === this.line) this.fed.push(stream); } }; }
  }
  beforeEach(() => {
    opened = []; contexts = []; permission = "granted"; refuse = false; sdk.gum = true;
    vi.stubGlobal("AudioContext", FakeContext);
    vi.stubGlobal("navigator", {
      permissions: { query: async () => ({ state: permission }) },
      mediaDevices: { getUserMedia: async (constraints: unknown) => {
        if (refuse) throw Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
        const tracks = [{ stopped: false, stop() { this.stopped = true; } }];
        opened.push({ constraints, tracks });
        return { id: `mic-${opened.length}`, getTracks: () => tracks };
      } },
    });
  });
  afterEach(() => { sdk.gum = false; vi.unstubAllGlobals(); });
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));

  it("sends silence while it rings, then opens the headset into the same track at the answer", async () => {
    const phone = createTwilioSoftphone();
    await phone.init(credential);
    const call = await phone.attach("join-1", { micAtAnswer: true });
    expect([device().stream, opened]).toEqual([{ id: "silence" }, []]);
    // Her silent microphone while it rings is not a quiet-mic note.
    const warnings: unknown[] = [];
    call.on("warning", w => warnings.push(w));
    device().call.emit("warning", "constant-audio-input-level");
    expect(warnings).toEqual([]);
    call.openMic!(); call.openMic!();
    await settle();
    expect(opened.map(o => o.constraints)).toEqual([{ audio: true }]);
    expect(contexts[0].fed).toEqual([{ id: "mic-1", getTracks: expect.any(Function) }]);
    device().call.emit("warning", "constant-audio-input-level");
    expect(warnings).toHaveLength(1);
    device().call.emit("disconnect");
    expect([opened[0].tracks[0].stopped, contexts[0].closed]).toEqual([true, true]);
  });

  it("opens the microphone at the dial, as before, for any other call or where it would ask permission", async () => {
    const phone = createTwilioSoftphone();
    await phone.init(credential);
    await phone.attach("join-1");
    expect([device().stream, contexts.length]).toEqual([{ id: "mic-1", getTracks: expect.any(Function) }, 0]);
    device().call.emit("disconnect");
    permission = "prompt";
    await phone.attach("join-2", { micAtAnswer: true });
    expect([(device().stream as { id: string }).id, contexts.length]).toEqual(["mic-2", 0]);
  });

  it("a microphone that fails to open at the answer is the call's error", async () => {
    const phone = createTwilioSoftphone();
    await phone.init(credential);
    const call = await phone.attach("join-1", { micAtAnswer: true });
    const errors: unknown[] = [];
    call.on("error", e => errors.push(e));
    refuse = true;
    call.openMic!();
    await settle();
    expect(errors).toEqual([expect.objectContaining({ name: "NotAllowedError" })]);
  });
});

describe("twilio preflight", () => {
  const report = { samples: [{}], warnings: [], stats: { rtt: { average: 80 }, jitter: { average: 4 } }, totals: { packetsLost: 0, packetsReceived: 100 } };

  it("runs the SDK test with the preflight credential and classifies its report", async () => {
    const result = createTwilioSoftphone().preflight({ ...credential, token: "probe", edge: "dublin" }, new AbortController().signal);
    await vi.waitFor(() => expect(preflightTest()).toBeDefined());
    expect([preflightTest().token, preflightTest().options]).toEqual(["probe", { edge: "dublin", codecPreferences: ["opus", "pcmu"], fakeMicInput: true, logLevel: "silent", signalingTimeoutMs: 8000 }]);
    preflightTest().emit("completed", { ...report, isTurnRequired: true });
    await expect(result).resolves.toBe("pass_relay");
    expect(preflightTest().stopped).toBe(1);
  });

  it("rejects with the SDK's failure, on abort, and after 35 s", async () => {
    const failed = createTwilioSoftphone().preflight(credential, new AbortController().signal);
    await vi.waitFor(() => expect(preflightTest()).toBeDefined());
    preflightTest().emit("failed", new Error("Media blocked"));
    await expect(failed).rejects.toThrow("Media blocked");

    const aborted = new AbortController();
    const cancelled = createTwilioSoftphone().preflight(credential, aborted.signal);
    await vi.waitFor(() => expect(sdk.preflights).toHaveLength(2));
    aborted.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    expect(preflightTest().stopped).toBe(1);

    const early = new AbortController(); early.abort();
    await expect(createTwilioSoftphone().preflight(credential, early.signal)).rejects.toMatchObject({ name: "AbortError" });

    vi.useFakeTimers();
    const slow = createTwilioSoftphone().preflight(credential, new AbortController().signal);
    await vi.waitFor(() => expect(sdk.preflights).toHaveLength(4));
    const assertion = expect(slow).rejects.toThrow(/Pre-flight timed out/);
    await vi.advanceTimersByTimeAsync(35000);
    await assertion;
  });
});
