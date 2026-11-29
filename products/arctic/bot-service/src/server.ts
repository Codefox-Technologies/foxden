import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { promisify } from "node:util";
import Fastify from "fastify";
import { registerBeatAssetRoutes } from "./beatAssets.js";
import {
  PRESENT_END_CARD,
  PRESENT_MAX_BYTES,
  PresentationStore,
  registerPresentationAssetRoutes,
} from "./presentationAssets.js";
import { PRESENTATION_HTTP_STATUS, createPresentationController } from "./presentation.js";
import { config, detectPlatform, validateConfig } from "./config.js";
import { runWorker } from "./worker/index.js";
import { secretMatches } from "./util/secret.js";
import {
  connectActive,
  connectStatus,
  configuredTotpUsable,
  hasStoredCredentials,
  KEEPER_LEASE_MS,
  keeperAccounts,
  reconnectUnattended,
  startConnect,
  stopConnect,
  submitConnectCode,
} from "./connect.js";
import { bootstrapMasterIfEmpty, clearSignedInMarker, importProfileFromMaster, probeAccountSession } from "./profile.js";
import { SessionKeeper, DEFAULT_TUNABLES } from "./sessionKeeper.js";
import { tryLockSharedAccount, unlockSharedAccount } from "./sharedAccountLock.js";
import { createCameraBeatFanout } from "./debugBeat.js";
import { isActive, type BotHandle } from "./types.js";
import { BOT_NAME } from "./brand.js";
import { sanitizeBotImage } from "./botImage.js";
import { listRecordings, recordingContentType, recordingPath, removeRecording } from "./recordingFiles.js";
import { transcribeWholeFileHttp } from "./worker/stt/http.js";
import {
  TRANSCRIBE_MAX_BYTES,
  answerTranscription,
  clearStaleUploads,
  registerTranscribeUpload,
} from "./transcribeUpload.js";
import { readHostLoad } from "./hostLoad.js";
import { createEndRecorder, createFinishedOutcomes, registryMiss } from "./finishedOutcomes.js";
import { meetingCapSec } from "./meetingCap.js";

/**
 * Bot-service orchestrator. The Arctic app (Codefox) POSTs meetings here; we spawn
 * one worker per meeting and track it. Runs on a VPS (NOT Vercel) — workers are
 * long-running and, in real mode, each drive a headless Chromium.
 */

const app = Fastify({ logger: true });
const pexec = promisify(execFile);
const bots = new Map<string, { handle: BotHandle; controller: AbortController }>();
/**
 * How each bot ended, kept after drop() takes it out of `bots`, so a status
 * poll that comes too late (the app's lost-bot reaper) still learns the bot's
 * own code rather than a bare 404 (finishedOutcomes.ts).
 */
const finished = createFinishedOutcomes();

/**
 * The targeted presentation primitive's state: a few minutes of one meeting's
 * clip, in memory, bot-scoped (src/presentationAssets.ts). Constructed
 * unconditionally so the worker-teardown drop below needs no flag check, but
 * nothing can put anything into it unless the routes are registered — which
 * only happens when the default-off flag is on.
 */
const presentationStore = new PresentationStore();
const presentation = createPresentationController({
  store: presentationStore,
  origin: config.selfOrigin,
  endCardName: PRESENT_END_CARD,
});

/**
 * Budget for the /health audio probe. The app gives /health a 4s fetch before it
 * writes the instance off as unreachable (lib/bot/fleet.ts), so the probe has to
 * settle well inside that: a /health that hangs is as bad as one that lies.
 */
const AUDIO_PROBE_TIMEOUT_MS = 1500;

// Finished bots linger in the map briefly for status queries, but they must not
// consume capacity: only non-terminal bots count against maxConcurrent (isActive
// lives in types.ts — the same predicate the beat fan-out reads).
function activeBots(): number {
  let n = 0;
  for (const { handle } of bots.values()) {
    if (isActive(handle)) n++;
  }
  return n;
}

