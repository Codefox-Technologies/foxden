/**
 * The box's one updater (packages/updater/box), as `foxden init` and `foxden update` put it on a box: its compose file
 * embedded in the binary the way `box-postgres.ts` embeds the Postgres server's, plus the two things generated from
 * the manifests of the products installed on the box: one row per product (`apps/<appId>.env`) and the compose
 * overlay that mounts each product's directory and joins its network (`apps.compose.yml`).
 *
 * The rows are read by the updater on every request, so a changed row needs no restart. `apps.compose.yml` and
 * `.env` are compose's, so a change to either recreates the container: which is why the recreate is the one thing
 * `enable.ts` refuses while any product's update is running.
 *
 * Pure except `planBoxUpdater`, which reads through `FsPort`; `applyBoxUpdater` writes through it. Every value that
 * lands in a row is judged first: a row is `KEY=value`, one line, no quotes, so a value that could break out of it is
 * refused before a byte is written. tests/unit/box-updater.test.ts holds the embedded compose file byte-identical to
 * the repo's.
 */
import boxCompose from "../../../../packages/updater/box/compose.yml" with { type: "text" };
import { loadManifest, MANIFEST_IDS } from "../manifest/load.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { FsPort } from "../ports/fs.ts";
import { SUITE_DIR, SUITE_PROJECT, suiteMemberOf, suiteService, suiteTagVar } from "./suite.ts";

/** What the box updater's files need of a filesystem: `foxden init` gives it a view over its own `ExecContext`. */
export type BoxFs = Pick<FsPort, "readFile" | "exists" | "writeFileAtomic" | "mkdir" | "listDir">;

/** The container every foxden surface reaches the updater's routes through (`docker exec foxden-updater wget ...`). */
export const BOX_UPDATER_CONTAINER = "foxden-updater";
/** Its own compose project: no product's `up -d` can name it, so an update can never recreate the updater running it. */
export const BOX_UPDATER_PROJECT = "foxden-updater";
export const BOX_UPDATER_DIR = "/opt/foxden-updater";
export const BOX_UPDATER_APPS_DIR = `${BOX_UPDATER_DIR}/apps`;
const COMPOSE_FILE_NAME = "compose.yml";
const APPS_COMPOSE_NAME = "apps.compose.yml";
const ENV_NAME = ".env";

/** The image repositories: the suite's one updater, and an Arctic-only box's own. */
export const BOX_UPDATER_REPO = "codefox-updater";
export const BOX_UPDATER_ARCTIC_REPO = "codefox-recall-updater";

/** The compose file, byte for byte what packages/updater/box ships. */
export const BOX_UPDATER_COMPOSE: string = boxCompose as string;

/** `docker compose` for the box updater's own project (its one service is `updater`): what `foxden logs updater` reads. */
export function boxUpdaterComposeArgv(): string[] {
  return ["docker", "compose", "--project-directory", BOX_UPDATER_DIR, "-p", BOX_UPDATER_PROJECT];
}

/** `up -d` for the box updater alone. `force` is for a changed file or image, never a plain start. */
export function boxUpdaterUpArgv(force: boolean): string[] {
  return [...boxUpdaterComposeArgv(), "up", "-d", ...(force ? ["--force-recreate"] : [])];
}

/**
 * `docker network create` for a product's default network, before the product has ever started. The updater joins that
 * network as an external one, so on a first install, where the updater starts the product, it has to exist first. The
 * two labels are Compose's own: with them the product's first `up` takes this network as its default one.
 */
export function productNetworkCreateArgv(project: string): string[] {
  return ["docker", "network", "create", "--label", `com.docker.compose.project=${project}`, "--label", "com.docker.compose.network=default", `${project}_default`];
}

/** A word in a row: what a path, a service, a URL or a driver string is made of. */
const WORD = /^[A-Za-z0-9_./:-]+$/;

/** One line of a row. A value is one word; a list of services is words joined by single spaces. */
function rowLine(key: string, value: string, list = false): string {
  if (!(list ? value.split(" ") : [value]).every((w) => WORD.test(w))) {
    throw new Error(`foxden: "${key}" cannot take "${value}" in the box updater's row: only letters, digits and _ . / : - (one line, no quotes).`);
  }
  return `${key}=${value}`;
}

function word(key: string, value: string): string {
  if (!WORD.test(value)) throw new Error(`foxden: "${key}" cannot be "${value}" in the box updater's files: only letters, digits and _ . / : -`);
  return value;
}

