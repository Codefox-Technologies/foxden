import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * The bot's last confirmed sign-in, as a file whose mtime an operator tool can
 * stat from the host.
 *
 * Three places name this path and must agree:
 *   - this constant — the container side of the `./data/bot-service:/app/state`
 *     bind every bot-service instance carries in docker-compose.yml;
 *   - `tools/foxden/manifests/recall.yaml` → `botIdentity.sessionAgeCheckPath`
 *     (`/opt/recall/data/bot-service/last-auth`), the same file seen from the
 *     host of a default install;
 *   - `checkBotSessionAge` in `tools/foxden/src/commands/doctor/checks.ts`,
 *     which stats the mtime (the content is not parsed) and warns four days
 *     before the ~14-day Google session wall.
 * lastAuth.test.ts pins the compose bind to this constant so the three cannot
 * drift silently.
 */
export const LAST_AUTH_PATH = "/app/state/last-auth";

let warned = false;

/**
 * Record a browser-confirmed sign-in by (re)writing the marker with the
 * current ISO timestamp — the mtime is what matters; the content is for a
 * human with `cat`. A failed or unconfirmed sign-in leaves the file alone, so
 * its mtime keeps telling the truth about the last session that worked.
 *
 * Best-effort: an install without the host bind (or one whose directory is
 * still root-owned) must not break the Connect handover, so a write failure is
 * logged once per process and otherwise swallowed.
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
