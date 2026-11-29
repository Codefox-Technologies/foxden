/**
 * The saved VPS connection: written by `foxden connect`, read by every other
 * command. The model is *connect once, then operate*: a bare command runs on
 * the recorded box over SSH as if `--host` had been typed; `connect forget` forgets
 * it and an explicit `--host` always wins. Lives beside the credentials at
 * `~/.config/foxden/connection.json` and carries no secret: only the SSH key's
 * path, not the key.
 */
import { configHome, requireConfigHome } from "./auth/credentials.ts";
import { readPrivateFile, type FsPort } from "./ports/fs.ts";
import { splitTarget } from "./target.ts";
import type { Capabilities } from "./term/capabilities.ts";
import { note } from "./term/json.ts";

export interface Connection {
  host: string;
  identity?: string;
  /** ISO 8601: when `connect` last reached the box. */
  connectedAt: string;
  /** What `foxden connect use` and `--box` call it: `connect --name`, else the host's own name. */
  name: string;
}

/** Every box `connect` saved, and the one bare commands run on. `active` is null
 * once `connect forget` forgets the active box while others stay saved. */
export interface SavedBoxes {
  active: string | null;
  boxes: Connection[];
}

const BOX_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** A name `connect use` and `--box` take: one word a shell passes untouched. */
export function isBoxName(name: string): boolean {
  return BOX_NAME.test(name);
}

/** The name a box gets when `connect` is not given one: the host without its
 * user or port: `deploy@prod-box:2222` is `prod-box`. */
export function defaultBoxName(host: string): string {
  let h = host.slice(host.lastIndexOf("@") + 1);
  if (h.startsWith("[")) h = h.slice(1, h.includes("]") ? h.indexOf("]") : undefined);
  else h = h.replace(/:\d+$/, "");
  const name = h.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 64);
  return name || "box";
}

/** `~/.config/foxden/connection.json`, null with no home. The rule is
 * `configHome`'s: a local copy of it once ended `${HOME ?? "."}` (20.F6). */
export function connectionPath(env: Record<string, string | undefined>): string | null {
  const base = configHome(env);
  return base === null ? null : `${base}/foxden/connection.json`;
}

function boxFrom(raw: unknown): Connection | null {
  if (!raw || typeof raw !== "object") return null;
  const { host, identity, connectedAt, name } = raw as Record<string, unknown>;
  if (typeof host !== "string" || !host) return null;
  const out: Connection = {
    host,
    connectedAt: typeof connectedAt === "string" ? connectedAt : "",
    name: typeof name === "string" && isBoxName(name) ? name : defaultBoxName(host),
  };
  if (typeof identity === "string" && identity) out.identity = identity;
  return out;
}

export async function readBoxes(
  fs: FsPort,
  env: Record<string, string | undefined>,
  caps: Capabilities,
): Promise<SavedBoxes> {
  const none = (): SavedBoxes => ({ active: null, boxes: [] });
  const path = connectionPath(env);
  // No home to have saved one in: reads as "not connected", which is true.
  if (path === null) return none();
  if (!(await fs.exists(path))) return none();
  // Private-file gate: this names the box every bare command operates, so another
  // account writing it chooses where `foxden restart` lands.
  const raw = await readPrivateFile(fs, path, caps);
  if (raw === null) return none();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Corrupt reads as "not connected"; the recovery is `foxden connect`.
    return none();
  }
  if (!parsed || typeof parsed !== "object") return none();
  const file = parsed as Record<string, unknown>;
  // The one-box file every build before saved boxes wrote: that box, active.
  if (!Array.isArray(file.boxes)) {
    const box = boxFrom(file);
    return box ? { active: box.name, boxes: [box] } : none();
  }
  const boxes: Connection[] = [];
  for (const entry of file.boxes) {
    const box = boxFrom(entry);
    // A hand-edited duplicate: the first wins, so a name means one box.
    if (box && !boxes.some((b) => b.name === box.name)) boxes.push(box);
  }
  const active = typeof file.active === "string" && boxes.some((b) => b.name === file.active) ? file.active : null;
  return { active, boxes };
}