/** The product's row, from its manifest and where it is installed. */
export function appRow(manifest: Manifest, installDir: string, opts: { sharedProject?: boolean } = {}): string {
  const u = manifest.updater;
  if (u === undefined) throw new Error(`foxden: ${manifest.name} has no updater row to write.`);
  if (!installDir.startsWith("/")) throw new Error(`foxden: the install directory for ${manifest.name} must be absolute, not "${installDir}".`);
  const box = manifest.stack.boxPostgres;
  // Two products in one compose project each own only their services: the row must say which.
  if (opts.sharedProject && u.drain) throw new Error("A draining app and worker need their own compose project.");
  if (opts.sharedProject === true && u.services === undefined) {
    throw new Error(`foxden: ${manifest.name} shares compose project ${manifest.stack.name} with another product on this box, so its manifest must name its updater services.`);
  }
  const lines = [
    rowLine("UPDATER_APP_ID", u.appId),
    rowLine("UPDATER_STACK_DIR", installDir),
    rowLine("COMPOSE_PROJECT_NAME", manifest.stack.name),
    rowLine("UPDATER_SECRET_ENV", u.secretEnv),
    rowLine("UPDATER_COMPOSE_FILE", manifest.stack.composeFiles.join(":")),
    rowLine("UPDATER_REGISTRY_ENV", u.registryEnv),
    rowLine("UPDATER_SNAPSHOT", u.snapshot),
    ...(box !== undefined
      ? [rowLine("UPDATER_SNAPSHOT_BOX", `${box.database}:${box.owner}`), rowLine("UPDATER_SNAPSHOT_BOX_OVERLAY", box.overlay)]
      : []),
    rowLine("UPDATER_HEALTH_URL", u.healthUrl),
    ...(u.image !== undefined ? [rowLine("UPDATER_IMAGE", u.image)] : []),
    ...(u.tagVar !== undefined && u.tagVar !== "TAG" ? [rowLine("UPDATER_TAG_VAR", u.tagVar)] : []),
    rowLine("UPDATER_MIN_FREE_GB", String(u.minFreeGb ?? 4)),
    ...(u.drain ? [rowLine("UPDATER_DRAIN", "1")] : []),
    ...(u.stopFirst ? [rowLine("UPDATER_STOP_FIRST", u.stopFirst.join(" "), true)] : []),
    ...(u.healthyServices ? [rowLine("UPDATER_HEALTHY_SERVICES", u.healthyServices.join(" "), true)] : []),
    ...(u.rollbackPolls !== undefined ? [rowLine("UPDATER_ROLLBACK_POLLS", String(u.rollbackPolls))] : []),
    ...(u.services ? [rowLine("UPDATER_SERVICES", u.services.join(" "), true)] : []),
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * The product's row when it runs inside the suite project (src/stack/suite.ts): the compose project and directory are
 * the suite's, its build is its own variable in the suite's `.env`, every service it names is its suite name, and the
 * operator's keys (secret, pull pair, disk floor, automatic updates) are still read from the product's own `.env`.
 */
export function suiteAppRow(manifest: Manifest, installDir: string, opts: SuiteRowInput): string {
  const u = manifest.updater;
  if (u === undefined) throw new Error(`foxden: ${manifest.name} has no updater row to write.`);
  if (!installDir.startsWith("/")) throw new Error(`foxden: the install directory for ${manifest.name} must be absolute, not "${installDir}".`);
  if (u.drain) throw new Error("A draining app and worker need their own compose project.");
  const s = (svc: string) => suiteService(manifest, svc);
  const owned = (list: readonly string[]) => list.map(s).filter((x) => opts.services.includes(x));
  const services = u.services ? owned(u.services) : opts.services.filter((x) => !UPDATER_NEVER.has(opts.original[x] ?? ""));
  if (services.length === 0) throw new Error(`foxden: ${manifest.name} has no service an update could recreate inside the suite.`);
  const health = u.healthUrl.replace(/^http:\/\/([a-z0-9_-]+)([:/])/, (_m, host: string, rest: string) => `http://${host}.${opts.project}${rest}`);
  const lines = [
    rowLine("UPDATER_APP_ID", u.appId),
    rowLine("UPDATER_STACK_DIR", SUITE_DIR),
    rowLine("COMPOSE_PROJECT_NAME", SUITE_PROJECT),
    rowLine("UPDATER_ENV_FILE", `${installDir}/.env`),
    rowLine("UPDATER_NETWORK", `${opts.project}_default`),
    rowLine("UPDATER_SECRET_ENV", u.secretEnv),
    rowLine("UPDATER_COMPOSE_FILE", "compose.yml"),
    rowLine("UPDATER_REGISTRY_ENV", u.registryEnv),
    rowLine("UPDATER_SNAPSHOT", opts.snapshot),
    rowLine("UPDATER_HEALTH_URL", health),
    ...(u.image !== undefined ? [rowLine("UPDATER_IMAGE", u.image)] : []),
    rowLine("UPDATER_TAG_VAR", suiteTagVar(manifest)),
    rowLine("UPDATER_MIN_FREE_GB", String(u.minFreeGb ?? 4)),
    ...(u.stopFirst && owned(u.stopFirst).length > 0 ? [rowLine("UPDATER_STOP_FIRST", owned(u.stopFirst).join(" "), true)] : []),
    ...(u.healthyServices && owned(u.healthyServices).length > 0 ? [rowLine("UPDATER_HEALTHY_SERVICES", owned(u.healthyServices).join(" "), true)] : []),
    ...(u.rollbackPolls !== undefined ? [rowLine("UPDATER_ROLLBACK_POLLS", String(u.rollbackPolls))] : []),
    rowLine("UPDATER_SERVICES", services.join(" "), true),
  ];
  return `${lines.join("\n")}\n`;
}

/** Never recreated by an update (the updater's own default UPDATER_EXCLUDE): Arctic's TLS edge. */
const UPDATER_NEVER = new Set(["caddy"]);

export interface SuiteRowInput {
  /** The product's old compose project (`legacyProject`): its network and container names. */
  project: string;
  /** Its services in the suite project, and each one's original name (`renderProduct`). */
  services: readonly string[];
  original: Readonly<Record<string, string>>;
  /** The snapshot driver, resolved: `pgbox:<container>:<db>:<owner>`. */
  snapshot: string;
}

/** What `apps.compose.yml` needs from a row: where the product lives and which network it is on. */
export interface BoxRow {
  appId: string;
  stackDir: string;
  project: string;
  /** The key in the product's `.env` holding its updater secret. */
  secretEnv: string;
  /** The product's own `.env` when it is not the stack directory's (a suite member). */
  envFile?: string;
  /** The product's network the updater joins as `updater`: `<project>_default` unless the row says. */
  network?: string;
  drain?: true;
}

/** A row's text as its fields; null when it lacks one the box updater needs. */
export function parseRow(text: string): BoxRow | null {
  const values = new Map<string, string>();
  for (const line of text.split("\n")) {
    const i = line.indexOf("=");
    if (i > 0 && !line.startsWith("#")) values.set(line.slice(0, i), line.slice(i + 1).trim());
  }
  const appId = values.get("UPDATER_APP_ID");
  const stackDir = values.get("UPDATER_STACK_DIR");
  const project = values.get("COMPOSE_PROJECT_NAME");
  const secretEnv = values.get("UPDATER_SECRET_ENV");
  if (!appId || !stackDir || !project || !secretEnv) return null;
  if (![appId, stackDir, project, secretEnv].every((v) => WORD.test(v))) return null;
  const envFile = values.get("UPDATER_ENV_FILE");
  const network = values.get("UPDATER_NETWORK");
  if (envFile !== undefined && !(WORD.test(envFile) && envFile.startsWith("/") && envFile.endsWith("/.env"))) return null;
  if (network !== undefined && !/^[a-z0-9][a-z0-9_.-]*_default$/.test(network)) return null;
  const drain = values.get("UPDATER_DRAIN");
  if (drain !== undefined && (drain !== "1" || !/^[a-z0-9-]+$/.test(appId) || !/^[a-z0-9_-]+$/.test(project))) return null;
  return { appId, stackDir, project, secretEnv, ...(drain ? { drain: true as const } : {}), ...(envFile ? { envFile } : {}), ...(network ? { network } : {}) };
}

/** The overlay that gives the updater each product's directory (at its own host path, so every relative path in a
 * product's compose files resolves the same for the updater and the daemon) and a place on its network, under the
 * alias `updater`, so a product keeps reaching `http://updater:9010/cgi-bin`. */
export function appsCompose(rows: readonly BoxRow[]): string {
  const sorted = [...rows].sort((x, y) => x.appId.localeCompare(y.appId));
  // Products that share a directory or a network are mounted and joined once. A suite member is mounted at the
  // suite's directory (where compose runs) and at its own (its .env, its relative bind mounts); its network is its own,
  // `<old project>_default`, so the network key is the same before and after it joins the suite.
  const dirs = [...new Set(sorted.flatMap((r) => [r.stackDir, ...(r.envFile ? [r.envFile.slice(0, -"/.env".length)] : [])]).map((d) => word("UPDATER_STACK_DIR", d)))];
  const projects = [...new Set(sorted.map((r) => word("COMPOSE_PROJECT_NAME", (r.network ?? `${r.project}_default`).slice(0, -"_default".length))))];
  // Keep the signal read-only in each product. Only the updater mounts both volumes writable.
  const mounts = sorted.filter((r) => r.drain).flatMap(({ appId, project }) =>
    ["signal", "acks"].map((kind) => ({
      key: `drain-${appId}-${kind}`,
      name: `${project}_fence-${kind}`,
      path: `/run/foxden-drain/${appId}/${kind}`,
    })),
  );
  const lines = [
    "# Generated by foxden: one block per product installed on this box. Rewritten whenever a product is installed or updated.",
    "services:",
    "  updater:",
    "    volumes:",
    ...dirs.map((d) => `      - ${d}:${d}`),
    ...mounts.map((m) => `      - ${m.key}:${m.path}`),
    "    networks:",
    "      default: {}",
    ...projects.flatMap((p) => [`      app-${p}:`, "        aliases: [updater]"]),
    "networks:",
    ...projects.flatMap((p) => [`  app-${p}:`, "    external: true", `    name: ${p}_default`]),
  ];
  if (mounts.length) {
    lines.push("volumes:", ...mounts.flatMap((m) => [`  ${m.key}:`, "    external: true", `    name: ${m.name}`]));
  }
  return `${lines.join("\n")}\n`;
}

/** The repository the box's updater image comes from: the suite's, unless every product here is Arctic alone. */
export function boxUpdaterRepo(manifests: readonly Manifest[]): string {
  return manifests.some((m) => m.images.repos.includes(BOX_UPDATER_REPO)) ? BOX_UPDATER_REPO : BOX_UPDATER_ARCTIC_REPO;
}

const TAG = /^([0-9a-f]{40}|latest)$/;

/**
 * `.env`: which files compose reads, and which build of the updater. The paths are absolute: compose resolves a
 * relative `COMPOSE_FILE` against the directory it is run from, not `--project-directory`, and over ssh that is the
 * login's home (Cape's deploy: `stat /home/deploy/compose.yml: no such file or directory`).
 */
export function boxEnv(image: string): string {
  return `COMPOSE_FILE=${BOX_UPDATER_DIR}/${COMPOSE_FILE_NAME}:${BOX_UPDATER_DIR}/${APPS_COMPOSE_NAME}\nUPDATER_BOX_IMAGE=${image}\n`;
}

export interface BoxUpdaterFile {
  /** Absolute path on the box. */
  path: string;
  content: string;
  mode: number;
  action: "write" | "unchanged";
  /** A change compose notices: the container is recreated for it. A row is read live, so it is not one. */
  recreates: boolean;
}

export interface BoxUpdaterPlan {
  files: BoxUpdaterFile[];
  /** The image the updater runs once this is applied. */
  image: string;
  /** Every product with a row once this is applied. */
  appIds: string[];
}

/** Does anything have to be written? */
export function planWrites(plan: BoxUpdaterPlan): boolean {
  return plan.files.some((f) => f.action === "write");
}

/** Does a write here recreate the container? (A row alone does not.) */
export function planRecreates(plan: BoxUpdaterPlan): boolean {
  return plan.files.some((f) => f.action === "write" && f.recreates);
}

export interface PlanInput {
  fs: BoxFs;
  /** The product being installed or updated: its row is rewritten, and its registry names the image's. */
  manifest: Manifest;
  installDir: string;
  /** Where the updater image is pulled from: the product's registry (`pullPair(...).registry`). */
  registry: string;
  /** The build the updater comes up as, or null to leave `.env`'s as it is (and `latest` where there is none). */
  tag: string | null;
  /** This product's row as written, when the caller made it (a suite member's, `suiteAppRow`). */
  row?: string;
}

async function readOrNull(fs: BoxFs, path: string): Promise<string | null> {
  return (await fs.exists(path)) ? fs.readFile(path) : null;
}

/** The rows already on the box, by appId, as text: from the directory when the port can list one, else from the one
 * file each known product would have. */
async function existingRows(fs: BoxFs): Promise<Map<string, string>> {
  const rows = new Map<string, string>();
  if (fs.listDir && (await fs.exists(BOX_UPDATER_APPS_DIR))) {
    for (const name of (await fs.listDir(BOX_UPDATER_APPS_DIR)).sort()) {
      if (!name.endsWith(".env")) continue;
      const text = await readOrNull(fs, `${BOX_UPDATER_APPS_DIR}/${name}`);
      if (text !== null) rows.set(name.slice(0, -4), text);
    }
    return rows;
  }
  for (const id of MANIFEST_IDS) {
    const appId = loadManifest(id).updater?.appId;
    if (appId === undefined) continue;
    const text = await readOrNull(fs, `${BOX_UPDATER_APPS_DIR}/${appId}.env`);
    if (text !== null) rows.set(appId, text);
  }
  return rows;
}

/** The manifest a row belongs to, by its appId. */
function manifestOfApp(appId: string): Manifest | null {
  for (const id of MANIFEST_IDS) {
    const manifest = loadManifest(id);
    if (manifest.updater?.appId === appId) return manifest;
  }
  return null;
}

/** The image tag `.env` names now, or null. */
function currentTag(env: string | null): string | null {
  const m = env?.match(/^UPDATER_BOX_IMAGE=.*:([^:/\s]+)$/m);
  return m?.[1] ?? null;
}

/**
 * Read-only: every file the box updater's directory should hold for this product's box, and which of them differ from
 * what is there. Every row already on the box is kept as it is (never dropped, never rewritten from a manifest this
 * product does not own); the product being touched has its row written fresh.
 */
export async function planBoxUpdater(input: PlanInput): Promise<BoxUpdaterPlan> {
  const { fs, manifest, installDir } = input;
  const appId = manifest.updater!.appId;
  const rows = await existingRows(fs);
  const sharedProject = [...rows].some(([id, text]) => id !== appId && parseRow(text)?.project === manifest.stack.name);
  // A product inside the suite project keeps the row `foxden suite join` wrote (or the one it passes): rewriting it
  // from the manifest alone would point the updater back at a project the product no longer runs in.
  const held = rows.get(appId);
  const row = input.row
    ?? (held !== undefined && parseRow(held)?.project === SUITE_PROJECT && (await suiteMemberOf(fs, manifest, installDir))
      ? held
      : appRow(manifest, installDir, { sharedProject }));
  rows.set(appId, row);

  const parsed: BoxRow[] = [];
  const manifests = new Map<string, Manifest>([[appId, manifest]]);
  for (const [id, text] of rows) {
    const r = parseRow(text);
    if (r === null) throw new Error(`foxden: ${BOX_UPDATER_APPS_DIR}/${id}.env is not a row the box updater can read; remove or repair it first.`);
    parsed.push(r);
    const m = manifestOfApp(id);
    if (m !== null && !manifests.has(id)) manifests.set(id, m);
  }

  const envPath = `${BOX_UPDATER_DIR}/${ENV_NAME}`;
  const existingEnv = await readOrNull(fs, envPath);
  const tag = input.tag ?? currentTag(existingEnv) ?? "latest";
  if (!TAG.test(tag)) throw new Error(`foxden: the updater's build must be a 40-hex commit sha or "latest", not "${tag}".`);
  const image = `${word("registry", input.registry)}/${boxUpdaterRepo([...manifests.values()])}:${tag}`;

  const wanted: Array<Omit<BoxUpdaterFile, "action">> = [
    { path: `${BOX_UPDATER_DIR}/${COMPOSE_FILE_NAME}`, content: BOX_UPDATER_COMPOSE, mode: 0o644, recreates: true },
    { path: envPath, content: boxEnv(image), mode: 0o644, recreates: true },
    { path: `${BOX_UPDATER_DIR}/${APPS_COMPOSE_NAME}`, content: appsCompose(parsed), mode: 0o644, recreates: true },
    // Only the product being touched: another product's row is as its own `foxden` left it.
    { path: `${BOX_UPDATER_APPS_DIR}/${appId}.env`, content: row, mode: 0o644, recreates: false },
  ];
  const files: BoxUpdaterFile[] = [];
  for (const file of wanted) {
    const there = await readOrNull(fs, file.path);
    files.push({ ...file, action: there === file.content ? "unchanged" : "write" });
  }
  return { files, image, appIds: parsed.map((r) => r.appId).sort() };
}

/** Writes what `planBoxUpdater` said: the directories first, then each changed file, atomically. */
export async function applyBoxUpdater(fs: BoxFs, plan: BoxUpdaterPlan): Promise<void> {
  await fs.mkdir(BOX_UPDATER_APPS_DIR);
  for (const file of plan.files) {
    if (file.action === "write") await fs.writeFileAtomic(file.path, file.content, file.mode);
  }
}

/** The rows on the box, parsed: what a check that walks every product (the busy guard) reads. */
export async function readBoxRows(fs: BoxFs): Promise<BoxRow[]> {
  const rows: BoxRow[] = [];
  for (const text of (await existingRows(fs)).values()) {
    const row = parseRow(text);
    if (row !== null) rows.push(row);
  }
  return rows.sort((a, b) => a.appId.localeCompare(b.appId));
}
