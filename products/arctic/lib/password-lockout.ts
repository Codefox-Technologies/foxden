/** In memory: Arctic runs one app container, and an attacker cannot make it restart. */
import { PasswordLockout } from "@codefox/shared/auth/password-lockout.ts";
import { clientIp as readClientIp } from "@codefox/shared/http/client-ip.ts";

export { PasswordLockout } from "@codefox/shared/auth/password-lockout.ts";

export const passwordLockout = new PasswordLockout();

/**
 * The last `X-Forwarded-For` hop, which the box's own proxy appended: anything before it is what the client
 * claimed. Then `X-Real-IP`, then a constant.
 */
export function clientIp(headers: { get(name: string): string | null }): string {
  return readClientIp(headers, { hop: "last", realIp: "fallback" }) ?? "unknown";
}
