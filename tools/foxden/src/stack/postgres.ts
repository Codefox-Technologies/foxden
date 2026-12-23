/**
 * Each product's Postgres, read the way `deploy/pg-major-upgrade.sh` reads it: its own `db` service, or, for a product
 * whose `.env` names BOX_POSTGRES, its database on the box's one server (`readBoxFacts`). What `foxden db status`, three doctor rows and `foxden install`'s guard
 * all stand on: which major the compose file runs, which major the data directory holds, which major the server
 * reports, whether the app logs in as a superuser, and whether the restore drill follows the compose image.
 *
 * Every read is a read: `docker exec` of `cat` and of a read-only psql session over the container's socket, `docker
 * container|image inspect`, and, only for a stopped `db`, a one-off container that mounts the volume read-only with
 * no network and never pulls. No password is read: the app's login is cut out of its DATABASE_URL inside the app's
 * own container, so only the user name crosses the runner. Every reader degrades to `null` on its own.
 */
import { readEnvValues } from "../env/parse.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";
import { BOX_CONTAINER } from "./box-postgres.ts";
import { composeBaseArgv, presentComposeFiles, readComposeEnv } from "./compose.ts";
import { hasStackFile, pgMajorUpgradeScript, stackFile, stackFilePaths } from "./files.ts";

/** The database service in every product's compose file, and the data directory the official image uses. */
export const DB_SERVICE = "db";
export const APP_SERVICE = "app";
const PG_DATA = "/var/lib/postgresql/data";
/** The upgrade script's place in an install dir, and the products it knows (its `case $PRODUCT`). */
export const PG_UPGRADE_SCRIPT = "deploy/pg-major-upgrade.sh";
export const PG_UPGRADE_PRODUCTS: readonly string[] = [
  "management", "recall", "communications", "corsac", "cape", "fennec", "library", "pampas",
  "growth",
  "sechura",
];
/** The drill script every product stages. */
const DRILL_SCRIPT = "deploy/restore-verify.sh";

/**
 * Postgres image digests the suite's compose files pin, by major. A digest says nothing about its major until the
 * image is pulled, and `foxden install` must decide before it pulls anything; the stack-files test fails a compose file
 * this binary embeds whose db image is in neither this table nor the `postgres:<N>` tag form, so a re-pin lands here.
 */
const KNOWN_PG_DIGESTS: Readonly<Record<string, number>> = {
  // postgres:16-alpine, what Pampas and Cape pinned before M0a.6.
  "sha256:cf78e76683b9ca8c5733cbbdce6c9262b45b6767934dd0a95e671f9a0fc20685": 16,
  // postgres:19-alpine (19.0), what every product pins.
  "sha256:6b82e2d3451fb17269ec8993e3aaad8e02f8d729c8c207a0a3cb83a3e938b6b8": 19,
  // The suite's own image on 19.0 with pgvector 1.0.0: Library, Pulse and the box's shared server.
  "sha256:18c698471c1732d7d6444bc564465912eeba58239c60197243fba4799ceefccd": 19,
  // postgres:17-alpine, what they pinned earlier.
  "sha256:266d3c257594e195b309ae9d1805e54c788f1d7b375f56bf6c367aac6c917e7b": 17,
  // postgres:17-alpine, Fennec's earlier pin.
  "sha256:18cfe3ef5e6815560c98237d6216d1e5119702fb0f3894c8785dd58b8bbe5d73": 17,
  // The suite's own image (packages/postgres): 17.11 with pgvector, Library's pin earlier. The image's own digest, not the
  // index its build pushed.
  "sha256:8b9d9fb3e18fe54b0de5aea60113f56693c84533d9ad51a3caf4d97c7b283c35": 17,
  // The same image by that index: what a box installed before the pin moved still names, until an update stages
  // the new compose file. Kept so the major guard and `foxden db status` still read the box's major.
  "sha256:8048424705abcae819abf36a0c002bfacc3a6baa323fcd16278af0e9b91fd548": 17,
};

/**
 * The compose files a box could have held before `deploy/pg-major-upgrade.sh` edited its db service: that script points
 * the image at the new major and adds one PGDATA line, so the file matches no release until both are undone. One
 * candidate for each older digest a release pinned; the caller looks for one it shipped.
 */
