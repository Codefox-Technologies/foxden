import { eq } from "drizzle-orm";
import { logAccess } from "@/lib/admin/access-log";
import { twilioCredentials, type Env } from "@/lib/config/env";
import { envManagesTelnyx, providerBox, providerConfigPending, ProviderCredentialsUnreadable, readProviderRow, resolveProvider } from "@/lib/config/provider";
import { db } from "@/lib/db/client";
import { clients, numbers, users } from "@/lib/db/schema";
import { providerAccounts } from "@/lib/db/schema/provider";
import type { DriverId } from "@/lib/driver/types";

/**
 * Settings → Provider's account (stage 6 B1): what the screen shows, and the one
 * write that changes it. The API key goes in and never comes out: the view
 * carries its last four characters, and the access log names what changed,
 * never a value that is secret.
 */
export interface ProviderView {
  driver: DriverId;
  /** In-app setup exists for this driver (Telnyx). Twilio is configured by the environment only. */
  supported: boolean;
  source: "env" | "db" | "none";
  /** The screen may change the account: a supported driver whose environment holds no part of it. */
  editable: boolean;
  /** A saved key whose box no longer opens (APP_SECRET changed): the engine will not start until it is entered again. */
  unreadable: boolean;
  account: { apiKeyHint: string | null; publicKey: string | null; accountSid: string | null; texmlAppId: string | null; connectionId: string | null;
    verifiedAt: string | null; updatedAt: string | null; updatedBy: string | null } | null;
  /** The engine binds at boot only: a saved change it is not running on yet is `pending`. */
  engine: { generation: number | null; boundGeneration: number | null; boundAt: string | null; pending: boolean };
  /**
   * A Twilio instance's environment as the screen shows it (Twilio parity): whether its four keys are set
   * at all — the screen said "configured" either way before — and the ids and media placement it runs on. Never the
   * auth token or the key secret. Null on Telnyx. `baseUrl` (Dorian's fresh-install report): this server's
   * address, so a server with no keys yet can show the exact TwiML App URLs to make.
   */
  twilio?: { configured: boolean; accountSid: string | null; apiKeySid: string | null; joinApp: string | null; preflightApp: string | null;
    conferenceRegion: string | null; sdkEdge: string | null; baseUrl: string;
    /** The account's region (`CAPE_TWILIO_REGION`, us1 unset). */
    region: string } | null;
}

const hint = (key: string) => key.slice(-4);

export async function providerView(e: Env): Promise<ProviderView> {
  const driver = e.CAPE_VOICE_DRIVER, supported = driver === "telnyx";
  const none = { generation: null, boundGeneration: null, boundAt: null, pending: false };
  if (!supported) return { driver, supported, source: "env", editable: false, unreadable: false, account: null, engine: none,
    twilio: { configured: twilioCredentials(e) !== null, accountSid: e.TWILIO_ACCOUNT_SID ?? null, apiKeySid: e.TWILIO_API_KEY_SID ?? null,
      joinApp: e.TWILIO_TWIML_APP_SID ?? null, preflightApp: e.TWILIO_PREFLIGHT_APP_SID ?? null,
      conferenceRegion: e.CAPE_TWILIO_CONFERENCE_REGION ?? null, sdkEdge: e.CAPE_TWILIO_SDK_EDGE ?? null,
      baseUrl: e.BASE_URL.replace(/\/$/, ""), region: e.CAPE_TWILIO_REGION ?? "us1" } };
  if (envManagesTelnyx(e)) return { driver, supported, source: "env", editable: false, unreadable: false, engine: none,
    account: { apiKeyHint: e.TELNYX_API_KEY ? hint(e.TELNYX_API_KEY) : null, publicKey: e.TELNYX_PUBLIC_KEY ?? null, accountSid: e.TELNYX_ACCOUNT_SID ?? null,
      texmlAppId: e.TELNYX_TEXML_APP_ID ?? null, connectionId: e.TELNYX_CONNECTION_ID ?? null, verifiedAt: null, updatedAt: null, updatedBy: null } };
  const row = await readProviderRow();
  if (!row) return { driver, supported, source: "none", editable: true, unreadable: false, account: null, engine: none };
  let unreadable = false;
  try { resolveProvider(e, row, providerBox(e.APP_SECRET)); } catch (error) { if (error instanceof ProviderCredentialsUnreadable) unreadable = true; else throw error; }
  const [by] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, row.updatedBy));
  return { driver, supported, source: "db", editable: true, unreadable,
    account: { apiKeyHint: row.apiKeyHint, publicKey: row.publicKey, accountSid: row.accountSid, texmlAppId: row.texmlAppId, connectionId: row.connectionId,
      verifiedAt: row.verifiedAt.toISOString(), updatedAt: row.updatedAt.toISOString(), updatedBy: by ? by.name || by.email : null },
    engine: { generation: row.configGeneration, boundGeneration: row.boundGeneration, boundAt: row.boundAt?.toISOString() ?? null, pending: providerConfigPending(row) } };
}

