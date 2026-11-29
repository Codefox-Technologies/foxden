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

/** The services of one compose file that call out, in the file's order. */
export function trustServices(composeYaml: string): string[] {
  const doc = parseYaml(composeYaml) as { services?: Record<string, unknown> } | null;
  return Object.keys(doc?.services ?? {}).filter((name) => !NO_TRUST.has(name));
}

/** The override for one app: each service gets the root, Node's pointer to it, and the suite's hosts on this box. */
export function trustOverride(services: readonly string[], hosts: readonly string[]): string {
  const extra = JSON.stringify([...new Set(hosts)].sort().map((h) => `${h}:host-gateway`));
  const lines = [TRUST_MARKER, "services:"];
  for (const service of services) {
    lines.push(
      `  ${service}:`,
      `    extra_hosts: ${extra}`,
      `    environment: { NODE_EXTRA_CA_CERTS: ${INTERNAL_ROOT_PATH} }`,
      `    volumes: ["${INTERNAL_ROOT_PATH}:${INTERNAL_ROOT_PATH}:ro"]`,
    );
  }
  return `${lines.join("\n")}\n`;
}

type Service = { extra_hosts?: unknown; environment?: unknown; volumes?: unknown; [key: string]: unknown };

/** What a later run writes over a file foxden wrote (`held`): {@link trustOverride}'s lines added to what is there.
 * Hosts and volumes are a union, Node's pointer is set in either environment form, and every other service, key and
 * value stays. With nothing beyond what this run would write, the text is {@link trustOverride}'s, byte for byte. */
export function mergeTrustOverride(held: string | null, services: readonly string[], hosts: readonly string[]): string {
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
  for (const [name, add] of Object.entries(ours.services)) {
    const s: Service = all[name] ?? {};
    all[name] = s;
    s.extra_hosts = [...new Set([...list(s.extra_hosts), ...list(add.extra_hosts)])].sort();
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
