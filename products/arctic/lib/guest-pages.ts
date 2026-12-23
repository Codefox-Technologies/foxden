/**
 * Pages for someone with no account. proxy.ts lets them through without a sign-in, so nothing about the
 * install (its version, its updates) belongs on them.
 */
export function isGuestPage(pathname: string): boolean {
  return /^\/(b|s)(\/|$)/.test(pathname);
}
