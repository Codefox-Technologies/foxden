import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { promisify } from "node:util";
import Fastify from "fastify";
import { registerBeatAssetRoutes } from "./beatAssets.js";
import { config, detectPlatform, validateConfig } from "./config.js";
import { runWorker } from "./worker/index.js";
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
import { recordLastAuth } from "./lastAuth.js";
import { tryLockSharedAccount, unlockSharedAccount } from "./sharedAccountLock.js";
import {
  callbackAllowed,
  callerOf,
  claimTenantSlot,
  owns,
  recordingsDirFor,
  tenantCallbackHost,
  type Caller,
} from "./fleetTenants.js";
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
  languageOf,
  registerTranscribeUpload,
} from "./transcribeUpload.js";
import { registerTranscribeLive } from "./transcribeLive.js";
import { readHostLoad } from "./hostLoad.js";
import { createEndRecorder, createFinishedOutcomes, registryMiss } from "./finishedOutcomes.js";
import { meetingCapSec } from "./meetingCap.js";
import { createRateLimiter } from "./rateLimit.js";

const app = Fastify({ logger: true });

// /health is never capped, so a loaded box can still answer its liveness probe.
if (config.rateLimit.enabled) {
  const limiter = createRateLimiter({ windowMs: config.rateLimit.windowMs, max: config.rateLimit.max });
  app.addHook("onRequest", async (req, reply) => {
    if (req.url === "/health") return;
    const { ok, retryAfterSec } = limiter.check(req.ip);
    if (!ok) {
      reply.header("retry-after", String(retryAfterSec));
      await reply.code(429).send({ error: "rate_limited" });
    }
  });
  app.log.info(`[rate-limit] on: ${config.rateLimit.max} req / ${config.rateLimit.windowMs}ms per source IP`);
}

// The stt server is every tenant's: a tenant may run as many whole-file transcriptions, and as many live
// utterances, as its plan has bots, across every replica. Past that, 503 with Retry-After.
const STT_HOLD_MS = 125 * 60_000; // The longest transcription (Arabic, 120 min) and a margin.
function sttPool(method: string, url: string): "sttwhole" | "sttlive" | null {
  if (method !== "POST") return null;
  const path = url.split("?")[0] ?? "";
  if (path === "/transcribe/live") return "sttlive";
  return path === "/transcribe" || /^\/recordings\/[^/]+\/transcribe$/.test(path) ? "sttwhole" : null;
}
const sttSlots = new WeakMap<object, string>();
if (config.fleetKey) {
  app.addHook("onRequest", async (req, reply) => {
    const pool = sttPool(req.method, req.url);
    if (!pool) return;
    const caller = callerFor(req.headers["x-bot-secret"] as string | undefined);
    if (!caller || caller.tenant === null) return; // The route answers the unauthorized; the operator is unlimited.
    const slot = claimTenantSlot(caller, STT_HOLD_MS, Date.now(), pool);
    if (!slot) {
      return reply.code(503).header("Retry-After", "30").header("Connection", "close").send({ error: "tenant_transcribe_busy" });
    }
    sttSlots.set(req, slot);
  });
  const release = async (req: object) => {
    const slot = sttSlots.get(req);
    if (slot) unlockSharedAccount(slot);
    sttSlots.delete(req);
  };
  app.addHook("onResponse", release);
  app.addHook("onRequestAbort", release);
}

const pexec = promisify(execFile);
/** `tenant` is the app that started the bot, null for the fleet's own. Only it may reach the bot. */
const bots = new Map<string, { handle: BotHandle; controller: AbortController; tenant: string | null }>();
/** So a late status poll still learns the bot's own code (finishedOutcomes.ts). */
const finished = createFinishedOutcomes();

/**
 * The app gives /health 4s before it calls the instance unreachable (lib/bot/fleet.ts), so the probe must
 * settle well inside that.
 */
const AUDIO_PROBE_TIMEOUT_MS = 1500;

// Finished bots linger for status queries but must not consume capacity.
function activeBots(): number {
  let n = 0;
  for (const { handle } of bots.values()) {
    if (isActive(handle)) n++;
  }
  return n;
}

/**
 * The profile is busy whenever a meeting or a Connect session holds it; the keeper works only in the gaps.
 * `importProfileFromMaster` is Google's alone: Zoom and Teams profiles live on the shared volume.
 */
