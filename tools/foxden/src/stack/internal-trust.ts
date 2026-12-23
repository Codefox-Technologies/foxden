/**
 * Internal TLS (`--tls-mode internal`): the shared Caddy signs every app's certificate with its own root, so an app
 * calling another over https (a product asking Admin for its sign-in keys, Admin reading a product's state) refuses
 * it until the app trusts that root. `foxden init` copies the root out of Caddy and gives each app on the box a
 * `compose.override.yaml` that mounts it, points Node at it and maps every suite host to this box. `foxden restart`
 * and `foxden update` already read that file (`stack/compose.ts`), so the trust survives both.
 *
 * The file is the operator's by name: foxden writes it only while it is absent or still carries {@link TRUST_MARKER},
 * and leaves one an operator wrote alone. A file foxden wrote is merged into, never replaced ({@link mergeTrustOverride}):
 * a later `foxden init` that adds an app keeps every host, service and setting the file already had (its comments
 * aside: the marker is the one comment it keeps).
 */
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

/** Where the root lives on the box, and where each app container sees it. */
export const INTERNAL_ROOT_PATH = "/etc/foxden/internal-root.crt";
/** Caddy's own copy, inside the ingress container. */
export const CADDY_ROOT_PATH = "/data/caddy/pki/authorities/local/root.crt";
/** The first line of a file foxden wrote; a file without it is the operator's. */
export const TRUST_MARKER = "# Written by foxden init for --tls-mode internal; a file without this line is left alone.";

/** Services that never call another app over https: databases, the one-shot migrator, the updater, renderers, proxies. */
const NO_TRUST = new Set(["db", "postgres", "redis", "minio", "migrate", "updater", "renderer", "caddy"]);

/** A service that calls out. One that joins another's network (`network_mode: "service:app"`, Fennec's worker) gets
 * no `extra_hosts`: Docker refuses the pair ("conflicting options: custom host-to-IP mapping and the network mode"),
 * and the service already resolves the suite's hosts through the one whose network it shares. */
export interface TrustService {
  name: string;
  sharesNetwork: boolean;
  /** The service's compose profiles; empty for one that always runs. */
  profiles: string[];
}

type Target = string | TrustService;
const nameOf = (t: Target): string => (typeof t === "string" ? t : t.name);
const sharesNetwork = (t: Target): boolean => typeof t !== "string" && t.sharesNetwork;

/** The services of one compose file that call out, in the file's order. */
export function trustServices(composeYaml: string): TrustService[] {
  const doc = parseYaml(composeYaml) as { services?: Record<string, { network_mode?: unknown; profiles?: unknown } | null> } | null;
  return Object.entries(doc?.services ?? {})
    .filter(([name]) => !NO_TRUST.has(name))
    .map(([name, s]) => ({
      name,
      sharesNetwork: typeof s?.network_mode === "string" && s.network_mode.startsWith("service:"),
      profiles: Array.isArray(s?.profiles) ? s.profiles.map(String) : [],
    }));
}

/** Those of {@link trustServices} that `docker compose up` may name on this box: one behind a profile the box has
 * not enabled stays off, since naming a service starts it whatever its profile. */
export function activeTrustServices(services: readonly TrustService[], composeProfiles: string): string[] {
  const on = new Set(composeProfiles.split(",").map((p) => p.trim()).filter(Boolean));
  return services.filter((s) => s.profiles.length === 0 || s.profiles.some((p) => on.has(p))).map((s) => s.name);
}

/** The override for one app: each service gets the root, Node's pointer to it, and the suite's hosts on this box
 * (the hosts only where the service has a network of its own, {@link TrustService}). */
export function trustOverride(services: readonly Target[], hosts: readonly string[]): string {
  const extra = JSON.stringify([...new Set(hosts)].sort().map((h) => `${h}:host-gateway`));
  const lines = [TRUST_MARKER, "services:"];
  for (const service of services) {
    lines.push(`  ${nameOf(service)}:`);
    if (!sharesNetwork(service)) lines.push(`    extra_hosts: ${extra}`);
    lines.push(
      `    environment: { NODE_EXTRA_CA_CERTS: ${INTERNAL_ROOT_PATH} }`,
      `    volumes: ["${INTERNAL_ROOT_PATH}:${INTERNAL_ROOT_PATH}:ro"]`,
    );
  }
  return `${lines.join("\n")}\n`;
}

type Service = { extra_hosts?: unknown; environment?: unknown; volumes?: unknown; [key: string]: unknown };

/** What a later run writes over a file foxden wrote (`held`): {@link trustOverride}'s lines added to what is there.
 * Hosts and volumes are a union, Node's pointer is set in either environment form, and every other service, key and
 * value stays, except `extra_hosts` on a service that shares another's network: Docker refuses any there, so a file
 * written before that rule is mended. With nothing beyond what this run would write, the text is
 * {@link trustOverride}'s, byte for byte. */
export function mergeTrustOverride(held: string | null, services: readonly Target[], hosts: readonly string[]): string {
  const fresh = trustOverride(services, hosts);
  if (held === null) return fresh;
  let doc: { services?: Record<string, Service | null>; [key: string]: unknown };
  try {
    doc = (parseYaml(held) as typeof doc | null) ?? {};
  } catch {
    return fresh; // not YAML compose could read either: nothing in it to keep
  }
  const all = (doc.services ??= {});
  const ours = parseYaml(fresh) as { services: Record<string, Service> };
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
  const joined = new Set(services.filter(sharesNetwork).map(nameOf));
  for (const [name, add] of Object.entries(ours.services)) {
    const s: Service = all[name] ?? {};
    all[name] = s;
    if (joined.has(name)) delete s.extra_hosts;
    else s.extra_hosts = [...new Set([...list(s.extra_hosts), ...list(add.extra_hosts)])].sort();
    s.volumes = [...new Set([...list(s.volumes), ...list(add.volumes)])];
    if (Array.isArray(s.environment)) {
      s.environment = [...list(s.environment).filter((e) => !e.startsWith("NODE_EXTRA_CA_CERTS=")), `NODE_EXTRA_CA_CERTS=${INTERNAL_ROOT_PATH}`];
    } else {
      s.environment = { ...((s.environment as Record<string, unknown> | null) ?? {}), NODE_EXTRA_CA_CERTS: INTERNAL_ROOT_PATH };
    }
  }
  if (JSON.stringify(doc) === JSON.stringify(ours)) return fresh;
  return `${TRUST_MARKER}\n${stringifyYaml(doc)}`;
}
