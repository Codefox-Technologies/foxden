/**
 * Chromium's and Xvfb's locks may be cleared only once their owner is gone: deleting a live one corrupts the
 * profile, or puts a second X server on a display in use.
 */

/**
 * Signal 0 only checks. ESRCH means dead; EPERM means alive but owned by another user, and must read as alive,
 * or a caller would delete a running browser's lock.
 */
export function isProcessAlive(pid: number): boolean {
  // 0 and negatives address process groups, so kill() would answer for something else.
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * The target is `<hostname>-<pid>`, read from the end because hostnames contain hyphens. Null for any other
 * shape, which callers treat as no live holder.
 */
export function pidFromSingletonLock(target: string): number | null {
  const m = /^.+-(\d+)$/.exec(target);
  if (!m) return null;
  const pid = Number(m[1]);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}
