/**
 * The suite as one compose project on a box: every installed product inside the project `foxden`, one container per
 * service, each product still updated, rolled back and restarted on its own.
 *
 * A root file cannot simply `include:` each product's compose files: they all name a service `app`, `db` and `migrate`,
 * a volume `pgdata` or `updater-state` and a network `render`, and compose refuses two included resources of one name.
 * Renaming inside the product files would break every standalone install. So the box renders: `docker compose config
 * --no-interpolate --no-normalize` over the product's own files, overlays and profiles (compose itself does the merge,
 * `!reset` and `!override` included), and `renderProduct` turns that model into a file that cannot collide:
 *
 *   - every service key gets the product's id in front (`app` -> `fennec-app`), and so does every reference to it;
 *   - every container keeps the name it had (`codefox-crm-app-1`), so runbooks, monitors and backup scripts still work;
 *   - every volume and network is the one already on the box, by its real name, and external, so compose never
 *     creates, relabels or deletes data or a network a running updater is attached to;
 *   - each service answers on its product's networks under its old name (`app`, `db`) and a dotted one
 *     (`app.codefox-crm`), which the box updater reaches without rewriting it;
 *   - the build variable is the product's own (`FENNEC_TAG`), held in the suite's `.env`, the one place a value there
 *     outranks the product's `.env` (compose gives the root project's environment precedence over an include's).
 *
 * Interpolation stays `${...}` in the rendered file and is resolved by each include's own `env_file`, the product's
 * `.env`, so no secret is ever written out (`renderProduct` refuses a file that would carry one).
 *
 * Pure except where it takes `FsPort`. tests/unit/suite-stack.test.ts renders every product's real files.
 */
import { parse, stringify } from "yaml";
import { readEnvValues } from "../env/parse.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { FsPort } from "../ports/fs.ts";

export const SUITE_DIR = "/opt/foxden";
export const SUITE_PROJECT = "foxden";
export const SUITE_COMPOSE = `${SUITE_DIR}/compose.yml`;
export const SUITE_ENV = `${SUITE_DIR}/.env`;
export const SUITE_PRODUCTS_DIR = `${SUITE_DIR}/products`;

/** Where a product's rendered file lives, relative to the suite directory (what the root's `include:` names). */
export function suiteProductPath(manifest: Pick<Manifest, "id">): string {
  return `products/${manifest.id}.yml`;
}

/** The variable that carries a product's build inside the suite: `FENNEC_TAG`, never a shared `TAG`. */
export function suiteTagVar(manifest: Pick<Manifest, "id">): string {
  return `${manifest.id.toUpperCase().replace(/-/g, "_")}_TAG`;
}

/** A product's service inside the suite project. */
export function suiteService(manifest: Pick<Manifest, "id">, service: string): string {
  return `${manifest.id}-${service}`;
}

/** `docker compose` for the suite project, from anywhere on the box. */
export function suiteComposeArgv(): string[] {
  return ["docker", "compose", "--project-directory", SUITE_DIR, "-p", SUITE_PROJECT, "-f", SUITE_COMPOSE];
}

/**
 * The compose project a product's containers, volumes and networks were made under when it ran alone: the names the
 * suite keeps. The product's `.env` can set it (`COMPOSE_PROJECT_NAME`, Arctic's `STACK_NAME`), else the manifest's.
 */
export function legacyProject(manifest: Manifest, env: ReadonlyMap<string, string>): string {
  const own = (env.get("COMPOSE_PROJECT_NAME") ?? env.get("STACK_NAME") ?? "").trim();
  return /^[a-z0-9][a-z0-9_-]*$/.test(own) ? own : manifest.stack.name;
}

/** The read that `renderProduct` takes as its model: the product's own compose argv plus this. */
export const RENDER_CONFIG_ARGS = ["config", "--no-interpolate", "--no-normalize", "--format", "json"];

/** A volume or network the rendered file names as external, which must exist before the product starts. */
export interface EnsuredNetwork {
  name: string;
  internal: boolean;
}

export interface RenderedProduct {
  /** The file's text, as the root's `include:` reads it. */
  text: string;
  /** Every service in the suite project that belongs to this product, sorted. */
  services: string[];
  /** The original service name of each, keyed by its suite name. */
  original: Record<string, string>;
  networks: EnsuredNetwork[];
  volumes: string[];
}

