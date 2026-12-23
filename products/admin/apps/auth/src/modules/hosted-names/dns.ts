import { isLabelShaped, isPublicIpv4 } from "./policy";

/**
 * The records live at the DNS provider and never here, so an outage of this service leaves every name already
 * given resolving. Each name is two A records, `<label>.<sub>` and `*.<label>.<sub>`.
 */
export interface HostedDns {
  /** Replaces whatever both records held. Idempotent. */
  upsert(label: string, ipv4: string): Promise<void>;
  /** A record that is already gone is success. */
  remove(label: string): Promise<void>;
}

/** GoDaddy's minimum. */
export const HOSTED_TTL = 600;

/**
 * The message names the record and the status, and is built from nothing that could hold the credential: never
 * a header, the provider's error text or a caught error's message.
 */
export class DnsError extends Error {
  override name = "DnsError";
  readonly status: number | null;
  constructor(
    message: string,
    status: number | null = null,
  ) {
    super(message);
    this.status = status;
  }
}

const DNS_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * The adapter's hard guard: nothing but `<label>.<sub>` and `*.<label>.<sub>` is ever written or deleted, so
 * no input can touch the zone apex, `admin` or `_acme-challenge`.
 */
export function recordNames(label: string, sub: string): [string, string] {
  if (!isLabelShaped(label)) throw new DnsError("refused: not a hosted-name label");
  const names: [string, string] = [`${label}.${sub}`, `*.${label}.${sub}`];
  const exact = new RegExp(`^(?:\\*\\.)?${label}\\.${sub.replace(/\./g, "\\.")}$`);
  for (const name of names) {
    if (!exact.test(name)) throw new DnsError("refused: record name outside the hosted names");
  }
  return names;
}

export interface GoDaddyOptions {
  zone: string;
  sub: string;
  /**
   * A token scoped to `domains.dns:update` and `domains.domain:read`. The classic key pair acts for the whole
   * account and is only a fallback.
   */
  credential: { pat: string } | { apiKey: string; apiSecret: string };
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
}

const GODADDY_API = "https://api.godaddy.com/v1";
const GODADDY_TIMEOUT_MS = 10_000;

export function godaddyDns(options: GoDaddyOptions): HostedDns {
  if (!DNS_NAME.test(options.zone) || !options.zone.includes(".") || !DNS_NAME.test(options.sub)) {
    throw new Error("godaddyDns: zone and sub must be lowercase DNS names");
  }
  const { credential } = options;
  const authorization = "pat" in credential ? `Bearer ${credential.pat}` : `sso-key ${credential.apiKey}:${credential.apiSecret}`;

  async function call(method: "GET" | "PUT" | "DELETE", name: string, body?: unknown): Promise<Response> {
    const url = `${GODADDY_API}/domains/${options.zone}/records/A/${encodeURIComponent(name)}`;
    try {
      return await options.fetch(url, {
        method,
        headers: {
          authorization,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs ?? GODADDY_TIMEOUT_MS),
      });
    } catch (error) {
      // The caught error's message is not used: nothing promises it leaves the request out.
      const kind = error instanceof Error && error.name === "TimeoutError" ? "timed out" : "unreachable";
      throw new DnsError(`GoDaddy ${kind} on ${method} A ${name}`);
    }
  }

  async function settle(response: Response): Promise<void> {
    await response.body?.cancel().catch(() => {});
  }

  async function absent(name: string): Promise<boolean> {
    const response = await call("GET", name);
    if (!response.ok) {
      await settle(response);
      return false;
    }
    const records = (await response.json().catch(() => null)) as unknown;
    return Array.isArray(records) && records.length === 0;
  }

  return {
    async upsert(label, ipv4) {
      const names = recordNames(label, options.sub);
      if (!isPublicIpv4(ipv4)) throw new DnsError("refused: not a public IPv4 address");
      for (const name of names) {
        const response = await call("PUT", name, [{ data: ipv4, ttl: HOSTED_TTL }]);
        await settle(response);
        if (!response.ok) throw new DnsError(`GoDaddy answered ${response.status} to PUT A ${name}`, response.status);
      }
    },
    async remove(label) {
      const names = recordNames(label, options.sub);
      for (const name of names) {
        const response = await call("DELETE", name);
        await settle(response);
        if (response.ok) continue;
        // A 404 means "no such record" (the goal) or "no such domain" (a wrong zone or credential, and the records
        // still resolve). Only a GET that answers 200 with no records tells them apart.
        if (response.status === 404 && (await absent(name))) continue;
        throw new DnsError(`GoDaddy answered ${response.status} to DELETE A ${name}`, response.status);
      }
    },
  };
}
