/**
 * Process-liveness probing for the lock files Chromium and Xvfb leave behind.
 *
 * Both crash without cleaning up, and both locks are only safe to clear once the
 * process that wrote them is gone — deleting a live one corrupts the profile it
 * guards, or puts a second X server on a display someone else holds. Callers use
 * these to check the holder before touching anything.
 */

/**
 * Does a process with this pid exist?
 *
 * Signal 0 delivers nothing — it runs only the existence and permission checks.
 * ESRCH therefore means dead, while EPERM means the process is alive but owned
 * by another user. EPERM reads as alive deliberately: guessing "dead" for a
 * process we merely can't signal is what would let a caller delete a running
 * browser's lock.
 */
export function isProcessAlive(pid: number): boolean {
  // A non-finite or non-positive pid is never a process: 0 and negatives address
  // process *groups*, which would make kill() answer for something else entirely.
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * The pid out of a Chromium SingletonLock symlink target, which Chromium encodes
 * as `<hostname>-<pid>`. Parsed from the end because hostnames carry hyphens of
 * their own — a container's is typically something like "1a49d95498e1-3513".
 * Returns null for anything that isn't that shape; callers treat "unknown" as
 * no live holder.
 */
export function pidFromSingletonLock(target: string): number | null {
  const m = /^.+-(\d+)$/.exec(target);
  if (!m) return null;
  const pid = Number(m[1]);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}
