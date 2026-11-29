/**
 * Where a rented server's files live on this machine, and the one record
 * foxden keeps beside them. Each server is a directory the operator owns:
 *
 *   ~/.config/foxden/cloud/servers/<name>/
 *     main.tf.json              the Terraform: plain, readable, theirs to keep
 *     foxden.auto.tfvars.json   this server's values (Terraform loads it by name)
 *     terraform.tfstate         Terraform's own record of what exists
 *     server.json               foxden's: provider, region, IP, status, its free address
 *     id_ed25519(.pub)          the key this server lets `deploy` in with
 *
 * The directory is 0700 and every file foxden writes in it 0600: the values
 * and the state hold the server's first SSH host key, and `server.json` holds
 * the release secret of its free address (`hosted.ts`), when it has one.
 * Nothing here is secret-free enough to share, and nothing here is a cloud
 * credential either: those live in `credentials.ts`'s files, one per provider.
 * What is printed or put in a `--json` document goes through `publicServer`,
 * which leaves the release secret out.
 *
 * A name reaches a path only through `isServerName`, which admits one
 * lowercase slug and nothing a path could be built from.
 */
import { configHome } from "../auth/credentials.ts";
import type { FsPort } from "../ports/fs.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { PROVIDER_IDS, type ProviderId } from "./providers/types.ts";

/** 3–28 chars, lowercase letters, digits and inner hyphens, starting with a letter: the strictest every provider
 * accepts: 28 so `<name>-fw` still fits Linode's 32-character firewall labels. */
const SERVER_NAME = /^[a-z][a-z0-9-]{1,26}[a-z0-9]$/;

export function isServerName(name: string): boolean {
  return SERVER_NAME.test(name) && !name.includes("--");
}

export type ServerStatus = "creating" | "booting" | "ready" | "failed" | "destroying" | "destroyed";

/** The free `<label>.hosted.codefox.ai` address Codefox gave the server (`hosted.ts`), kept until it is released. */
export interface HostedAddress {
  label: string;
  fqdn: string;
  /** The IPv4 Codefox pointed it at: the server's, when it was given. */
  ipv4: string;
  /** The name's only owner credential, returned once by the service; sent only to release it, and only to `issuer`.
   * Never printed and never in a `--json` document (`publicServer`). */
  releaseSecret: string;
  /** The origin that gave it, and so the one that can release it. */
  issuer: string;
  /** When it was given (ISO 8601). */
  at: string;
  /** When the box was set to renew the name's lease itself (`hosted.ts`'s renewer, ISO 8601); absent until then, and
   * then the name lapses a week after it was given or last renewed. */
  renewing?: string;
}

export interface CloudServer {
  name: string;
  provider: ProviderId;
  region: string;
  type: string;
  /** Arctic capacity explicitly selected when renting, carried into init. */
  tier?: string;
  diskGb: number;
  /** What it was sized for; empty when sized by `--type` alone. */
  products: string[];
  /** The private key `foxden --host` presents; its `.pub` is installed on the box. */
  sshKey: string;
  status: ServerStatus;
  ipv4: string | null;
  serverId: string | null;
  /** The ed25519 host key line the box was made with, and is trusted by in known_hosts. */
  hostKeyPublic: string | null;
  estimateMonthlyUsd: number;
  /** The account found on this machine it was rented through (an aws profile, a doctl context), when one was:
   * `destroy` uses the same one rather than whichever is active by then. A name, never a credential. */
  account?: string;
  /** Its free address from Codefox, while it holds one: on a destroyed record, one whose release failed. */
  address?: HostedAddress;
  createdAt: string;
  updatedAt: string;
  /** The last failure, in words. */
  error?: string;
}

/** The record as it may be shown: everything but the address's release secret. */
export type PublicServer = Omit<CloudServer, "address"> & { address?: Omit<HostedAddress, "releaseSecret"> };

export function publicServer(server: CloudServer): PublicServer {
  if (server.address === undefined) return server;
  const { releaseSecret: _secret, ...address } = server.address;
  return { ...server, address };
}

/** The address as it reads back: every field present and in its shape, or none, a record never half-holds one. */
export function parseAddress(raw: unknown): HostedAddress | null {
  if (!raw || typeof raw !== "object") return null;
  const { label, fqdn, ipv4, releaseSecret, issuer, at, renewing } = raw as Record<string, unknown>;
  if (typeof label !== "string" || !HOSTED_LABEL.test(label)) return null;
  if (typeof fqdn !== "string" || !fqdn.startsWith(`${label}.`) || !HOSTNAME.test(fqdn)) return null;
  if (typeof ipv4 !== "string" || !/^\d{1,3}(\.\d{1,3}){3}$/.test(ipv4)) return null;
  if (typeof releaseSecret !== "string" || !RELEASE_SECRET.test(releaseSecret)) return null;
  if (typeof issuer !== "string" || !/^https?:\/\/[A-Za-z0-9.:[\]-]+$/.test(issuer)) return null;
  return {
    label,
    fqdn,
    ipv4,
    releaseSecret,
    issuer,
    at: typeof at === "string" ? stripEscapes(at) : "",
    ...(typeof renewing === "string" ? { renewing: stripEscapes(renewing) } : {}),
  };
}

/** A label the service may hand out: one DNS label, lowercase. */
export const HOSTED_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** A lowercase hostname of two labels or more: what `init --domain` takes and a resolver is asked for. */
export const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
/** A release secret as it may travel in a header and sit in a JSON file: printable, no space, no quote. */
export const RELEASE_SECRET = /^[A-Za-z0-9._~+/=-]{16,512}$/;