/**
 * Keeps the bot's accounts signed in without a person (sessionKeeper.ts). The
 * profile is "busy" whenever a meeting holds it or a Connect session is live;
 * the keeper only probes/re-auths in the gaps. `importProfileFromMaster` is
 * Google-only (the shared-master mechanism); Zoom and Teams profiles live on
 * the shared volume directly, so there is nothing to pull.
 */
// The keeper's reservation of the profile. Set only inside reserve() below,
// which is synchronous and runs with no await before it returns, so a
// concurrent POST /bots cannot slip between the "is it free?" check and the
// reservation. Meeting admission refuses while it is held (see createBot).
let keeperHold = false;

const sessionKeeper = new SessionKeeper(
  {
    accounts: keeperAccounts,
    reserve: (account) => {
      if (activeBots() > 0 || connectActive() || keeperHold) return false;
      // One replica checks or signs an account in at a time (sharedAccountLock.ts).
      // Zoom and Teams sit on the volume every replica shares. Google is one
      // account copied to each replica through the master: without the lease,
      // every replica's keeper woke together after a deploy and signed the same
      // account in four times at once. With it, the others come
      // back "busy", and on their next pass pull the fresh profile from master.
      if (!tryLockSharedAccount(account, KEEPER_LEASE_MS)) return false;
      keeperHold = true;
      return true;
    },
    release: (account) => {
      keeperHold = false;
      unlockSharedAccount(account);
    },
    importMaster: async (account) => {
      if (account === "google") await importProfileFromMaster();
    },
    probe: async (account) => {
      const live = await probeAccountSession(account);
      // The provider says the session is gone: the marker must say so too.
      if (live === false) clearSignedInMarker(account);
      return live;
    },
    hasCreds: hasStoredCredentials,
    reauth: reconnectUnattended,
    now: Date.now,
    log: (msg) => console.log(msg),
  },
  { ...DEFAULT_TUNABLES, intervalMs: config.sessionKeeper.intervalMinutes * 60_000 },
);

function authed(secretHeader: string | undefined): boolean {
  // Fail-closed: no secret configured → reject, unless explicitly opted into the
  // open dev behaviour (BOT_ALLOW_INSECURE=1). Previously this returned true,
  // leaving /bots and the Connect flow open whenever the secret was unset in prod.
  if (!config.secret) return config.allowInsecure;
  return secretMatches(secretHeader, config.secret);
}

/**
 * Does PulseAudio actually answer? A daemon that died (or never came up after a
 * container restart) fails every meeting in startAudioCapture while this process
 * stays happily idle — which is exactly how a broken box keeps getting dispatched
 * to. Fail-closed like authed(): a probe that throws, or a pactl that doesn't
 * answer inside the budget, reads as DOWN. /health must not claim audio it cannot
 * prove.
 */
async function audioAlive(): Promise<boolean> {
  try {
    await pexec("pactl", ["info"], { timeout: AUDIO_PROBE_TIMEOUT_MS });
    return true;
  } catch {
    return false;
  }
}

app.get("/health", async () => {
  const conn = connectStatus();
  const audioOk = await audioAlive();
  // Diagnostic only — deliberately NOT part of `ok`. The meeting Xvfb is
  // per-worker (worker/real.ts starts :100 for the join and kills it on the way
  // out), so an absent socket is the *normal* state of an idle box, and a stale
  // one can outlive a crashed Xvfb. Gate routing on this and the app would drop
  // every idle instance — i.e. the whole fleet.
  const displayNum = config.meetingDisplay.replace(":", "");
  const displayOk = existsSync(`/tmp/.X11-unix/X${displayNum}`);
  return {
    // Audio is what every meeting needs before it can do anything useful, so it
    // decides routability: the app drops an ok:false instance (lib/bot/fleet.ts).
    ok: audioOk,
    audioOk,
    displayOk,
    // Git SHA stamped into the image at build (GIT_SHA build-arg). Lets an
    // operator confirm the bot image matches the app image and `main` — the
    // parity check for a self-hosted / white-label install. null when unstamped.
    version: process.env.GIT_SHA || null,
    worker: config.worker,
    active: activeBots(),
    maxConcurrent: config.maxConcurrent,
    // The keeper's probe holds the Chromium profile too: a dispatch then would be refused with a bare 409, so
    // report it as connecting and the app picks another notetaker or says every one is busy.
    connecting: connectActive() || keeperHold,
    connected: conn.connected,
    // Same signal as `connected` for now — the profile holds a browser-confirmed
    // Google session (see profile.ts's sign-in marker). Named separately so the
    // app/operators keep a stable field if the two ever diverge.
    sessionLive: conn.connected,
    // The auto-maintainer's last word per account (sessionKeeper.ts): outcome,
    // last check and next check. No credential ever appears here.
    keeper: { enabled: config.sessionKeeper.enabled, accounts: sessionKeeper.status() },
    // The host's free memory and CPU pressure, which the app checks before it
    // sends this instance another call (lib/bot/admission.ts).
    load: readHostLoad(),
  };
});

