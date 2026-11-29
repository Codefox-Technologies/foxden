import { newToken, sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { createCapabilityTokens } from "@codefox/shared/crypto/capability-token.ts";
import { env } from "@/lib/config/env";

export function mintToken(): { token: string; hash: string } { const token = newToken(); return { token, hash: sha256Hex(token) }; }
export function hashToken(token: string): string { return sha256Hex(token); }

/**
 * Deterministic rights token for a response — derived from its id, never
 * stored in plaintext (spec §4: only `sha256Hex(token)` lands in
 * `rights_token_hash`). Same responseId + rotation always yields the same
 * token, so an idempotent repeat or a lost-race read-back can recompute it
 * instead of reading it back from storage.
 *
 * `rotation` is fixed at 0 in Plan 1; Plan 5 adds a `rights_rotation` column
 * so an edit can rotate the link (invalidating the previous one) without
 * touching the response row's id.
 */
const rightsTokens = createCapabilityTokens({ secret: () => env().APP_SECRET, namespace: "rights" });

export function deriveRightsToken(responseId: string, rotation = 0): string {
  return rightsTokens.mint([responseId, rotation]);
}

/** The respondent-facing rights URL for a token — submit returns it; an edit returns the rotated one. */
export function rightsUrlFor(token: string): string {
  return `${env().FORMS_ORIGIN}/rights/${token}`;
}
