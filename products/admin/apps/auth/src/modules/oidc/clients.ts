import { and, eq, isNull } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { encryptSecret, generateToken } from "@/common/crypto";
import { env, type Env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { oauthClients } from "@/db/schema";

/**
 * The registered consuming apps of the identity provider.
 *
 * A registered client is what turns "admin *can* issue assertions" into "admin
 * issues assertions **for this exact app, back to these exact URIs**". Until a
 * row exists here, `/api/authorize` refuses every request as `unknown_client` —
 * which is the flag-off: the whole issuer path is inert on a fresh deploy until
 * a client is seeded, exactly as `oauth_clients` being empty in production means
 * today.
 */

export interface OauthClientRow {
  id: string;
  app: AppId;
  redirectUris: string[];
}

/**
 * One entry per app that delegates login to admin.
 *
 * **Seeded, not hand-registered.** Registration is deterministic estate
 * topology — an app id, the app it mints for, and its one callback URL — so it
 * lives in code and is applied idempotently on boot rather than being a SQL
 * step an operator runs (and forgets) per environment. New apps join by cutting
 * over: add the row here, and the client exists the moment admin next serves an
 * authorize request for it.
 *
 * The callback path is `/api/auth/codefox/callback` on the consumer's own
 * origin — the endpoint that redeems the code and mints the app's own session.
 * It is a different path from the app's legacy `/api/auth/google/callback`, so
 * the two can coexist during a rollback window.
 *
 * **The origin is this deployment's, not ours.** It comes from the same
 * `*_ORIGIN` variables the console's mirror and switcher read (filled from
 * `CODEFOX_APEX` when a deployment names none individually), so a box that
 * `foxden init` put on `crm.acme.io` registers `crm.acme.io` — not
 * `crm.codefox.ai`, which no request from that box will ever send. A product
 * whose origin is unset is not registered at all: an unregistered client is
 * `unknown_client`, the same fail-closed flag-off an empty registry always was.
 *
 * Pulse is not a Next app, but its API is served under `/api` on its own
 * origin and its relying-party leg is a better-auth plugin at exactly
 * `/api/auth/codefox/callback` (products/pulse/apps/api/src/auth/
 * codefox-sign-in.ts), so it follows the same convention. `PULSE_ORIGIN` here
 * must equal Pulse's `APP_ORIGIN`.
 *
 * Culpeo (`communications`) is a Next app on the same convention. Its grant is
 * not home-org-only, so a client org's people can be issued for it.
 *
 * Cape is too, with one wrinkle: its callback is on Cape's *operator* origin
 * (its `CAPE_CONSOLE_ORIGIN` when the console has its own, else its
 * `BASE_URL`), so `CAPE_ORIGIN` here must name that origin. With one Cape
 * origin — calls.<apex>, as on our box — the two are the same.
 *
 * Library is a Next app on the same convention, at library.<apex> like the
 * rest (or wherever `LIBRARY_ORIGIN` names).
 */
const ESTATE_CLIENTS: ReadonlyArray<{ id: string; app: AppId; name: string; origin: (e: Env) => string | undefined }> = [
  { id: "pampas", app: "pampas", name: "Codefox Forms", origin: (e) => e.PAMPAS_ORIGIN },
  { id: "corsac", app: "corsac", name: "Corsac Sign", origin: (e) => e.CORSAC_ORIGIN },
  { id: "fennec", app: "fennec", name: "Fennec CRM", origin: (e) => e.FENNEC_ORIGIN },
  { id: "recall", app: "recall", name: "Arctic", origin: (e) => e.RECALL_ORIGIN },
  { id: "pulse", app: "pulse", name: "Pulse", origin: (e) => e.PULSE_ORIGIN },
  { id: "communications", app: "communications", name: "Culpeo", origin: (e) => e.COMMUNICATIONS_ORIGIN },
  { id: "cape", app: "cape", name: "Cape Calls", origin: (e) => e.CAPE_ORIGIN },
  { id: "library", app: "library", name: "Vulpes Library", origin: (e) => e.LIBRARY_ORIGIN },
];

export interface EstateClient {
  id: string;
  app: AppId;
  name: string;
  redirectUris: string[];
}

/** The clients this deployment registers: every estate app whose origin is set. */
export function estateClients(
  e: Pick<
    Env,
    | "PAMPAS_ORIGIN"
    | "CORSAC_ORIGIN"
    | "FENNEC_ORIGIN"
    | "RECALL_ORIGIN"
    | "PULSE_ORIGIN"
    | "COMMUNICATIONS_ORIGIN"
    | "CAPE_ORIGIN"
    | "LIBRARY_ORIGIN"
  > = env(),
): EstateClient[] {
  return ESTATE_CLIENTS.flatMap(({ origin, ...client }) => {
    const base = origin(e as Env)?.replace(/\/+$/, "");
    return base ? [{ ...client, redirectUris: [`${base}/api/auth/codefox/callback`] }] : [];
  });
}

/**
 * Bring the client registry to its declared state, idempotently.
 *
 * Insert-if-absent, never update: a redirect-URI change is a security-relevant
 * edit that must be deliberate (an operator running a registration script), not
 * a silent consequence of a deploy shipping a new array. Safe to call on every
 * authorize request — the steady state is one SELECT-shaped INSERT that hits the
 * `id` primary key and does nothing.
 *
 * So a product whose address changes keeps its old callback here until that
 * script runs, and every sign-in from the new address is
 * `redirect_uri_mismatch`. Moving a server to a new domain is the one place
 * that happens to a whole suite at once, and it is an operator's act, so
 * `foxden domain set` runs the script for each product as its last step
 * (`scripts/provision-oauth-client.mjs --if-registered`, which also writes the
 * change to the activity log). Nothing on a boot or a request path may do the
 * same: do not turn this insert into an upsert.
 *
 * The `link_secret` column is NOT NULL, so a value is stored, but the link
 * endpoint authenticates with the app's existing feed secret (the credential the
 * estate already shares per app) rather than this column — a per-client link
 * secret would be a second secret to provision for zero added trust. The stored
 * value is therefore an unused random placeholder, generated once and left.
 */
export async function ensureEstateClients(db: DbOrTx): Promise<void> {
  for (const client of estateClients()) {
    await db
      .insert(oauthClients)
      .values({
        id: client.id,
        app: client.app,
        name: client.name,
        redirectUris: client.redirectUris,
        linkSecretEncrypted: encryptSecret(generateToken(), "link"),
        linkKeyVersion: 1,
      })
      .onConflictDoNothing({ target: oauthClients.id });
  }
}

/**
 * The registered client for `clientId`, or `null` when there is none or it has
 * been disabled.
 *
 * A disabled client reads as absent (`null` → `unknown_client`) on purpose: an
 * attacker holding stolen credentials learns whether the id exists from neither
 * answer, and the kill switch is a `disabled_at` timestamp rather than a DELETE
 * so the audit trail and the reason survive.
 */
export async function findClient(db: DbOrTx, clientId: string): Promise<OauthClientRow | null> {
  const rows = await db
    .select({
      id: oauthClients.id,
      app: oauthClients.app,
      redirectUris: oauthClients.redirectUris,
    })
    .from(oauthClients)
    .where(and(eq(oauthClients.id, clientId), isNull(oauthClients.disabledAt)))
    .limit(1);
  return rows[0] ?? null;
}
