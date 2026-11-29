import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { basename } from "node:path";
import { connect } from "node:net";
import { isProcessAlive } from "./util/proc.js";

/**
 * Virtual X display helpers (Xvfb). Google rejects signed-in sessions in headless
 * Chromium ("Your sign-in credentials might have changed"), so both the Connect
 * flow and the meeting worker run a *headful* Chromium on a virtual display.
 *
 * Both helpers self-heal a display left broken by a crash, because the failure is
 * otherwise permanent and invisible: the box keeps accepting meetings and fails
 * every one of them the same way until someone SSHes in.
 */

/** How long a readiness probe waits for the X server to accept. */
const PROBE_TIMEOUT_MS = 250;

function displayNum(display: string): string {
  return display.replace(":", "");
}

/** X's own lock for a display — `:100` → `/tmp/.X100-lock`. */
function lockPath(display: string): string {
  return `/tmp/.X${displayNum(display)}-lock`;
}

function socketPath(display: string): string {
  return `/tmp/.X11-unix/X${displayNum(display)}`;
}

export function startXvfb(display: string, screen: string): ChildProcess {
  reapStaleDisplay(display);
  return spawn("Xvfb", [display, "-screen", "0", screen, "-nolisten", "tcp"], {
    stdio: "ignore",
  });
}

/**
 * X refuses to start on a display whose lock file already exists, and an abrupt
 * container restart (or a Chromium killed mid-join) leaves one pointing at an
 * Xvfb that is long gone. Clear a lock whose owner has exited, along with the
 * socket it stranded — the socket outliving its server is what made the old
 * existsSync readiness check a false positive.
 *
 * A live owner throws: it means an X server legitimately holds this display, and
 * a second Xvfb spawned onto it would fight the first over the same socket.
 */
function reapStaleDisplay(display: string): void {
  const lock = lockPath(display);
  if (!existsSync(lock)) return;

  const pid = lockOwnerPid(lock);
  if (pid === null) {
    throw new Error(`cannot determine owner of display ${display} lock ${lock}`);
  }
  if (isProcessAlive(pid)) {
    const ownerIsXvfb = isXvfbProcess(pid);
    if (ownerIsXvfb === null) {
      // A permission error or transient /proc failure is not proof that the lock
      // is stale. Keep both files rather than risk starting a second X server.
      throw new Error(`cannot verify live PID ${pid} holding display ${display}`);
    }
    if (ownerIsXvfb) {
      throw new Error(`display ${display} is already held by live Xvfb PID ${pid}`);
    }
  }
  for (const p of [lock, socketPath(display)]) {
    try {
      rmSync(p, { force: true });
    } catch {
      /* ignore */
    }
  }
  console.warn(`[display] cleared stale lock for ${display} (stale owner PID ${pid})`);
}

/**
 * Identify a live lock owner. PID reuse means "alive" alone is not sufficient:
 * after a container restart, an unrelated process can inherit the old Xvfb PID.
 * `null` means /proc could not establish an identity and callers must fail safe.
 */
function isXvfbProcess(pid: number): boolean | null {
  try {
    const comm = readFileSync(`/proc/${pid}/comm`, "utf8").trim();
    if (comm) return comm === "Xvfb";
  } catch {
    // Some procfs configurations hide comm but still expose cmdline.
  }

  try {
    const [argv0 = ""] = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
    if (argv0) return basename(argv0) === "Xvfb";
  } catch {
    // The caller treats an unreadable identity as unknown, never as stale.
  }

  return null;
}

/** X writes the owning pid into the lock file, space-padded to 10 chars. */
function lockOwnerPid(lock: string): number | null {
  try {
    const pid = Number(readFileSync(lock, "utf8").trim());
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** Poll until the Xvfb display socket is accepting connections. */
export async function waitForDisplay(display: string): Promise<void> {
  const sock = socketPath(display);
  for (let i = 0; i < 50; i++) {
    if (await socketAccepts(sock)) return;
    await delay(100);
  }
  throw new Error(`Xvfb display ${display} did not come up`);
}

/**
 * Poll until a local TCP port accepts. The Connect flow spawns websockify and
 * hands the page back at once; the page mounts the noVNC iframe immediately and,
 * if websockify is still starting, the proxy answers 502 into the iframe and it
 * stays black — an iframe does not retry, and its onLoad fires for the error
 * page too, so nothing on the page notices.
 */
export async function waitForPort(port: number, attempts = 100): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    if (await socketAccepts({ port, host: "127.0.0.1" })) return;
    await delay(100);
  }
  throw new Error(`nothing accepted on port ${port}`);
}

/**
 * An actual connection, not existsSync: a dead Xvfb leaves its socket file on
 * disk, which satisfied the old existence check on the very first poll. The
 * caller then launched Chromium against a display with nothing behind it and got
 * the cryptic "Cannot open display". Only a socket that accepts proves a server
 * is listening. node:net keeps this dependency-free — xdpyinfo would mean adding
 * x11-utils to the image.
 */
function socketAccepts(target: string | { port: number; host: string }): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = typeof target === "string" ? connect(target) : connect(target);
    let settled = false;
    const finish = (accepted: boolean) => {
      if (settled) return;
      settled = true;
      // Destroy on every path: a connect that hangs must not outlive its probe
      // and stall the poll past its bounded budget.
      sock.destroy();
      resolve(accepted);
    };
    sock.setTimeout(PROBE_TIMEOUT_MS, () => finish(false));
    sock.once("connect", () => finish(true));
    sock.once("error", () => finish(false)); // nothing listening yet — keep polling
  });
}
