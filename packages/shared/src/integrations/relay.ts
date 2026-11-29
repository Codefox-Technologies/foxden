/**
 * One provider callback for the whole suite: Admin's.
 *
 * Google and Microsoft want every redirect URI registered by hand, byte for byte,
 * on the client, so a callback on each product's own origin is one more console
 * entry per product and one more to fix on every domain move. When a product is
 * connected to Admin, its provider flows ask the provider to return to
 * `<Admin>/api/oauth/relay` instead, which is registered once. The product puts a
 * route key in front of its own state (`fennec.google~<state>`); Admin's relay looks
 * the product up by that key in its own configuration, strips the prefix and sends
 * the browser on to the product's real callback with everything else untouched, so
 * the product's callback, its state cookie and its checks do not change.
 *
 * The destination is never read from the request: the key names a row in
 * `RELAY_ROUTES` and an app, and the origin comes from `originFor`. A forged state
 * can pick only among the suite's own callbacks.
 *
 * Alone (no Admin) a product keeps its own redirect URI and nothing is wrapped.
 * Dependency-free, like the rest of this module.
 */
import { originFor } from "../apps/registry.ts";
import type { AppId } from "../contracts/events.ts";

/** A product's parsed env: only the string keys below are read, so a product
 *  whose schema also holds booleans or numbers (Corsac's TSA_ENABLED) passes it as is. */
type Env = Record<string, unknown>;
const strings = (env: Env) => env as Record<string, string | undefined>;

/** Admin's own sign-in callbacks, already registered on the provider clients: the relay rides on them, so nothing new is registered. */
export const RELAY_CALLBACKS = { google: "/api/auth/google/callback", entra: "/api/auth/entra/callback" } as const;
const SEPARATOR = "~";

/** Route key to the product's own callback path, and which of Admin's callbacks the provider returns to. Add a row for a new provider flow. */
export const RELAY_ROUTES = {
  "fennec.google": { app: "fennec", provider: "google", path: "/api/integrations/google/callback" },
  "fennec.entra": { app: "fennec", provider: "entra", path: "/api/auth/entra/callback" },
  "fennec.microsoft": { app: "fennec", provider: "entra", path: "/api/integrations/microsoft/callback" },
  "corsac.google": { app: "corsac", provider: "google", path: "/api/auth/google/callback" },
  "recall.calendar-google": { app: "recall", provider: "google", path: "/api/calendar/callback" },
  "recall.calendar-microsoft": { app: "recall", provider: "entra", path: "/api/calendar/callback" },
} as const satisfies Record<string, { app: AppId; provider: keyof typeof RELAY_CALLBACKS; path: string }>;

export type RelayRoute = keyof typeof RELAY_ROUTES;

/** The redirect URI for this flow: Admin's own callback for the provider when connected (the same test as `centralDirectory`), else the product's own. */
export function relayRedirectUri(env: Env, route: RelayRoute, ownUri: string): string {
  if (!strings(env).CODEFOX_AUTH_ISSUER?.trim()) return ownUri;
  const origin = originFor("management", strings(env));
  return origin ? `${origin}${RELAY_CALLBACKS[RELAY_ROUTES[route].provider]}` : ownUri;
}

/** Put the route key on an authorize URL's state, only when that URL returns to Admin's callback (never for a product's own). */
export function relayAuthorizeUrl(env: Env, route: RelayRoute, url: string): string {
  const u = new URL(url);
  const state = u.searchParams.get("state");
  const viaAdmin = relayRedirectUri(env, route, "");
  if (!state || !viaAdmin || u.searchParams.get("redirect_uri") !== viaAdmin) return url;
  u.searchParams.set("state", `${route}${SEPARATOR}${state}`);
  return u.toString();
}

/** Admin's side: where a returned `state` is sent on to, and the state to hand over. Null for anything unknown. */
export function relayTarget(env: Env, wrapped: string | null): { url: string; state: string } | null {
  if (!wrapped) return null;
  const cut = wrapped.indexOf(SEPARATOR);
  if (cut < 1) return null;
  const key = wrapped.slice(0, cut);
  if (!Object.prototype.hasOwnProperty.call(RELAY_ROUTES, key)) return null;
  const route = RELAY_ROUTES[key as RelayRoute];
  const origin = originFor(route.app, strings(env));
  return origin ? { url: `${origin}${route.path}`, state: wrapped.slice(cut + 1) } : null;
}

/** Admin's callbacks call this first: the product to forward a relayed return to, or null when the state is Admin's own. */
export function relayForward(env: Env, requestUrl: string): URL | null {
  const incoming = new URL(requestUrl).searchParams;
  const target = relayTarget(env, incoming.get("state"));
  if (!target) return null;
  const out = new URL(target.url);
  for (const [key, value] of incoming) out.searchParams.set(key, value);
  out.searchParams.set("state", target.state);
  return out;
}