export function beforeMajorUpgrade(text: string): string[] {
  const image = composeServiceImage(text, DB_SERVICE);
  const major = image === null ? null : imageMajor(image);
  if (image === null || major === null || !text.includes(PGDATA_LINE)) return [];
  const bare = text.replace(PGDATA_LINE, "");
  return Object.entries(KNOWN_PG_DIGESTS)
    .filter(([, older]) => older < major)
    .flatMap(([digest]) => [`postgres@${digest}`, `\${LIBRARY_REGISTRY:-ghcr.io/codefox-technologies/foxden-suite}/codefox-postgres@${digest}`])
    .map((old) => bare.replace(`    image: ${image}\n`, () => `    image: ${old}\n`));
}
const PGDATA_LINE = `      PGDATA: ${PG_DATA}\n`;

/**
 * A service's `image:` line, as written. The same reading as the script's `compose_db_image`: two-space service
 * indentation under `services:`, the first four-space `image:` inside it, a trailing comment and quotes dropped.
 * Anything else answers null, and the callers say "unknown" rather than guess.
 */
export function composeServiceImage(text: string, service: string): string | null {
  let inServices = false;
  let inService = false;
  for (const line of text.split("\n")) {
    if (/^services:\s*$/.test(line)) {
      inServices = true;
      continue;
    }
    if (inServices && /^[^\s#]/.test(line)) inServices = false;
    if (!inServices) continue;
    if (line === `  ${service}:` || new RegExp(`^  ${service}:\\s*$`).test(line)) {
      inService = true;
      continue;
    }
    if (inService && /^ {2}[^\s#]/.test(line)) inService = false;
    if (inService && line.startsWith("    image:")) {
      const value = line.slice("    image:".length).replace(/\s+#.*$/, "").replace(/["']/g, "").trim();
      return value === "" ? null : value;
    }
  }
  return null;
}

/** The Postgres major an image reference names without asking docker: `postgres:17-alpine`, `postgres:16`, or a
 * digest in `KNOWN_PG_DIGESTS`. Null for anything else. */
export function imageMajor(ref: string): number | null {
  const at = ref.indexOf("@");
  if (at !== -1) {
    const known = KNOWN_PG_DIGESTS[ref.slice(at + 1)];
    if (known !== undefined) return known;
  }
  const tag = /^(?:[^@]*\/)?postgres:(\d+)(?:[.\-@]|$)/.exec(ref);
  return tag ? Number(tag[1]) : null;
}

/** The db image this binary's compose file for the product runs, and its major; null when it embeds none. */
export function stagedDbImage(manifest: Manifest): { file: string; image: string; major: number | null } | null {
  const embedded = new Set(stackFilePaths(manifest.id));
  for (const file of manifest.stack.composeFiles) {
    if (!embedded.has(file)) continue;
    const image = composeServiceImage(stackFile(manifest.id, file), DB_SERVICE);
    if (image !== null) return { file, image, major: imageMajor(image) };
  }
  return null;
}

/** The upgrade script this binary carries for a product the script knows, or null for any other. */
export function embeddedUpgradeScript(productId: string): string | null {
  if (!PG_UPGRADE_PRODUCTS.includes(productId)) return null;
  return hasStackFile(productId, PG_UPGRADE_SCRIPT) ? stackFile(productId, PG_UPGRADE_SCRIPT) : pgMajorUpgradeScript();
}

/** What the restore drill on the box will start its throwaway Postgres from. */
export type DrillImage =
  /** The resolver that reads the compose file's db image on every run (M0a.4). */
  | { state: "follows-compose" }
  /** An older script falling back to a fixed `postgres:<N>`. */
  | { state: "hard-coded"; major: number }
  | { state: "absent" }
  | { state: "unknown" };

/** Judged from the script's text, never by running it: an older drill script ignores `--print-pg-image` and runs a
 * whole drill, and a failing one pages whoever `BACKUP_ALERT_CMD` names. */
export function drillImageOf(script: string | null): DrillImage {
  if (script === null) return { state: "absent" };
  if (script.includes("--print-pg-image")) return { state: "follows-compose" };
  const fixed = /PG_IMAGE:-postgres:(\d+)/.exec(script);
  return fixed ? { state: "hard-coded", major: Number(fixed[1]) } : { state: "unknown" };
}

export interface DbFacts {
  /** The compose file on the box that declares `db`, and the image it names. */
  composeFile: string;
  composeImage: string;
  composeMajor: number | null;
  /** This binary's own compose file for the product: what `foxden install` would stage. */
  staged: { image: string; major: number | null } | null;
  /** A `db` container exists (running or stopped). */
  container: boolean;
  running: boolean;
  volume: string | null;
  /** `PG_VERSION` in the data directory. */
  dataMajor: number | null;
  /** `server_version` as the running server reports it, and its major. */
  serverVersion: string | null;
  serverMajor: number | null;
  /** The login the database was created with (POSTGRES_USER). */
  owner: string | null;
  /** The user name in the app's DATABASE_URL, and whether that role is a superuser. */
  appLogin: string | null;
  appSuperuser: boolean | null;
  /** Why the app half is unknown, when it is. */
  appNote: string | null;
  drill: DrillImage;
  /** `deploy/pg-major-upgrade.sh` is on the box. */
  upgradeScript: boolean;
  /** The box server's container when `.env` names BOX_POSTGRES: then `container`, `running`, the majors and `owner`
   * describe that server and the product's database on it, and its own `db` service is not read at all. */
  box: string | null;
  /** Docker's health word for the box server (`healthy`, `starting`, `unhealthy`), null when it has none or is absent. */
  boxHealth: string | null;
  /** The product's database on the box server, when `box` is set. */
  boxDatabase: string | null;
}

/** A Postgres identifier the reads below may pass on: plain, unquoted, the shape every product's roles take. */
const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

const firstLine = (s: string): string => s.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "";

/** `PG_MAJOR` an image on the box declares, or null (not pulled, not an official image). */
async function boxImageMajor(runner: CommandRunner, image: string, timeoutMs: number): Promise<number | null> {
  const res = await runner.run(["docker", "image", "inspect", "-f", "{{range .Config.Env}}{{println .}}{{end}}", image], { timeoutMs });
  if (res.code !== 0) return null;
  const m = /^PG_MAJOR=(\d+)$/m.exec(res.stdout);
  return m ? Number(m[1]) : null;
}

/** The app's login, cut out of DATABASE_URL inside the app's own container, so the password never leaves it. */
const APP_LOGIN_SCRIPT = 'u=${DATABASE_URL#*://}; u=${u%%@*}; printf "%s" "${u%%:*}"';

/** The server's version and whether `:app` is a superuser, from a read-only session as the owner over the socket.
 * The login goes in as a psql variable (`:'app'` quotes it), never spliced into SQL. */
const SERVER_SQL =
  "SELECT current_setting('server_version') || '|' || coalesce((SELECT rolsuper::text FROM pg_roles WHERE rolname = :'app'), 'missing');\n";

/** Read one product's database facts; null when the product has no install here or no `db` service. */
export async function readDbFacts(
  runner: CommandRunner,
  fs: FsPort,
  manifest: Manifest,
  installDir: string,
  timeoutMs: number,
): Promise<DbFacts | null> {
  const files = await presentComposeFiles(fs, installDir, manifest);
  if (!files.installed) return null;
  let composeFile: string | null = null;
  let composeImage: string | null = null;
  for (const file of files.present) {
    const image = composeServiceImage(await fs.readFile(`${installDir}/${file}`), DB_SERVICE);
    if (image !== null) {
      composeFile = file;
      composeImage = image;
      break;
    }
  }
  if (composeFile === null || composeImage === null) return null;

  const staged = stagedDbImage(manifest);
  const facts: DbFacts = {
    composeFile,
    composeImage,
    composeMajor: imageMajor(composeImage),
    staged: staged ? { image: staged.image, major: staged.major } : null,
    container: false,
    running: false,
    volume: null,
    dataMajor: null,
    serverVersion: null,
    serverMajor: null,
    owner: null,
    appLogin: null,
    appSuperuser: null,
    appNote: null,
    drill: { state: "unknown" },
    upgradeScript: false,
    box: null,
    boxHealth: null,
    boxDatabase: null,
  };
  const drillPath = `${installDir}/${DRILL_SCRIPT}`;
  const [drillText, upgradeScript] = await Promise.all([
    fs.exists(drillPath).then((there) => (there ? fs.readFile(drillPath) : null)).catch(() => undefined),
    fs.exists(`${installDir}/${PG_UPGRADE_SCRIPT}`).catch(() => false),
  ]);
  facts.drill = drillText === undefined ? { state: "unknown" } : drillImageOf(drillText);
  facts.upgradeScript = upgradeScript;
  if (facts.composeMajor === null) facts.composeMajor = await boxImageMajor(runner, composeImage, timeoutMs).catch(() => null);

  const env = await readComposeEnv(fs, installDir).catch(() => ({}));
  const base = composeBaseArgv(installDir, files.present);
  const boxName = await boxServerOf(fs, installDir, manifest);
  if (boxName !== null) return readBoxFacts(runner, manifest, facts, boxName, { base, env, timeoutMs });
  const ps = await runner.run([...base, "ps", "-aq", DB_SERVICE], { env, timeoutMs }).catch(() => null);
  const id = ps?.code === 0 ? firstLine(ps.stdout) : "";
  if (id === "") return facts;
  facts.container = true;

  const inspect = await runner
    .run(
      [
        "docker",
        "container",
        "inspect",
        "-f",
        `{{.State.Running}}|{{.Image}}|{{range .Mounts}}{{if eq .Destination "${PG_DATA}"}}{{.Type}} {{.Name}}{{end}}{{end}}`,
        id,
      ],
      { timeoutMs },
    )
    .catch(() => null);
  if (!inspect || inspect.code !== 0) return facts;
  const [runningWord, imageId, mount] = firstLine(inspect.stdout).split("|");
  facts.running = runningWord === "true";
  const [mountType, volume] = (mount ?? "").split(" ");
  if (mountType === "volume" && volume) facts.volume = volume;

  // PG_VERSION: from the running server's own filesystem, else a read-only, offline look at the volume.
  const version = facts.running
    ? await runner.run(["docker", "exec", id, "cat", `${PG_DATA}/PG_VERSION`], { timeoutMs }).catch(() => null)
    : facts.volume && imageId
      ? await runner
          .run(
            ["docker", "run", "--rm", "--pull", "never", "--network", "none", "-v", `${facts.volume}:/d:ro`, "--entrypoint", "cat", imageId, "/d/PG_VERSION"],
            { timeoutMs },
          )
          .catch(() => null)
      : null;
  if (version?.code === 0 && /^\d+$/.test(firstLine(version.stdout))) facts.dataMajor = Number(firstLine(version.stdout));

  if (!facts.running) {
    facts.appNote = "the database is stopped";
    return facts;
  }

  const owner = await runner
    .run(["docker", "exec", id, "sh", "-c", 'printf "%s" "${POSTGRES_USER:-postgres}"'], { timeoutMs })
    .catch(() => null);
  if (owner?.code === 0 && IDENT.test(owner.stdout.trim())) facts.owner = owner.stdout.trim();

  await readLogins(runner, facts, { target: id, database: "postgres", base, env, timeoutMs });
  return facts;
}

/** The app's login and the server's version, from a read-only session as the owner on `database`. Shared by the
 * product's own `db` (database `postgres`) and the box server (the product's own database there). */
async function readLogins(
  runner: CommandRunner,
  facts: DbFacts,
  at: { target: string; database: string; base: string[]; env: Record<string, string>; timeoutMs: number },
): Promise<void> {
  const { target, database, base, env, timeoutMs } = at;
  const appPs = await runner.run([...base, "ps", "-q", APP_SERVICE], { env, timeoutMs }).catch(() => null);
  const appId = appPs?.code === 0 ? firstLine(appPs.stdout) : "";
  if (appId === "") {
    facts.appNote = "the app is not running, so its login was not read";
  } else {
    const login = await runner.run(["docker", "exec", appId, "sh", "-c", APP_LOGIN_SCRIPT], { timeoutMs }).catch(() => null);
    const name = login?.code === 0 ? login.stdout.trim() : "";
    if (IDENT.test(name)) facts.appLogin = name;
    else facts.appNote = "the app's DATABASE_URL could not be read";
  }

  if (facts.owner === null) return;
  const server = await runner
    .run(
      [
        "docker",
        "exec",
        "-i",
        "-e",
        "PGOPTIONS=-c default_transaction_read_only=on",
        target,
        "psql",
        "-X",
        "-q",
        "-At",
        "-v",
        "ON_ERROR_STOP=1",
        "-v",
        `app=${facts.appLogin ?? ""}`,
        "-U",
        facts.owner,
        "-d",
        database,
      ],
      { stdin: SERVER_SQL, timeoutMs },
    )
    .catch(() => null);
  const row = server?.code === 0 ? firstLine(server.stdout) : "";
  const [serverVersion, superuser] = row.split("|");
  if (serverVersion && /^\d+(\.\d+)*/.test(serverVersion)) {
    facts.serverVersion = serverVersion.split(" ")[0]!;
    facts.serverMajor = Number(/^\d+/.exec(serverVersion)![0]);
  }
  if (facts.appLogin !== null) {
    if (superuser === "true") facts.appSuperuser = true;
    else if (superuser === "false") facts.appSuperuser = false;
    else facts.appNote = superuser === "missing" ? `no role ${facts.appLogin} on the server` : "the server did not say";
  }
}

/** The box server's container name when this install runs on it: the product has a box overlay and its `.env` names
 * BOX_POSTGRES. Null for every install that keeps its own `db`. */
export async function boxServerOf(fs: FsPort, installDir: string, manifest: Manifest): Promise<string | null> {
  if (manifest.stack.boxPostgres === undefined) return null;
  const text = await fs.readFile(`${installDir}/.env`).catch(() => "");
  const named = (readEnvValues(text).get("BOX_POSTGRES") ?? "").trim();
  if (named === "") return null;
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(named) ? named : BOX_CONTAINER;
}

/** A product on the box's one Postgres, read through `docker exec -i <server>` as its owner, in its own database,
 * over the container's socket (pg_hba.conf trusts it). Its own `db` service is never looked at: the overlay keeps it
 * behind a profile, so "no db container" is the normal state there and not a fault. */
async function readBoxFacts(
  runner: CommandRunner,
  manifest: Manifest,
  facts: DbFacts,
  box: string,
  at: { base: string[]; env: Record<string, string>; timeoutMs: number },
): Promise<DbFacts> {
  const spec = manifest.stack.boxPostgres!;
  const { timeoutMs } = at;
  facts.box = box;
  facts.boxDatabase = spec.database;
  const inspect = await runner
    .run(["docker", "inspect", "-f", "{{.State.Running}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}", box], { timeoutMs })
    .catch(() => null);
  if (!inspect || inspect.code !== 0) {
    facts.appNote = `${box} is not on this server`;
    return facts;
  }
  facts.container = true;
  const [runningWord, health] = firstLine(inspect.stdout).split("|");
  facts.running = runningWord === "true";
  facts.boxHealth = health ? health : null;
  if (!facts.running) {
    facts.appNote = `${box} is stopped`;
    return facts;
  }
  const version = await runner.run(["docker", "exec", box, "cat", `${PG_DATA}/PG_VERSION`], { timeoutMs }).catch(() => null);
  if (version?.code === 0 && /^\d+$/.test(firstLine(version.stdout))) facts.dataMajor = Number(firstLine(version.stdout));
  facts.owner = spec.owner;
  await readLogins(runner, facts, { target: box, database: spec.database, ...at });
  return facts;
}

/** The commands that move a product's data to the compose file's major, in the words every refusal uses; null when
 * no script in this release covers the product. */
export function upgradeCommands(productWord: string, productId: string): { dryRun: string; apply: string } | null {
  if (!PG_UPGRADE_PRODUCTS.includes(productId)) return null;
  return {
    dryRun: `foxden update ${productWord} --database`,
    apply: `foxden update ${productWord} --database --apply`,
  };
}