/** The active box: the one every bare command runs on, or null. */
export async function readConnection(
  fs: FsPort,
  env: Record<string, string | undefined>,
  caps: Capabilities,
): Promise<Connection | null> {
  const { active, boxes } = await readBoxes(fs, env, caps);
  return boxes.find((b) => b.name === active) ?? null;
}

async function writeBoxes(fs: FsPort, env: Record<string, string | undefined>, saved: SavedBoxes): Promise<string> {
  // Refuses rather than writing to `./.config` (20.F6).
  const path = `${requireConfigHome(env)}/foxden/connection.json`;
  await fs.mkdir(path.slice(0, path.lastIndexOf("/")), 0o700);
  await fs.writeFileAtomic(path, `${JSON.stringify({ v: 2, ...saved }, null, 2)}\n`, 0o600);
  return path;
}

/** Saves `connection` and makes it the active box. The same name replaces; with
 * no name given, reconnecting a host already saved keeps the name it had. */
export async function saveBox(
  fs: FsPort,
  env: Record<string, string | undefined>,
  connection: Omit<Connection, "name"> & { name?: string },
  caps: Capabilities,
): Promise<{ path: string; box: Connection; saved: number }> {
  const { boxes } = await readBoxes(fs, env, caps);
  const sameHost = connection.name === undefined ? boxes.find((b) => b.host === connection.host) : undefined;
  const box: Connection = {
    host: connection.host,
    connectedAt: connection.connectedAt,
    name: connection.name ?? sameHost?.name ?? defaultBoxName(connection.host),
  };
  if (connection.identity !== undefined) box.identity = connection.identity;
  const at = boxes.findIndex((b) => b.name === box.name);
  if (at >= 0) boxes[at] = box;
  else boxes.push(box);
  const path = await writeBoxes(fs, env, { active: box.name, boxes });
  return { path, box, saved: boxes.length };
}

export async function writeConnection(
  fs: FsPort,
  env: Record<string, string | undefined>,
  connection: Omit<Connection, "name"> & { name?: string },
  caps: Capabilities,
): Promise<string> {
  return (await saveBox(fs, env, connection, caps)).path;
}

/** Makes the saved box `name` the active one; null when nothing is saved under it. */
export async function useBox(
  fs: FsPort,
  env: Record<string, string | undefined>,
  caps: Capabilities,
  name: string,
): Promise<Connection | null> {
  const saved = await readBoxes(fs, env, caps);
  const box = saved.boxes.find((b) => b.name === name);
  if (!box) return null;
  await writeBoxes(fs, env, { active: box.name, boxes: saved.boxes });
  return box;
}

/** Forgets one saved box: the active one when unnamed. Forgetting the active box
 * leaves none active (nothing picks a successor silently); the last one takes the file. */
export async function forgetBox(
  fs: FsPort,
  env: Record<string, string | undefined>,
  caps: Capabilities,
  name?: string,
): Promise<{ forgot: Connection | null; left: SavedBoxes }> {
  const saved = await readBoxes(fs, env, caps);
  const target = name ?? saved.active;
  const forgot = saved.boxes.find((b) => b.name === target) ?? null;
  if (!forgot) return { forgot: null, left: saved };
  const left: SavedBoxes = {
    active: saved.active === forgot.name ? null : saved.active,
    boxes: saved.boxes.filter((b) => b !== forgot),
  };
  if (left.boxes.length === 0) await clearConnection(fs, env);
  else await writeBoxes(fs, env, left);
  return { forgot, left };
}

/** Best-effort, and every saved box at once: disconnecting must succeed with the file already gone. */
export async function clearConnection(
  fs: FsPort,
  env: Record<string, string | undefined>,
): Promise<boolean> {
  const path = connectionPath(env);
  if (path === null) return false;
  const existed = await fs.exists(path);
  await fs.unlink(path);
  return existed;
}

/** How old a saved connection may get before foxden says so: two weeks is one
 * holiday, and a working week is not. */