interface CreateBody {
  meetingUrl?: string;
  meetingId?: string;
  botName?: string;
  callbackUrl?: string;
  /** User-visible app origin — see BotSpec.appUrl. */
  appUrl?: string;
  /** Precomputed nice share URL — see BotSpec.shareUrl. */
  shareUrl?: string;
  /** Effective meeting visibility — see BotSpec.visibility. */
  /**
   * Sharing level, mirroring `Visibility` in `@codefox/shared/access`.
   *
   * Spelled out rather than imported: bot-service is its own deployable with
   * its own package.json and no dependency on the monorepo's shared package,
   * and adding one to carry a three-string union would be the wrong trade. The
   * app-side type is the source of truth; `chatCommands.linkReply` is the only
   * place this value's meaning is interpreted here.
   */
  visibility?: "org" | "admins" | "private";
  /** Owner's parked reminders to post into chat — see BotSpec.reminders. */
  reminders?: string[];
  /** The install's recording notice — see BotSpec.recordingNotice. */
  recordingNotice?: unknown;
  /** This tenant's camera-tile picture, inline — see BotSpec.botImage. */
  botImage?: string;
  /** Meeting passcode typed into Arctic — see BotSpec.passcode. */
  passcode?: string;
  brandName?: unknown;
  byline?: unknown;
  /** A shorter cap on this one call, in seconds (the app's playground); see meetingCap.ts. */
  maxMeetingSec?: unknown;
}