// Set only inside reserve() below, which is synchronous, so a POST /bots cannot slip between the check and the
// reservation. Admission refuses while it is held.
let keeperHold = false;

const sessionKeeper = new SessionKeeper(
  {
    accounts: keeperAccounts,
    reserve: (account) => {
      if (activeBots() > 0 || connectActive() || keeperHold) return false;
      // One replica checks or signs an account in at a time (sharedAccountLock.ts). Google too, though its profile
      // is a copy: otherwise every keeper signs the same account in at once. The others come back "busy" and pull
      // the fresh profile on their next pass.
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
      if (live === false) clearSignedInMarker(account);
      return live;
    },
    hasCreds: hasStoredCredentials,
    reauth: reconnectUnattended,
    // A session the keeper has just confirmed is as young as that check.
    onConfirmed: (account) => {
      if (account === "google") recordLastAuth(true);
    },
    now: Date.now,
    log: (msg) => console.log(msg),
  },
  { ...DEFAULT_TUNABLES, intervalMs: config.sessionKeeper.intervalMinutes * 60_000 },
);

/** The operator, one tenant, or null. With no secret set every request is refused, unless BOT_ALLOW_INSECURE=1. */
function callerFor(secretHeader: string | undefined): Caller | null {
  return callerOf(secretHeader, { secret: config.secret, fleetKey: config.fleetKey, allowInsecure: config.allowInsecure });
}

function authed(secretHeader: string | undefined): boolean {
  return callerFor(secretHeader) !== null;
}

/** Undefined when it is not theirs: another app's bot reads as no bot at all. */
function ownBot(caller: Caller, id: string) {
  const entry = bots.get(id);
  return entry && owns(caller, entry.tenant) ? entry : undefined;
}

/**
 * The accounts are shared by every app on the fleet, so only its operator may sign them in, watch the sign-in
 * or read its state.
 */
function operatorOnly(secretHeader: string | undefined): { status: 401 | 403; error: string } | null {
  const caller = callerFor(secretHeader);
  if (!caller) return { status: 401, error: "Unauthorized" };
  if (caller.tenant !== null) {
    return { status: 403, error: "This notetaker is shared and run by your provider: its accounts are connected by them." };
  }
  return null;
}

/** Per app, so one app's ended bot never answers another's poll. */
const finishedKey = (tenant: string | null, botId: string) => `${tenant ?? ""}/${botId}`;

/**
 * A dead PulseAudio fails every meeting while this process looks healthy. A probe that throws or does not
 * answer in time reads as down.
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
  // Diagnostic only, never part of `ok`: the meeting Xvfb runs only during a meeting, so an idle box has none.
  const displayNum = config.meetingDisplay.replace(":", "");
  const displayOk = existsSync(`/tmp/.X11-unix/X${displayNum}`);
  return {
    // Decides routability: the app drops an ok:false instance (lib/bot/fleet.ts).
    ok: audioOk,
    audioOk,
    displayOk,
    // The image's git SHA; null when unstamped.
    version: process.env.GIT_SHA || null,
    worker: config.worker,
    active: activeBots(),
    maxConcurrent: config.maxConcurrent,
    // The keeper's probe holds the profile too, and a dispatch then would get a bare 409: reported as connecting,
    // the app picks another notetaker.
    connecting: connectActive() || keeperHold,
    connected: conn.connected,
    // The same as `connected` today; a separate field so callers keep it if the two ever differ.
    sessionLive: conn.connected,
    // No credential ever appears here.
    keeper: { enabled: config.sessionKeeper.enabled, accounts: sessionKeeper.status() },
    // The app checks this before it sends another call (lib/bot/admission.ts).
    load: readHostLoad(),
  };
});

interface CreateBody {
  meetingUrl?: string;
  meetingId?: string;
  botName?: string;
  callbackUrl?: string;
  appUrl?: string;
  shareUrl?: string;
  /**
   * Mirrors `Visibility` in `@codefox/shared/access`, the source of truth; this package cannot import it. Only
   * `chatCommands.linkReply` interprets it.
   */
  visibility?: "org" | "admins" | "private";
  recordingNotice?: unknown;
  botImage?: string;
  passcode?: string;
  brandName?: unknown;
  byline?: unknown;
  /** A shorter cap on this one call, in seconds (the app's playground); see meetingCap.ts. */
  maxMeetingSec?: unknown;
}

