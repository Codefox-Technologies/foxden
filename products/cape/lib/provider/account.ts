import { createHash } from "node:crypto";
import { json } from "@/lib/admin/http";
import { ed25519PublicKey } from "@/lib/driver/ed25519";
import type { TelnyxApi } from "@/lib/driver/telnyx/api";
import { isAccountId, profileAccount, telnyxInventory, verifyTelnyxAccount } from "./telnyx/connect";
import { eq, sql } from "drizzle-orm";
import { logAccess } from "@/lib/admin/access-log";
import { twilioCredentials, type Env } from "@/lib/config/env";
import { envManagesTelnyx, providerBox, providerConfigPending, ProviderCredentialsUnreadable, readProviderRow, resolveProvider } from "@/lib/config/provider";
import { db, type DbOrTx } from "@/lib/db/client";
import { clients, numbers, users } from "@/lib/db/schema";
import { providerAccounts } from "@/lib/db/schema/provider";
import type { DriverId } from "@/lib/driver/types";

/**
 * The API key goes in and never comes out: the view carries its last four characters, and the access log never holds
 * a secret value.
 */
export interface ProviderView {
  driver: DriverId;
  supported: boolean;
  source: "env" | "db" | "none";
  editable: boolean;
  /** A saved key whose box no longer opens (APP_SECRET changed): the engine will not start until it is entered again. */
  unreadable: boolean;
  account: { apiKeyHint: string | null; publicKey: string | null; accountSid: string | null; texmlAppId: string | null; connectionId: string | null;
    verifiedAt: string | null; updatedAt: string | null; updatedBy: string | null } | null;
  /** The engine binds at boot only: a saved change it is not running on yet is `pending`. */
  engine: { generation: number | null; boundGeneration: number | null; boundAt: string | null; pending: boolean };
  /** Never the auth token or the key secret. Null on Telnyx. */
  twilio?: { configured: boolean; accountSid: string | null; apiKeySid: string | null; joinApp: string | null; preflightApp: string | null;
    conferenceRegion: string | null; sdkEdge: string | null; baseUrl: string;
    region: string } | null;
}

const hint = (key: string) => key.slice(-4);

export async function providerView(e: Env, q: DbOrTx = db): Promise<ProviderView> {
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
  const [row] = await q.select().from(providerAccounts);
  if (!row) return { driver, supported, source: "none", editable: true, unreadable: false, account: null, engine: none };
  let unreadable = false;
  try { resolveProvider(e, row, providerBox(e.APP_SECRET)); } catch (error) { if (error instanceof ProviderCredentialsUnreadable) unreadable = true; else throw error; }
  const [by] = await q.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, row.updatedBy));
  return { driver, supported, source: "db", editable: true, unreadable,
    account: { apiKeyHint: row.apiKeyHint, publicKey: row.publicKey, accountSid: row.accountSid, texmlAppId: row.texmlAppId, connectionId: row.connectionId,
      verifiedAt: row.verifiedAt.toISOString(), updatedAt: row.updatedAt.toISOString(), updatedBy: by ? by.name || by.email : null },
    engine: { generation: row.configGeneration, boundGeneration: row.boundGeneration, boundAt: row.boundAt?.toISOString() ?? null, pending: providerConfigPending(row) } };
}

export async function savedApiKey(e: Env): Promise<string | null> {
  const row = await readProviderRow();
  if (!row) return null;
  try { return providerBox(e.APP_SECRET).decryptSecret(row.apiKeyBox); } catch { return null; }
}

export interface ProviderSave {
  /** A new key, or null to keep the saved one (it must still open). */
  apiKey: string | null;
  publicKey: string; accountSid: string; texmlAppId: string | null; connectionId: string | null;
  verifiedAt: Date;
}

/**
 * The caller verified the set against Telnyx first. `config_generation` advances only on a change. Throws
 * `ProviderCredentialsUnreadable` when asked to keep a saved key that no longer opens.
 */
