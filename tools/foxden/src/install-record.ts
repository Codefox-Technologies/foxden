/**
 * Where each product was ACTUALLY installed: a per-box record written by
 * `foxden init` and consulted by the product locator, so an install that did
 * not land on the manifest's `installDir` does not have to be re-typed as
 * `--install-dir` on every operate command afterwards. (`foxden init --host
 * zed-meet-aws --install-dir /opt/zed-arctic` then needed the flag on status,
 * doctor, restart, logs, backup, config, update, services, mcp, support-bundle
 * and restore.)
 *
 * Why the BOX and not `~/.config/foxden/connection.json`, which is already
 * per-box: the locator runs against the *target* filesystem: the SSH `FsPort`
 * for a remote box, the local one for a `--host`-less run: while
 * connection.json lives on the operator's laptop and is read through a
 * different port with a different privacy gate. A record on the box is one
 * path that works for a local install and a remote one alike, and it is a
 * property of the machine rather than of whoever last connected: the next
 * engineer's bare `foxden status` finds `/opt/zed-arctic` without being told.
 *
 * Consequences, stated so they are not surprises:
 *  - `foxden connect forget` does NOT clear it. Forgetting drops a box's
 *    address; it does not un-install what is on the box.
 *  - The record is a HINT, never an authority: the locator still requires
 *    `<dir>/.env` to exist, so a stale row for a removed install falls
 *    through to the manifest default instead of claiming a phantom install.
 *  - No secret goes in it, so it is world-readable (0644): every operator on
 *    the box runs the same commands and must be able to read it.
 */
import type { FsPort } from "./ports/fs.ts";

/** Root-owned, beside every other machine-wide record. `foxden init` refuses a
 * non-root box (the `root` blocking check), so writing here is always allowed
 * when there is anything to write. */
export const INSTALL_RECORD_PATH = "/etc/foxden/installs.json";

const RECORD_VERSION = 1;

/** product id → absolute install directory. */
export type InstallRecord = Readonly<Record<string, string>>;

const EMPTY: InstallRecord = Object.freeze({});

/**
 * The box's record, or `{}` for absent, unreadable or corrupt: this is read
 * on the way to every command, so it must never be the thing that fails one.
 */
export async function readInstallRecord(fs: FsPort): Promise<InstallRecord> {
  try {
    if (!(await fs.exists(INSTALL_RECORD_PATH))) return EMPTY;
    const parsed: unknown = JSON.parse(await fs.readFile(INSTALL_RECORD_PATH));
    if (!parsed || typeof parsed !== "object") return EMPTY;
    const installs = (parsed as { installs?: unknown }).installs;
    if (!installs || typeof installs !== "object") return EMPTY;
    const out: Record<string, string> = {};
    for (const [id, dir] of Object.entries(installs as Record<string, unknown>)) {
      // Absolute only: a relative dir would resolve against whatever directory
      // the ssh session happened to land in.
      if (typeof dir === "string" && dir.startsWith("/")) out[id] = dir.replace(/\/+$/, "") || "/";
    }
    return Object.freeze(out);
  } catch {
    return EMPTY;
  }
}

/**
 * Record `id` at `installDir`, keeping every other product's row. Best effort
 * and never throws: an install that worked must not be reported as failed
 * because a convenience file could not be written.
 */
export async function recordInstall(fs: FsPort, id: string, installDir: string): Promise<boolean> {
  try {
    const current = await readInstallRecord(fs);
    const installs = { ...current, [id]: installDir.replace(/\/+$/, "") || "/" };
    await fs.mkdir(INSTALL_RECORD_PATH.slice(0, INSTALL_RECORD_PATH.lastIndexOf("/")));
    await fs.writeFileAtomic(
      INSTALL_RECORD_PATH,
      `${JSON.stringify({ version: RECORD_VERSION, installs }, null, 2)}\n`,
      0o644,
    );
    return true;
  } catch {
    return false;
  }
}
