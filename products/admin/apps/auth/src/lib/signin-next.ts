import { resolveConsentScope } from "@/modules/mcp-oauth/service";

/**
 * Does this sign-in resume a flow that any identity may use, rather than the
 * console itself?
 *
 * Three such flows exist, and each applies its own gate after sign-in:
 *
 *  - `/api/authorize` — a product logging a person in through the suite IdP
 *    (the product's grant is checked at issuance);
 *  - `/oauth/authorize`: connecting the `codefox` MCP gateway (any live app
 *    grant, checked on the consent screen and again at the token endpoint);
 *    every consent there is the gateway's;
 *  - `/connections` — a person's own MCP keys, listed and revoked by them.
 *
 * Everything else goes through the console's `management`-gated sign-in, unchanged.
 * Pure: `next` has already been through `safeReturnPath`.
 */
export function isIdentitySignInNext(next: string | null | undefined): boolean {
  if (!next) return false;
  if (next.startsWith("/api/authorize")) return true;
  if (next === "/connections") return true;
  // The profile page is everyone's: a person with no console access edits their own name and photo there, and an
  // invitation's sign-in lands on its Access tab, which opens the products they were given.
  if (next === "/profile" || next.startsWith("/profile?") || next === "/profile/access") return true;
  let url: URL;
  try {
    url = new URL(next, "http://local.invalid");
  } catch {
    return false;
  }
  if (url.pathname !== "/oauth/authorize") return false;
  return (
    resolveConsentScope({
      scope: url.searchParams.get("scope"),
      resource: url.searchParams.get("resource"),
    }) === "suite"
  );
}