export const STALE_AFTER_DAYS = 14;

/** A saved `connectedAt` in words, and whether to mention its age. An empty
 * string (older build, hand-edited) reads as stale: audit 05's finding was
 * that nothing ever looked. */
export function savedAge(
  connectedAt: string,
  now: Date,
): { words: string; days: number | null; stale: boolean } {
  const when = Date.parse(connectedAt);
  if (!Number.isFinite(when)) return { words: "at a time this build did not record", days: null, stale: true };
  const days = Math.floor((now.getTime() - when) / 86_400_000);
  const words = days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
  return { words, days, stale: days >= STALE_AFTER_DAYS };
}

/** Once per box per process: the launcher resolves on every menu turn, and a
 * warning under each redraw is one nobody reads. */
const warnedHosts = new Set<string>();

/** A `--box` naming nothing saved, or beside `--host`: refused before any command runs. */
export class BoxChoiceError extends Error {}

/** `--box <name>` pulled out of `args`; the last one wins nothing: `box` is the only one there should be. */
export function splitBox(args: readonly string[]): { box?: string; rest: string[] } {
  const rest: string[] = [];
  let box: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--box") box = args[++i] ?? "";
    else if (arg.startsWith("--box=")) box = arg.slice("--box=".length);
    else rest.push(arg);
  }
  return box === undefined ? { rest } : { box, rest };
}

/**
 * `args` with a saved box folded in as `--host`/`--identity` when no host was
 * named: `--box <name>` picks that saved box, otherwise the active one. How
 * "connect once" reaches every command: `main` calls it before dispatch and no
 * command knows which it got. Also the only place that sees a bare command aimed
 * at an unmentioned box, so where a stale address is said out loud: advisory
 * prose on stderr, silent under `--json`/`--quiet`.
 */
export async function withSavedConnection(
  args: readonly string[],
  fs: FsPort,
  env: Record<string, string | undefined>,
  caps: Capabilities,
  now: () => Date = () => new Date(),
): Promise<string[]> {
  const { box, rest } = splitBox(args);
  if (box === undefined) {
    if (splitTarget(args).host !== undefined) return [...args];
    const saved = await readConnection(fs, env, caps);
    if (!saved) return [...args];
    warnIfStale(saved, caps, now());
    return [...hostArgs(saved), ...args];
  }
  if (splitTarget(rest).host !== undefined) {
    throw new BoxChoiceError("foxden: --box and --host both name a box; a command operates one.\n  → keep one of them");
  }
  const { boxes } = await readBoxes(fs, env, caps);
  const hit = boxes.find((b) => b.name === box);
  if (!hit) {
    const names = boxes.map((b) => b.name).join(", ");
    throw new BoxChoiceError(
      `foxden: no saved box is named ${JSON.stringify(box.slice(0, 60))}` +
        (names ? `; saved: ${names}.` : "; none is saved.") +
        "\n  → foxden connect use   every saved box, and which one bare commands run on",
    );
  }
  warnIfStale(hit, caps, now());
  return [...hostArgs(hit), ...rest];
}

function hostArgs(box: Connection): string[] {
  return box.identity ? ["--host", box.host, "--identity", box.identity] : ["--host", box.host];
}

function warnIfStale(saved: Connection, caps: Capabilities, at: Date): void {
  const age = savedAge(saved.connectedAt, at);
  if (!age.stale) return;
  if (caps.json || caps.quiet) return;
  if (warnedHosts.has(saved.host)) return;
  warnedHosts.add(saved.host);
  // Padded to one column, like every other pair of `→` lines.
  const reconnect = `foxden connect ${saved.host}`;
  const width = Math.max(reconnect.length, "foxden connect --where".length);
  note(
    `foxden is pointed at ${saved.host}, saved ${age.words}; this command runs there.\n` +
      `  → ${"foxden connect --where".padEnd(width)}   the saved box, and nothing else\n` +
      `  → ${reconnect.padEnd(width)}   reach it again, and confirm it is still yours`,
    "warn",
    caps,
  );
}
