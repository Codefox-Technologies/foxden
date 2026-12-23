/**
 * Copied from the suite's retired-key ledger, because this container does not consume `@codefox/shared`. An
 * old `.env` that still sets one boots fine; the boot log names the key.
 * hardcoded: pinned in config.ts. inferred: decided by something else. moved-db: only the app's Settings sets
 * it. dead: the code path is gone.
 */
type RetiredFate = "hardcoded" | "inferred" | "moved-db" | "dead";

interface RetiredKey {
  key: string;
  fate: RetiredFate;
  since: string;
}

const rows = (fate: RetiredFate, keys: string[], since = "2026-09-16"): RetiredKey[] =>
  keys.map((key) => ({ key, fate, since }));

const RETIRED_ENV_KEYS: readonly RetiredKey[] = [
  ...rows("hardcoded", [
    "BOT_WORKER",
    "BOT_MAX_CONCURRENT",
    "BOT_LEAVE_WHEN_ALONE_SEC",
    "BOT_MAX_MEETING_SEC",
    "BOT_SELF_ORIGIN",
    "BOT_CONFIG_STRICT",
    "BOT_CAMERA",
    "BOT_CAMERA_BEATS_DIR",
    "BOT_CAMERA_STING_SEC",
    "BOT_CSRC_PROBE",
    "BOT_CSRC_TRACE",
    "BOT_PROTO_IDENTITY",
    "BOT_PROTO_DEBUG",
    "BOT_PARTICIPANT_AUDIO",
    "BOT_DEMUX_STT_CONCURRENCY",
    "BOT_DEMUX_RMS_THRESHOLD",
    "BOT_DEMUX_SILENCE_MS",
    "BOT_DEMUX_MIN_SPEECH_MS",
    "BOT_DEMUX_MAX_UTTERANCE_MS",
    "BOT_DEMUX_PREROLL_MS",
    "BOT_RECORDINGS_DIR",
    "BOT_VIDEO_FPS",
    "BOT_VIDEO_CRF",
    "BOT_VIDEO_CROP_TOP",
    "BOT_PROFILE_DIR",
    "BOT_MASTER_PROFILE_DIR",
    "BOT_DEBUG_DIR",
    "BOT_MEETING_DISPLAY",
    "BOT_MEETING_SCREEN",
    "BOT_VNC_DISPLAY",
    "BOT_VNC_SCREEN",
    "BOT_VNC_PORT",
    "BOT_NOVNC_PORT",
    "BOT_CONNECT_IDLE_SEC",
    "STT_PROVIDER",
    "STT_HTTP_URL",
    "STT_HTTP_LANGUAGE",
    "STT_HTTP_API_KEY",
    "STT_HTTP_THREADS",
    "STT_HTTP_DIARIZATION",
  ]),
  ...rows("inferred", ["BOT_CAMERA_PRESENTATION", "BOT_CAMERA_BEATS", "BOT_CAMERA_CHAT_BEAT"]),
  ...rows("moved-db", ["BOT_RECORD_VIDEO"]),
  ...rows("dead", [
    "BOT_PROVIDER",
    "DEEPGRAM_API_KEY",
    "DEEPGRAM_MODEL",
    "DEEPGRAM_LANGUAGE",
    "WHISPER_BIN",
    "WHISPER_MODEL",
  ]),
  ...rows("dead", ["STT_HTTP_MODEL"], "2026-09-29"),
];

/**
 * Names only: several were credentials. Call it on the container's own environment, before the app's settings
 * are applied.
 */
export function retiredKeysSet(env: Record<string, string | undefined>): string[] {
  return RETIRED_ENV_KEYS.filter(({ key }) => (env[key] ?? "").trim() !== "").map(({ key }) => key);
}
