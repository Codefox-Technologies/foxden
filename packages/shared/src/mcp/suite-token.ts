/**
 * The per-call token the `foxden` gateway presents to a product's tool endpoint. Same issuer, keys and claims as
 * the sign-in assertion, kept apart by its own `typ` (so neither is ever accepted as the other), a 60-second
 * ceiling and single use on `jti`, in process.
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

/** The `typ` the gateway mints. */
export const SUITE_MCP_TOKEN_TYP = "foxden-mcp+jwt";

/**
 * The earlier `typ`, accepted by every product's verifier. A self-hosted box can update its products while its
 * Admin stays on an older build, and every gateway call would otherwise be refused. Remove it only once the public
 * release notes have told operators to update Admin first.
 */
export const LEGACY_SUITE_MCP_TOKEN_TYPS: readonly string[] = ["codefox-mcp+jwt"];

/** The one minted now, and the older one. */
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
 * Owns the verifier cache, one per issuer for the process: a fresh one per request would refetch keys and forget
 * every `jti` it saw. The product then looks the user up **by the returned id only, never by email**, and decides
 * what they may do.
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
 * `createSuiteAuth` plus the user lookup. `findActiveUser` finds the user by that id only, with every check the
 * product's own key path makes; null refuses. `toActor` builds the actor the product's tools run as, stamped with
 * `SUITE_GATEWAY_KEY_REF` where it carries a key id. `resolve`'s third argument reaches both as `ctx`.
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
     * Null on every refusal. The reason is `onRefuse`'s to report, never the caller's to answer: answer all of them
     * with one 401.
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
