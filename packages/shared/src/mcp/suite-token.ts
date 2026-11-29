/**
 * The per-call token the `foxden` suite MCP gateway (Admin) presents to a
 * product's own `/api/mcp`, so one sign-in at the gateway reaches every
 * product as the same person.
 *
 * It is the sign-in assertion's twin — same issuer, same Ed25519 keys and
 * JWKS, same claims (`sub`, `orgId`, `app_user_id`, `app_role`, `grants`) —
 * with two differences that keep the classes apart:
 *
 * - **its own `typ`** (`foxden-mcp+jwt`). The sign-in verifier pins `JWT`
 *   and this one pins `foxden-mcp+jwt`, so a sign-in assertion is never an
 *   MCP credential and a gateway token never starts a session.
 * - **a 60-second ceiling and single use**, keyed on `jti` in-process. The
 *   gateway mints one per upstream request; nothing holds one.
 *
 * No new trust: the issuer can already sign anyone into any product.
 */
import { createAssertionClient } from "../assertions/client.ts";
import type { AssertionClaims, AssertionErrorCode } from "../assertions/types.ts";
import type { AppId } from "../contracts/events.ts";

export {
  LEGACY_SUITE_GATEWAY_KEY_REFS,
  SUITE_GATEWAY_KEY_REF,
  isSuiteGatewayKeyRef,
  keyRefSpellings,
} from "./gateway-key.ts";

/** The `typ` the gateway mints, since the gateway was renamed. */
export const SUITE_MCP_TOKEN_TYP = "foxden-mcp+jwt";

/**
 * The `typ` an earlier release minted, renamed with the gateway.
 * Every product's verifier accepts both: the minter flips in the same ship
 * run, but a token minted the moment before is still in flight for its
 * 60-second life, and an Admin process may roll a beat behind its products.
 */
export const LEGACY_SUITE_MCP_TOKEN_TYPS: readonly string[] = ["codefox-mcp+jwt"];

/** Every `typ` a suite token may carry: the one minted now, and the renamed one still in flight. */
export const SUITE_MCP_TOKEN_TYPS: readonly string[] = [SUITE_MCP_TOKEN_TYP, ...LEGACY_SUITE_MCP_TOKEN_TYPS];

export const SUITE_MCP_TOKEN_MAX_SECONDS = 60;

export type SuiteTokenResult =
  | { ok: true; claims: AssertionClaims }
  | { ok: false; code: AssertionErrorCode | "replayed" };

/** A JWS rather than a product key: three base64url segments with a JSON header. */
export function looksLikeSuiteToken(bearer: string): boolean {
  return /^eyJ[\w-]*\.[\w-]+\.[\w-]+$/.test(bearer);
}

export function createSuiteTokenVerifier(opts: {
  issuer: string;
  appId: AppId;
  fetchImpl?: typeof fetch;
  clock?: () => Date;
}) {
  const clock = opts.clock ?? (() => new Date());
  const client = createAssertionClient({ ...opts, typ: SUITE_MCP_TOKEN_TYPS });
  /** jti → exp (epoch seconds). Pruned on every verify; bounded by the 60 s ceiling. */
  const seen = new Map<string, number>();

  return async function verifySuiteToken(bearer: string): Promise<SuiteTokenResult> {
    const result = await client.verify(bearer);
    if (!result.ok) return result;
    const { claims } = result;
    if (claims.exp - claims.iat > SUITE_MCP_TOKEN_MAX_SECONDS) {
      return { ok: false, code: "lifetime_too_long" };
    }
    const now = Math.floor(clock().getTime() / 1000);
    for (const [jti, exp] of seen) if (exp < now - 120) seen.delete(jti);
    if (seen.has(claims.jti)) return { ok: false, code: "replayed" };
    seen.set(claims.jti, claims.exp);
    return { ok: true, claims };
  };
}

export type SuiteTokenVerifier = ReturnType<typeof createSuiteTokenVerifier>;

/** `CODEFOX_AUTH_ISSUER` as the verifier pins it: trimmed, no trailing slash, blank is null. */
export function normaliseSuiteIssuer(raw: string | null | undefined): string | null {
  const issuer = raw?.trim().replace(/\/+$/, "");
  return issuer ? issuer : null;
}

export type SuiteAuthResult =
  | { ok: true; appUserId: string; claims: AssertionClaims }
  | { ok: false; code: AssertionErrorCode | "replayed" | "no_issuer" | "no_app_user_id" };

/**
 * A product's acceptance of the gateway token, minus the one part that is the
 * product's: which local user an `app_user_id` is.
 *
 * It owns the verifier cache. One verifier per process (per issuer) holds the
 * JWKS cache and the replay set, so a fresh one per request would refetch keys
 * and forget every `jti` it saw; a changed issuer (a reconfigured box, a test)
 * gets its own. `authenticate` refuses with no issuer, a bad or replayed token,
 * or a token without `app_user_id`, and otherwise hands back that id. The
 * product then looks the user up **by that id only, never by email** (a person
 * or an agent identity alike) and decides what they may do.
 */
