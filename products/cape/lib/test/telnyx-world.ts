import { randomBytes, randomUUID } from "node:crypto";
import { startFakeTelnyx, type FakeReply, type FakeRequest, type FakeTelnyx } from "./fake-telnyx";
import { TX, TX_AGENT } from "./telnyx-fixtures";

/**
 * Slice 7: a STATEFUL loopback fake of the TeXML REST API — one account, its
 * TeXML app and agents' credential connection, the calls, the conference and
 * its participants, and the recordings — for the recovery and crash tests
 * (`app/api/voice/telnyx/slice7.int.test.ts`, `scripts/experiments/crash.ts
 * --driver telnyx`). The executor's mutations change that state the way the
 * OpenAPI spec says Telnyx does, and the reads answer from it, so a successor
 * executor's takeover inventory and the RN-8 reconciler read back exactly what
 * the old one did (or did not) get done.
 *
 * Each mutation is recorded as an `Effect`, and `mode[kind]` says how the
 * provider treats it — the E8 rows:
 *  - `apply`: applied and answered (the documented 2xx body);
 *  - `stall`: received, never applied, never answered (X5 "stall");
 *  - `applied-stall`: applied, the answer never sent (X5 "applied");
 *  - `applied-5xx`: applied, then a 500 (X7);
 *  - `applied-drop`: applied, the connection dropped before an answer (X6);
 *  - `rejected`: refused before anything was applied, answered 429 (review EA A2);
 *  - `unapplied-5xx`: never applied, answered 500 — an outcome the caller cannot tell from X7;
 *  - `late` (stage 5d, `05` X15 / C18): received, held unapplied and unanswered, and APPLIED only when `releaseLate()`
 *    lets it go (then answered 503) — an old Resume the provider executes after a newer Pause.
 *  - `late-drop`: as `late`, but the connection is dropped at once instead of held until the client's own timeout
 *    (3 or 5 s) gives up on it. The executor gets no status either way, so it is the same unanswered request, with no wait.
 * A held answer is released (503) by `release()` so the server can close; `release()` never applies a `late` one.
 *
 * Stage 5e: a participant update WITHOUT `Hold` is `member-set` — a supervisor's mode (`Muted`, `Coaching`,
 * `CallSidToCoach`, OpenAPI `UpdateTexmlConferenceParticipant`); the participant read returns `muted`, `coaching` and
 * `coaching_call_sid` [T3]. A join may say the document's `muted` (a supervisor joins muted: listen).
 *
 * Stage 5d: a call recording's update (`POST …/Calls/{CallSid}/Recordings/{sid}.json`) is `record-stop`,
 * `record-pause` or `record-resume` by its `Status` (`stopped` | `paused` | `in-progress`, OpenAPI
 * `UpdateTeXMLCallRecording`); the recordings list reads the status back, `paused` included.
 *
 * An applied effect queues the callbacks Telnyx would send (`callbacks`), for
 * the test to deliver — through the real signed routes — or to lose. Reads
 * enforce what the live API showed: TeXML list pages of at most 20 (the
 * underlying fake answers 422 above that), and `active_calls` pages by cursor.
 * Facts beyond the docs are labelled where they are modelled:
 *  - a participant read by label when two share it (TX-E6, unknown): `labelPick`;
 *  - the conferences listing names a next page even when the page is empty
 *    (seen live), so the reader must stop on an empty page.
 */
export type EffectKind = "terminate" | "redirect" | "hold" | "originate" | "record-start" | "record-stop" | "recording-delete"
  | "record-pause" | "record-resume" | "member-set";
export type EffectMode = "apply" | "stall" | "applied-stall" | "applied-5xx" | "applied-drop" | "rejected" | "unapplied-5xx" | "late" | "late-drop";
export interface Effect { kind: EffectKind; path: string; form: URLSearchParams; at: number; applied: boolean; callSid?: string; recordingSid?: string; label?: string; existed?: boolean;
  /** An origination into a conference other than the world's one room. */
  room?: string }
export interface WorldCall { status: string; connection: string; to: string; from: string; startTime: Date }
export interface WorldParticipant { conference: string; label: string | null; hold: boolean; status: "connecting" | "connected" | "completed"; joinedAt: number;
  /** Stage 5c: `Muted` as the last update set it (OpenAPI participant update; the read returns it). */
  muted?: boolean;
  /** Stage 5e: `Coaching` and `CallSidToCoach` as the last update set them (the read returns `coaching`, `coaching_call_sid`). */
  coaching?: boolean; coachingCallSid?: string | null;
  /** 5e re-review N5: the read leaves `coaching` out (as a provider might), so whisper vs barge can't be told apart. */
  omitCoaching?: boolean }
