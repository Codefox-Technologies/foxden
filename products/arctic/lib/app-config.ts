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
 * Even non-secret values live in the encrypted `app_secrets` store; the `secret` flag only decides whether the
 * API sends a value back. Never read this from `auth.config.ts`: the proxy has no database, so what it
 * branches on stays env-only.
 */

/** undefined when neither settings nor env supply one. */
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
 * `null` deletes the row and goes back to env. An empty string stores a cleared value that beats env, the only
 * way to turn something off on a box whose .env still sets it.
 */
export async function setConfig(key: string, value: string | null): Promise<void> {
  // The backstop for the route and MCP. First, because a key the server alone decides is not in the catalogue.
  if (configLockIssue(key, process.env)) throw new Error(`locked_config_key:${key}`);
  if (!configField(key)) throw new Error(`unknown_config_key:${key}`);
  if (value === null) return deleteAppSecret(key);
  await setAppSecret(key, value);
}

export interface ConfigStatus extends Omit<ConfigField, "secret"> {
  secret: boolean;
  source: ConfigSource;
  /** Present for non-secrets only: a secret's value never leaves the server. */
  value?: string;
  /** All the UI learns about a secret. */
  isSet: boolean;
  lockedBy?: string;
}

/** A secret reports `isSet` and its source, never its value, not even to an admin. */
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
