import "server-only";
import { deleteAppSecret, getAppSecretSync, setAppSecret } from "./db";
import {
  CONFIG_FIELDS,
  configField,
  configLockedBy,
  configLockIssue,
  resolveConfig,
  type ConfigField,
  type ConfigSource,
} from "./app-config-core";

/**
 * Settings-backed configuration, resolved against the environment.
 *
 * Every value here used to be env-only, which made changing an API key or the
 * transcription backend an engineer editing a file on a box and redeploying.
 * On an install someone else operates, that made the operator a dependency for
 * routine administration. Now env seeds a fresh box and an admin owns it after.
 *
 * Storage is `app_secrets` — the existing AES-256-GCM, key-versioned store. Even
 * non-secret values go through it: one table, one rotation story, and the
 * `secret` flag then only decides whether the API will echo a value back to the
 * browser. The cost is that a non-secret is not greppable in the DB file, which
 * is a fair trade for not maintaining a second table.
 *
 * **Where this must NOT be read.** `auth.config.ts` runs in Edge middleware,
 * which has no database. Anything the middleware itself branches on has to stay
 * env-only. The provider list and admission policy also read env directly.
 * Those fields are read-only here; saved display copy and the external
 * directory URL have explicit settings readers.
 */

/** The resolved value, or undefined when neither settings nor env supply one. */
export function config(key: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return configWithSource(key, env).value;
}

export function configWithSource(
  key: string,
  env: NodeJS.ProcessEnv = process.env,
): { value: string | undefined; source: ConfigSource } {
  return resolveConfig(key, getAppSecretSync(key), env);
}

/**
 * Save a value, or hand back the env default.
 *
 * `null` DELETES the row, which is how an admin says "go back to whatever the
 * box was started with". An empty string is different and deliberate: it stores
 * a cleared value that beats a non-empty env var, which is the only way to turn
 * something OFF on a box whose .env still sets it.
 */
export async function setConfig(key: string, value: string | null): Promise<void> {
  // The route and MCP refuse a locked key with words; this is the backstop.
  // First, because a key the server alone decides is not in the catalogue.
  if (configLockIssue(key, process.env)) throw new Error(`locked_config_key:${key}`);
  if (!configField(key)) throw new Error(`unknown_config_key:${key}`);
  if (value === null) return deleteAppSecret(key);
  await setAppSecret(key, value);
}

export interface ConfigStatus extends Omit<ConfigField, "secret"> {
  secret: boolean;
  source: ConfigSource;
  /** Present for non-secrets only. A secret's value never leaves the server. */
  value?: string;
  /** Whether anything is configured — the only thing the UI learns about a secret. */
  isSet: boolean;
  /** Who manages this field instead of the app (`ARCTIC_SIGN_IN_MANAGED_BY`); absent when editable. */
  lockedBy?: string;
}

/**
 * Every field with its current state, for the settings panel.
 *
 * A secret reports `isSet` and its source but never its value: an admin session
 * is not a reason to hand a provider key back to a browser, where an extension
 * or a screenshot can take it. Rotating means pasting a new one, which is also
 * what the provider's own console makes you do.
 */
export function configStatus(env: NodeJS.ProcessEnv = process.env): ConfigStatus[] {
  return CONFIG_FIELDS.map((f) => {
    const { value, source } = configWithSource(f.key, env);
    const lockedBy = configLockedBy(f.key, env);
    return {
      ...f,
      source,
      isSet: Boolean(value),
      ...(f.secret ? {} : { value: value ?? "" }),
      ...(lockedBy ? { lockedBy } : {}),
    };
  });
}