app.post("/bots", async (req, reply) => {
  const caller = callerFor(req.headers["x-bot-secret"] as string | undefined);
  if (!caller) {
    return reply.code(401).send({ error: "Unauthorized" });
  }

  const body = (req.body || {}) as CreateBody;
  const { meetingUrl, meetingId, callbackUrl } = body;
  if (!meetingUrl || !meetingId || !callbackUrl) {
    return reply.code(400).send({ error: "meetingUrl, meetingId, callbackUrl are required" });
  }
  // A tenant's bot calls back to that tenant's own Arctic and nowhere else (checked again before every
  // callback).
  const callbackHost = caller.tenant === null ? undefined : tenantCallbackHost(caller.tenant, config.tenantRoot);
  if (callbackHost !== undefined && (!config.tenantRoot || !callbackAllowed(callbackUrl, callbackHost))) {
    return reply.code(400).send({ error: "callback_not_allowed" });
  }
  if (connectActive() || keeperHold) {
    return reply
      .code(409)
      .send({ error: "Bot account is being connected: finish that first, then dispatch." });
  }
  // No `await` between here and the reserving `bots.set` below, or two POST /bots at once can both pass this
  // check and the cap leaks.
  if (activeBots() >= config.maxConcurrent) {
    return reply.code(429).send({ error: "At capacity: too many concurrent meetings" });
  }
  // The tenant's plan, across the whole fleet. Held for the longest a meeting can run, so a replica that dies
  // frees it. Synchronous, like the check above.
  const capSec = meetingCapSec(body.maxMeetingSec, config.maxMeetingSec);
  const slot =
    caller.tenant === null ? null : claimTenantSlot(caller, capSec * 1000 + config.finalDrainMs + 120_000);
  if (caller.tenant !== null && slot === null) {
    return reply.code(429).send({ error: "tenant_at_capacity" });
  }
  const releaseSlot = () => {
    if (slot) unlockSharedAccount(slot);
  };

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
  bots.set(botId, { handle, controller, tenant: caller.tenant }); // Reserve: see the note above.

  const end = createEndRecorder();

  // Exactly once, however the worker ends.
  let dropped = false;
  const drop = () => {
    if (dropped) return;
    dropped = true;
    clearTimeout(hardCap);
    const outcome = end.outcome();
    if (outcome) finished.remember(finishedKey(caller.tenant, botId), outcome);
    bots.delete(botId);
    releaseSlot();
  };

  // A worker must never hold its slot for ever: abort it, then release.
  const hardCap = setTimeout(() => {
    app.log.warn(`[${botId}] hit max meeting duration (${capSec}s): force-ending`);
    controller.abort();
    // The abort's transcript drain gives up after finalDrainMs; allow that and room to unwind, then drop
    // regardless.
    setTimeout(drop, config.finalDrainMs + 30_000);
  }, capSec * 1000);
  hardCap.unref?.();

  void runWorker(
    {
      botId,
      meetingId,
      meetingUrl,
      botName: body.botName || BOT_NAME,
      // Unusable art is dropped, not refused: the bot joins with the shipped tile.
      botImage: sanitizeBotImage(body.botImage) ?? undefined,
      brandName: oneLine(body.brandName) || undefined,
      byline: typeof body.byline === "string" ? oneLine(body.byline) : undefined,
      platform,
      callbackUrl,
      callbackSecret: caller.secret,
      callbackHost,
      recordingsDir: recordingsDirFor(config.recordingsDir, caller),
      appUrl: body.appUrl,
      shareUrl: body.shareUrl,
      visibility: body.visibility,
      // Verbatim: "" means off, so it must not collapse into absent.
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
      const entry = bots.get(botId);
      if (entry) entry.handle.controlRecording = control;
    },
    (fire) => {
      const entry = bots.get(botId);
      if (entry) entry.handle.fireCameraBeat = fire;
    },
    end.captureStopped,
    end.reported
  ).finally(() => {
    // The slot is free for the next meeting; drop releases it too, for a worker that hangs.
    releaseSlot();
    // A worker settles non-terminal only when it was aborted before recording began: that is "failed", not "done".
    // Left alone, the entry would hold a slot.
    const entry = bots.get(botId);
    if (entry && isActive(entry.handle)) entry.handle.status = "failed";
    // A failed join releases its slot fast, or a bad link would block new dispatches and Connect; a completed one
    // lingers for status polls.
    const failed = entry?.handle.status === "failed";
    setTimeout(drop, failed ? 3_000 : 60_000);
  });

  return reply.code(201).send({ id: botId, platform });
});

