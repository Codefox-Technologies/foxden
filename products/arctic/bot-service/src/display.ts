import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { basename } from "node:path";
import { connect } from "node:net";
import { isProcessAlive } from "./util/proc.js";

/**
 * Google rejects signed-in sessions in headless Chromium, so Connect and the worker run a headful one on a
 * virtual display. A display left broken by a crash is repaired here: otherwise the box accepts every meeting
 * and fails it.
 */

const PROBE_TIMEOUT_MS = 250;

function displayNum(display: string): string {
  return display.replace(":", "");
}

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
 * X refuses to start while its lock file exists, and an abrupt restart leaves one. Clears it, and its socket,
 * only when the owner has exited. A live owner throws: a second Xvfb would fight the first over the same
 * socket.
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
      // Not knowing is not proof the lock is stale: keep both files.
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
 * "Alive" is not enough: another process can inherit the old pid after a restart. `null` means unknown, and
 * callers must fail safe.
 */
function isXvfbProcess(pid: number): boolean | null {
  try {
    const comm = readFileSync(`/proc/${pid}/comm`, "utf8").trim();
    if (comm) return comm === "Xvfb";
  } catch {
    // Some procfs setups hide comm but still show cmdline.
  }

  try {
    const [argv0 = ""] = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
    if (argv0) return basename(argv0) === "Xvfb";
  } catch {
    // The caller reads an unreadable identity as unknown, never as stale.
  }

  return null;
}

function lockOwnerPid(lock: string): number | null {
  try {
    const pid = Number(readFileSync(lock, "utf8").trim());
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export async function waitForDisplay(display: string): Promise<void> {
  const sock = socketPath(display);
  for (let i = 0; i < 50; i++) {
    if (await socketAccepts(sock)) return;
    await delay(100);
  }
  throw new Error(`Xvfb display ${display} did not come up`);
}

/**
 * The page mounts the noVNC iframe at once, and an iframe that gets a 502 stays black: it does not retry, and
 * its onLoad fires for the error page too.
 */
export async function waitForPort(port: number, attempts = 100): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    if (await socketAccepts({ port, host: "127.0.0.1" })) return;
    await delay(100);
  }
  throw new Error(`nothing accepted on port ${port}`);
}

/** A real connection, not existsSync: a dead Xvfb leaves its socket file behind. */
function socketAccepts(target: string | { port: number; host: string }): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = typeof target === "string" ? connect(target) : connect(target);
    let settled = false;
    const finish = (accepted: boolean) => {
      if (settled) return;
      settled = true;
      // A connect that hangs must not outlive its probe.
      sock.destroy();
      resolve(accepted);
    };
    sock.setTimeout(PROBE_TIMEOUT_MS, () => finish(false));
    sock.once("connect", () => finish(true));
    sock.once("error", () => finish(false)); // Nothing listening yet: keep polling.
  });
}
