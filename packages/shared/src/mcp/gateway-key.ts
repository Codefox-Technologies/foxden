/**
 * The `foxden` gateway's name on the audit rail, in one dependency-free leaf
 * (no jose, no drizzle) so the rail, Fennec's own directive service and Pulse
 * can all match on it. `suite-token.ts` re-exports everything here.
 *
 * The audit rail's `keyRef` for every call that arrived through the `foxden`
 * gateway, on every product: one constant, so a console `key.disable` on it
 * parks the gateway on that box, and Admin's activity reads one name fleet-wide.
 *
 * It is a constant rather than the token's `jti` so a 60-second token never
 * mints a new "key"; `identityRef` is what names the person.
 */
export const SUITE_GATEWAY_KEY_REF = "foxden_gateway";

/**
 * Spellings an earlier release wrote for the same thing. Fennec, Cape and
 * Corsac stamped `suite-gateway` earlier, and every product stamped
 * `codefox_gateway` until the gateway was renamed `foxden` (product owner),
 * so their audit rows, their local disabled-key rows and any
 * directive Admin already queued name it. Never written again; matched for
 * as long as such a row can exist.
 */
export const LEGACY_SUITE_GATEWAY_KEY_REFS: readonly string[] = ["suite-gateway", "codefox_gateway"];

/** True for the gateway's `keyRef` in any spelling it was ever written with. */
export function isSuiteGatewayKeyRef(keyRef: string): boolean {
  return keyRef === SUITE_GATEWAY_KEY_REF || LEGACY_SUITE_GATEWAY_KEY_REFS.includes(keyRef);
}

/**
 * Every `keyRef` a disabled-key row for `keyRef` may be stored under: itself,
 * or for the gateway all of its spellings. A directive state read and a
 * `key.enable` match on this list, so a row parked under the old spelling
 * still parks the gateway, and enabling it under either spelling clears both.
 */
export function keyRefSpellings(keyRef: string): string[] {
  return isSuiteGatewayKeyRef(keyRef) ? [SUITE_GATEWAY_KEY_REF, ...LEGACY_SUITE_GATEWAY_KEY_REFS] : [keyRef];
}