export async function saveProviderAccount(actor: { userId: string; req: Request }, e: Env, input: ProviderSave): Promise<void> {
  const box = providerBox(e.APP_SECRET);
  await db.transaction(async tx => {
    const [current] = await tx.select().from(providerAccounts).for("update");
    let savedKey: string | null = null;
    if (current) {
      try { savedKey = box.decryptSecret(current.apiKeyBox); }
      catch { if (input.apiKey === null) throw new ProviderCredentialsUnreadable(); }
    }
    const key = input.apiKey ?? savedKey;
    if (!key) throw new ProviderCredentialsUnreadable();
    const apiKeyReplaced = key !== savedKey;
    const apiKeyBox = current && !apiKeyReplaced ? current.apiKeyBox : box.encryptSecret(key);
    const apiKeyHint = hint(key);
    const fields = { driver: "telnyx" as const, apiKeyBox, apiKeyHint, publicKey: input.publicKey, accountSid: input.accountSid, texmlAppId: input.texmlAppId,
      connectionId: input.connectionId, verifiedAt: input.verifiedAt, updatedBy: actor.userId, updatedAt: new Date() };
    const changed = current ? (["publicKey", "accountSid", "texmlAppId", "connectionId"] as const).filter(k => current[k] !== input[k]) : ["account"];
    let generation = 1;
    if (current) {
      generation = current.configGeneration + Number(apiKeyReplaced || changed.length > 0);
      await tx.update(providerAccounts).set({ ...fields, configGeneration: generation }).where(eq(providerAccounts.id, current.id));
    } else await tx.insert(providerAccounts).values(fields);
    await logAccess(tx, { userId: actor.userId, action: "admin.provider.update", subject: "provider:telnyx", req: actor.req,
      detail: { generation, changed, apiKeyReplaced, apiKeyHint, accountSid: input.accountSid, texmlAppId: input.texmlAppId,
        connectionId: input.connectionId } });
  });
}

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

/** The engine picks the new resource up at its next restart. Throws when there is no saved account to change. */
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

/** No process-wide driver change. */
export function setupEnv(e: Env, req: Request): Env {
  const driver = new URL(req.url).searchParams.get("prepare");
  return driver === "telnyx" || driver === "twilio" ? { ...e, CAPE_VOICE_DRIVER: driver } : e;
}

/** The account Telnyx signed for this exact public key and application. A
 * failed signature, unrelated application or ambiguous form proves nothing.
 * Only return the ID to the verifier, never the body or caller's number. */
export async function signedAccount(q: DbOrTx, publicKey: string, appId: string | null) {
  if (!appId) return null;
  const key = createHash("sha256").update(publicKey).digest("hex");
  const rows = await q.execute<{ bytes: string }>(sql`
    SELECT r.body->>'bytes' AS bytes
    FROM observation_inbox i JOIN raw_payloads r ON r.id = i.raw_payload_ref
    WHERE i.state = 'quarantined' AND i.signature_verified = 'yes' AND i.event_type = 'instruction-request:incoming'
      AND r.driver = 'telnyx' AND r.body #>> '{disposition,reason}' = 'invalid_inbound_identity'
      AND r.body #>> '{verification,keyIds,current}' = ${key}
    ORDER BY i.id DESC LIMIT 20`);
  for (const { bytes } of rows) {
    if (!bytes) continue;
    const form = new URLSearchParams(Buffer.from(bytes, "base64").toString("utf8"));
    const id = form.get("AccountSid");
    if (form.get("ConnectionId") === appId && form.get("Direction") === "inbound" && id && isAccountId(id)) return id;
  }
  return null;
}

/** Only a signed observation on the same app and public key can contradict a
 * verified user ID. Never change the account to match a webhook. */
export async function checkAccount(e: Env, api: TelnyxApi, input: { publicKey: string; accountSid?: string; texmlAppId?: string | null }) {
  if (!ed25519PublicKey(input.publicKey)) return { refused: json({ code: "public_key_shape", field: "publicKey" }, 422) };
  const existing = await readProviderRow();
  const appId = input.texmlAppId ?? existing?.texmlAppId ?? null;
  const observed = await signedAccount(db, input.publicKey, appId);
  let profile: string | null;
  try { profile = await profileAccount(api); }
  catch { return { refused: json({ code: "api_key_refused", field: "apiKey", status: 401 }, 422) }; }
  const accountSid = input.accountSid || profile || existing?.accountSid || "";
  if (!accountSid) return { refused: json({ code: "account_id_required", field: "accountSid" }, 422) };
  if (observed && (accountSid !== observed || (profile && profile !== observed)))
    return { refused: json({ code: "owner_key_required", field: "apiKey" }, 422) };
  const verified = await verifyTelnyxAccount(api, { publicKey: input.publicKey, accountSid });
  if (!verified.ok) return { refused: json(verified.refusal, 422) };
  const inventory = await telnyxInventory(api, e.BASE_URL);
  return { accountSid, inventory, balance: verified.balance, existing };
}
