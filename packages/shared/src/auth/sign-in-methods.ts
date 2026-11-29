/**
 * Which doors a product's sign-in page draws — decided once for the suite.
 *
 * **The rule.** When a deployment is connected to Codefox Admin
 * (`CODEFOX_AUTH_ISSUER` set), "Sign in with Codefox" is the one federated door:
 * Admin is where Google, Microsoft and the email link live, where grants are
 * checked, and where a person is switched off for every product at once. A
 * product that also drew its own Google or Microsoft button would be a second
 * way in that skips all three. So the direct providers go dark under Codefox.
 *
 * When it is *not* connected — a standalone Arctic, a self-hosted Corsac — the
 * product's own direct providers are the federated door, exactly as before.
 * Nothing about standalone deployments changes: an apex or an upgrade never
 * turns a door off that the operator did not.
 *
 * **Password stays.** A local password is the break-glass door that keeps a
 * product usable when Admin is down (invariant 1 in
 * `products/admin/apps/auth/AGENTS.md`: Admin is never on a product's
 * per-request path, and an outage there must never lock anyone out). It is
 * drawn wherever the product has passwords at all.
 *
 * `keepDirectProviders` is the one rollback lever (Arctic's
 * `AUTH_LEGACY_PROVIDERS=keep`): during a cut-over, an operator can keep the
 * direct buttons beside Codefox until everyone has a grant.
 */

export interface SignInCapabilities {
  /** `CODEFOX_AUTH_ISSUER` (and whatever else the product needs for the RP leg) is set. */
  codefox: boolean;
  /** The product's own Google client is configured. */
  google?: boolean;
  /** The product's own Microsoft Entra client is configured. */
  entra?: boolean;
  /** Any other direct OIDC provider the product carries (Arctic's generic OIDC door). */
  otherDirect?: boolean;
  /** The product has local passwords at all. */
  password?: boolean;
  /** Keep direct providers beside Codefox (rollback window only). */
  keepDirectProviders?: boolean;
}

export interface SignInMethods {
  codefox: boolean;
  google: boolean;
  entra: boolean;
  otherDirect: boolean;
  password: boolean;
}

export function signInMethods(c: SignInCapabilities): SignInMethods {
  const direct = !c.codefox || c.keepDirectProviders === true;
  return {
    codefox: c.codefox,
    google: direct && c.google === true,
    entra: direct && c.entra === true,
    otherDirect: direct && c.otherDirect === true,
    password: c.password === true,
  };
}

/**
 * What the Codefox door is called on a sign-in screen: the company running this instance.
 * Self-hosted, a person signs in to their own company's Admin, so "Codefox" names nobody they
 * know. No name set, it names the kind of door. A translated product (Fennec) places this in its
 * own sentence; the rest draw {@link operatorDoorLabel}.
 */
export function operatorDoorName(operator: string | null | undefined): string {
  return operator?.trim() || "single sign-on";
}

/** The button itself. */
export function operatorDoorLabel(operator: string | null | undefined): string {
  return `Continue with ${operatorDoorName(operator)}`;
}

/** True when at least one federated door is drawn — the page's "or" divider and copy key off it. */
export function hasFederatedSignIn(m: SignInMethods): boolean {
  return m.codefox || m.google || m.entra || m.otherDirect;
}
