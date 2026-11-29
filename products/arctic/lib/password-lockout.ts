/**
 * Failed-password lockout for the built-in sign-in door. The lockout is the
 * suite's (`@codefox/shared/auth/password-lockout`, lifted from here in Nov
 * 2026 so every password door has it); Arctic keeps the process's one table
 * and its own reading of the caller's address.
 *
 * In memory, per process: Arctic runs one app container and already
 * rate-limits these routes in memory, so a restart that forgets the counts
 * costs an attacker a restart they cannot trigger.
 */
import { PasswordLockout } from "@codefox/shared/auth/password-lockout.ts";
import { clientIp as readClientIp } from "@codefox/shared/http/client-ip.ts";

export { PasswordLockout } from "@codefox/shared/auth/password-lockout.ts";

/** The process's one lockout table. */
export const passwordLockout = new PasswordLockout();

/**
 * The caller's address as the box's own proxy saw it: the LAST
 * `X-Forwarded-For` hop, which is the one Caddy or nginx appended (anything
 * before it is whatever the client claimed). Falls back to `X-Real-IP`, then
 * a constant; the per-address and per-IP limits still hold without it.
 */
export function clientIp(headers: { get(name: string): string | null }): string {
  return readClientIp(headers, { hop: "last", realIp: "fallback" }) ?? "unknown";
}
