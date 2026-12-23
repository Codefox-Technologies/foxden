/**
 * Under Codefox the direct Google and Microsoft doors go dark: a second way in would skip Admin's grants and its
 * switch-off. Not connected, the product's own providers are the door, and an upgrade never turns one off.
 * The password door stays wherever the product has passwords: an Admin outage must never lock anyone out.
 * `keepDirectProviders` is the rollback lever during a cut-over.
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
 * The company running this instance: "Codefox" would name nobody a self-hosted person knows. With no name set, the
 * kind of door.
 */
export function operatorDoorName(operator: string | null | undefined): string {
  return operator?.trim() || "single sign-on";
}

export function operatorDoorLabel(operator: string | null | undefined): string {
  return `Continue with ${operatorDoorName(operator)}`;
}

/** True when at least one federated door is drawn — the page's "or" divider and copy key off it. */
export function hasFederatedSignIn(m: SignInMethods): boolean {
  return m.codefox || m.google || m.entra || m.otherDirect;
}
