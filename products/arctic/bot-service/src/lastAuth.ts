import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * A file whose mtime is the last time Google confirmed the bot's session, by a Connect or by the session
 * keeper.
 * The path must match docker-compose.yml (`./data/bot-service:/app/state`), `botIdentity.sessionAgeCheckPath`
 * in `tools/foxden/manifests/recall.yaml`, and `checkBotSessionAge` in
 * `tools/foxden/src/commands/doctor/checks.ts`.
 */
const LAST_AUTH_PATH = "/app/state/last-auth";

let warned = false;

/**
 * An unconfirmed session leaves the file alone, so its mtime stays true. A write failure is logged once and
 * must not break Connect: the host directory may be missing or owned by root.
 */
export function recordLastAuth(signedIn: boolean, path: string = LAST_AUTH_PATH): boolean {
  if (!signedIn) return false;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, new Date().toISOString());
    return true;
  } catch (err) {
    if (!warned) {
      warned = true;
      console.warn(
        `[profile] could not record last-auth at ${path} (doctor's bot-session-age check will keep warning):`,
        err instanceof Error ? err.message : err,
      );
    }
    return false;
  }
}
