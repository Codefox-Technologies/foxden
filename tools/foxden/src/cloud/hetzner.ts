/**
 * The control plane's one seam onto Hetzner (canon §5.5 "Provisioner: VM +
 * DNS + fleet registry"). `CloudPort` is what `provision.ts` drives; the
 * `HetznerApi` below is its only implementation, over an injected `fetch`, so
 * the whole provisioner runs in tests with no token and no network.
 *
 * DNS is the Hetzner Cloud DNS API (the `/zones` + `/rrsets` family, one
 * token with the servers): shapes read out of docs.hetzner.cloud's OpenAPI
 * spec on 2026-09-07. An RRSet name is relative to its zone and `@` at the
 * apex; a name that already exists is a 409, answered with `set_records`.
 *
 * The bearer token never reaches argv: this file is one of the reviewed call
 * sites `scripts/security-check.sh` §4 names, and the only one that talks to a
 * cloud provider.
 */

export interface ServerType {
  name: string;
  cores: number;
  /** GB. */
  memory: number;
  /** GB. */
  disk: number;
  architecture: string;
  /** Gross monthly price in `location`, or null where the type is not sold. */
  priceMonthly: (location: string) => number | null;
  deprecated: boolean;
  /** Missing or false is not proof of current order availability. */
  availableIn?: (location: string) => boolean;
}

export interface CreatedServer {
  id: number;
  name: string;
  status: string;
  ipv4: string | null;
}

export interface CreateServerInput {
  name: string;
  serverType: string;
  image: string;
  location: string;
  sshKeyIds: number[];
  userData: string;
  labels: Record<string, string>;
}

export interface CloudPort {
  listServerTypes(): Promise<ServerType[]>;
  /** The key by name, created from `publicKey` when absent. */
  ensureSshKey(name: string, publicKey: string): Promise<number>;
  createServer(input: CreateServerInput): Promise<CreatedServer>;
  getServer(id: number): Promise<CreatedServer>;
  /** The zone id for an exact zone name, or null when this account does not hold it. */
  findZone(name: string): Promise<number | null>;
  /** `name`'s A record set to exactly `values`, created or replaced. */
  upsertA(zoneId: number, name: string, values: string[], ttl: number): Promise<void>;
}

export class CloudApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "CloudApiError";
  }
}

const API = "https://api.hetzner.cloud/v1";

interface ApiError {
  error?: { code?: string; message?: string };
}

export class HetznerApi implements CloudPort {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: typeof fetch,
    private readonly base: string = API,
  ) {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(`${this.base}${path}`, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text === "" ? null : JSON.parse(text);
    } catch {
      json = null;
    }
    if (!res.ok) {
      const err = (json as ApiError | null)?.error;
      throw new CloudApiError(
        res.status,
        `Hetzner ${method} ${path}: ${res.status}${err?.message ? ` (${err.message})` : ""}`,
      );
    }
    return json as T;
  }

  async listServerTypes(): Promise<ServerType[]> {
    interface Row {
      name: string;
      cores: number;
      memory: number;
      disk: number;
      architecture: string;
      deprecation?: unknown;
      locations?: Array<{ name: string; available: boolean; deprecation?: unknown }>;
      prices?: Array<{ location: string; price_monthly?: { gross?: string | number } }>;
    }
    const out: ServerType[] = [];
    for (let page = 1; page < 20; page++) {
      const doc = await this.call<{ server_types: Row[]; meta?: { pagination?: { next_page?: number | null } } }>(
        "GET",
        `/server_types?per_page=50&page=${page}`,
      );
      if (!Array.isArray(doc?.server_types)) throw new CloudApiError(502, "Hetzner returned no server catalogue");
      for (const row of doc.server_types) {
        const prices = row.prices ?? [];
        out.push({
          name: row.name,
          cores: row.cores,
          memory: row.memory,
          disk: row.disk,
          architecture: row.architecture,
          deprecated: row.deprecation !== null && row.deprecation !== undefined,
          availableIn: (location) => row.locations?.some((l) => l.name === location && l.available === true && !l.deprecation) === true,
          priceMonthly: (location) => {
            const p = prices.find((x) => x.location === location)?.price_monthly?.gross;
            if (p === undefined) return null;
            const n = typeof p === "number" ? p : Number.parseFloat(p);
            return Number.isFinite(n) ? n : null;
          },
        });
      }
      if (!doc.meta?.pagination?.next_page) break;
    }
    return out;
  }

  async ensureSshKey(name: string, publicKey: string): Promise<number> {
    const found = await this.call<{ ssh_keys: Array<{ id: number }> }>("GET", `/ssh_keys?name=${encodeURIComponent(name)}`);
    const existing = found.ssh_keys[0];
    if (existing) return existing.id;
    const created = await this.call<{ ssh_key: { id: number } }>("POST", "/ssh_keys", { name, public_key: publicKey });
    return created.ssh_key.id;
  }

  async createServer(input: CreateServerInput): Promise<CreatedServer> {
    const doc = await this.call<{ server: RawServer }>("POST", "/servers", {
      name: input.name,
      server_type: input.serverType,
      image: input.image,
      location: input.location,
      ssh_keys: input.sshKeyIds,
      user_data: input.userData,
      labels: input.labels,
      start_after_create: true,
      public_net: { enable_ipv4: true, enable_ipv6: true },
    });
    return toServer(doc.server);
  }

  async getServer(id: number): Promise<CreatedServer> {
    const doc = await this.call<{ server: RawServer }>("GET", `/servers/${id}`);
    return toServer(doc.server);
  }

  async findZone(name: string): Promise<number | null> {
    const doc = await this.call<{ zones: Array<{ id: number; name: string }> }>("GET", `/zones?name=${encodeURIComponent(name)}`);
    return doc.zones.find((z) => z.name === name)?.id ?? null;
  }

  async upsertA(zoneId: number, name: string, values: string[], ttl: number): Promise<void> {
    const records = values.map((value) => ({ value }));
    try {
      await this.call("POST", `/zones/${zoneId}/rrsets`, { name, type: "A", ttl, records });
    } catch (err) {
      // 409: the set exists, replace its records rather than add beside them, so a
      // re-provision after a failed run points the host at the NEW box only.
      if (!(err instanceof CloudApiError) || err.status !== 409) throw err;
      await this.call("POST", `/zones/${zoneId}/rrsets/${encodeURIComponent(name)}/A/actions/set_records`, { records });
    }
  }
}

interface RawServer {
  id: number;
  name: string;
  status: string;
  public_net?: { ipv4?: { ip?: string } | null };
}

function toServer(raw: RawServer): CreatedServer {
  return { id: raw.id, name: raw.name, status: raw.status, ipv4: raw.public_net?.ipv4?.ip ?? null };
}