export interface WorldRecording { callSid: string; status: "in-progress" | "completed" | "stopped" | "paused"; source: string; channels: number; segment: string | null }
export type Callback = { route: "call-status" | "conference-status" | "recording-status"; query?: string; fields: Record<string, string> };

export interface TelnyxWorld {
  url: string;
  fake: FakeTelnyx;
  calls: Map<string, WorldCall>;
  participants: Map<string, WorldParticipant>;
  recordings: Map<string, WorldRecording>;
  effects: Effect[];
  reads: FakeRequest[];
  callbacks: Callback[];
  mode: Partial<Record<EffectKind, EffectMode>>;
  /** Added to every GET (a slow provider), and to every mutation. */
  readDelayMs: number;
  mutationDelayMs: number;
  /** Every read answers 503 (the read API is down). */
  readsDown: boolean;
  /** Review EA B1: the conferences listing refuses the `FriendlyName` filter (422) — it is unverified live. */
  friendlyNameRefused: boolean;
  /** Review EA B1: a call read (`GET …/Calls/{sid}`) of these calls answers 500. */
  callReadsFailing: Set<string>;
  /** telnyx-recheck (spike-04): the real `GET …/Calls/{sid}/Recordings.json` never lists a running (in-progress or
   * paused) recording — only finished ones. Off by default, so the tests written before that evidence keep their world. */
  hidesRunningRecordings: boolean;
  /** Which of two participants sharing a label a read by label returns (TX-E6: undocumented). */
  labelPick: "first" | "last";
  /** Whether an originated party answers (its join is queued as a callback). */
  originateAnswers: boolean;
  /** Review EB B4: the connection a number on the account is assigned to (`GET /v2/phone_numbers`); unset = our TeXML app. */
  numberConnections: Map<string, string>;
  /** Decision D23: when Telnyx last changed a number's record (`updated_at`); unset = `WORLD_EPOCH`, long before any call. */
  numberUpdatedAt: Map<string, Date>;
  /** Decision D23: our TeXML app (`GET /v2/texml_applications/{id}`). `voiceUrl` null = this instance's
   * (`BASE_URL` + `/api/voice/telnyx/incoming`, as `scripts/telnyx-setup.ts --apply` sets it). */
  app: { voiceUrl: string | null; updatedAt: Date };
  /** Fired as each mutation arrives, before it is applied or answered. */
  onEffect: ((effect: Effect) => void) | null;
  /** A call Telnyx knows (`connection` = the TeXML app, or the agents' credential connection). */
  addCall(sid: string, call?: Partial<WorldCall>): void;
  /** A member in the conference, as its `participant-join` says. Stage 5e: `muted` as its document joined it (a supervisor's). */
  join(callSid: string, label: string | null, opts?: { muted?: boolean }): void;
  /** The media host's bytes for a recording (`GET …/Recordings/{sid}.json` → `media_url`). */
  media: Map<string, Buffer>;
  /** The conference's `FriendlyName` (our `med_`), for the callbacks the world queues. */
  setFriendly(name: string): void;
  /** Stage 5d: a call's recording finishes (its call ended): `completed`, with the callback Telnyx sends (`RecordingDuration` = `seconds`). */
  completeRecording(sid: string, seconds?: number): void;
  /** Stage 5d: apply every `late` mutation held so far, then answer each 503. */
  releaseLate(): void;
  /** Every read waits, unanswered, until `releaseReads()` (or `release()`): a provider slower than any delay a test would wait out. */
  holdReads(): void;
  releaseReads(): void;
  drainCallbacks(): Callback[];
  reset(): void;
  release(): void;
  close(): Promise<void>;
}

/** Decision D23: when the world's number and app were last changed, unless a test says otherwise. */
export const WORLD_EPOCH = new Date("2026-01-01T00:00:00Z");
const rfc2822 = (d: Date) => d.toUTCString().replace("GMT", "+0000");
const PAGE = 20;

