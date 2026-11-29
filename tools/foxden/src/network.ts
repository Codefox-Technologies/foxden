/**
 * The two facts about the network foxden's commands need to agree on:
 * whether an outbound proxy is in use, and whether the box is deliberately
 * running offline. Both read from argv OR env, once, so every outbound caller
 * answers the same question the same way.
 * A lookup table, not a networking layer: `curl` reads the proxy vars from its
 * own environment: we only *describe* them for the support bundle.
 */

/** Names ordered as the surrounding tools read them: uppercase, lowercase,
 * `NO_PROXY` last. */
export const PROXY_ENV_VARS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy", "ALL_PROXY", "all_proxy"] as const;

export interface NetworkProfile {
  /** True when `--offline` was passed OR `FOXDEN_OFFLINE` is a truthy value.
   * Callers that would otherwise reach the network (the update check, DNS
   * enrichment) must skip and say so. */
  offline: boolean;
  /** Proxy env vars that are actually set. Values are carried as-is: a proxy
   * URL is deployment configuration, not a secret. When one embeds a
   * credential (`https://user:s3cr3t@proxy:3128`) the CALLER blanks it, not
   * this file: `support-bundle.ts` redacts the whole serialised bundle before
   * writing, via `secret-names.ts`'s `url-password` shape (audit 05 finding 5:
   * that pass once covered container logs only). Any NEW consumer of
   * `proxies` inherits the duty: redact before a file, stdout or support. */
  proxies: Array<{ name: string; value: string }>;
}

/** A truthy env value: `1`, `true`, `yes`, `on`. Anything else, including
 * `0` and empty: reads as "not set". */
function truthy(value: string | undefined): boolean {
  if (!value) return false;
  const v = value.toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

export function isOffline(
  args: readonly string[],
  env: Record<string, string | undefined>,
): boolean {
  if (args.includes("--offline")) return true;
  return truthy(env.FOXDEN_OFFLINE);
}

export function networkProfile(
  args: readonly string[],
  env: Record<string, string | undefined>,
): NetworkProfile {
  const proxies: NetworkProfile["proxies"] = [];
  for (const name of PROXY_ENV_VARS) {
    const value = env[name];
    if (value && value.length > 0) proxies.push({ name, value });
  }
  return { offline: isOffline(args, env), proxies };
}