export interface RenderInput {
  manifest: Manifest;
  /** The JSON `docker compose config` printed for the product's own files. */
  model: unknown;
  /** The product's COMPOSE_PROFILES: which profiled services this install runs. */
  profiles: readonly string[];
  /** `legacyProject(...)`. */
  project: string;
  /** Values the file must never contain (the product's secrets, from its `.env`). */
  secrets?: readonly string[];
}

/** Services the box updater replaced, never rendered into the suite. */
const NEVER_RENDERED = new Set(["updater"]);
const NAME = /^[a-z0-9][a-z0-9_.-]*$/;
/** Top-level keys a rendered file may carry; anything else is a feature this renderer has not been taught. */
const TOP_LEVEL = new Set(["name", "services", "networks", "volumes"]);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function fail(manifest: Manifest, why: string): never {
  throw new Error(`foxden: ${manifest.title}'s compose files cannot join the suite: ${why}`);
}

/** Every `${TAG...}` (and a bare `$TAG`) in a string becomes the product's own build variable. */
function retag(value: string, tagVar: string): string {
  return value.replace(/\$\{TAG(?=[:}?-])/g, `\${${tagVar}`).replace(/\$TAG(?![A-Za-z0-9_])/g, `$${tagVar}`);
}

function retagDeep(value: unknown, tagVar: string): unknown {
  if (typeof value === "string") return retag(value, tagVar);
  if (Array.isArray(value)) return value.map((v) => retagDeep(v, tagVar));
  if (isObj(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, retagDeep(v, tagVar)]));
  return value;
}

/** The service's networks as a map, the implicit `default` made explicit. */
function serviceNetworks(svc: Obj): Record<string, Obj> {
  const raw = svc.networks;
  if (raw === undefined || raw === null) return { default: {} };
  if (Array.isArray(raw)) return Object.fromEntries(raw.map((n) => [String(n), {}]));
  if (isObj(raw)) return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, isObj(v) ? { ...v } : {}]));
  return { default: {} };
}

