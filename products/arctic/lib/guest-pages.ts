/**
 * Pages made for someone with no account: a booking link (/b/<slug>), its cancel page
 * (/b/cancel/<token>) and a shared meeting (/s/<token>). proxy.ts lets them through without a
 * sign-in; nothing about the install (its version, its updates) belongs on them.
 */
export function isGuestPage(pathname: string): boolean {
  return /^\/(b|s)(\/|$)/.test(pathname);
}