export function cloudDir(env: Record<string, string | undefined>): string | null {
  const base = configHome(env);
  return base === null ? null : `${base}/foxden/cloud`;
}

export function serversDir(cloud: string): string {
  return `${cloud}/servers`;
}

export function serverDir(cloud: string, name: string): string {
  if (!isServerName(name)) throw new Error(`not a server name: ${JSON.stringify(name)}`);
  return `${serversDir(cloud)}/${name}`;
}

export const RECORD_FILE = "server.json";
/** The key foxden made for this server alone (`id_ed25519` + `.pub`), unless `--ssh-key` named the operator's own. */
export const SERVER_KEY = "id_ed25519";
export const DOCUMENT_FILE = "main.tf.json";
export const TFVARS_FILE = "foxden.auto.tfvars.json";

const STATUSES: ReadonlySet<string> = new Set<ServerStatus>(["creating", "booting", "ready", "failed", "destroying", "destroyed"]);

/** A record read back, or null for one that is not ours or not whole. Strings are cleaned: the file is ours, but a path is a path. */
export function parseRecord(text: string): CloudServer | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown): string | null => (typeof v === "string" ? stripEscapes(v) : null);
  const name = str(r.name);
  const provider = str(r.provider);
  const status = str(r.status);
  if (name === null || !isServerName(name)) return null;
  if (provider === null || !(PROVIDER_IDS as readonly string[]).includes(provider)) return null;
  if (status === null || !STATUSES.has(status)) return null;
  const region = str(r.region);
  const type = str(r.type);
  const sshKey = str(r.sshKey);
  if (region === null || type === null || sshKey === null) return null;
  const out: CloudServer = {
    name,
    provider: provider as ProviderId,
    region,
    type,
    diskGb: typeof r.diskGb === "number" ? r.diskGb : 0,
    products: Array.isArray(r.products) ? r.products.filter((p): p is string => typeof p === "string").map(stripEscapes) : [],
    sshKey,
    status: status as ServerStatus,
    ipv4: str(r.ipv4),
    serverId: str(r.serverId),
    hostKeyPublic: str(r.hostKeyPublic),
    estimateMonthlyUsd: typeof r.estimateMonthlyUsd === "number" ? r.estimateMonthlyUsd : 0,
    createdAt: str(r.createdAt) ?? "",
    updatedAt: str(r.updatedAt) ?? "",
  };
  if (["baseline", "personal", "fleet", "fleet-8"].includes(String(r.tier))) out.tier = String(r.tier);
  const account = str(r.account);
  if (account !== null) out.account = account;
  const address = parseAddress(r.address);
  if (address !== null) out.address = address;
  const error = str(r.error);
  if (error !== null) out.error = error;
  return out;
}

export async function readServer(fs: FsPort, cloud: string, name: string): Promise<CloudServer | null> {
  const path = `${serverDir(cloud, name)}/${RECORD_FILE}`;
  if (!(await fs.exists(path))) return null;
  const text = fs.readFilePrivate ? await fs.readFilePrivate(path) : await fs.readFile(path);
  return parseRecord(text);
}

export async function writeServer(fs: FsPort, cloud: string, server: CloudServer): Promise<void> {
  const dir = serverDir(cloud, server.name);
  await fs.mkdir(cloud, 0o700);
  await fs.mkdir(serversDir(cloud), 0o700);
  await fs.mkdir(dir, 0o700);
  await fs.writeFileAtomic(`${dir}/${RECORD_FILE}`, `${JSON.stringify(server, null, 2)}\n`, 0o600);
}

/** Every server with a readable record, by name. A directory with no record (or a broken one) is skipped, not fatal. */
export async function listServers(fs: FsPort, cloud: string): Promise<CloudServer[]> {
  const dir = serversDir(cloud);
  if (!fs.listDir || !(await fs.exists(dir))) return [];
  const out: CloudServer[] = [];
  for (const name of (await fs.listDir(dir)).sort()) {
    if (!isServerName(name)) continue;
    try {
      const server = await readServer(fs, cloud, name);
      if (server !== null) out.push(server);
    } catch {
      // An unreadable record (a permission refusal) is the operator's to fix; `list` shows what it can.
    }
  }
  return out;
}

/** What a server foxden rented at `host` (`deploy@<ip>`) was sized for: so `init`, run straight after, does
 * not ask again; empty when the host is not one of them. */
export async function productsForHost(fs: FsPort, cloud: string, host: string, since?: string): Promise<string[]> {
  const server = (await listServers(fs, cloud)).find(
    (s) => s.status === "ready" && s.ipv4 !== null && `deploy@${s.ipv4}` === host && (since === undefined || s.createdAt >= since),
  );
  return server?.products ?? [];
}

/** The free address a server foxden rented at `host` (`deploy@<ip>`) holds and points at it: so `init` can offer it
 * as the web address; null when the host is not one of them, or has none. */
export async function hostedAddressForHost(fs: FsPort, cloud: string, host: string): Promise<string | null> {
  const server = (await listServers(fs, cloud)).find(
    (s) => s.status === "ready" && s.ipv4 !== null && `deploy@${s.ipv4}` === host && s.address?.ipv4 === s.ipv4,
  );
  return server?.address?.fqdn ?? null;
}

/** The selected Arctic capacity follows this server into later init invocations. */
export async function tierForHost(fs: FsPort, cloud: string, host: string): Promise<string | null> {
  return (await listServers(fs, cloud)).find((s) => s.status === "ready" && s.products.length === 1 && s.products[0] === "recall" && s.ipv4 !== null && `deploy@${s.ipv4}` === host)?.tier ?? null;
}