export function renderProduct(input: RenderInput): RenderedProduct {
  const { manifest, project } = input;
  if (!NAME.test(project)) fail(manifest, `"${project}" is not a compose project name.`);
  if (!isObj(input.model) || !isObj(input.model.services)) fail(manifest, "docker compose printed no services.");
  for (const key of Object.keys(input.model)) {
    if (!TOP_LEVEL.has(key) && !key.startsWith("x-")) fail(manifest, `the top-level "${key}" is not something the suite renders yet.`);
  }
  const tagVar = suiteTagVar(manifest);
  const active = new Set(input.profiles.filter((p) => p !== ""));
  const allServices = input.model.services as Record<string, unknown>;

  // Which services this install runs: no profile, or a profile it turned on; never the old sidecar.
  const kept = Object.keys(allServices)
    .filter((name) => !NEVER_RENDERED.has(name))
    .filter((name) => {
      const svc = allServices[name];
      if (!isObj(svc)) fail(manifest, `service "${name}" is not a mapping.`);
      const profiles = Array.isArray(svc.profiles) ? svc.profiles.map(String) : [];
      return profiles.length === 0 || profiles.some((p) => active.has(p));
    })
    .sort();
  if (kept.length === 0) fail(manifest, "no service is left once its profiles are applied.");
  const keptSet = new Set(kept);
  const rename = (s: string) => suiteService(manifest, s);

  const topNetworks = isObj(input.model.networks) ? (input.model.networks as Record<string, unknown>) : {};
  const topVolumes = isObj(input.model.volumes) ? (input.model.volumes as Record<string, unknown>) : {};
  const usedNetworks = new Set<string>();
  const usedVolumes = new Set<string>();

  const services: Obj = {};
  const original: Record<string, string> = {};
  for (const name of kept) {
    const svc = { ...(allServices[name] as Obj) };
    if (svc.extends !== undefined) fail(manifest, `service "${name}" uses extends, which config should have resolved.`);
    delete svc.profiles;
    const scaled = (isObj(svc.deploy) && typeof svc.deploy.replicas === "number" && svc.deploy.replicas > 1) || (typeof svc.scale === "number" && svc.scale > 1);
    if (scaled) fail(manifest, `service "${name}" runs more than one replica, so its container name cannot be kept.`);
    if (svc.container_name === undefined) svc.container_name = `${project}-${name}-1`;

    // depends_on: only within the product, and only on what is rendered.
    if (Array.isArray(svc.depends_on)) {
      svc.depends_on = svc.depends_on.map(String).filter((d) => keptSet.has(d)).map(rename);
    } else if (isObj(svc.depends_on)) {
      svc.depends_on = Object.fromEntries(Object.entries(svc.depends_on).filter(([d]) => keptSet.has(d)).map(([d, v]) => [rename(d), v]));
    }
    if (Array.isArray(svc.depends_on) && svc.depends_on.length === 0) delete svc.depends_on;
    if (isObj(svc.depends_on) && Object.keys(svc.depends_on).length === 0) delete svc.depends_on;

    for (const key of ["links", "volumes_from"] as const) {
      if (svc[key] === undefined) continue;
      if (!Array.isArray(svc[key])) fail(manifest, `service "${name}"'s ${key} is not a list.`);
      svc[key] = (svc[key] as unknown[]).map((ref) => {
        const [target, ...rest] = String(ref).split(":");
        const t = target!.startsWith("container") ? target! : keptSet.has(target!) ? rename(target!) : fail(manifest, `service "${name}" refers to "${target}", which is not rendered.`);
        return [t, ...rest].join(":");
      });
    }

    if (typeof svc.network_mode === "string") {
      const m = /^service:(.+)$/.exec(svc.network_mode);
      if (m) {
        if (!keptSet.has(m[1]!)) fail(manifest, `service "${name}" shares the network of "${m[1]}", which is not rendered.`);
        svc.network_mode = `service:${rename(m[1]!)}`;
      }
    } else {
      const nets = serviceNetworks(svc);
      const out: Obj = {};
      for (const [net, opts] of Object.entries(nets)) {
        usedNetworks.add(net);
        const aliases = Array.isArray(opts.aliases) ? opts.aliases.map(String) : [];
        // The old DNS name, and a dotted one the box updater keeps as written.
        out[`${manifest.id}-${net}`] = { ...opts, aliases: [...new Set([...aliases, name, `${name}.${project}`])] };
      }
      svc.networks = out;
    }

    if (Array.isArray(svc.volumes)) {
      svc.volumes = svc.volumes.map((v) => {
        if (typeof v === "string") {
          const [src, ...rest] = v.split(":");
          if (rest.length > 0 && src !== undefined && src in topVolumes) {
            usedVolumes.add(src);
            return [`${manifest.id}-${src}`, ...rest].join(":");
          }
          return v;
        }
        if (isObj(v) && v.type === "volume" && typeof v.source === "string" && v.source in topVolumes) {
          usedVolumes.add(v.source);
          return { ...v, source: `${manifest.id}-${v.source}` };
        }
        return v;
      });
    }
    const suiteName = rename(name);
    services[suiteName] = svc;
    original[suiteName] = name;
  }

  const networks: Obj = {};
  const ensuredNetworks: EnsuredNetwork[] = [];
  for (const net of [...usedNetworks].sort()) {
    const decl = isObj(topNetworks[net]) ? (topNetworks[net] as Obj) : {};
    const real = typeof decl.name === "string" ? decl.name : `${project}_${net}`;
    if (!NAME.test(real) && !decl.external) fail(manifest, `network "${net}" has no plain name.`);
    networks[`${manifest.id}-${net}`] = { name: real, external: true };
    if (decl.external !== true) ensuredNetworks.push({ name: real, internal: decl.internal === true });
  }
  const volumes: Obj = {};
  const ensuredVolumes: string[] = [];
  for (const vol of [...usedVolumes].sort()) {
    const decl = isObj(topVolumes[vol]) ? (topVolumes[vol] as Obj) : {};
    const real = typeof decl.name === "string" ? decl.name : `${project}_${vol}`;
    volumes[`${manifest.id}-${vol}`] = { name: real, external: true };
    if (decl.external !== true) ensuredVolumes.push(real);
  }

  const doc = retagDeep({ services, ...(Object.keys(networks).length > 0 ? { networks } : {}), ...(Object.keys(volumes).length > 0 ? { volumes } : {}) }, tagVar);
  const header = [
    `# Generated by foxden from ${manifest.name}'s own compose files (project ${project}). Never edit by hand:`,
    "# `foxden suite join` and `foxden update` write it again from the product's files.",
  ];
  const text = `${header.join("\n")}\n${stringify(doc, { lineWidth: 0 })}`;
  for (const secret of input.secrets ?? []) {
    if (secret.length >= 8 && text.includes(secret)) fail(manifest, "the rendered file would carry a secret from its .env; nothing was written.");
  }
  return { text, services: Object.keys(services).sort(), original, networks: ensuredNetworks, volumes: ensuredVolumes.sort() };
}

/** A product inside the suite: which manifest, and the directory its own files and `.env` live in. */
export interface SuiteMember {
  id: string;
  installDir: string;
}

