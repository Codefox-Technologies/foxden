import type { Platform } from "./types.js";
import { remoteSettings } from "./remoteConfig.js";

try {
  process.loadEnvFile();
} catch {
  /* No .env file: rely on the ambient environment. */
}

const port = Number(process.env.PORT || 8787);

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  // Number("") is 0, so a blank variable must be caught before it clamps to the floor.
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

/**
 * Codefox's own content in a call: the tile's motion and the chat verb that replays it. Only where the app
 * reports a managed deployment; unknown reads as off.
 */
function brandLayerFor(managed: boolean): {
  cameraBeatsEnabled: boolean;
  /** The `@arctic beat` verb. Never advertised; off, it reads as an unknown command. */
  cameraChatBeatEnabled: boolean;
} {
  return {
    cameraBeatsEnabled: managed,
    cameraChatBeatEnabled: managed,
  };
}

/**
 * Tunables are constants. The environment variables they once read are listed in retired.ts and named at boot
 * when still set.
 */
export const config = {
  port,
  host: process.env.HOST || "0.0.0.0",

  /**
   * Where the browser reaches this service for the tile's clips: loopback, because Chromium runs in this
   * container. It must not be the meeting page's own origin, whose service worker claims every same-origin
   * request.
   */
  selfOrigin: `http://127.0.0.1:${port}`,

  /** Gates POST /bots and signs callbacks. */
  secret: process.env.BOT_SERVICE_SECRET || "",

  /**
   * A fleet shared by several apps: the key each tenant's own secret is derived from (fleetTenants.ts). Unset:
   * one app.
   */
  fleetKey: process.env.BOT_FLEET_KEY || "",

  /**
   * With BOT_FLEET_KEY: a tenant's bot calls back only to `https://meet.<slug>.<this>`. Unset, every tenant's
   * job is refused.
   */
  tenantRoot: (process.env.FLEET_TENANT_ROOT || "").trim().replace(/\.$/, ""),

  /**
   * With no secret the service rejects every request, so nobody can drive it or open its signed-in accounts.
   * BOT_ALLOW_INSECURE=1 opens it, for local development only.
   */
  allowInsecure: process.env.BOT_ALLOW_INSECURE === "1",

  /**
   * Per source IP, off unless BOT_RATE_LIMIT=1. Every route already needs the secret; this only caps a caller
   * that misbehaves.
   */
  rateLimit: {
    enabled: process.env.BOT_RATE_LIMIT === "1",
    windowMs: clampInt(process.env.BOT_RATE_LIMIT_WINDOW_MS, 60_000, 1_000, 3_600_000),
    max: clampInt(process.env.BOT_RATE_LIMIT_MAX, 120, 1, 100_000),
  },

  /**
   * Answers Google's "Verify it's you" during a join: one attempt per join, typed only on accounts.google.com,
   * never logged (join/meetSignInWall.ts). Unset, the join fails with the re-authenticate message.
   */
  googlePassword: process.env.BOT_GOOGLE_PASSWORD || "",

  /**
   * For meetings that admit signed-in Zoom users only: used once per join, typed only on zoom.us/signin, never
   * logged (join/zoomSignIn.ts). Unset, such a meeting fails with the host-setting cause.
   */
  zoomEmail: process.env.BOT_ZOOM_EMAIL || "",
  zoomPassword: process.env.BOT_ZOOM_PASSWORD || "",

  /**
   * Authenticator setup keys, so Connect can answer a 2FA challenge itself. A Base32 secret or an `otpauth://`
   * URI, never logged. Unset, a person types the code.
   */
  googleTotpSecret: process.env.BOT_GOOGLE_TOTP_SECRET || "",
  zoomTotpSecret: process.env.BOT_ZOOM_TOTP_SECRET || "",
  teamsTotpSecret: process.env.BOT_TEAMS_TOTP_SECRET || "",

  /**
   * Only for the session keeper to sign Teams back in when its cookie expires; a join needs no password. Never
   * logged. Unset, an expired session waits for a person.
   */
  teamsPassword: process.env.BOT_TEAMS_PASSWORD || "",

  /** On by default; BOT_SESSION_KEEPER=0 turns it off. The interval is minutes between healthy checks. */
  sessionKeeper: {
    enabled: process.env.BOT_SESSION_KEEPER !== "0",
    intervalMinutes: clampInt(process.env.BOT_SESSION_KEEPER_INTERVAL_MIN, 15, 1, 720),
  },

  worker: "real" as const,

  /**
   * One: a worker drives one Chromium profile and display. Concurrency is the number of instances
   * (docker-compose.yml).
   */
  maxConcurrent: 1,

  /**
   * The virtual tile is used only when the page patch verifies it is live; otherwise the join gates keep the
   * camera off. On Zoom it is switched on after admission, because its pre-join screen often has no device
   * controls.
   */
  cameraEnabled: true,
  brandImage: process.env.BOT_BRAND_IMAGE || "/app/assets/fox.png",
  /**
   * Built by scripts/render-tile-cards.mjs. A missing render falls back row by row, in the end to brandImage and
   * the wordmark.
   */
  brandTileDir: process.env.BOT_BRAND_TILE_DIR || "/app/assets/tile",
  ...brandLayerFor(remoteSettings.managed),

  /**
   * Declared by `beats.json`, not by the directory: a file no entry names is never played, and no readable
   * manifest means no beats. Played only where `cameraBeatsEnabled`.
   */
  cameraBeatsDir: "/app/assets/tile/beats",
  cameraStingSec: 600,

  /** A Google Meet CSRC diagnostic. Observes only, and logs numeric summaries. */
  csrcProbeEnabled: false,

  /**
   * A one-shot CSRC trace. The first Meet worker on this replica claims it, and later calls record nothing until
   * an operator deletes that directory under debugDir.
   */
  csrcTraceEnabled: false,

  /**
   * Speaker identity from Meet's protobuf announcements (worker/join/meetProtoIdentity.ts), asked before the
   * csrc classifier; the DOM lane is the fallback.
   */
  protoIdentityEnabled: true,

  /** Dumps raw payloads under debugDir. They contain roster names: never enable in production. */
  protoDebugEnabled: false,

  /**
   * Transcribes each device's audio separately. Needs `protoIdentityEnabled` to route frames; without it every
   * chunk stays on the mixed path.
   */
  participantAudioEnabled: true,
  demux: {
    sttConcurrency: 2,
    rmsThreshold: 0.0075,
    silenceMs: 700,
    minSpeechMs: 350,
    maxUtteranceMs: 28_000,
    preRollMs: 300,
  },

  /**
   * On Google Meet, Receive resolution is set to Audio only after joining, which saves most of a call's CPU. On
   * unless Settings sets it to 0; this container's own env is not read. A recording puts Auto back first.
   */
  meetAudioOnly: remoteSettings.settings.BOT_MEET_AUDIO_ONLY !== "0",
  /**
   * The same for Teams and Zoom (join/videoTiles.ts): video tiles are not drawn while nothing records them. On
   * unless Settings sets BOT_HIDE_VIDEO_TILES to 0.
   */
  hideVideoTiles: remoteSettings.settings.BOT_HIDE_VIDEO_TILES !== "0",

  /**
   * Cleans the audio before speech-to-text (worker/audioFilters.ts). On unless Settings sets BOT_AUDIO_CLEANUP
   * to 0; this container's own env is not read, and a change needs a restart.
   */
  audioCleanup: remoteSettings.settings.BOT_AUDIO_CLEANUP !== "0",
  /**
   * Google Meet's captions are the transcript where they cover the call; speech-to-text fills the rest. On
   * unless Settings sets BOT_MEET_CAPTIONS_PRIMARY to 0.
   */
  meetCaptionsPrimary: remoteSettings.settings.BOT_MEET_CAPTIONS_PRIMARY !== "0",

  /**
   * Off unless an admin turns it on in Settings; this container's own env is not read. Costs about 0.3 to 0.5
   * CPU core and 1 to 2 MB a minute per meeting. Served from GET /recordings/:botId.
   */
  recordVideo: remoteSettings.settings.BOT_RECORD_VIDEO === "1",
  /**
   * One FLAC of the whole call, for the re-transcribe pass after it ends (40 to 70 MB an hour, deleted once the
   * pass is done). On unless Settings sets BOT_FULL_RETRANSCRIBE to 0.
   */
  fullRetranscribe: remoteSettings.settings.BOT_FULL_RETRANSCRIBE !== "0",
  recordingsDir: "/app/recordings",
  /** Enough for a screen share, and cheaper than 30. */
  videoFps: 15,
  /** x264 quality: 0 best, 51 smallest. */
  videoCrf: 28,
  /**
   * Pixels of tab strip and URL bar to crop: Playwright's `launchPersistentContext` overrides `--kiosk`. Fits
   * Chromium's default height on a 1280x800 Xvfb.
   */
  videoCropTop: 90,

  stt: {
    http: {
      url: "http://stt:9000/v1/audio/transcriptions",
      language: "en",
      apiKey: "",
    },
  },

  /** Seconds. */
  leaveWhenAloneSec: 30,
  /** The same before anybody else has been seen: a bot sent at the start time waits for the first person. */
  leaveWhenNoOneJoinedSec: 900,

  /**
   * A worker must never hold its slot for ever (a page that hangs, a roster misread), so it is ended after this
   * whatever happens.
   */
  maxMeetingSec: 4 * 3600,
  /**
   * How long a call's end waits for the transcript after the bot has left. Teardown then deletes the chunk
   * directory, so this must cover the final flush plus one STT request's timeout. The worker's cleanup and the
   * server's force-end are both measured from it.
   */
  finalDrainMs: 200_000,

  /**
   * Meet refuses signed-out clients, so the bot joins with this profile. A volume, so it survives image
   * rebuilds; signed in again from the Connect page.
   */
  profileDir: "/app/profile",

  /**
   * The fleet's shared copy: Chromium locks each instance's own profile, so a sign-in on one instance is
   * published here and every instance pulls it before its next meeting.
   */
  masterProfileDir: "/app/profile-master",

  /**
   * On the shared volume and never launched by a meeting: each Zoom join copies it into a throwaway profile. The
   * master mirror excludes this directory.
   */
  zoomProfileDir: "/app/profile-master/zoom",

  /**
   * For organizations that want the notetaker to join as a member of their tenant rather than a guest. Arranged
   * like the Zoom profile.
   */
  teamsProfileDir: "/app/profile-master/teams",

  debugDir: "/app/debug",

  /**
   * Google rejects signed-in sessions in headless Chromium, so the worker runs a headful one here. Not the
   * Connect display (:99).
   */
  meetingDisplay: ":100",
  meetingScreen: "1280x800x24",

  connect: {
    display: ":99",
    screen: "1280x800x24",
    vncPort: 5900,
    noVncPort: 6080,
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
    // The server rejects unknown platforms at dispatch.
  }
  return "unknown";
}

export function validateConfig(): string[] {
  const issues: string[] = [];
  if (!config.secret && !config.allowInsecure) {
    issues.push("BOT_SERVICE_SECRET is unset (and BOT_ALLOW_INSECURE!=1): POST /bots will 401.");
  }
  return issues;
}
