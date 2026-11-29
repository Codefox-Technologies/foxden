/**
 * The engine's refusals are error NAMES (`lib/engine/main.ts`), so an operator can tell one from another without the
 * source. This is the line printed under each one that an operator can act on: what to change, and where. A name not
 * here is a race between engines, or the code's own bug, and is printed alone.
 */
const HINTS: Record<string, string> = {
  engine_rpc_secret_missing: "set CAPE_ENGINE_SECRET in .env (32+ characters: openssl rand -hex 32), then docker compose up -d",
  engine_runtime_role_refused: "the engine must connect as the runtime login cape_app, never the database owner. Compose writes DATABASE_URL "
    + "from CAPE_DB_APP_PASSWORD; do not set DATABASE_URL yourself",
  storage_volume_not_mounted: "/data has no .cape-volume file, so it is not the recordings disk. With CAPE_DATA_DIR set: mount the disk there, "
    + "then touch CAPE_DATA_DIR/.cape-volume and chown -R 10420:10420 it. Blank, the cape-data volume carries it already",
  storage_volume_not_writable: "uid 10420 cannot write /data: chown -R 10420:10420 the CAPE_DATA_DIR directory",
  provider_credentials_unreadable: "the phone account saved in Settings → Provider was sealed with a different APP_SECRET: put that APP_SECRET "
    + "back in .env, or save the account again in Settings → Provider",
  provider_recording_delete_unsupported: "this carrier cannot delete its recordings: set CAPE_PROVIDER_RECORDING_DELETE=off in .env",
  telnyx_credentials_missing: "CAPE_VOICE_DRIVER=telnyx needs the whole account: all five TELNYX_* keys in .env, or none of them and the "
    + "account saved in Settings → Provider",
  engine_lease_held: "another engine is running and holds the lease. This one is a standby; nothing to do",
  executor_takeover_blocked: "the previous engine has not been proven stopped yet; this one retries. Nothing to do unless it persists",
};

/** The action for a refusal (`name` or `name: detail`), or null. */
export function refusalHint(reason: string): string | null {
  return HINTS[reason.split(":")[0].trim()] ?? null;
}