export async function startTelnyxWorld(account = TX.account, conference = TX.conference): Promise<TelnyxWorld> {
  const fake = await startFakeTelnyx();
  const T = `/v2/texml/Accounts/${account}`;
  const held = new Set<(reply: FakeReply) => void>();
  const late: Array<{ effect: Effect; resolve: (reply: FakeReply) => void }> = [];
  let readsHeld: { until: Promise<void>; open: () => void } | null = null;
  let friendlyName = "med_unknown";
  const friendly = () => friendlyName;
  const sleep = (ms: number) => ms ? new Promise(r => setTimeout(r, ms)) : Promise.resolve();
  const world: TelnyxWorld = {
    url: fake.url, fake, calls: new Map(), participants: new Map(), recordings: new Map(), effects: [], reads: [], callbacks: [],
    mode: {}, readDelayMs: 0, mutationDelayMs: 0, readsDown: false, friendlyNameRefused: false, callReadsFailing: new Set(), hidesRunningRecordings: false, labelPick: "first", originateAnswers: false, onEffect: null, media: new Map(), numberConnections: new Map(),
    numberUpdatedAt: new Map(), app: { voiceUrl: null, updatedAt: WORLD_EPOCH },
    addCall(sid, call = {}) {
      world.calls.set(sid, { status: "in-progress", connection: TX.app, to: TX.number, from: TX.caller, startTime: new Date(), ...call });
    },
    join(callSid, label, opts = {}) {
      world.participants.set(callSid, { conference, label, hold: false, status: "connected", joinedAt: Date.now(),
        ...(opts.muted !== undefined ? { muted: opts.muted } : {}) });
    },
    setFriendly(name) { friendlyName = name; },
    completeRecording(sid, seconds = 5) {
      const r = world.recordings.get(sid);
      if (!r || r.status === "completed") return;
      r.status = "completed";
      const cb = recordingCallback(sid, r, "completed");
      cb.fields.RecordingDuration = String(seconds);
      world.callbacks.push(cb);
    },
    releaseLate() { for (const l of late.splice(0)) { apply(l.effect, friendly); l.resolve({ status: 503 }); } },
    holdReads() { if (!readsHeld) { let open = () => {}; const until = new Promise<void>(resolve => { open = resolve; }); readsHeld = { until, open }; } },
    releaseReads() { readsHeld?.open(); readsHeld = null; },
    drainCallbacks() { return world.callbacks.splice(0); },
    reset() {
      world.release();
      fake.reset();
      world.calls.clear(); world.participants.clear(); world.recordings.clear(); world.media.clear();
      world.effects.length = 0; world.reads.length = 0; world.callbacks.length = 0;
      world.mode = {}; world.readDelayMs = 0; world.mutationDelayMs = 0; world.readsDown = false; world.labelPick = "first";
      world.friendlyNameRefused = false; world.callReadsFailing.clear(); world.hidesRunningRecordings = false;
      world.originateAnswers = false; world.onEffect = null; world.numberConnections.clear();
      world.numberUpdatedAt.clear(); world.app = { voiceUrl: null, updatedAt: WORLD_EPOCH };
      routes();
    },
    release() { for (const r of held) r({ status: 503 }); held.clear(); for (const l of late.splice(0)) l.resolve({ status: 503 }); world.releaseReads(); },
    async close() { world.release(); await fake.close(); },
  };

  const memberCallback = (event: string, callSid: string, p: WorldParticipant, friendly: string): Callback => ({ route: "conference-status", fields: {
    AccountSid: account, CallSid: callSid, CallSidLegacy: callSid, ConferenceSid: p.conference,
    ConnectionId: world.calls.get(callSid)?.connection ?? TX.app, FriendlyName: friendly, ...(p.label ? { ParticipantLabel: p.label } : {}),
    SequenceNumber: String(10 + world.effects.length), StatusCallbackEvent: event, Timestamp: new Date().toISOString() } });
  const callEnded = (callSid: string, source: "caller" | "callee"): Callback => {
    const c = world.calls.get(callSid)!;
    return { route: "call-status", fields: { AccountSid: account, CallSid: callSid, CallSidLegacy: callSid, CallStatus: c.status,
      ConnectionId: c.connection, From: c.from, To: c.to, HangupSource: source, SequenceNumber: String(10 + world.effects.length),
      Timestamp: new Date().toISOString().replace("T", " ") } };
  };
  const recordingCallback = (sid: string, r: WorldRecording, status: string): Callback => ({ route: "recording-status",
    ...(r.segment ? { query: `segment=${r.segment}` } : {}), fields: { AccountSid: account, CallSid: r.callSid, CallSidLegacy: r.callSid,
      ConnectionId: world.calls.get(r.callSid)?.connection ?? TX.app, RecordingChannels: String(r.channels), RecordingSid: sid,
      RecordingSource: r.source, RecordingStatus: status, ...(status === "completed" ? { RecordingDuration: "5" } : {}) } });

  /** What an applied mutation does to the world, and the callbacks it queues. */
  function apply(effect: Effect, friendly: () => string) {
    effect.applied = true;
    const { form } = effect;
    switch (effect.kind) {
      case "terminate": {
        const c = world.calls.get(effect.callSid!);
        if (!c || c.status !== "in-progress" && c.status !== "ringing") return;
        c.status = "completed";
        const p = world.participants.get(effect.callSid!);
        if (p && p.status !== "completed") { p.status = "completed"; world.callbacks.push(memberCallback("participant-leave", effect.callSid!, p, friendly())); }
        world.callbacks.push(callEnded(effect.callSid!, "callee"));
        return;
      }
      case "redirect": {
        // The call leaves the room for the enumerated document; its `<Record>` starts a RecordVerb recording.
        const p = world.participants.get(effect.callSid!);
        if (p && p.status !== "completed") { p.status = "completed"; world.callbacks.push(memberCallback("participant-leave", effect.callSid!, p, friendly())); }
        const texml = form.get("Texml") ?? "";
        const segment = /recordingStatusCallback="[^"]*[?&]segment=([A-Za-z0-9_]+)/.exec(texml)?.[1] ?? null;
        const sid = randomUUID();
        effect.recordingSid = sid;
        const r: WorldRecording = { callSid: effect.callSid!, status: "in-progress", source: "RecordVerb", channels: 1, segment };
        world.recordings.set(sid, r);
        world.callbacks.push(recordingCallback(sid, r, "in-progress"));
        return;
      }
      case "hold": {
        const p = world.participants.get(effect.callSid!);
        if (p) { p.hold = form.get("Hold") === "true"; if (form.has("Muted")) p.muted = form.get("Muted") === "true"; }
        return; // G2: Telnyx sends no hold event
      }
      // Stage 5e: Telnyx sends no event for a mode change either — only the participant read shows it.
      case "member-set": {
        const p = world.participants.get(effect.callSid!);
        if (!p || p.status === "completed") return;
        if (form.has("Muted")) p.muted = form.get("Muted") === "true";
        if (form.has("Coaching")) { p.coaching = form.get("Coaching") === "true"; p.coachingCallSid = p.coaching ? form.get("CallSidToCoach") : null; }
        return;
      }
      case "record-start": {
        const sid = randomUUID();
        effect.recordingSid = sid;
        const r: WorldRecording = { callSid: effect.callSid!, status: "in-progress", source: "StartCallRecordingAPI",
          channels: form.get("RecordingChannels") === "dual" ? 2 : 1, segment: null };
        world.recordings.set(sid, r);
        world.callbacks.push(recordingCallback(sid, r, "in-progress"));
        return;
      }
      case "record-stop": {
        const r = world.recordings.get(effect.recordingSid!);
        if (r && (r.status === "in-progress" || r.status === "paused")) { r.status = "completed"; world.callbacks.push(recordingCallback(effect.recordingSid!, r, "completed")); }
        return;
      }
      // Stage 5d: Telnyx sends no pause callback (plan 04 §3); only the list read shows it.
      case "record-pause": {
        const r = world.recordings.get(effect.recordingSid!);
        if (r?.status === "in-progress") r.status = "paused";
        return;
      }
      case "record-resume": {
        const r = world.recordings.get(effect.recordingSid!);
        if (r?.status === "paused") r.status = "in-progress";
        return;
      }
      case "originate": {
        const sid = `v3:Ext${randomBytes(18).toString("base64url")}`;
        effect.callSid = sid;
        world.addCall(sid, { status: "ringing", connection: TX.app, to: form.get("To") ?? "", from: form.get("From") ?? "" });
        const p: WorldParticipant = { conference: effect.room ?? conference, label: form.get("Label"), hold: false, status: "connecting", joinedAt: Date.now() };
        world.participants.set(sid, p);
        if (world.originateAnswers) {
          world.calls.get(sid)!.status = "in-progress"; p.status = "connected";
          world.callbacks.push(memberCallback("participant-join", sid, p, friendly()));
        }
        return;
      }
      case "recording-delete": world.recordings.delete(effect.recordingSid!); world.media.delete(effect.recordingSid!); return;
    }
  }

  function mutation(kind: EffectKind, ids: (m: RegExpMatchArray, req: FakeRequest) => Partial<Effect>, ok: (effect: Effect) => FakeReply) {
    return async (req: FakeRequest, m: RegExpMatchArray): Promise<FakeReply> => {
      const effect: Effect = { kind, path: req.path, form: req.form, at: Date.now(), applied: false, ...ids(m, req) };
      world.effects.push(effect);
      world.onEffect?.(effect);
      await sleep(world.mutationDelayMs);
      const mode = world.mode[kind] ?? "apply";
      if (mode === "late") return new Promise<FakeReply>(resolve => { late.push({ effect, resolve }); });
      if (mode === "late-drop") { late.push({ effect, resolve: () => {} }); return { destroy: true }; }
      if (mode === "rejected") return { status: 429 };
      if (mode === "unapplied-5xx") return { status: 500 };
      if (mode !== "stall") apply(effect, friendly);
      if (mode === "stall" || mode === "applied-stall") return new Promise<FakeReply>(resolve => { held.add(resolve); });
      if (mode === "applied-5xx") return { status: 500 };
      if (mode === "applied-drop") return { destroy: true };
      return ok(effect);
    };
  }
  async function read(req: FakeRequest, answer: () => FakeReply): Promise<FakeReply> {
    world.reads.push(req);
    await sleep(world.readDelayMs);
    if (readsHeld) await readsHeld.until;
    return world.readsDown ? { status: 503 } : answer();
  }
  const participantResource = (sid: string) => {
    const p = world.participants.get(sid)!;
    return { account_sid: account, call_sid: sid, conference_sid: p.conference, hold: p.hold, muted: p.muted ?? false, status: p.status, label: p.label,
      ...(p.omitCoaching ? {} : { coaching: p.coaching ?? false }), coaching_call_sid: p.coachingCallSid ?? null };
  };
  const byIdOrLabel = (id: string): string | null => {
    if (world.participants.get(id)?.conference === conference) return id;
    const labelled = [...world.participants].filter(([, p]) => p.conference === conference && p.label === id).sort((a, b) => a[1].joinedAt - b[1].joinedAt);
    if (!labelled.length) return null;
    return (world.labelPick === "first" ? labelled[0] : labelled[labelled.length - 1])[0];
  };

  function routes() {
    const P = `${T}/Conferences/${conference}/Participants`;
    // ---- mutations
    fake.on("POST", new RegExp(`^${T}/Calls/([^/]+)/Recordings\\.json$`), mutation("record-start", m => ({ callSid: m[1] }), effect => ({ json: {
      account_sid: account, call_sid: effect.callSid, conference_sid: null, channels: 2, sid: effect.recordingSid, source: "StartCallRecordingAPI",
      track: "both", status: "in-progress", uri: `${T}/Calls/${effect.callSid}/Recordings/${effect.recordingSid}.json` } })));
    // Stage 5d: one endpoint, three effects by `Status`.
    fake.on("POST", new RegExp(`^${T}/Calls/([^/]+)/Recordings/([^/]+)\\.json$`), (req, m) => mutation(req.form.get("Status") === "paused" ? "record-pause"
      : req.form.get("Status") === "in-progress" ? "record-resume" : "record-stop", mm => ({ callSid: mm[1], recordingSid: mm[2] }),
      effect => world.recordings.has(effect.recordingSid!) ? { json: { sid: effect.recordingSid, status: world.recordings.get(effect.recordingSid!)!.status } } : { status: 404 })(req, m));
    fake.on("POST", new RegExp(`^${T}/Calls/([^/]+)$`), async (req, m) => mutation(req.form.has("Texml") ? "redirect" : "terminate", mm => ({ callSid: mm[1] }),
      effect => world.calls.has(effect.callSid!) ? { json: { sid: effect.callSid, status: world.calls.get(effect.callSid!)!.status } } : { status: 404 })(req, m));
    // Plan 03 P1 (crash.ts's `orig` cells): a create into another room is applied there; reads still serve the world's one room.
    fake.on("POST", new RegExp(`^${T}/Conferences/([^/]+)/Participants$`), mutation("originate", (m, req) => ({ label: req.form.get("Label") ?? undefined,
      ...(m[1] !== conference ? { room: m[1] } : {}) }), effect => ({ json: participantResource(effect.callSid!) })));
    // Stage 5e: one endpoint, two effects — `Hold` present is a hold (5c's mute rides on it); otherwise a supervisor's mode.
    fake.on("POST", new RegExp(`^${P}/([^/]+)$`), (req, m) => mutation(req.form.has("Hold") ? "hold" : "member-set", mm => ({ callSid: byIdOrLabel(mm[1]) ?? mm[1] }),
      effect => world.participants.has(effect.callSid!) ? { json: participantResource(effect.callSid!) } : { status: 404 })(req, m));
    // OpenAPI `DeleteTeXMLCallRecording`: 204 deleted, 404 not found.
    fake.on("DELETE", new RegExp(`^${T}/Recordings/([^/]+)\\.json$`), mutation("recording-delete", m => ({ recordingSid: m[1], existed: world.recordings.has(m[1]) }),
      effect => effect.existed ? { status: 204 } : { status: 404 }));
    // ---- reads
    fake.on("GET", new RegExp(`^${T}/Calls/([^/]+)/Recordings\\.json$`), (req, m) => read(req, () => ({ json: { recordings: [...world.recordings]
      .filter(([, r]) => r.callSid === m[1] && !(world.hidesRunningRecordings && (r.status === "in-progress" || r.status === "paused"))).map(([sid, r]) => ({ sid, call_sid: r.callSid, account_sid: account, status: r.status, source: r.source, channels: r.channels })) } })));
    fake.on("GET", new RegExp(`^${T}/Recordings/([^/]+)\\.json$`), (req, m) => read(req, () => {
      const r = world.recordings.get(m[1]);
      return r ? { json: { sid: m[1], call_sid: r.callSid, status: r.status, channels: r.channels, source: r.source,
        media_url: r.status === "completed" ? `https://media.test.invalid/${m[1]}?X-Amz-Expires=600` : null } } : { status: 404 };
    }));
    fake.on("GET", new RegExp(`^${T}/Calls/([^/]+)$`), (req, m) => read(req, () => {
      if (world.callReadsFailing.has(m[1])) return { status: 500 };
      const c = world.calls.get(m[1]);
      return c ? { json: { sid: m[1], account_sid: account, status: c.status, to: c.to, from: c.from, start_time: rfc2822(c.startTime) } } : { status: 404 };
    }));
    fake.on("GET", new RegExp(`^${T}/Calls$`), req => read(req, () => {
      const after = new Date(req.query.get("StartTime>") ?? 0);
      const rows = [...world.calls].filter(([, c]) => (!req.query.get("To") || c.to === req.query.get("To")) && (!req.query.get("From") || c.from === req.query.get("From"))
        && c.startTime >= after).map(([sid, c]) => ({ sid, to: c.to, from: c.from, status: c.status, start_time: rfc2822(c.startTime) }));
      const size = Number(req.query.get("PageSize") ?? PAGE), page = Number(req.query.get("Page") ?? 0);
      const slice = rows.slice(page * size, (page + 1) * size);
      const more = (page + 1) * size < rows.length;
      return { json: { calls: slice, page, page_size: size, next_page_uri: more ? `${T}/Calls?${new URLSearchParams({ ...Object.fromEntries(req.query), Page: String(page + 1) })}` : null } };
    }));
    fake.on("GET", new RegExp(`^${P}/([^/]+)$`), (req, m) => read(req, () => {
      const sid = byIdOrLabel(m[1]);
      return sid ? { json: participantResource(sid) } : { status: 404 };
    }));
    fake.on("GET", new RegExp(`^${P}$`), req => read(req, () => ({ json: { participants: [...world.participants]
      .filter(([, p]) => p.conference === conference && p.status !== "completed").map(([sid]) => participantResource(sid)) } })));
    fake.on("GET", new RegExp(`^${T}/Conferences$`), req => read(req, () => {
      // Seen live: a next page is named even when this one is empty.
      if (world.friendlyNameRefused && req.query.has("FriendlyName")) return { status: 422 };
      const size = Number(req.query.get("PageSize") ?? PAGE), page = Number(req.query.get("Page") ?? 0);
      const live = [...world.participants.values()].some(p => p.conference === conference && p.status !== "completed");
      const named = !req.query.has("FriendlyName") || req.query.get("FriendlyName") === friendly();
      const rows = live && named && req.query.get("Status") === "in-progress" ? [{ sid: conference, friendly_name: friendly(), status: "in-progress" }] : [];
      return { json: { conferences: rows.slice(page * size, (page + 1) * size), page, page_size: size,
        next_page_uri: `${T}/Conferences?${new URLSearchParams({ ...Object.fromEntries(req.query), Page: String(page + 1) })}` } };
    }));
    fake.on("GET", /^\/v2\/connections\/([^/]+)\/active_calls$/, (req, m) => read(req, () => {
      const size = Number(req.query.get("page[size]") ?? PAGE);
      if (size > PAGE) return { status: 422 };
      const rows = [...world.calls].filter(([, c]) => c.connection === m[1] && (c.status === "in-progress" || c.status === "ringing")).map(([sid]) => sid);
      const start = req.query.get("page[after]") ? rows.indexOf(Buffer.from(req.query.get("page[after]")!, "base64url").toString()) + 1 : 0;
      const slice = rows.slice(start, start + size);
      const after = start + size < rows.length ? Buffer.from(slice[slice.length - 1]).toString("base64url") : null;
      return { json: { data: slice.map(call_control_id => ({ call_control_id, call_leg_id: randomUUID() })), meta: { cursors: { after }, total_items: rows.length } } };
    }));
    // ---- the agents' telephony credentials (slice 3), as the slice tests serve them
    let n = 0;
    const store: Array<Record<string, string>> = [];
    fake.on("GET", /^\/v2\/telephony_credentials$/, req => ({ json: { data: store.filter(c => !req.query.has("filter[name]") || c.name === req.query.get("filter[name]")) } }));
    fake.on("POST", /^\/v2\/telephony_credentials$/, req => {
      const body = JSON.parse(req.body) as { name: string; expires_at: string; tag: string };
      const c = { id: `c${++n}0000000-0000-4000-8000-000000000000`.slice(0, 36), name: body.name, tag: body.tag, sip_username: `gencred${n}AbCdEf`,
        resource_id: `connection:${TX_AGENT.connection}`, expired: "false", expires_at: body.expires_at };
      store.push(c);
      return { status: 201, json: { data: c } };
    });
    fake.on("PATCH", /^\/v2\/telephony_credentials\/([^/]+)$/, (req, m) => {
      const c = store.find(x => x.id === m[1]);
      return c ? { json: { data: Object.assign(c, JSON.parse(req.body)) } } : { status: 404 };
    });
    fake.on("POST", /^\/v2\/telephony_credentials\/([^/]+)\/token$/, () => ({ status: 201, text: "eyJhbGciOiJIUzUxMiJ9.eyJzdWIiOiJ4In0.c2ln" }));
    fake.on("GET", /^\/v2\/phone_numbers$/, req => read(req, () => {
      const n = req.query.get("filter[phone_number]") ?? "";
      return { json: { data: n ? [{ phone_number: n, connection_id: world.numberConnections.get(n) ?? TX.app,
        updated_at: (world.numberUpdatedAt.get(n) ?? WORLD_EPOCH).toISOString() }] : [] } };
    }));
    // The live shape (read): `voice_url` as `--apply` set it, `updated_at` ISO with no milliseconds.
    fake.on("GET", /^\/v2\/texml_applications\/([^/]+)$/, (req, m) => read(req, () => m[1] !== TX.app ? { status: 404 } : { json: { data: { id: TX.app,
      voice_url: world.app.voiceUrl ?? `${process.env.BASE_URL}/api/voice/telnyx/incoming`, voice_fallback_url: "https://api.telnyx.com/v2/media/cape-fallback.xml",
      updated_at: world.app.updatedAt.toISOString().replace(/\.\d{3}Z$/, "Z") } } }));
    fake.on("GET", /^\/v2\/credential_connections\/([^/]+)$/, () => ({ json: { data: { id: TX_AGENT.connection,
      webhook_event_url: `${process.env.BASE_URL}/api/voice/telnyx/agent-join`, webhook_event_failover_url: "", webhook_api_version: "texml",
      sip_uri_calling_preference: "disabled", outbound: { call_parking_enabled: true, outbound_voice_profile_id: null } } } }));
  }
  routes();
  return world;
}