export function createSuiteAuth(opts: {
  appId: AppId;
  /** `CODEFOX_AUTH_ISSUER`, read on every call; null, blank or unset is "off". */
  issuer: () => string | null | undefined;
  fetchImpl?: typeof fetch;
  clock?: () => Date;
}) {
  let cached: { issuer: string; verify: SuiteTokenVerifier } | null = null;

  /** The process's verifier for `rawIssuer` (default: the configured one), or null with none. */
  function verifier(rawIssuer: string | null | undefined = opts.issuer()): SuiteTokenVerifier | null {
    const issuer = normaliseSuiteIssuer(rawIssuer);
    if (!issuer) return null;
    if (cached?.issuer !== issuer) {
      cached = {
        issuer,
        verify: createSuiteTokenVerifier({ issuer, appId: opts.appId, fetchImpl: opts.fetchImpl, clock: opts.clock }),
      };
    }
    return cached.verify;
  }

  /** The token's `app_user_id`, or why not. `verify` defaults to `verifier()`; null means no issuer. */
  async function authenticate(
    token: string,
    verify: SuiteTokenVerifier | null = verifier(),
  ): Promise<SuiteAuthResult> {
    if (!verify) return { ok: false, code: "no_issuer" };
    const result = await verify(token);
    if (!result.ok) return result;
    const appUserId = result.claims.app_user_id;
    if (!appUserId) return { ok: false, code: "no_app_user_id" };
    return { ok: true, appUserId, claims: result.claims };
  }

  return { looksLikeSuiteToken, verifier, authenticate };
}

/** Every reason a gateway token is refused before the product's own user lookup gets a say. */
export type SuiteRefusalCode = Exclude<SuiteAuthResult, { ok: true }>["code"];

/**
 * `createSuiteAuth` plus the half every product then wrote for itself: verify
 * the token, take the `app_user_id` it names, find that local user (by id
 * only, never by email), refuse the ones not allowed to act, and hand back
 * whatever key-shaped actor the product's tools already run as.
 *
 * What the factory owns: the verifier and its cache, the refusal path (null on
 * a bad, replayed or issuer-less token, and on an `app_user_id` that is absent
 * or names nobody active), and the order those happen in. What stays the
 * product's, as the two callbacks:
 *
 * - `findActiveUser` is the lookup, **by that id only** — a uuid guard, an
 *   `active`/`deactivated` filter, an access-feed decision, whatever the
 *   product's own key path checks. Null refuses.
 * - `toActor` builds the actor the rest of the product already understands —
 *   an `ApiKeyRow`, a caller, a user — stamping it with
 *   `SUITE_GATEWAY_KEY_REF` where its shape carries a key id.
 *
 * A product whose lookup wants a per-call handle (a request-scoped database)
 * passes it as `resolve`'s third argument; it reaches both callbacks as `ctx`.
 */
export function createSuiteUserAuth<User, Actor, Ctx = undefined>(opts: {
  appId: AppId;
  /** `CODEFOX_AUTH_ISSUER`, read on every call; null, blank or unset is "off". */
  issuer: () => string | null | undefined;
  /** The local user the token's `app_user_id` names, or null when it names nobody the product would let act. */
  findActiveUser: (appUserId: string, ctx: Ctx) => Promise<User | null>;
  /** The key-shaped actor that user acts as: the product's own row, stamped with `SUITE_GATEWAY_KEY_REF` where it carries a key id. */
  toActor: (user: User, claims: AssertionClaims, ctx: Ctx) => Actor;
  /** Called with the refusal code before null is returned; a product that logs its refusals passes its logger. */
  onRefuse?: (code: SuiteRefusalCode) => void;
  fetchImpl?: typeof fetch;
  clock?: () => Date;
}) {
  const suite = createSuiteAuth({ appId: opts.appId, issuer: opts.issuer, fetchImpl: opts.fetchImpl, clock: opts.clock });

  return {
    looksLikeSuiteToken,
    /** The process's verifier, or null with no issuer (the shared kit's cache). */
    verifier: suite.verifier,
    /**
     * The actor a gateway token's user acts as, or null on every refusal. The
     * reason is `onRefuse`'s to report, never the caller's to answer: every
     * product answers all of them with its one 401.
     */
    async resolve(
      token: string,
      verify: SuiteTokenVerifier | null = suite.verifier(),
      ctx?: Ctx,
    ): Promise<Actor | null> {
      const result = await suite.authenticate(token, verify);
      if (!result.ok) {
        opts.onRefuse?.(result.code);
        return null;
      }
      const user = await opts.findActiveUser(result.appUserId, ctx as Ctx);
      if (!user) return null;
      return opts.toActor(user, result.claims, ctx as Ctx);
    },
  };
}
