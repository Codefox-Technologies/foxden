import type { Platform } from "./types.js";
import { remoteSettings } from "./remoteConfig.js";

// Load bot-service/.env (Node built-in; no dependency). Safe if the file is absent.
try {
  process.loadEnvFile();
} catch {
  /* no .env file — rely on the ambient environment */
}

const port = Number(process.env.PORT || 8787);

/** A positive integer from an env var, clamped to [min, max], or `fallback` when unset/blank/invalid. */
export function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  // Number("") is 0, so a blank var (a common "use the default") must be caught
  // before it clamps to the floor.
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

/**
 * The brand layer: everything that puts Codefox's own content into a call —
 * the tile's shipped motion (beats), the chat verb that replays it, and the
 * targeted presentation primitive. On only where the app reports a managed
 * (Codefox-run) deployment; unknown reads as off, so a self-hosted box, a bot
 * whose app is unreachable, and an app too old to say all get none of it.
 */
export function brandLayerFor(managed: boolean): {
  /** Tile motion — see `cameraBeatsDir`. */
  cameraBeatsEnabled: boolean;
  /**
   * The `@arctic beat` verb: replay the tile's motion on demand. Never
   * advertised either way (UNADVERTISED_VERBS in worker/chatGreeting.ts); off,
   * it reads as an unknown command. POST /debug/camera-beat is the same trigger
   * without the meeting chat.
   */
  cameraChatBeatEnabled: boolean;
  /**
   * TARGETED CAMERA PRESENTATION: an authenticated caller uploads ONE short
   * clip for ONE live meeting and asks that meeting's tile to play it
   * (src/presentation.ts, src/presentationAssets.ts). Off means absent rather
   * than refusing: no upload route, no asset route, no control on any handle.
   * The app decides everything client-visible (whose logo, which meeting,
   * which operator); its ARCTIC_BRAND_MOMENT_ENABLED is the other half.
   */
  cameraPresentationEnabled: boolean;
} {
  return {
    cameraBeatsEnabled: managed,
    cameraChatBeatEnabled: managed,
    cameraPresentationEnabled: managed,
  };
}

/**
 * Centralized config for the bot-service.
 *
 * Tunables are constants at the values production runs with (#1009): the env
 * var each one used to read is listed in retired.ts and named at boot if it is
 * still set. What remains read from the environment is per-install identity
 * (secret, brand names and art) — and the settings the app hands over at boot.
 */
