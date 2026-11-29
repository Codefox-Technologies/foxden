import { isLabelShaped, isPublicIpv4 } from "./policy";

/**
 * Where a hosted name's records are written — a port with one adapter.
 *
 * The records live at the DNS provider and never in this service (Admin's
 * invariant 1): an outage here stops names being given out and released, and
 * every name already given keeps resolving. Each name is two A records in the
 * zone, `<label>.<sub>` and `*.<label>.<sub>` (`sub` is `hosted` for
 * `hosted.codefox.ai` in `codefox.ai`), so `crm.<label>.hosted.codefox.ai` and
 * the rest resolve too.
 */
export interface HostedDns {
  /** Point both records at `ipv4`, replacing whatever they held. Idempotent. */
  upsert(label: string, ipv4: string): Promise<void>;
  /** Delete both records. A record that is already gone is success. */
  remove(label: string): Promise<void>;
}

/** GoDaddy's minimum, and short enough that a released name stops resolving within minutes. */
export const HOSTED_TTL = 600;

/**
 * A refusal or a provider failure. The message names the record and the
 * status, and is built from nothing that could hold the credential — never
 * a header, never the provider's error text, never a caught error's message.
 */
export class DnsError extends Error {
  override name = "DnsError";
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
  }
}

const DNS_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * The two record names for a label, or a `DnsError` — the adapter's hard
 * guard. Nothing but `<label>.<sub>` and `*.<label>.<sub>` for a label this
 * service could have issued is ever written or deleted, so no input can make
 * it touch the zone apex, `admin`, `_acme-challenge` or anything else under
 * codefox.ai.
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
  /** The zone GoDaddy holds, `codefox.ai`. */
  zone: string;
  /** The hosted names' parent inside it, `hosted`. */
  sub: string;
  /**
   * A Personal Access Token scoped to `domains.dns:update` + `domains.domain:read` (sent as Bearer) — the one to
   * use: GoDaddy is retiring the classic key pair for its Domains API in 2026, and the pair acts for the whole
   * account. The classic `sso-key` pair is accepted only as a fallback.
   */
  credential: { pat: string } | { apiKey: string; apiSecret: string };
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
}

const GODADDY_API = "https://api.godaddy.com/v1";
const GODADDY_TIMEOUT_MS = 10_000;

/** GoDaddy's v1 records API — the one adapter. */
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
      // The caught error's own message is not used: it is the fetch
      // implementation's text, and nothing promises it leaves the request out.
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
        // A 404 is GoDaddy's answer both for "no such record" (already gone — the goal) and for "no such domain"
        // (a wrong zone, or a credential from an account that does not hold it — the records still resolve).
        // Only a GET that answers 200 with no records tells them apart.
        if (response.status === 404 && (await absent(name))) continue;
        throw new DnsError(`GoDaddy answered ${response.status} to DELETE A ${name}`, response.status);
      }
    },
  };
}
