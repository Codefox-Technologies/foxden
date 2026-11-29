/**
 * Is the machine foxden runs on the server itself? Audit 20.F3 made the answer
 * "only if the operator says so" (`FOXDEN_LOCAL=1`), because a Linux
 * workstation, a WSL session and a CI container are all Linux and none is a box
 * to mutate. That rule stands for every machine foxden cannot tell apart from
 * one: and two kinds it can:
 *
 *  - **installed**: foxden has already installed a product here (its install
 *    record, or a product's `.env` where the manifest puts it). Whoever runs
 *    foxden on that machine is operating that box; asking them to also set a
 *    variable was the gap. Treated exactly like the opt-in.
 *  - **server**: nothing installed yet, but every sign says server: Linux,
 *    reached over SSH, no desktop session, not CI, not WSL, not a container.
 *    Never acted on silently: `init` asks once ("install on this machine?"),
 *    and a refusal names the opt-in first.
 *
 * Reads only local files and the environment: no network, no command run.
 */
import type { FsPort } from "./ports/fs.ts";
import { optedInLocal, serverSignals } from "./commands/laptop.ts";
import { MANIFEST_FACTS } from "./catalog.data.ts";
import { INSTALL_RECORD_PATH } from "./install-record.ts";

export type LocalBox = "installed" | "server" | null;

/** Files that say "this is a container", where SSH and Linux mean nothing about being a server. */
const CONTAINER_MARKERS = ["/.dockerenv", "/run/.containerenv"];

/** Every sign of a server, none of a workstation, CI, WSL or a container. */
export async function looksLikeServer(env: Record<string, string | undefined>, platform: string, fs: FsPort): Promise<boolean> {
  if (platform !== "linux" || !serverSignals(env)) return false;
  for (const marker of CONTAINER_MARKERS) if (await fs.exists(marker).catch(() => false)) return false;
  return true;
}

/** foxden's install record, or any product's `.env` where its manifest installs it. File checks only: the full
 * `installedProducts` sweep parses every manifest, and this runs before most box commands. */
export async function installedHere(fs: FsPort): Promise<boolean> {
  const paths = [INSTALL_RECORD_PATH, ...Object.values(MANIFEST_FACTS).flatMap((f) => f.installDirs.map((d) => `${d}/.env`))];
  const found = await Promise.all(paths.map((p) => fs.exists(p).catch(() => false)));
  return found.some(Boolean);
}

/** What this machine is, for a run with no box named. `installed` wins over `server`; null on anything but Linux. */
export async function detectLocalBox(env: Record<string, string | undefined>, platform: string, fs: FsPort): Promise<LocalBox> {
  if (platform !== "linux") return null;
  if (await installedHere(fs)) return "installed";
  return (await looksLikeServer(env, platform, fs)) ? "server" : null;
}

/** The environment a run on this machine should carry: the opt-in, added when foxden installed something here.
 * An operator's own `FOXDEN_LOCAL` (either way) is left exactly as they set it. */
export async function withDetectedBox(
  env: Record<string, string | undefined>,
  platform: string,
  fs: FsPort,
): Promise<Record<string, string | undefined>> {
  if (platform !== "linux" || env.FOXDEN_LOCAL !== undefined || optedInLocal(env)) return env;
  return (await detectLocalBox(env, platform, fs)) === "installed" ? { ...env, FOXDEN_LOCAL: "1" } : env;
}