export const config = {
  port,
  host: process.env.HOST || "0.0.0.0",

  /**
   * Where the BROWSER can reach this service — the origin the camera tile's
   * beat clips and cards are fetched from (GET /__cfx-beat/…, see
   * src/beatAssets.ts). Loopback by default because the meeting Chromium runs
   * in this container, beside this process, exactly like the demux server the
   * Meet page already dials on 127.0.0.1.
   *
   * It must NOT be the meeting page's own origin: meet.google.com is
   * service-worker-controlled, and its worker claims every same-origin request
   * the page makes — which is how the beats shipped dead. The installer
   * probes it and falls back to the static tile — loudly — rather than
   * injecting an address that doesn't answer.
   */
  selfOrigin: `http://127.0.0.1:${port}`,

  /** Shared secret with the app: gates POST /bots and signs callbacks. */
  secret: process.env.BOT_SERVICE_SECRET || "",

  /**
   * When no secret is set the service is fail-CLOSED (rejects every request) so a
   * prod box that forgot BOT_SERVICE_SECRET can't be driven — or have its Connect
   * flow (the signed-in Google account, over noVNC) opened — by anyone. Set
   * BOT_ALLOW_INSECURE=1 to opt back into the open behaviour for local dev only.
   */
  allowInsecure: process.env.BOT_ALLOW_INSECURE === "1",

  /**
   * Break-glass password for the bot's Google account. When Google flags the
   * session mid-join ("Verify it's you"), the worker uses this to clear the
   * re-verification itself — one attempt per join, typed only on
   * accounts.google.com, never logged (see join/meetSignInWall.ts). Optional:
   * unset, the join fails fast with the re-authenticate message instead.
   */
  googlePassword: process.env.BOT_GOOGLE_PASSWORD || "",

  /**
   * The bot's Zoom account, for meetings whose host only admits signed-in Zoom
   * users from a browser. When a join lands on Zoom's sign-in page, the worker
   * signs in with these once and reopens the meeting, typing them only on
   * zoom.us/signin, never logged (see join/zoomSignIn.ts). Optional: unset,
   * Zoom joins stay guests and such a meeting fails with the host-setting cause.
   */
  zoomEmail: process.env.BOT_ZOOM_EMAIL || "",
  zoomPassword: process.env.BOT_ZOOM_PASSWORD || "",

  /**
   * Authenticator (TOTP) setup keys for the bot's own accounts, when an account
   * keeps an authenticator app as its second factor. Given one, Connect answers
   * the authenticator challenge by computing the code itself (RFC 6238, see
   * totp.ts and connectDriver.ts) instead of asking a person to read one off a
   * phone. Base32 secret or a full `otpauth://` URI. Optional: unset, an
   * authenticator challenge is relayed to a person to type the code. Never
   * logged.
   */
  googleTotpSecret: process.env.BOT_GOOGLE_TOTP_SECRET || "",
  zoomTotpSecret: process.env.BOT_ZOOM_TOTP_SECRET || "",
  teamsTotpSecret: process.env.BOT_TEAMS_TOTP_SECRET || "",

  /**
   * The bot's Microsoft 365 password. Unlike Google and Zoom, Teams needs no
   * password for a meeting join (it rides the persistent cookie), so this is
   * used only so the session keeper can sign Teams back in unattended when that
   * cookie expires (sessionKeeper.ts). Optional: unset, an expired Teams session
   * waits for a person to reconnect. Never logged.
   */
  teamsPassword: process.env.BOT_TEAMS_PASSWORD || "",

  /**
   * Keep the bot's accounts signed in without a person: on a timer, while the
   * profile is idle, probe each account and re-authenticate it with the stored
   * credentials when it has gone signed out (sessionKeeper.ts). On by default;
   * set BOT_SESSION_KEEPER=0 to turn it off. The interval is minutes between
   * healthy checks.
   */
  sessionKeeper: {
    enabled: process.env.BOT_SESSION_KEEPER !== "0",
    intervalMinutes: clampInt(process.env.BOT_SESSION_KEEPER_INTERVAL_MIN, 15, 1, 720),
  },

  /** Reported by /health. The mock worker was removed with BOT_WORKER (#1009). */
  worker: "real" as const,

  /**
   * Max concurrent meetings per instance. One: a worker drives a single
   * Chromium profile and display, so concurrency is the number of instances
   * (the fleet in docker-compose.yml), not this.
   */
  maxConcurrent: 1,

  /**
   * Branded camera tile: the bot joins with its camera ON, showing a canvas-
   * rendered Codefox card (logo + live REC status — see worker/camera.ts)
   * instead of the account's static avatar. Rendered inside Chromium, so there
   * are no host requirements. Always on.
   * Meet, Teams and Zoom use the virtual tile when the page-level patch
   * verifies it is live; their join gates otherwise keep the physical camera
   * off. On Zoom the tile is switched on after admission (its pre-join screen
   * often has no device controls at all) — see worker/join/zoom.ts.
   */
  cameraEnabled: true,
  brandImage: process.env.BOT_BRAND_IMAGE || "/app/assets/fox.png",
  /**
   * The tile's shipped-asset artwork, all of it built by
   * scripts/render-tile-cards.mjs: the participant stack the tile idles on
   * (head-arctic, wordmark-arctic-meet, byline-by-codefox) and the endpoint
   * cards the beats rest on. A missing render falls back row by row —
   * ultimately to brandImage + wordmark, exactly as before these assets
   * existed.
   */
  brandTileDir: process.env.BOT_BRAND_TILE_DIR || "/app/assets/tile",
  ...brandLayerFor(remoteSettings.managed),

  /**
   * Tile MOTION: short clips that morph the idle lockup into an endpoint card
   * on join and on a timer (worker/camera.ts's beat engine). The library is
   * declared by `beats.json` in `cameraBeatsDir`, not by the dir listing: each
   * entry names its own clip, end card and hold, and a file no entry names is
   * never played. No readable manifest means no beats. Assets ship in the image
   * (assets/tile/beats). Played only where `cameraBeatsEnabled` (brandLayerFor).
   */
  cameraBeatsDir: "/app/assets/tile/beats",
  /**
   * Seconds between automatic stings. 10 minutes: often enough that a long call
   * sees the brand more than once, rare enough that it reads as a flourish
   * rather than a loop.
   */
  cameraStingSec: 600,

  /**
   * Phase-0 Google Meet CSRC diagnostic. Opt-in and observation-only: injects a
   * pre-navigation RTCPeerConnection hook, aggregates contributing-source
   * metadata in the page, and writes numeric summaries to the service log. It
   * does not alter audio capture, speaker attribution, or transcript payloads.
   */
  csrcProbeEnabled: false,

  /**
   * One-shot, privacy-safe CSRC topology trace for controlled diagnostics.
   * Off by default. When enabled, the first real Meet worker on this replica
   * claims a hard-bounded trace under debugDir; later calls cannot be captured
   * until an operator explicitly deletes that trace directory.
   */
  csrcTraceEnabled: false,

  /**
   * Phase 4: deterministic speaker identity from Meet's protobuf announcements
   * (see worker/join/meetProtoIdentity.ts), verified live. Consulted
   * before the csrc classifier; the DOM lane stays the fallback.
   */
  protoIdentityEnabled: true,

  /**
   * Local-canary diagnostics for the proto identity lane: dump the first few
   * raw collections payloads under debugDir so the decoder can be fixed
   * offline. Payloads contain roster names — never enable in production.
   */
  protoDebugEnabled: false,

  /**
   * Phase 3: per-participant
   * audio demux — transcribe each announced device's audio separately so
   * crosstalk stops collapsing. Needs `protoIdentityEnabled` to route frames —
   * without it the lane stays passive and every chunk keeps the mixed-audio
   * path — so the two are pinned on together (config.prod-values.test.ts).
   */
  participantAudioEnabled: true,
  /** Tuning for the participant-audio lane (utterance VAD + STT pool). */
  demux: {
    sttConcurrency: 2,
    rmsThreshold: 0.0075,
    silenceMs: 700,
    minSpeechMs: 350,
    maxUtteranceMs: 28_000,
    preRollMs: 300,
  },

  /**
   * #1463: on Google Meet, set Receive resolution to Audio only after joining,
   * so Meet stops sending participants' video the bot never uses (measured
   * 0.75 to 0.15 cores a call). On unless an admin sets it to 0
   * in Settings → Install; like recordVideo, this container's own env is not
   * read. A recording puts Auto back first.
   */
  meetAudioOnly: remoteSettings.settings.BOT_MEET_AUDIO_ONLY !== "0",
  /**
   * Teams' and Zoom's counterpart (join/videoTiles.ts): stop drawing the
   * participants' video tiles while nothing records them (0.68 to 0.43 cores).
   * On unless Settings → Install sets BOT_HIDE_VIDEO_TILES to 0.
   */
  hideVideoTiles: remoteSettings.settings.BOT_HIDE_VIDEO_TILES !== "0",

  /**
   * ARC-164: condition the capture before STT (80 Hz high-pass, then
   * single-pass loudnorm toward I=-16 LUFS; the args live in
   * worker/audioFilters.ts). On unless Settings → Install sets
   * BOT_AUDIO_CLEANUP to 0, like the video toggles above; this container's
   * own env is not read. Takes effect when the notetaker restarts.
   */
  audioCleanup: remoteSettings.settings.BOT_AUDIO_CLEANUP !== "0",
  /**
   * Google Meet's live captions are the transcript wherever they cover the
   * call; speech to text fills what they did not reach (worker/captionArbiter.ts).
   * On unless Settings → Install sets BOT_MEET_CAPTIONS_PRIMARY to 0.
   */
  meetCaptionsPrimary: remoteSettings.settings.BOT_MEET_CAPTIONS_PRIMARY !== "0",

  /**
   * Screen-record the meeting to an MP4 (video + call audio), Loom-style, in
   * addition to the transcript. Off unless an admin turns it on in the app's
   * Settings → Install (handed over at boot — this container's own env is not
   * read): video capture + H.264 encoding adds ~0.3–0.5 CPU core and ~1–2 MB/min
   * of disk per meeting, on top of transcription. Files
   * land in recordingsDir and are served back over GET /recordings/:botId.
   */
  recordVideo: remoteSettings.settings.BOT_RECORD_VIDEO === "1",
  /**
   * Continuous full-call audio capture (worker/fullAudio.ts): one FLAC of the
   * whole meeting alongside the live chunks, so the app can re-transcribe the
   * call in one pass after it ends and replace the live transcript (ARC-165).
   * On unless an admin sets BOT_FULL_RETRANSCRIBE=0 in Settings → Install; the
   * file is deleted once the pass is done (roughly 40-70 MB per hour of call).
   */
  fullRetranscribe: remoteSettings.settings.BOT_FULL_RETRANSCRIBE !== "0",
  recordingsDir: "/app/recordings",
  /** Capture frame rate — lower is cheaper; 15 is smooth enough for a screen share. */
  videoFps: 15,
  /** x264 quality (0 best/huge … 51 worst/tiny). 28 ≈ small file, fine for a call. */
  videoCrf: 28,
  /**
   * Pixels of Chromium chrome to crop off the top of the capture: tab strip +
   * URL bar. Playwright's `launchPersistentContext` overrides `--kiosk` in
   * practice, so the recording still shows browser chrome unless we crop.
   * 90 fits Chromium's default chrome height at scale 1.0 on a 1280x800 Xvfb.
   */
  videoCropTop: 90,

  /**
   * Speech-to-text: the stack's own OpenAI-compatible server (the `stt`
   * service in docker-compose.yml, Parakeet), reached
   * in-network. The only backend — on-box whisper.cpp and Deepgram were
   * removed in #1009.
   */
  stt: {
    http: {
      url: "http://stt:9000/v1/audio/transcriptions",
      language: "en",
      // The server is internal-only and runs without auth.
      apiKey: "",
    },
  },

  /** Idle/auto-leave: stop if alone in the call for this long (seconds). */
  leaveWhenAloneSec: 30,
  /**
   * The same rule before anyone else has been seen in the call: a bot sent
   * at the start time waits this long for the first person, not 30 s.
   */
  leaveWhenNoOneJoinedSec: 900,

  /**
   * Hard backstop on a single meeting. A worker must never hold its concurrency
   * slot forever (e.g. if a page hangs or participant detection misfires), so it
   * is force-ended after this long no matter what.
   */
  maxMeetingSec: 4 * 3600,
  /**
   * How long a call's end waits, after the bot has left, for the transcript
   * to finish. Teardown deletes the chunk directory once it runs out, so it
   * covers the final flush's own bounds plus one STT request's timeout
   * (real.test.ts holds it there). The worker's cleanup and the server's
   * force-end backstop are both measured from it.
   */
  finalDrainMs: 200_000,

  /**
   * Persistent Chromium profile for the bot's Google account. The bot joins Meet
   * *authenticated* as a dedicated Workspace identity — anonymous (signed-out)
   * clients are refused at the pre-join screen. A real, regularly-used profile
   * stays signed in for months; re-auth is done from the in-app Connect page.
   * Mounted as a volume so it survives image rebuilds.
   */
  profileDir: "/app/profile",

  /**
   * Shared "master" copy of the signed-in profile, on a volume mounted into every
   * instance of the fleet. Chromium locks each instance's own profileDir, so the
   * fleet can't share one live profile — instead, a re-auth done on any instance
   * (via Connect) is published here, and every instance pulls it in before its
   * next meeting. This keeps the whole fleet signed in automatically, with no
   * manual re-seeding. Single-instance setups just mount it too; it's a harmless
   * no-op.
   */
  masterProfileDir: "/app/profile-master",

  /**
   * The bot's Zoom account, signed in through Connect → Zoom. Lives on the
   * shared master volume so every instance sees one sign-in, and is never
   * launched by a meeting: each Zoom join copies it into its own throwaway
   * profile (see real.ts). The master mirror excludes this subdirectory.
   */
  zoomProfileDir: "/app/profile-master/zoom",

  /**
   * The bot's Microsoft 365 account, signed in through Connect → Teams, for
   * organizations that want the notetaker to join their own meetings as a
   * signed-in member of their tenant rather than an anonymous guest (no
   * "Unverified" badge, no anonymous-join policy needed). Same arrangement as
   * the Zoom account: on the master volume, copied into each Teams join's
   * throwaway profile, excluded from the master mirror.
   */
  teamsProfileDir: "/app/profile-master/teams",

  /** Where to drop a screenshot when a join fails, for debugging. */
  debugDir: "/app/debug",

  /**
   * The meeting worker runs a headful Chromium on this virtual display. Headless
   * Chromium gets its signed-in session rejected by Google ("Your sign-in
   * credentials might have changed"), so we mirror the Connect flow's environment.
   * Distinct from the Connect display (:99); they never run at the same time.
   */
  meetingDisplay: ":100",
  meetingScreen: "1280x800x24",

  /** In-app Connect flow: a headful Chromium (Xvfb) streamed over noVNC so an
   *  admin can sign the bot's Google account in from the browser. */
  connect: {
    display: ":99",
    screen: "1280x800x24",
    vncPort: 5900,
    noVncPort: 6080,
    /** Auto-tear-down the login session after this much idle time. */
    idleTimeoutSec: 600,
  },
};

export function detectPlatform(meetingUrl: string): Platform {
  try {
    const host = new URL(meetingUrl).hostname.toLowerCase().replace(/\.$/, "");
    if (host === "meet.google.com") return "google_meet";
    if (host === "zoom.us" || host.endsWith(".zoom.us")) return "zoom";
    if (
      host === "teams.microsoft.com" ||
      host.endsWith(".teams.microsoft.com") ||
      host === "teams.live.com" ||
      host.endsWith(".teams.live.com")
    ) {
      return "teams";
    }
  } catch {
    // The server rejects unknown platforms at dispatch; malformed is unknown.
  }
  return "unknown";
}

/**
 * Boot-time config assertions. Returns human warnings (empty = ok).
 */
export function validateConfig(): string[] {
  const issues: string[] = [];
  if (!config.secret && !config.allowInsecure) {
    issues.push("BOT_SERVICE_SECRET is unset (and BOT_ALLOW_INSECURE!=1): POST /bots will 401.");
  }
  return issues;
}