const MEMBER_DIR = /^\/[A-Za-z0-9_./-]+$/;

/** The root file: the project's name and one include per member, each interpolated from its product's own `.env`. */
export function rootCompose(members: readonly SuiteMember[]): string {
  const sorted = [...members].sort((a, b) => a.id.localeCompare(b.id));
  const lines = [
    "# Generated by foxden: the suite as one compose project. One include per installed product, rendered from that",
    "# product's own compose files into products/<id>.yml. Never edit by hand; never `down` or `--remove-orphans` it.",
    `name: ${SUITE_PROJECT}`,
    "include:",
  ];
  for (const m of sorted) {
    if (!/^[a-z][a-z0-9-]*$/.test(m.id) || !MEMBER_DIR.test(m.installDir) || m.installDir.includes("/..")) {
      throw new Error(`foxden: "${m.id}" at "${m.installDir}" cannot be a suite member.`);
    }
    lines.push(`  - path: products/${m.id}.yml`, `    project_directory: ${m.installDir}`, `    env_file: ${m.installDir}/.env`);
  }
  return `${lines.join("\n")}\n`;
}

/** The members a root file names, in its order; empty for a file this module did not write. */
export function parseRoot(text: string): SuiteMember[] {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch {
    return [];
  }
  if (!isObj(doc) || !Array.isArray(doc.include)) return [];
  const members: SuiteMember[] = [];
  for (const entry of doc.include) {
    if (!isObj(entry)) continue;
    const m = /^products\/([a-z][a-z0-9-]*)\.yml$/.exec(String(entry.path ?? ""));
    const dir = String(entry.project_directory ?? "");
    if (m && MEMBER_DIR.test(dir)) members.push({ id: m[1]!, installDir: dir });
  }
  return members;
}

/** The suite's `.env`: which file compose reads, and each member's build. Anything else in it is dropped, because a
 * value here would outrank the same key in every product's `.env`. */
export function suiteEnv(existing: string | null, set: Readonly<Record<string, string>>, drop: readonly string[] = []): string {
  const values = new Map<string, string>();
  for (const [k, v] of existing ? readEnvValues(existing) : new Map<string, string>()) {
    if (/^[A-Z][A-Z0-9_]*_TAG$/.test(k)) values.set(k, v);
  }
  for (const [k, v] of Object.entries(set)) {
    if (!/^[A-Z][A-Z0-9_]*_TAG$/.test(k) || !/^([0-9a-f]{40}|latest)$/.test(v)) throw new Error(`foxden: the suite's .env cannot hold ${k}=${v}.`);
    values.set(k, v);
  }
  for (const k of drop) values.delete(k);
  const lines = [
    "# Generated by foxden. Only each product's build lives here: a key in this file outranks the products' own .env.",
    "COMPOSE_FILE=compose.yml",
    ...[...values].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`),
  ];
  return `${lines.join("\n")}\n`;
}

/** The members the box's root file names now (empty when the box has no suite). */
export async function readSuiteMembers(fs: Pick<FsPort, "exists" | "readFile">): Promise<SuiteMember[]> {
  if (!(await fs.exists(SUITE_COMPOSE))) return [];
  return parseRoot(await fs.readFile(SUITE_COMPOSE));
}

/** Is this product, at this directory, inside the suite project? */
export async function suiteMemberOf(fs: Pick<FsPort, "exists" | "readFile">, manifest: Pick<Manifest, "id">, installDir: string): Promise<boolean> {
  return (await readSuiteMembers(fs)).some((m) => m.id === manifest.id && m.installDir === installDir);
}

/** The suite names of a product's services, from its rendered file on the box (empty when it has none). */
export function renderedServices(text: string): string[] {
  try {
    const doc = parse(text);
    return isObj(doc) && isObj(doc.services) ? Object.keys(doc.services).sort() : [];
  } catch {
    return [];
  }
}

/** The build a product is pinned to: its `.env`'s TAG alone, its variable in the suite's `.env` inside the suite. */
export async function pinnedTag(fs: Pick<FsPort, "exists" | "readFile">, manifest: Pick<Manifest, "id">, installDir: string, env: ReadonlyMap<string, string>): Promise<string> {
  if (await suiteMemberOf(fs, manifest, installDir)) {
    return (readEnvValues(await fs.readFile(SUITE_ENV)).get(suiteTagVar(manifest)) ?? "").trim();
  }
  return (env.get("TAG") ?? "").trim();
}
