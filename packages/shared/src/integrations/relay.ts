/**
 * One registered provider callback: Admin's. A connected product puts a route key in front of its state
 * (`fennec.google~<state>`), and Admin sends the browser on to the product's real callback with everything else
 * untouched.
 * The destination is never read from the request: the key names a row in `RELAY_ROUTES`, and the origin comes from
 * `originFor`, so a forged state can pick only among the suite's own callbacks.
 * Hosted by Codefox, `CODEFOX_OAUTH_RELAY` names the portal, and the state gains the customer's label
 * (`acme!fennec.google~<state>`). Google only. Alone, a product keeps its own redirect URI. Dependency-free.
 */
import { originFor } from "../apps/registry.ts";
import type { AppId } from "../contracts/events.ts";

/** A parsed env that may also hold booleans or numbers: only string keys are read. */
type Env = Record<string, unknown>;
const strings = (env: Env) => env as Record<string, string | undefined>;

/** Admin's own sign-in callbacks, already registered on the provider clients: the relay rides on them, so nothing new is registered. */
export const RELAY_CALLBACKS = { google: "/api/auth/google/callback", entra: "/api/auth/entra/callback" } as const;
const SEPARATOR = "~";
const HOSTED = "!";
/** One DNS label, so it can only ever name a host directly under the root. */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Route key to the product's callback path, and which of Admin's callbacks the provider returns to. */
export const RELAY_ROUTES = {
  "fennec.google": { app: "fennec", provider: "google", path: "/api/integrations/google/callback" },
  "fennec.entra": { app: "fennec", provider: "entra", path: "/api/auth/entra/callback" },
  "fennec.microsoft": { app: "fennec", provider: "entra", path: "/api/integrations/microsoft/callback" },
  "corsac.google": { app: "corsac", provider: "google", path: "/api/auth/google/callback" },
  "recall.calendar-google": { app: "recall", provider: "google", path: "/api/calendar/callback" },
  "recall.calendar-microsoft": { app: "recall", provider: "entra", path: "/api/calendar/callback" },
  "growth.outreach-google": { app: "growth", provider: "google", path: "/api/outbound/connect/google/callback" },
  "growth.outreach-microsoft": { app: "growth", provider: "entra", path: "/api/outbound/connect/microsoft/callback" },
} as const satisfies Record<string, { app: AppId; provider: keyof typeof RELAY_CALLBACKS; path: string }>;

export type RelayRoute = keyof typeof RELAY_ROUTES;

/** Admin's callback when connected (the same test as `centralDirectory`), else the product's own. */
export function relayRedirectUri(env: Env, route: RelayRoute, ownUri: string): string {
  if (!strings(env).CODEFOX_AUTH_ISSUER?.trim()) return ownUri;
  const origin = hostedRelay(env, route)?.portal ?? originFor("management", strings(env));
  return origin ? `${origin}${RELAY_CALLBACKS[RELAY_ROUTES[route].provider]}` : ownUri;
}

/**
 * The portal and this customer's label on a hosted Foxden; else null. The label is the first of the shared apex,
 * which stays when the customer moves to their own domain: Admin's host may then be `admin.acme.com`, whose second
 * label names nobody, or another customer. Without an apex it is read off Admin's host.
 */
function hostedRelay(env: Env, route: RelayRoute): { portal: string; label: string } | null {
  const portal = strings(env).CODEFOX_OAUTH_RELAY?.trim();
  if (!portal || RELAY_ROUTES[route].provider !== "google") return null;
  const apex = strings(env).CODEFOX_APEX?.trim();
  const admin = originFor("management", apex ? { CODEFOX_APEX: apex } : strings(env));
  const label = admin ? new URL(admin).hostname.split(".")[1] : undefined;
  return label && LABEL.test(label) ? { portal, label } : null;
}

/** Put the route key on an authorize URL's state, only when that URL returns to the relay's callback (never for a product's own). */
export function relayAuthorizeUrl(env: Env, route: RelayRoute, url: string): string {
  const u = new URL(url);
  const state = u.searchParams.get("state");
  const viaAdmin = relayRedirectUri(env, route, "");
  if (!state || !viaAdmin || u.searchParams.get("redirect_uri") !== viaAdmin) return url;
  const hosted = hostedRelay(env, route);
  u.searchParams.set("state", `${hosted ? `${hosted.label}${HOSTED}` : ""}${route}${SEPARATOR}${state}`);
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

/**
 * The portal's side; null when the state is the portal's own sign-in. `root` is the portal's configuration and the
 * label one DNS label, so a forged state reaches only a customer's Admin, which forwards nothing but its own
 * routes.
 */
export function hostedForward(root: string | undefined, requestUrl: string): URL | null {
  const incoming = new URL(requestUrl).searchParams;
  const state = incoming.get("state") ?? "";
  const cut = state.indexOf(HOSTED);
  const label = state.slice(0, Math.max(cut, 0));
  const inner = state.slice(cut + 1);
  const key = inner.slice(0, Math.max(inner.indexOf(SEPARATOR), 0));
  if (!root || !LABEL.test(label) || !Object.prototype.hasOwnProperty.call(RELAY_ROUTES, key)) return null;
  if (RELAY_ROUTES[key as RelayRoute].provider !== "google") return null;
  const out = new URL(`https://admin.${label}.${root}${RELAY_CALLBACKS.google}`);
  for (const [k, value] of incoming) out.searchParams.set(k, value);
  out.searchParams.set("state", inner);
  return out;
}