app.get("/bots/:id", async (req, reply) => {
  const { id } = req.params as { id: string };
  const caller = callerFor(req.headers["x-bot-secret"] as string | undefined);
  // Open for the fleet's own bots; a tenant's bot answers its tenant only.
  const found = bots.get(id);
  const entry = found && (caller ? owns(caller, found.tenant) : found.tenant === null) ? found : undefined;
  if (!entry) {
    // `ended` only to a caller holding the secret: its reason is the worker's own error text, and this route is
    // otherwise open.
    const ended = caller ? finished.get(finishedKey(caller.tenant, id)) : undefined;
    return reply.code(404).send(registryMiss(ended));
  }
  const { handle } = entry;
  return { id: handle.id, status: handle.status, platform: handle.platform, meetingId: handle.meetingId };
});

// Needs the secret; supports Range so the player can seek. `:botId` is a file stem: `${botId}`, or
// `${botId}-${recordingId}` for one segment.
app.get("/recordings/:botId", async (req, reply) => {
  const caller = callerFor(req.headers["x-bot-secret"] as string | undefined);
  if (!caller) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
  // Only stems of our own shape, in the caller's own directory.
  const path = recordingPath(recordingsDirFor(config.recordingsDir, caller), (req.params as { botId: string }).botId);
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

// Stems and ages only, never the bytes.
app.get("/recordings", async (req, reply) => {
  const caller = callerFor(req.headers["x-bot-secret"] as string | undefined);
  if (!caller) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
  // The caller's own only: an app's orphan sweep deletes what it does not know, so it must never see another
  // app's.
  return { recordings: listRecordings(recordingsDirFor(config.recordingsDir, caller)) };
});

// A missing file answers 200 with removed:false: the app treats only a 2xx as done, so a 404 from a
// bot-service without this route is retried.
app.delete("/recordings/:botId", async (req, reply) => {
  const caller = callerFor(req.headers["x-bot-secret"] as string | undefined);
  if (!caller) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
  const path = recordingPath(recordingsDirFor(config.recordingsDir, caller), (req.params as { botId: string }).botId);
  if (!path) return reply.code(400).send({ error: "Bad recording id" });
  return { ok: true, removed: removeRecording(path) === "removed" };
});

/**
 * A request can wait minutes in the stt server's queue and then decode for minutes more. The app allows 45
 * minutes too, so this must not cut in first.
 */
const TRANSCRIBE_TIMEOUT_MS = 45 * 60_000;
/** Arabic decodes more slowly, and its first request downloads the model. */
const TRANSCRIBE_ARABIC_TIMEOUT_MS = 120 * 60_000;

// Transcribes the full recording on the instance that holds it: the audio never leaves the box that recorded
// it, and bot-service stays the one speech-to-text client. A busy server's 503 and Retry-After pass through.
// Same stem rules as GET above.
app.post("/recordings/:botId/transcribe", async (req, reply) => {
  const caller = callerFor(req.headers["x-bot-secret"] as string | undefined);
  if (!caller) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
  const path = recordingPath(recordingsDirFor(config.recordingsDir, caller), (req.params as { botId: string }).botId);
  if (!path) return reply.code(400).send({ error: "Bad recording id" });
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    return reply.code(404).send({ error: "No recording" });
  }
  if (size > TRANSCRIBE_MAX_BYTES) return reply.code(413).send({ error: "Recording too large to transcribe" });
  const language = languageOf(req.query);
  const timeoutMs = language ? TRANSCRIBE_ARABIC_TIMEOUT_MS : TRANSCRIBE_TIMEOUT_MS;
  return answerTranscription(reply, await transcribeWholeFileHttp(path, timeoutMs, language));
});

registerTranscribeUpload(app, { authed, recordingsDir: config.recordingsDir });
registerTranscribeLive(app, { authed, recordingsDir: config.recordingsDir });
void clearStaleUploads(config.recordingsDir);

app.delete("/bots/:id", async (req, reply) => {
  const caller = callerFor(req.headers["x-bot-secret"] as string | undefined);
  if (!caller) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
  const { id } = req.params as { id: string };
  const entry = ownBot(caller, id);
  if (!entry) return reply.code(404).send({ error: "Not found" });
  entry.handle.stop();
  return { ok: true };
});

// 409 until the bot is in the call.
app.post("/bots/:id/recording", async (req, reply) => {
  const caller = callerFor(req.headers["x-bot-secret"] as string | undefined);
  if (!caller) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
  const { id } = req.params as { id: string };
  const action = (req.body as { action?: string } | undefined)?.action;
  if (action !== "start" && action !== "stop") {
    return reply.code(400).send({ error: 'action must be "start" or "stop"' });
  }
  const entry = ownBot(caller, id);
  if (!entry) return reply.code(404).send({ error: "Not found" });
  if (!entry.handle.controlRecording) {
    return reply.code(409).send({ error: "Bot is not in the call yet: try again once it has joined." });
  }
  const result = await entry.handle.controlRecording(action);
  return reply.code(result.ok ? 200 : 409).send(result);
});

/**
 * No sign-in, because all it does is animate the bot's own tile, and it reveals nothing about the meeting.
 * That holds only while the port is not public: every compose file publishes it on 127.0.0.1. Always 200, and
 * limited to one fan-out per BEAT_FANOUT_COOLDOWN_MS.
 */
const fireCameraBeatOnActive = createCameraBeatFanout();

app.post("/debug/camera-beat", async (req, reply) => {
  // On a shared fleet the beat reaches every tenant's meetings, so it is the operator's to fire.
  if (config.fleetKey && callerFor(req.headers["x-bot-secret"] as string | undefined)?.tenant !== null) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
  return fireCameraBeatOnActive([...bots.values()].map((entry) => entry.handle));
});

/** Loaded cross-origin by the meeting page (beatAssets.ts). Registered only when the tile's motion is on. */
if (config.cameraEnabled && config.cameraBeatsEnabled) {
  registerBeatAssetRoutes(app, { beatsDir: config.cameraBeatsDir, cardsDir: config.brandTileDir });
}

app.get("/connect/status", async (req, reply) => {
  const refused = operatorOnly(req.headers["x-bot-secret"] as string | undefined);
  if (refused) return reply.code(refused.status).send({ error: refused.error });
  return {
    ...connectStatus(),
    noVncPort: config.connect.noVncPort,
    keeper: { enabled: config.sessionKeeper.enabled, accounts: sessionKeeper.status() },
  };
});

app.post("/connect/start", async (req, reply) => {
  const refused = operatorOnly(req.headers["x-bot-secret"] as string | undefined);
  if (refused) return reply.code(refused.status).send({ error: refused.error });
  // Only live meetings hold Chromium: a finished bot kept for status queries must not block Connect.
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
    // With an email and password the bot signs itself in. Never logged.
    const email = typeof body.email === "string" && body.email.trim().length <= 254 ? body.email.trim() : undefined;
    const password =
      typeof body.password === "string" && body.password.length > 0 && body.password.length <= 1024
        ? body.password
        : undefined;
    const totpSecret =
      typeof body.totpSecret === "string" && body.totpSecret.trim().length > 0 && body.totpSecret.length <= 512
        ? body.totpSecret.trim()
        : undefined;
    const { startedAt } = await startConnect(account, { email, password, totpSecret, remember: body.remember === true });
    // A person is signing it in: drop the keeper's last verdict so the Connect card stops asking.
    sessionKeeper.forget(account);
    return reply.send({ ok: true, startedAt, noVncPort: config.connect.noVncPort });
  } catch (err) {
    return reply.code(500).send({ error: err instanceof Error ? err.message : "Failed to start" });
  }
});

app.post("/connect/code", async (req, reply) => {
  const refused = operatorOnly(req.headers["x-bot-secret"] as string | undefined);
  if (refused) return reply.code(refused.status).send({ error: refused.error });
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
  const refused = operatorOnly(req.headers["x-bot-secret"] as string | undefined);
  if (refused) return reply.code(refused.status).send({ error: refused.error });
  await stopConnect();
  return reply.send({ ok: true, ...connectStatus() });
});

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
    // On a first deploy the shared master is empty: publish the profile we hold.
    void bootstrapMasterIfEmpty();
    if (config.sessionKeeper.enabled) {
      // A stored key that will not parse would fail every unattended re-auth silently.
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

/** From an untrusted body field: short, one line, "" when unusable. */
function oneLine(value: unknown): string {
  if (typeof value !== "string") return "";
  const v = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return v.length <= 80 ? v : "";
}
