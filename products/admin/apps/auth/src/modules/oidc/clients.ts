import { and, eq, isNull } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { encryptSecret, generateToken } from "@/common/crypto";
import { env, type Env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { oauthClients } from "@/db/schema";

/** Until a row exists here, `/api/authorize` refuses every request as `unknown_client`. */

interface OauthClientRow {
  id: string;
  app: AppId;
  redirectUris: string[];
}

/**
 * **Seeded, not hand-registered**: a new app is one row here. The callback is `/api/auth/codefox/callback` on
 * the consumer's own origin.
 * **The origin is this deployment's**, from the `*_ORIGIN` variables (or `CODEFOX_APEX`). A product whose
 * origin is unset is not registered: `unknown_client`, fail closed.
 * `PULSE_ORIGIN` must equal Pulse's `APP_ORIGIN`, and `CAPE_ORIGIN` must name Cape's *operator* origin
 * (`CAPE_CONSOLE_ORIGIN` when it has one).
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
  { id: "growth", app: "growth", name: "Swift Growth", origin: (e) => e.GROWTH_ORIGIN },
  { id: "sechura", app: "sechura", name: "Sechura Work", origin: (e) => e.SECHURA_ORIGIN },
];

interface EstateClient {
  id: string;
  app: AppId;
  name: string;
  redirectUris: string[];
}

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
    | "GROWTH_ORIGIN"
    | "SECHURA_ORIGIN"
  > = env(),
): EstateClient[] {
  return ESTATE_CLIENTS.flatMap(({ origin, ...client }) => {
    const base = origin(e as Env)?.replace(/\/+$/, "");
    return base ? [{ ...client, redirectUris: [`${base}/api/auth/codefox/callback`] }] : [];
  });
}

/**
 * **Insert if absent, never update; do not turn this into an upsert.** Changing a redirect URI must be an
 * operator's deliberate act, never a side effect of a deploy or a request. A product that moves keeps its old
 * callback here until `scripts/provision-oauth-client.mjs` runs, which `foxden domain set` does for each
 * product.
 * `link_secret` is NOT NULL but unused (the link endpoint uses the app's feed secret), so a random placeholder
 * is stored.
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
 * A disabled client reads as absent on purpose, so nobody learns whether the id exists. The kill switch is
 * `disabled_at`, never DELETE.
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
