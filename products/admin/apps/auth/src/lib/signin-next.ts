import { resolveConsentScope } from "@/modules/mcp-oauth/service";

/**
 * Does this sign-in resume a flow that any identity may use, rather than the
 * console itself?
 *
 * Each of these applies its own gate after sign-in:
 *
 *  - `/api/authorize`: a product logging a person in through the suite IdP
 *    (the product's grant is checked at issuance);
 *  - `/oauth/authorize`: connecting the `foxden` MCP gateway (any live app
 *    grant, checked on the consent screen and again at the token endpoint);
 *  - `/connections`: a person's own MCP keys, listed and revoked by them;
 *  - `/profile`: a person's own name, photo, products and notification choices;
 *  - `/today`: a person's own day across the products they use;
 *  - `/device`: signing a CLI in, which any identity may approve.
 *  - `/waiting`: what a person's own assistants want to send outside, for them to approve.
 *
 * Everything else goes through the console's `management`-gated sign-in, unchanged.
 * Pure: `next` has already been through `safeReturnPath`.
 */
export function isIdentitySignInNext(next: string | null | undefined): boolean {
  if (!next) return false;
  if (next === "/api/authorize" || next.startsWith("/api/authorize?")) return true;
  if (next === "/connections" || next === "/today") return true;
  // The profile page is everyone's: a person with no console access edits their own name and photo there, and an
  // invitation's sign-in lands on it, because it opens the products they were given. `/profile/access` was that
  // landing until it became part of the page: a sign-in link already sent still names it, and it redirects.
  if (next === "/profile" || next.startsWith("/profile?") || next === "/profile/notifications" || next.startsWith("/profile/notifications?") || next === "/profile/access") return true;
  let url: URL;
  try {
    url = new URL(next, "http://local.invalid");
  } catch {
    return false;
  }
  if (url.pathname === "/device" || url.pathname === "/waiting") return true;
  if (url.pathname !== "/oauth/authorize") return false;
  return (
    resolveConsentScope({
      scope: url.searchParams.get("scope"),
      resource: url.searchParams.get("resource"),
    }) === "suite"
  );
}