/** The saved key, opened — for re-checking without the admin pasting it again. Null when none is saved or its box no longer opens. */
export async function savedApiKey(e: Env): Promise<string | null> {
  const row = await readProviderRow();
  if (!row) return null;
  try { return providerBox(e.APP_SECRET).decryptSecret(row.apiKeyBox); } catch { return null; }
}

export interface ProviderSave {
  /** A new key, or null to keep the saved one (it must still open). */
  apiKey: string | null;
  /** Null until chosen or created (stage 6 B4): the engine does not start on a half-chosen account. */
  publicKey: string; accountSid: string; texmlAppId: string | null; connectionId: string | null;
  /** When Telnyx last answered for this set (the route verified it just before). */
  verifiedAt: Date;
}

/**
 * Save the account and move `config_generation` on, with its access-log row in
 * the same transaction. The caller verified the set against Telnyx first.
 * Throws `ProviderCredentialsUnreadable` when asked to keep a saved key that no
 * longer opens.
 */
export async function saveProviderAccount(actor: { userId: string; req: Request }, e: Env, input: ProviderSave): Promise<void> {
  const box = providerBox(e.APP_SECRET);
  await db.transaction(async tx => {
    const [current] = await tx.select().from(providerAccounts).for("update");
    let apiKeyBox: string, apiKeyHint: string;
    if (input.apiKey !== null) { apiKeyBox = box.encryptSecret(input.apiKey); apiKeyHint = hint(input.apiKey); }
    else {
      if (!current) throw new ProviderCredentialsUnreadable();
      try { box.decryptSecret(current.apiKeyBox); } catch { throw new ProviderCredentialsUnreadable(); }
      ({ apiKeyBox, apiKeyHint } = current);
    }
    const fields = { driver: "telnyx" as const, apiKeyBox, apiKeyHint, publicKey: input.publicKey, accountSid: input.accountSid, texmlAppId: input.texmlAppId,
      connectionId: input.connectionId, verifiedAt: input.verifiedAt, updatedBy: actor.userId, updatedAt: new Date() };
    const changed = current ? (["publicKey", "accountSid", "texmlAppId", "connectionId"] as const).filter(k => current[k] !== input[k]) : ["account"];
    let generation = 1;
    if (current) {
      generation = current.configGeneration + 1;
      await tx.update(providerAccounts).set({ ...fields, configGeneration: generation }).where(eq(providerAccounts.id, current.id));
    } else await tx.insert(providerAccounts).values(fields);
    await logAccess(tx, { userId: actor.userId, action: "admin.provider.update", subject: "provider:telnyx", req: actor.req,
      detail: { generation, changed, apiKeyReplaced: input.apiKey !== null, apiKeyHint, accountSid: input.accountSid, texmlAppId: input.texmlAppId,
        connectionId: input.connectionId } });
  });
}

/** Stage 6 B3: who a new number can route to (one tenant in M1), and the numbers Cape already has, by E.164. */
export async function numberTargets(tenantId: string): Promise<{ clients: Array<{ id: string; name: string }>; capeNumbers: Map<string, { id: string; label: string; driver: string }> }> {
  const rows = await db.select({ id: clients.id, name: clients.name }).from(clients).where(eq(clients.tenantId, tenantId)).orderBy(clients.name);
  const have = await db.select({ id: numbers.id, e164: numbers.e164, label: numbers.label, driver: numbers.driver }).from(numbers).where(eq(numbers.tenantId, tenantId));
  return { clients: rows, capeNumbers: new Map(have.map(n => [n.e164, { id: n.id, label: n.label, driver: n.driver }])) };
}

/** The client a new number routes to: the one named (it must be the tenant's), or the tenant's only client; else it must be chosen. */
export async function clientFor(tenantId: string, clientId: string | undefined): Promise<{ clientId: string } | { code: "client_required" | "client_not_found" }> {
  const { clients: all } = await numberTargets(tenantId);
  if (clientId) return all.some(c => c.id === clientId) ? { clientId } : { code: "client_not_found" };
  return all.length === 1 ? { clientId: all[0].id } : { code: "client_required" };
}

/**
 * Stage 6 B4: the app or connection Cape just created becomes the account's, the
 * generation moves on (the engine picks it up at its next restart), logged in
 * the same transaction. Throws when there is no saved account to change.
 */
export async function adoptResource(actor: { userId: string; req: Request }, key: "app" | "connection", id: string): Promise<void> {
  await db.transaction(async tx => {
    const [current] = await tx.select().from(providerAccounts).for("update");
    if (!current) throw new Error("provider_not_saved");
    const generation = current.configGeneration + 1;
    await tx.update(providerAccounts).set({ ...(key === "app" ? { texmlAppId: id } : { connectionId: id }), configGeneration: generation, updatedBy: actor.userId,
      updatedAt: new Date() }).where(eq(providerAccounts.id, current.id));
    await logAccess(tx, { userId: actor.userId, action: "admin.provider.create", subject: `provider:${key}`, req: actor.req, detail: { key, id, generation } });
  });
}
