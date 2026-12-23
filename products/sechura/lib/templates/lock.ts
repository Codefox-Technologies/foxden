import { DomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { pgClient } from "@/lib/db/client";
import { pgCode } from "@/lib/db/tx";

/**
 * One change to a template install at a time: a session advisory lock on a connection reserved for as long
 * as it runs, since an install spans several transactions. A second waits up to LOCK_WAIT, then is refused
 * as busy.
 */
export const LOCK_WAIT = "60s";
/** "MT". The second key is the install id's hash (a collision only serialises two installs). */
const CLASS = 0x4d54;

export async function withInstallLock<T>(installId: Id, fn: () => Promise<T>): Promise<T> {
  const conn = await pgClient().reserve();
  try {
    await conn.unsafe(`SET lock_timeout = '${LOCK_WAIT}'`);
    try {
      await conn`SELECT pg_advisory_lock(${CLASS}, hashtext(${installId}))`;
    } catch (e) {
      if (pgCode(e) !== "55P03") throw e;
      throw new DomainError("validation", "Another change to this template install is running. Try again in a moment.", { code: "install_busy", retryable: true });
    }
    try {
      return await fn();
    } finally {
      await conn`SELECT pg_advisory_unlock(${CLASS}, hashtext(${installId}))`.catch(() => {});
    }
  } finally {
    await conn.unsafe("RESET lock_timeout").catch(() => {});
    conn.release();
  }
}
