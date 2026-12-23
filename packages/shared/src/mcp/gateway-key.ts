/**
 * The audit rail's `keyRef` for every call through the `foxden` gateway: one constant, so a console `key.disable`
 * on it parks the gateway. Not the token's `jti`, or a 60-second token would mint a new "key" each time;
 * `identityRef` names the person. Dependency-free (no jose, no drizzle).
 */
export const SUITE_GATEWAY_KEY_REF = "foxden_gateway";

/**
 * Earlier spellings, still in audit rows, disabled-key rows and queued directives. Never written again; matched
 * for as long as such a row can exist.
 */
export const LEGACY_SUITE_GATEWAY_KEY_REFS: readonly string[] = ["suite-gateway", "codefox_gateway"];

/** True for the gateway's `keyRef` in any spelling it was ever written with. */
export function isSuiteGatewayKeyRef(keyRef: string): boolean {
  return keyRef === SUITE_GATEWAY_KEY_REF || LEGACY_SUITE_GATEWAY_KEY_REFS.includes(keyRef);
}

/**
 * Every `keyRef` a disabled-key row may be stored under: itself, or all of the gateway's spellings. A state read
 * and a `key.enable` match on this, so a row under the old spelling still parks the gateway.
 */
export function keyRefSpellings(keyRef: string): string[] {
  return isSuiteGatewayKeyRef(keyRef) ? [SUITE_GATEWAY_KEY_REF, ...LEGACY_SUITE_GATEWAY_KEY_REFS] : [keyRef];
}

