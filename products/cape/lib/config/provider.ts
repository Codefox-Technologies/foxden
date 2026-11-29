import { createSecretbox, type Secretbox } from "@codefox/shared/crypto/secretbox.ts";
import type { providerAccounts } from "@/lib/db/schema/provider";
import { env, telnyxAccountSid, telnyxCredentials, type Env, type TelnyxCredentials } from "./env";

/**
 * Where an instance's phone account comes from (stage 6 B1; plan 05 Part B).
 *
 * **One source, never merged.** Any `TELNYX_*` in the environment and the
 * environment is the whole source: Settings → Provider is read-only and the saved
 * row is not read. None, and the account an admin saved in Settings → Provider is
 * (`provider_accounts`, SQL 0031), its API key opened from a secretbox keyed by
 * APP_SECRET. A merge would let a half-edited environment run with a key from
 * one account and an app id from another.
 *
 * Every reader of the Telnyx credentials goes through here, never through
 * `telnyxCredentials(env())`:
 *  - **The engine worker binds at boot only** (`loadProviderConfig` then
 *    `bindProvider`): it is the sole credential holder (`00` §1), and swapping a
 *    key under commands already in flight is ruling 17's egress question. A
 *    saved change waits for its next restart (`providerConfigPending`).
 *  - **Next re-reads on `config_generation`** (`currentProvider`): one small
 *    read per webhook, so a new public key verifies at once.
 *  - A box that no longer opens (APP_SECRET changed) is refused by name,
 *    `provider_credentials_unreadable`: the worker will not boot on it, and
 *    the screen asks for the key again. It is never read as "no account".
 */
export const PROVIDER_BOX_SALT = "cape/provider-credentials/v1";
export const providerBox = (appSecret: string): Secretbox => createSecretbox({ secret: () => appSecret, salt: PROVIDER_BOX_SALT });

export type ProviderRow = typeof providerAccounts.$inferSelect;

export type ProviderConfig =
  | { source: "env"; credentials: TelnyxCredentials | null; accountSid: string | null; generation: null }
  | { source: "db"; credentials: TelnyxCredentials | null; accountSid: string; generation: number }
  | { source: "none"; credentials: null; accountSid: null; generation: null };

export class ProviderCredentialsUnreadable extends Error {
  readonly code = "provider_credentials_unreadable";
  constructor() { super("provider_credentials_unreadable"); }
}

const TELNYX_ENV = ["TELNYX_API_KEY", "TELNYX_PUBLIC_KEY", "TELNYX_TEXML_APP_ID", "TELNYX_CONNECTION_ID", "TELNYX_ACCOUNT_SID"] as const;
/** Whether the environment holds any part of a Telnyx account — and so all of it. */
export const envManagesTelnyx = (e: Env): boolean => TELNYX_ENV.some(name => e[name] !== undefined);

/** Pure: the instance's account, from the environment or the saved row (opened with `box`). Throws `ProviderCredentialsUnreadable`. */
export function resolveProvider(e: Env, row: ProviderRow | null, box: Secretbox): ProviderConfig {
  if (envManagesTelnyx(e)) return { source: "env", credentials: telnyxCredentials(e), accountSid: telnyxAccountSid(e), generation: null };
  if (!row) return { source: "none", credentials: null, accountSid: null, generation: null };
  let apiKey: string;
  try { apiKey = box.decryptSecret(row.apiKeyBox); } catch { throw new ProviderCredentialsUnreadable(); }
  const complete = row.texmlAppId && row.connectionId;
  return { source: "db", accountSid: row.accountSid, generation: row.configGeneration,
    credentials: complete ? { apiKey, publicKey: row.publicKey, texmlAppId: row.texmlAppId!, connectionId: row.connectionId! } : null };
}

/** Saved after the engine last bound it: "Saved — used after the engine's next restart". */
export const providerConfigPending = (row: ProviderRow | null): boolean => !!row && row.boundGeneration !== row.configGeneration;

const db = async () => (await import("@/lib/db/client")).db;
const schema = async () => (await import("@/lib/db/schema/provider")).providerAccounts;

export async function readProviderRow(): Promise<ProviderRow | null> {
  const [row] = await (await db()).select().from(await schema());
  return row ?? null;
}

let box: { secret: string; box: Secretbox } | null = null;
const boxFor = (e: Env) => (box?.secret === e.APP_SECRET ? box : (box = { secret: e.APP_SECRET, box: providerBox(e.APP_SECRET) })).box;

/** The account as stored now (the environment's, or the row's). Throws `ProviderCredentialsUnreadable`. */
export async function loadProviderConfig(e: Env = env()): Promise<ProviderConfig> {
  return resolveProvider(e, envManagesTelnyx(e) ? null : await readProviderRow(), boxFor(e));
}

let bound: ProviderConfig | null = null;
/** The account this process reads synchronously (`providerTelnyx`). The worker calls it once, at boot. */
export function bindProvider(config: ProviderConfig): void { bound = config; }

/** The Telnyx credentials and account this process is bound to; the environment's wherever it holds any. */
export function providerTelnyx(e: Env = env()): { credentials: TelnyxCredentials | null; accountSid: string | null } {
  if (envManagesTelnyx(e)) return { credentials: telnyxCredentials(e), accountSid: telnyxAccountSid(e) };
  return bound ? { credentials: bound.credentials, accountSid: bound.accountSid } : { credentials: null, accountSid: null };
}

let cache: { version: string | null; config: ProviderConfig } | null = null;
/**
 * Next's read: the account now, re-read and re-bound whenever `config_generation`
 * moves (one small query), so a saved public key verifies the next webhook. An
 * unreadable box reads as no credentials here — every Telnyx route refuses,
 * and the outage path answers callers while the engine refuses to boot.
 */
export async function currentProvider(e: Env = env()): Promise<ProviderConfig> {
  if (envManagesTelnyx(e)) { const c = resolveProvider(e, null, boxFor(e)); bind(c, null); return c; }
  const { sql } = await import("@/lib/db/client");
  // `updated_at` beside the generation: a row deleted and saved again starts again at generation 1.
  const [head] = await sql<{ version: string }[]>`SELECT config_generation || '@' || extract(epoch FROM updated_at) AS version FROM provider_accounts`;
  const version = head?.version ?? null;
  if (cache && cache.version === version) return cache.config;
  let config: ProviderConfig;
  try { config = await loadProviderConfig(e); }
  catch (error) {
    if (!(error instanceof ProviderCredentialsUnreadable)) throw error;
    config = { source: "none", credentials: null, accountSid: null, generation: null };
  }
  bind(config, version);
  return config;
}
function bind(config: ProviderConfig, version: string | null) { cache = { version, config }; bound = config; }

/**
 * The worker's boot: on Telnyx, load the account and bind this process to it for
 * its whole life (null on another driver). Throws `provider_credentials_unreadable`
 * for a saved key whose box no longer opens — the worker refuses to start.
 */
export async function bindProviderAtBoot(e: Env = env()): Promise<ProviderConfig | null> {
  if (e.CAPE_VOICE_DRIVER !== "telnyx") return null;
  const config = await loadProviderConfig(e);
  bindProvider(config);
  return config;
}

/** The worker, once bound: record which generation it runs on (`providerConfigPending`). Nothing for the environment's. */
export async function markProviderBound(config: ProviderConfig): Promise<void> {
  if (config.source !== "db") return;
  const { sql } = await import("@/lib/db/client");
  await sql`UPDATE provider_accounts SET bound_generation = ${config.generation}, bound_at = now()`;
}