app.post("/bots", async (req, reply) => {
  if (!authed(req.headers["x-bot-secret"] as string | undefined)) {
    return reply.code(401).send({ error: "Unauthorized" });
  }

  const body = (req.body || {}) as CreateBody;
  const { meetingUrl, meetingId, callbackUrl } = body;
  if (!meetingUrl || !meetingId || !callbackUrl) {
    return reply.code(400).send({ error: "meetingUrl, meetingId, callbackUrl are required" });
  }
  if (connectActive() || keeperHold) {
    return reply
      .code(409)
      .send({ error: "Bot account is being connected: finish that first, then dispatch." });
  }
  // Atomic slot reservation (T15): the capacity check and the reserving
  // `bots.set` below run with NO `await` between them, so on Node's single event
  // loop two concurrent POST /bots can't both pass the check before either
  // reserves — N+1 requests at maxConcurrent=N settle as exactly N × 201 + one
  // 429. Do NOT introduce an `await` between here and `bots.set`, or the reserve
  // becomes check-then-act and the cap leaks.
  if (activeBots() >= config.maxConcurrent) {
    return reply.code(429).send({ error: "At capacity: too many concurrent meetings" });
  }

  const botId = `bot_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const platform = detectPlatform(meetingUrl);
  const controller = new AbortController();
  const handle: BotHandle = {
    id: botId,
    meetingId,
    platform,
    status: "joining",
    startedAt: Date.now(),
    stop: () => controller.abort(),
  };
  bots.set(botId, { handle, controller }); // reserve — see the atomicity note above

  // What the worker reports about its end, for `finished` once it is dropped.
  const end = createEndRecorder();

  // Release the concurrency slot exactly once, no matter how the worker ends.
  let dropped = false;
  const drop = () => {
    if (dropped) return;
    dropped = true;
    clearTimeout(hardCap);
    const outcome = end.outcome();
    if (outcome) finished.remember(botId, outcome);
    bots.delete(botId);
  };

  // Backstop: a worker must never hold its slot forever (hung page, participant
  // detection misfiring, teardown stalling). Force-abort, then release.
  const capSec = meetingCapSec(body.maxMeetingSec, config.maxMeetingSec);
  const hardCap = setTimeout(() => {
    app.log.warn(`[${botId}] hit max meeting duration (${capSec}s): force-ending`);
    controller.abort();
    // The abort starts cleanup, whose transcript drain gives up finalDrainMs
    // later; give it that plus room to unwind, then drop regardless.
    setTimeout(drop, config.finalDrainMs + 30_000);
  }, capSec * 1000);
  hardCap.unref?.();

  // Fire-and-forget: the worker reports progress via signed callbacks to the app.
  void runWorker(
    {
      botId,
      meetingId,
      meetingUrl,
      botName: body.botName || BOT_NAME,
      // Unusable art is dropped, not refused: the bot then joins with the
      // shipped tile rather than the meeting failing over a picture.
      botImage: sanitizeBotImage(body.botImage) ?? undefined,
      brandName: oneLine(body.brandName) || undefined,
      byline: typeof body.byline === "string" ? oneLine(body.byline) : undefined,
      platform,
      callbackUrl,
      appUrl: body.appUrl,
      shareUrl: body.shareUrl,
      visibility: body.visibility,
      reminders: Array.isArray(body.reminders)
        ? body.reminders.filter((r): r is string => typeof r === "string" && !!r.trim())
        : undefined,
      // Kept verbatim (buildRecordingNotice flattens and guards it): "" is a
      // meaningful value — off — so it must not collapse into absent.
      recordingNotice: typeof body.recordingNotice === "string" ? body.recordingNotice : undefined,
      passcode:
        typeof body.passcode === "string" && body.passcode.trim() && body.passcode.trim().length <= 64
          ? body.passcode.trim()
          : undefined,
    },
    controller.signal,
    (status) => {
      const entry = bots.get(botId);
      if (entry) entry.handle.status = status;
    },
    (control) => {
      // The worker reached in-call and handed up its recorder toggle — expose
      // it on the handle for POST /bots/:id/recording (the UI start/stop button).
      const entry = bots.get(botId);
      if (entry) entry.handle.controlRecording = control;
    },
    (fire) => {
      // Same handoff for the camera tile's beat — POST /debug/camera-beat.
      const entry = bots.get(botId);
      if (entry) entry.handle.fireCameraBeat = fire;
    },
    (control) => {
      // …and for the targeted presentation control, on the boxes that have it.
      const entry = bots.get(botId);
      if (entry) entry.handle.presentCamera = control;
    },
    end.captureStopped,
    end.reported
  ).finally(() => {
    // The meeting is over, so its client-branded clip has no reason to exist.
    // The TTL would get there eventually; not waiting for it is the difference
    // between a retention policy and a cleanup that happens to run.
    presentationStore.dropBot(botId);
    // The worker is over — make sure its status says so, or the lingering entry
    // would hold a slot. A successful meeting reports "done" itself
    // (worker/real.ts) and a thrown one reports "failed"; the only way to settle
    // non-terminal is an abort before recording ever started — that failed, so
    // record "failed" (not "done", which would read as a clean recording).
    const entry = bots.get(botId);
    if (entry && isActive(entry.handle)) entry.handle.status = "failed";
    // Then drop: a *failed* join holds nothing useful, so release its slot fast —
    // otherwise a bad link (or a sign-in-refused join) would block new dispatches
    // and the Connect flow for a full minute. A completed meeting lingers longer
    // for status polls.
    const failed = entry?.handle.status === "failed";
    setTimeout(drop, failed ? 3_000 : 60_000);
  });

  return reply.code(201).send({ id: botId, platform });
});

app.get("/bots/:id", async (req, reply) => {
  const { id } = req.params as { id: string };
  const entry = bots.get(id);
  if (!entry) {
    // `ended` only to a caller holding the secret: its reason is the worker's
    // own error text, and this route is otherwise open.
    const ended = authed(req.headers["x-bot-secret"] as string | undefined) ? finished.get(id) : undefined;
    return reply.code(404).send(registryMiss(ended));
  }
  const { handle } = entry;
  return { id: handle.id, status: handle.status, platform: handle.platform, meetingId: handle.meetingId };
});

// Serve a meeting recording MP4 back to the app (which proxies it to the browser).
// Auth-gated with the shared secret and Range-capable so the player can seek.
// The `:botId` param is really a recording file stem: a bare `${botId}` for a
// legacy single-recording call, or `${botId}-${recordingId}` for one segment of
// a multi-recording call — the hyphen is allowed for exactly that.
app.get("/recordings/:botId", async (req, reply) => {
  if (!authed(req.headers["x-bot-secret"] as string | undefined)) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
  // Only our own bot-ids / segment ids — no path separators or traversal.
  const path = recordingPath(config.recordingsDir, (req.params as { botId: string }).botId);
  if (!path) return reply.code(400).send({ error: "Bad recording id" });
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    return reply.code(404).send({ error: "No recording" });
  }

  reply.header("Accept-Ranges", "bytes");
  reply.header("Content-Type", recordingContentType(path));
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    const start = m && m[1] ? Number(m[1]) : 0;
    const end = m && m[2] ? Number(m[2]) : size - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || end >= size) {
      return reply.code(416).header("Content-Range", `bytes */${size}`).send();
    }
    reply.code(206);
    reply.header("Content-Range", `bytes ${start}-${end}/${size}`);
    reply.header("Content-Length", String(end - start + 1));
    return reply.send(createReadStream(path, { start, end }));
  }
  reply.header("Content-Length", String(size));
  return reply.send(createReadStream(path));
});

// Every recording on this volume, for the app's orphan sweep (a video whose
// meeting was deleted while this instance was unreachable, or before deletes
// removed videos at all). Stems and ages only — never the bytes.
app.get("/recordings", async (req, reply) => {
  if (!authed(req.headers["x-bot-secret"] as string | undefined)) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
  return { recordings: listRecordings(config.recordingsDir) };
});

// Delete a recording for good, when its meeting is deleted. A missing file
// answers 200 with removed:false rather than 404: the app treats only a 2xx as
// done, so an older bot-service without this route (whose 404 is "no such
// route") is retried by the sweep instead of counted as a delete.
app.delete("/recordings/:botId", async (req, reply) => {
  if (!authed(req.headers["x-bot-secret"] as string | undefined)) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
  const path = recordingPath(config.recordingsDir, (req.params as { botId: string }).botId);
  if (!path) return reply.code(400).send({ error: "Bad recording id" });
  return { ok: true, removed: removeRecording(path) === "removed" };
});

/** The whole-file transcription route's budget: a deferred request can wait in
 * the stt server's queue for minutes before its decode starts (admission.py),
 * and a call's worth of audio decodes for minutes more. The app gives the same
 * request 45 minutes from its side, so this must not cut in first. */
const TRANSCRIBE_TIMEOUT_MS = 45 * 60_000;

// Run the post-meeting re-transcribe pass for one recording on THIS instance
// (ARC-165): the app asks the bot-service that holds the call's full-audio
// capture to transcribe it rather than fetching the bytes and building a
// transcription request anywhere else. Bot-service is the suite's one stt
// client (packages/shared's feature-services parity test), the audio never
// leaves the box that recorded it, and admission stays the stt server's own
// (a whole call is its deferred tier). A busy server's 503 + Retry-After
// passes through on the answer's own status line. Same stem rules as GET
// above (`:botId` is really a recording file stem).
app.post("/recordings/:botId/transcribe", async (req, reply) => {
  if (!authed(req.headers["x-bot-secret"] as string | undefined)) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
  const path = recordingPath(config.recordingsDir, (req.params as { botId: string }).botId);
  if (!path) return reply.code(400).send({ error: "Bad recording id" });
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    return reply.code(404).send({ error: "No recording" });
  }
  if (size > TRANSCRIBE_MAX_BYTES) return reply.code(413).send({ error: "Recording too large to transcribe" });
  return answerTranscription(reply, await transcribeWholeFileHttp(path, TRANSCRIBE_TIMEOUT_MS));
});

// The import pass's upload twin of the route above (its audio arrives in the body).
registerTranscribeUpload(app, { authed, recordingsDir: config.recordingsDir });
void clearStaleUploads(config.recordingsDir);

app.delete("/bots/:id", async (req, reply) => {
  if (!authed(req.headers["x-bot-secret"] as string | undefined)) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
  const { id } = req.params as { id: string };
  const entry = bots.get(id);
  if (!entry) return reply.code(404).send({ error: "Not found" });
  entry.handle.stop();
  return { ok: true };
});

// Start/stop the in-call screen recorder from the app (the UI's record button).
// Same toggle the "@arctic start/stop recording" chat command uses. 409 until
// the bot is in-call (controlRecording is only set once the recorder exists).
app.post("/bots/:id/recording", async (req, reply) => {
  if (!authed(req.headers["x-bot-secret"] as string | undefined)) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
  const { id } = req.params as { id: string };
  const action = (req.body as { action?: string } | undefined)?.action;
  if (action !== "start" && action !== "stop") {
    return reply.code(400).send({ error: 'action must be "start" or "stop"' });
  }
  const entry = bots.get(id);
  if (!entry) return reply.code(404).send({ error: "Not found" });
  if (!entry.handle.controlRecording) {
    return reply.code(409).send({ error: "Bot is not in the call yet: try again once it has joined." });
  }
  const result = await entry.handle.controlRecording(action);
  return reply.code(result.ok ? 200 : 409).send(result);
});

/**
 * Debug affordance: replay the camera tile's motion on every live meeting, so
 * verifying the animation on a test call doesn't mean waiting out the sting
 * timer (BOT_CAMERA_STING_SEC, 10 minutes by default). Goes through the same
 * page trigger the timer uses — what you see here is what ships.
 *
 * Unauthenticated, like /health and for the same reason: it is an
 * internal-service affordance whose entire effect is a few seconds of cosmetic
 * animation on the bot's own tile. It starts nothing, stops nothing, records
 * nothing and reveals nothing about the meeting — so it is not worth putting
 * the fleet's shared secret into the rig that calls it. That judgement assumes
 * the port is not reachable from off the box: every compose file publishes it
 * as `127.0.0.1:8787:8787` and off-box access goes through nginx. Publishing
 * :8787 on a public interface exposes this route with it.
 *
 * Always 200: `fired` is how many meeting pages accepted the beat, while
 * `declined` counts live pages that were reached but could not start it (0 on
 * an idle box is an answer, not an error). No worker's dead page can fail the
 * request. Throttled to one attempted fan-out per BEAT_FANOUT_COOLDOWN_MS —
 * unauthenticated or not, a cosmetic animation may not crowd a live meeting's
 * CDP session. A call turned away by the throttle says so (`cooledDown: true`)
 * rather than reporting a quiet 0.
 */
const fireCameraBeatOnActive = createCameraBeatFanout();

app.post("/debug/camera-beat", async () => {
  return fireCameraBeatOnActive([...bots.values()].map((entry) => entry.handle));
});

/**
 * The camera tile's motion assets (GET /__cfx-beat/:name). Served by US and
 * loaded CROSS-ORIGIN by the meeting page — a same-origin URL is intercepted
 * by Meet's own service worker before Playwright ever sees it, which is how
 * the beats shipped dead. See src/beatAssets.ts for the mechanism, the CORS
 * contract that keeps the captured canvas untainted, and why the allowlist
 * makes this a two-directory asset lane rather than a static file server.
 *
 * Registered only when the tile's motion is on, so BOT_CAMERA_BEATS=0 (or
 * BOT_CAMERA=0) serves nothing at all rather than serving assets nothing asks
 * for. The presentation primitive needs it too — not for the clips, which have
 * their own lane, but for the shipped END CARD every presentation rests on
 * (PRESENT_END_CARD). A box with beats off but presentation on still has to be
 * able to hand a tile its canon resting frame.
 */
if (config.cameraEnabled && (config.cameraBeatsEnabled || config.cameraPresentationEnabled)) {
  registerBeatAssetRoutes(app, { beatsDir: config.cameraBeatsDir, cardsDir: config.brandTileDir });
}

/**
 * TARGETED CAMERA PRESENTATION (default-off; see config.cameraPresentationEnabled).
 *
 * Two routes and one rule: everything here addresses exactly ONE bot, by the id
 * in the path, and there is no code path from either route to a second meeting.
 * That is the whole difference from POST /debug/camera-beat above, which fans
 * out deliberately — shipped brand art on every tile is a flourish, and a
 * specific clip on the wrong meeting's tile is an incident.
 *
 * Authenticated with the fleet secret like /bots and /recordings, and NOT like
 * /debug/camera-beat: this one is client-visible, so "the port is bound to
 * loopback" is not a sufficient argument for leaving it open.
 *
 * The service still knows nothing about what it is carrying. It takes bytes it
 * can prove are a WebM, holds them for one bot for a few minutes, and plays
 * them on request. Who may ask, whose brand is in the frames, and whether a
 * human confirmed twice are all the app's to answer (see the Arctic app's
 * brand-moment feature) — they are deliberately not represented here.
 */
if (config.cameraEnabled && config.cameraPresentationEnabled) {
  registerPresentationAssetRoutes(app, presentationStore);

  // The clip arrives as raw bytes. Fastify parses JSON only by default and
  // would 415 this; the parser is registered INSIDE the flag so a default box
  // does not even accept the content type.
  app.addContentTypeParser(
    ["application/octet-stream", "video/webm"],
    { parseAs: "buffer", bodyLimit: PRESENT_MAX_BYTES + 1024 },
    (_req, body, done) => done(null, body)
  );

  app.post("/bots/:id/presentation/asset", { bodyLimit: PRESENT_MAX_BYTES + 1024 }, async (req, reply) => {
    if (!authed(req.headers["x-bot-secret"] as string | undefined)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const { id } = req.params as { id: string };
    const body = req.body;
    if (!Buffer.isBuffer(body)) {
      return reply.code(400).send({ error: "Send the clip as raw video/webm bytes" });
    }
    const result = await presentation.upload(bots.get(id)?.handle, body);
    return reply.code(PRESENTATION_HTTP_STATUS[result.state]).send(result);
  });

  app.post("/bots/:id/presentation", async (req, reply) => {
    if (!authed(req.headers["x-bot-secret"] as string | undefined)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const { id } = req.params as { id: string };
    const assetId = (req.body as { assetId?: unknown } | undefined)?.assetId;
    if (typeof assetId !== "string" || !assetId) {
      return reply.code(400).send({ error: "assetId is required" });
    }
    const result = await presentation.present(bots.get(id)?.handle, assetId);
    return reply.code(PRESENTATION_HTTP_STATUS[result.state]).send(result);
  });
}

// --- Connect flow: sign the bot's Google account in over noVNC (see connect.ts).

app.get("/connect/status", async (req, reply) => {
  if (!authed(req.headers["x-bot-secret"] as string | undefined)) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
  return {
    ...connectStatus(),
    noVncPort: config.connect.noVncPort,
    keeper: { enabled: config.sessionKeeper.enabled, accounts: sessionKeeper.status() },
  };
});

app.post("/connect/start", async (req, reply) => {
  if (!authed(req.headers["x-bot-secret"] as string | undefined)) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
  // Only LIVE meetings hold Chromium — a finished bot lingering for status
  // queries must not block a Connect session.
  if (activeBots() > 0) {
    return reply
      .code(409)
      .send({ error: "A meeting is in progress: can't connect the account right now." });
  }
  try {
    const body = (req.body ?? {}) as {
      account?: unknown;
      email?: unknown;
      password?: unknown;
      totpSecret?: unknown;
      remember?: unknown;
    };
    const account = body.account === "zoom" || body.account === "teams" ? body.account : "google";
    // Optional: with an email (and password) the bot signs itself in and the
    // live browser is shown only if the provider asks for a person. Never logged.
    const email = typeof body.email === "string" && body.email.trim().length <= 254 ? body.email.trim() : undefined;
    const password =
      typeof body.password === "string" && body.password.length > 0 && body.password.length <= 1024
        ? body.password
        : undefined;
    // The account's authenticator setup key, so the bot answers its own 2FA.
    const totpSecret =
      typeof body.totpSecret === "string" && body.totpSecret.trim().length > 0 && body.totpSecret.length <= 512
        ? body.totpSecret.trim()
        : undefined;
    const { startedAt } = await startConnect(account, { email, password, totpSecret, remember: body.remember === true });
    // A person is signing it in: drop the keeper's last verdict ("needs a hand") so the Connect card stops asking,
    // and let its next pass (once this sign-in is over) judge the new session afresh.
    sessionKeeper.forget(account);
    return reply.send({ ok: true, startedAt, noVncPort: config.connect.noVncPort });
  } catch (err) {
    return reply.code(500).send({ error: err instanceof Error ? err.message : "Failed to start" });
  }
});

app.post("/connect/code", async (req, reply) => {
  if (!authed(req.headers["x-bot-secret"] as string | undefined)) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
  const raw = (req.body as { code?: unknown } | undefined)?.code;
  const code = typeof raw === "string" ? raw.replace(/[\s-]/g, "") : "";
  if (!/^[A-Za-z0-9]{4,12}$/.test(code)) {
    return reply.code(400).send({ error: "Enter the code exactly as it was sent." });
  }
  if (!submitConnectCode(code)) {
    return reply.code(409).send({ error: "The sign-in isn't waiting for a code any more." });
  }
  return reply.send({ ok: true, ...connectStatus() });
});

app.post("/connect/stop", async (req, reply) => {
  if (!authed(req.headers["x-bot-secret"] as string | undefined)) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
  await stopConnect();
  return reply.send({ ok: true, ...connectStatus() });
});

// Boot-time config assertions. Warn only.
for (const issue of validateConfig()) app.log.warn(`[config] ${issue}`);

app
  .listen({ port: config.port, host: config.host })
  .then(() => {
    app.log.info(`bot-service listening on ${config.host}:${config.port} (worker=${config.worker})`);
    if (!config.secret) {
      app.log[config.allowInsecure ? "warn" : "error"](
        config.allowInsecure
          ? "BOT_SERVICE_SECRET is unset and BOT_ALLOW_INSECURE=1: the service is OPEN. Dev only."
          : "BOT_SERVICE_SECRET is unset: all requests are rejected (fail-closed). Set the secret."
      );
    }
    // Arm fleet profile propagation: if we already hold a signed-in profile but
    // the shared master is empty (first deploy), publish it so re-auths sync.
    void bootstrapMasterIfEmpty();
    // Keep the bot's accounts signed in on their own, in the gaps between
    // meetings. Off only when explicitly disabled.
    if (config.sessionKeeper.enabled) {
      // A stored 2FA key that won't parse would fail every unattended re-auth
      // silently; say so once at boot instead.
      for (const account of keeperAccounts()) {
        if (!configuredTotpUsable(account)) {
          app.log.warn(`[keeper] ${account} has a stored 2FA key that isn't a valid setup key; re-auth will fall back to a person`);
        }
      }
      sessionKeeper.start();
      app.log.info(`[keeper] session keeper armed (every ${config.sessionKeeper.intervalMinutes}m when idle)`);
    }
  })
  .catch((err) => {
    app.log.error(err);
    process.exit(1);
  });

/** A short, single-line display string from an untrusted body field ("" otherwise). */
function oneLine(value: unknown): string {
  if (typeof value !== "string") return "";
  const v = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return v.length <= 80 ? v : "";
}
