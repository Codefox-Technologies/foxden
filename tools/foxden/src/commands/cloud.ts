/**
 * `foxden server rent`: a server for someone who has never rented one. It asks
 * what will run on it, which cloud, and where; works out the size from the
 * products' own floors; walks the person to a credential in that cloud's own
 * console, step by step; shows the price before anything is spent; then has
 * Terraform rent it in THEIR account, waits for it to boot, and saves it as the
 * connected box: so `foxden install` runs there next.
 *
 * Not a hosting middleman (PRD §3): the cloud bills the operator, foxden holds
 * no account, and the Terraform it writes is plain files in
 * `~/.config/foxden/cloud/servers/<name>/` the operator keeps: `terraform
 * plan` works there without foxden. `destroy` gives the server back.
 *
 * The sequence itself is `cloud/create.ts`, behind ports; this file is the
 * questions, the flags that answer them in a script, the one confirm, the
 * ladder and the words.
 */
import { resolveA } from "../adapters/dns.ts";
import type { FetchLike } from "../adapters/issuer.ts";
import { LocalRunner } from "../adapters/local-runner.ts";
import { shellQuote } from "../adapters/ssh-runner.ts";
import { homeDir } from "../auth/credentials.ts";
import { appIds, wordsAt } from "../app-words.ts";
import { ADMIN_APP_ID, displayWord, fullName } from "../catalog.ts";
import { createDisposition, createServer, destroyServer, CloudError, type Account, type CloudDeps, type Progress, type Rung } from "../cloud/create.ts";
import {
  credentialsPath,
  promptedSecrets,
  readFieldsFile,
  readSaved,
  resolveAccount,
  saveCredentials,
  withPrompted,
  type ResolvedAccount,
} from "../cloud/credentials.ts";
import { detectAccounts } from "../cloud/detect.ts";
import { hasDesktop, openPage, receipt, stepLinks } from "../cloud/guide.ts";
import { AddressError, giveAddress, hostedIssuer, installRenewer, releaseAddress, RESPONDER_SECONDS } from "../cloud/hosted.ts";
import { PROVIDERS, RELEASE_PROVIDERS, providerFor, releaseCloudNames } from "../cloud/providers/index.ts";
import type { AccountField, CloudProvider, Continent, FoundAccount, Region } from "../cloud/providers/types.ts";
import { checkSession, renewSession } from "../cloud/session.ts";
import { diskFor, formatUsd, namedType, pickType, typesThatFit, type Sized } from "../cloud/size.ts";
import { ARCTIC_PRESETS, arcticPreset, ARCTIC_CAPACITY_NOTE, type ArcticPreset } from "../cloud/arctic-presets.ts";
import { HetznerApi } from "../cloud/hetzner.ts";
import { demandFor, type Demand } from "../cloud/sizing.ts";
import { explainFailure, TERRAFORM_VERSION, TerraformError } from "../cloud/terraform.ts";
import { cloudDir, isServerName, listServers, publicServer, readServer, SERVER_KEY, serverDir, type CloudServer } from "../cloud/workspace.ts";
import { forgetBox, readBoxes, saveBox } from "../connection.ts";
import { loadManifest } from "../manifest/load.ts";
import { isOffline } from "../network.ts";
import { FilePermissionError, RealFs, type FsPort } from "../ports/fs.ts";
import { isMissingExecutable, RunnerError, type CommandRunner } from "../ports/runner.ts";
import { cancelled, clackAsk, recommend, type Ask } from "../term/ask.ts";
import { cardFromMessage, warnCard } from "../term/card.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { emitJson, failJson, help, note } from "../term/json.ts";
import { defaultStreams } from "../term/streams.ts";
import { MUTE_LADDER, ladder, type Ladder, type LadderDeps } from "../term/ladder.ts";
import { motion } from "../term/motion.ts";
import { columns, paint, wrap } from "../term/render.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { emitHelp, flagFailure, GLOBAL_FLAGS, truncateArg, wantsHelp, wantsJson } from "../term/usage.ts";
import { splitTarget } from "../target.ts";
import { freeAddressGiven } from "./init/address.ts";
import { productHost } from "./init/plan.ts";
import { resolveProducts } from "./init/select-products.ts";
import { sleep as defaultSleep } from "../term/sleep.ts";

const USAGE = "foxden server rent: usage: foxden server rent [app...] [--dry-run]";

const HELP = [
  USAGE,
  "",
  "Rents a server in YOUR cloud account, with Terraform files you keep, and",
  "connects foxden to it. The cloud bills you directly; foxden holds no account.",
  "",
  "Options",
  "  --provider <id>         hetzner for the Arctic soft release",
  "  --region <id>           where it lives: `foxden server rent --list <id>` lists them",
  "  --products <a,b>        the apps, for a script: exactly these, without Admin",
  "  --type <name>           rent exactly this server type instead",
  "  --preset <id>           Arctic on Hetzner: standard (default), team, enterprise,",
  "                          enterprise-team; starter needs more disk, advanced unvalidated",
  "  --tier <id>             baseline, personal, fleet or fleet-8 (explicit capacity)",
  "  --name <name>           what to call it, here and at the cloud",
  "  --ssh-key <file>        sign in with this key (default: one made for it)",
  "  --address <hosted|own>  own (the default): your own domain, nothing is sent;",
  "                          hosted: a free <name>.hosted.codefox.ai address from",
  "                          Codefox (eight a week), which is sent the server's IP",
  "  --account <name>        which account this machine is signed in to (an aws",
  "                          profile, a doctl context): `cloud providers <id>`",
  "  --credentials-file <f>  the cloud's KEY=value credentials (chmod 600)",
  "  --save-credentials      keep credentials you type for next time, unasked",
  "  --no-connect            do not save it as the server commands run on",
  "  --forget                destroy: one already deleted in the cloud's console",
  "  --dry-run               say what it would rent and the price; change nothing",
  "  --yes, -y               rent (or destroy) without asking",
  "  --json                  one JSON document",
  "",
  "Examples",
  "  foxden server rent                               asks which apps, which cloud, and where",
  "  foxden server rent customers forms               big enough for these, and Admin",
  "  foxden server rent --list                     Hetzner setup for this release",
  "  foxden server rent --list hetzner             its places, sizes and sign-up steps",
  "  foxden server rent --provider hetzner --region nbg1 --products fennec --yes",
  "  foxden server list                          what foxden rented, and the cost",
  "  foxden server delete foxden-fennec         delete it, and stop paying for it",
  "",
  "Credentials",
  "  Each cloud's own names (HCLOUD_TOKEN, AWS_ACCESS_KEY_ID, ...) are read from",
  "  the environment, from --credentials-file, or from what an earlier run saved",
  "  in ~/.config/foxden/cloud/credentials/ (readable only by you); never a flag.",
  "  Already signed in with that cloud's own CLI (aws, gcloud, az, oci, doctl,",
  "  hcloud, linode-cli, vultr-cli, scw)? It finds that account and uses it.",
  `  It uses tofu or terraform on PATH; else it downloads Terraform ${TERRAFORM_VERSION}`,
  "  and checks it against a SHA-256 pinned in this binary.",
].join("\n");

const VERBS = ["providers", "create", "list", "destroy"] as const;
type Verb = (typeof VERBS)[number];

const BOOLEAN = ["--dry-run", "--no-connect", "--save-credentials", "--forget"];
const VALUED = ["--provider", "--region", "--products", "--type", "--tier", "--preset", "--name", "--ssh-key", "--account", "--credentials-file", "--address"];
/** What each verb reads; any other of the flags above is refused rather than ignored. */
const FLAGS_FOR: Record<Verb, readonly string[]> = {
  providers: [],
  list: [],
  create: [...BOOLEAN.filter((f) => f !== "--forget"), ...VALUED],
  destroy: ["--account", "--credentials-file", "--save-credentials", "--forget"],
};

export interface CloudCommandDeps {
  caps?: Capabilities;
  env?: Env;
  /** This machine's runner: Terraform, curl, ssh-keygen and ssh run through it. */
  runner?: CommandRunner;
  fs?: FsPort;
  ask?: Ask;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Test seam: the terminal the ladder draws on. */
  terminal?: { caps: Capabilities } & LadderDeps;
  /** How often the boot wait polls, and when it gives up. */
  waits?: { pollMs: number; giveUpMs: number };
  /** The hand-off to `foxden install` once the server is up; a lazy import by default. */
  init?: (args: string[], caps: Capabilities, env: Env) => Promise<number>;
  /** The IANA zone the region list leads with; `TZ`, else this machine's. */
  timeZone?: string;
  /** The free address's service calls (`claim`, `verify`, `release`); the global `fetch` by default. */
  fetch?: FetchLike;
  /** A records for a name, for the wait until the free address resolves; this machine's resolver by default. */
  resolve?: (name: string) => Promise<string[] | null>;
  /** How often that wait polls, and when it gives up. */
  dnsWaits?: { pollMs: number; giveUpMs: number };
}

interface Parsed {
  verb: Verb | null;
  /** The word after `providers` or `destroy`. */
  target?: string;
  json: boolean;
  dryRun: boolean;
  connect: boolean;
  saveCredentials: boolean;
  forget: boolean;
  flags: Record<string, string>;
  /** Every flag given, for the per-verb check. */
  given: string[];
}

function parse(args: readonly string[]): Parsed {
  const out: Parsed = { verb: null, json: false, dryRun: false, connect: true, saveCredentials: false, forget: false, flags: {}, given: [] };
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--json") out.json = true;
    else if (arg === "--dry-run") (out.dryRun = true), out.given.push(arg);
    else if (arg === "--no-connect") (out.connect = false), out.given.push(arg);
    else if (arg === "--save-credentials") (out.saveCredentials = true), out.given.push(arg);
    else if (arg === "--forget") (out.forget = true), out.given.push(arg);
    else if (VALUED.includes(arg)) {
      out.flags[arg] = args[++i] ?? "";
      out.given.push(arg);
    } else if (GLOBAL_FLAGS.valued.includes(arg)) i++;
    else if (!arg.startsWith("-")) words.push(arg);
  }
  const [first, second] = words;
  if (first !== undefined) out.verb = first as Verb;
  if (second !== undefined) out.target = second;
  return out;
}

/** The continent a time zone sits on, for which regions to offer first; null when it says nothing. */
export function continentOf(timeZone: string | undefined): Continent | null {
  if (!timeZone) return null;
  const [area, city = ""] = timeZone.split("/");
  const southAmerica = /^(Sao_Paulo|Buenos_Aires|Argentina|Santiago|Bogota|Lima|Caracas|Montevideo|Asuncion|La_Paz|Guayaquil|Fortaleza|Recife|Manaus|Belem|Cayenne|Paramaribo)/;
  const middleEast = /^(Dubai|Riyadh|Qatar|Bahrain|Kuwait|Muscat|Jerusalem|Tel_Aviv|Tehran|Baghdad|Amman|Beirut|Damascus|Aden|Nicosia)/;
  switch (area) {
    case "Europe":
      return "europe";
    case "America":
      return southAmerica.test(city) ? "south-america" : "north-america";
    case "US":
    case "Canada":
      return "north-america";
    case "Asia":
      return middleEast.test(city) ? "middle-east" : "asia";
    case "Australia":
      return "oceania";
    case "Pacific":
      return city === "Auckland" ? "oceania" : null;
    case "Africa":
      return "africa";
    default:
      return null;
  }
}

/** The provider's regions with the person's continent first, in the provider's order otherwise. */
export function regionsFor(provider: Pick<CloudProvider, "regions">, near: Continent | null): Region[] {
  const regions = [...provider.regions];
  if (near === null) return regions;
  return [...regions.filter((r) => r.continent === near), ...regions.filter((r) => r.continent !== near)];
}

/**
 * Where it could live: the provider's regions that sell something big enough, the person's continent first, each
 * with what it costs there: and the one to suggest: the region the account's own CLI defaults to, when it is one
 * of these (where that person already works), else the first near them. `preferred` is null where nothing fits.
 */
async function regionChoices(
  provider: CloudProvider,
  demand: Demand | null,
  ctx: Ctx,
  deps: CloudCommandDeps,
  typeName?: string,
): Promise<{ regions: Array<{ r: Region; here: Sized | null }>; preferred: string | null; theirs: string | undefined }> {
  const near = continentOf(deps.timeZone ?? ctx.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const regions = regionsFor(provider, near)
    .map((r) => ({ r, here: demand ? (typeName ? namedType(provider, typeName, demand, r.id) : pickType(provider, demand, r.id)) : null }))
    .filter((x) => demand === null || x.here !== null);
  const theirs = (await accountsOn(provider, ctx)).find((a) => a.region !== undefined)?.region;
  const preferred = regions.some((x) => x.r.id === theirs) ? theirs! : (regions[0]?.r.id ?? null);
  return { regions, preferred, theirs };
}

/** `foxden-fennec`, `foxden-suite`, `foxden-server`; `-2`, `-3`… when that one is already taken. */
export function defaultName(products: readonly string[], taken: ReadonlySet<string>): string {
  const base =
    products.length === 0 ? "foxden-server" : products.length === 1 ? `foxden-${displayWord(products[0]!).toLowerCase()}` : "foxden-suite";
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** One line for a person: "Germany, Nuremberg (nbg1)". */
function regionLine(provider: CloudProvider, id: string): string {
  const region = provider.regions.find((r) => r.id === id);
  return region ? `${region.label} (${id})` : id;
}

function sizeLine(sized: Sized): string {
  const t = sized.type;
  return `${t.name} · ${t.vcpu} vCPU · ${t.ramGb} GB memory · ${sized.diskGb} GB disk`;
}

function productNames(ids: readonly string[]): string {
  return ids.map(fullName).join(", ");
}

/** What `create` needs that a flag could have said: every missing piece, named once. */
interface Problem {
  text: string;
  code: number;
}

interface Ctx {
  /** The command's own argv, for the global switches (`--offline`, `--no-anim`). */
  args: readonly string[];
  caps: Capabilities;
  env: Env;
  fs: FsPort;
  runner: CommandRunner;
  ask: Ask;
  json: boolean;
  cloud: string;
}

export async function run(args: string[], deps: CloudCommandDeps = {}): Promise<number> {
  const caps = deps.caps ?? processCapabilities(args, deps.env);
  if (wantsHelp(args)) return emitHelp(args, "cloud", HELP, caps);
  // The apps as plain words, as everywhere else: `foxden server rent customers forms`.
  const words = wordsAt(args, new Set([...GLOBAL_FLAGS.valued, ...VALUED]));
  if (words.length > 0 && !(VERBS as readonly string[]).includes(args[words[0]!]!)) {
    const named = appIds(words.map((i) => args[i]!));
    if ("problem" in named) return failJson(wantsJson(args), `foxden server rent: ${named.problem}`, { caps });
    args = [...args.filter((_, i) => !words.includes(i)), "--products", [...new Set([...named.ids, ADMIN_APP_ID])].join(",")];
  }
  const badFlag = flagFailure("foxden server rent", args, caps, {
    boolean: BOOLEAN,
    valued: VALUED,
    positionals: (words) => (words[0] === "destroy" || words[0] === "providers" ? 2 : 1),
  });
  if (badFlag !== null) return badFlag;
  const parsed = parse(args);
  const json = parsed.json;
  if (splitTarget(args).host !== undefined) {
    return failJson(
      json,
      "foxden server rent: --host names a server that already exists; `cloud` rents a new one from this machine.\n" +
        "  → foxden server rent   rent one, and connect to it",
      { caps },
    );
  }
  // Global options that mean something else here are refused, not ignored: a key or a product that is quietly not used.
  const misread = (["--identity", "--product"] as const).find((f) => args.includes(f) || args.some((a) => a.startsWith(`${f}=`)));
  if (misread !== undefined) {
    return failJson(
      json,
      `foxden server rent: ${misread} is not one of cloud's options.\n` +
        (misread === "--identity" ? "  → foxden server rent --ssh-key <file>   sign in to the new server with your own key" : "  → foxden server rent --products <a,b>   size it for these apps"),
      { caps },
    );
  }
  const env = deps.env ?? {};
  const cloud = cloudDir(env);
  if (cloud === null) return failJson(json, "foxden server rent: no home directory to keep the server's files in; set HOME.", { caps, code: 3 });
  const ctx = ctxFor(args, caps, env, json, cloud, deps);

  let verb = parsed.verb;
  // `foxden server rent --provider hetzner …` means create: every option belongs to a verb, and most to that one.
  if (verb === null && parsed.given.length > 0) verb = "create";
  if (verb === null) {
    if (!caps.interactive || json) verb = "list";
    else {
      const servers = (await listServers(ctx.fs, cloud)).filter((s) => s.status !== "destroyed");
      const picked = await ctx.ask.select<Verb>({
        message: "What would you like to do?",
        options: [
          // Nothing rented yet: renting is the step. Something rented: looking at it usually is.
          { value: "create", label: "rent a new server", hint: `in your own cloud account: ${releaseCloudNames()}`, recommended: servers.length === 0 },
          ...(servers.length > 0
            ? [
                { value: "list" as Verb, label: "your cloud servers", hint: `${servers.length} rented with foxden`, recommended: true },
                { value: "destroy" as Verb, label: "give one back", hint: "delete a server, and stop paying for it" },
              ]
            : []),
          { value: "providers", label: "which clouds", hint: "every cloud foxden can rent from, and what each needs" },
        ],
      });
      if (cancelled(picked)) return bye(caps);
      verb = picked;
    }
  }
  const stray = parsed.given.filter((f) => !FLAGS_FOR[verb!].includes(f));
  if (stray.length > 0) {
    return failJson(json, `foxden server rent: ${stray.join(", ")} ${stray.length === 1 ? "does" : "do"} not apply to \`cloud ${verb}\`.\n  → foxden server rent --help   which options each verb takes`, { caps });
  }
  if (verb !== "providers" && verb !== "destroy" && parsed.target !== undefined) {
    return failJson(json, `foxden server rent: unexpected extra argument "${truncateArg(parsed.target)}"; \`cloud ${verb}\` takes none.\n  → foxden server rent --help   every verb and option`, { caps });
  }

  switch (verb) {
    case "providers":
      return providers(parsed, ctx);
    case "list":
      return list(ctx);
    case "create":
      return create(parsed, ctx, deps, { next: "ask" });
    case "destroy":
      return destroy(parsed, ctx, deps);
  }
}

function ctxFor(args: readonly string[], caps: Capabilities, env: Env, json: boolean, cloud: string, deps: CloudCommandDeps): Ctx {
  return { args, caps, env, fs: deps.fs ?? new RealFs(), runner: deps.runner ?? new LocalRunner(env), ask: deps.ask ?? clackAsk, json, cloud };
}

function bye(caps: Capabilities): number {
  note("foxden server rent: cancelled; nothing was rented or changed.", undefined, caps);
  return 130;
}

// providers ------------------------------------------------------------------

/** Each provider's accounts, read once per run: the wizard asks for the chosen provider's up to four times (the
 * provider list, the suggested region, the plan's region rows, the account), and each read parses that CLI's files. */
const detected = new WeakMap<Ctx, Map<string, Promise<FoundAccount[]>>>();

/** The accounts this machine is already signed in to at `provider` (its CLI's files, the shell), active first. */
function accountsOn(provider: CloudProvider, ctx: Ctx): Promise<FoundAccount[]> {
  let byProvider = detected.get(ctx);
  if (byProvider === undefined) detected.set(ctx, (byProvider = new Map()));
  let found = byProvider.get(provider.id);
  if (found === undefined) byProvider.set(provider.id, (found = detectAccounts(provider, ctx.fs, ctx.env, ctx.caps.platform)));
  return found;
}

/** What `--json` says of a found account: who and where, never a value. */
function publicAccount(a: FoundAccount): Record<string, unknown> {
  return { name: a.name, label: a.label, where: a.where ?? null, active: a.active, region: a.region ?? null };
}

/** A found account with the file it came from: `doctl context "work" (~/.config/doctl/config.yaml)`. */
function accountLine(a: FoundAccount): string {
  return a.where === undefined ? a.label : `${a.label} (${a.where})`;
}

/** Whether this machine already holds a way in: a variable, an account it is signed in to, or a saved file. */
async function readiness(provider: CloudProvider, ctx: Ctx, accounts: readonly FoundAccount[]): Promise<string | null> {
  if (provider.account.fields.some((f) => !f.optional && (ctx.env[f.env] ?? "") !== "")) return "set in this shell";
  if (accounts.length > 0) return `signed in: ${accounts[0]!.label}${accounts.length > 1 ? ` (+${accounts.length - 1} more)` : ""}`;
  if (await ctx.fs.exists(credentialsPath(ctx.cloud, provider.id))) return "saved by an earlier run";
  return null;
}

const ONE_PRODUCT: Pick<Demand, "vcpu" | "ramGb" | "diskGb"> = { vcpu: 2, ramGb: 4, diskGb: 41 };

async function providers(parsed: Parsed, ctx: Ctx): Promise<number> {
  const { caps, json } = ctx;
  if (parsed.target !== undefined) {
    const provider = providerFor(parsed.target);
    if (provider === null) return unknownProvider(parsed.target, ctx);
    const accounts = await accountsOn(provider, ctx);
    const ready = await readiness(provider, ctx, accounts);
    if (json) {
      emitJson({ provider: describe(provider), ready: ready !== null, accounts: accounts.map(publicAccount) });
      return 0;
    }
    help(providerPage(provider, ready, accounts, caps), caps);
    return 0;
  }
  const rows = await Promise.all(
    RELEASE_PROVIDERS.map(async (p) => {
      const accounts = await accountsOn(p, ctx);
      return { p, accounts, ready: await readiness(p, ctx, accounts), from: pickType(p, ONE_PRODUCT) };
    }),
  );
  if (json) {
    emitJson({
      providers: rows.map(({ p, accounts, ready, from }) => ({
        ...describe(p),
        ready: ready !== null,
        accounts: accounts.map(publicAccount),
        fromMonthlyUsd: from?.estimateMonthlyUsd ?? null,
      })),
    });
    return 0;
  }
  const lines = [
    "Clouds foxden can rent a server from, in your own account; the cloud bills you:",
    "",
    ...columns(
      rows.map(({ p, ready, from }) => [
        `  ${p.id}`,
        from ? `${p.name}, from ${formatUsd(from.estimateMonthlyUsd)}` : p.name,
        ready ? paint(caps, `ready: ${ready}`, "ok") : `needs ${p.needs}`,
      ]),
      caps.columns,
      true,
    ),
    "",
    paint(caps, "  Prices are estimates for one app (2 vCPU, 4 GB) from each cloud's price page.", "dim"),
    "  → foxden server rent --list <id>   its places, sizes, and where to get the credential",
    "  → foxden server rent           rent one (the wizard)",
  ];
  help(lines.join("\n"), caps);
  return 0;
}

function describe(p: CloudProvider): Record<string, unknown> {
  return {
    id: p.id,
    name: p.name,
    blurb: p.blurb,
    needs: p.needs,
    signUpUrl: p.signUpUrl,
    terraform: p.terraform,
    regions: p.regions,
    types: p.types,
    pricing: p.pricing,
    account: {
      fields: p.account.fields.map((f) => ({ env: f.env, label: f.label, secret: f.secret, optional: f.optional === true, ambientCovers: f.ambientCovers === true, getUrl: f.getUrl ?? null, getHint: f.getHint ?? null })),
      ambient: p.account.ambient.map((a) => a.label),
      steps: p.account.steps,
      permissions: p.account.permissions,
    },
    prerequisites: p.prerequisites,
  };
}

function providerPage(p: CloudProvider, ready: string | null, accounts: readonly FoundAccount[], caps: Capabilities): string {
  const lines = [
    `${paint(caps, p.name, "heading")}: ${p.blurb}`,
    ready ? paint(caps, `  ready on this machine: ${ready}${accounts.length === 1 && accounts[0]!.where ? ` (${accounts[0]!.where})` : ""}`, "ok") : `  needs ${p.needs}`,
    ...(accounts.length > 1
      ? [
          "",
          "Signed in on this machine",
          ...accounts.flatMap((a) => wrap(`  · ${accountLine(a)}${a.active ? " (the one in use)" : ""}`, caps.columns, 4)),
          `  → foxden server rent --provider ${p.id} --account <name>   rent with another of them`,
        ]
      : []),
    "",
    "Where it can live",
    ...columns(p.regions.map((r) => [`  ${r.id}`, r.label]), caps.columns, true),
    "",
    `Sizes foxden picks from (USD a month, estimated ${p.pricing.asOf}${p.pricing.note ? `; ${p.pricing.note}` : ""})`,
    ...columns(
      p.types.map((t) => [`  ${t.name}`, `${t.vcpu} vCPU`, `${t.ramGb} GB`, `${t.cpu} CPU`, t.includedDiskGb === null ? "disk sized to fit" : `${t.includedDiskGb} GB disk`, `$${t.priceMonthlyUsd}`, t.regions ? `only ${t.regions.join(", ")}` : ""]),
      caps.columns,
      true,
    ),
    "",
    "Getting the credential",
    ...p.account.steps.flatMap((s, i) => wrap(`  ${i + 1}. ${s}`, caps.columns, 3)),
    ...p.account.fields.filter((f) => f.getUrl !== undefined).flatMap((f) => [
      ...wrap(`  ${f.label}: ${f.getUrl}`, caps.columns, 4),
      ...(f.getHint ? wrap(`    then ${f.getHint}`, caps.columns, 4) : []),
    ]),
    ...wrap(`  It needs: ${p.account.permissions}.`, caps.columns),
    ...(p.account.ambient.length > 0 ? wrap(`  Already signed in? foxden uses ${p.account.ambient.map((a) => a.label).join(", or ")}.`, caps.columns) : []),
    ...wrap(`  Or set ${p.account.fields.map((f) => f.env).join(", ")} in the environment.`, caps.columns),
    ...(p.prerequisites.length > 0 ? ["", "Before the first one", ...p.prerequisites.flatMap((s) => wrap(`  · ${s}`, caps.columns, 2))] : []),
    "",
    `  → foxden server rent --provider ${p.id}   rent one there`,
  ];
  return lines.join("\n");
}

function unknownProvider(word: string, ctx: Ctx): number {
  return failJson(
    ctx.json,
    `foxden server rent: no cloud called "${truncateArg(word)}"; foxden rents from ${PROVIDERS.map((p) => p.id).join(", ")}.\n` +
      "  → foxden server rent --list   what each one is, and needs",
    { caps: ctx.caps },
  );
}

// list -------------------------------------------------------------------------

async function list(ctx: Ctx): Promise<number> {
  const { caps, json } = ctx;
  const servers = await listServers(ctx.fs, ctx.cloud);
  const live = servers.filter((s) => s.status !== "destroyed");
  const monthly = Math.round(live.reduce((sum, s) => sum + s.estimateMonthlyUsd, 0) * 100) / 100;
  if (json) {
    emitJson({ servers: servers.map(publicServer), monthlyUsd: monthly, directory: `${ctx.cloud}/servers` });
    return 0;
  }
  if (servers.length === 0) {
    help(["No servers rented with foxden on this machine.", "  → foxden server rent   rent one (the wizard)"].join("\n"), caps);
    return 0;
  }
  const lines = [
    ...columns(
      servers.map((s) => [
        `  ${s.name}`,
        PROVIDERS.find((p) => p.id === s.provider)?.name ?? s.provider,
        s.region,
        s.type,
        s.ipv4 ?? "",
        s.status === "ready" ? paint(caps, "up", "ok") : s.status === "failed" ? paint(caps, "failed", "error") : s.status,
        s.status === "destroyed" ? "" : formatUsd(s.estimateMonthlyUsd),
      ]),
      caps.columns,
    ),
    "",
    paint(caps, `  ${live.length} rented, ${formatUsd(monthly)} in all (estimated; each cloud bills you directly).`, "dim"),
    paint(caps, `  Their Terraform files: ${ctx.cloud}/servers/<name>/`, "dim"),
  ];
  // Each free address, by server; one whose server is gone is a name still pointing at an IP the cloud may reuse.
  const named = servers.filter((s) => s.address !== undefined);
  if (named.length > 0) {
    lines.push(
      "",
      "Their free addresses, from Codefox",
      ...columns(
        named.map((s) => [`  ${s.name}`, s.address!.fqdn, ...(s.status === "destroyed" ? [paint(caps, "not released yet", "warn")] : [])]),
        caps.columns,
      ),
    );
  }
  const failed = servers.find((s) => s.status === "failed");
  const unreleased = servers.find((s) => s.status === "destroyed" && s.address !== undefined);
  lines.push(
    ...arrows([
      ...(failed ? [[`foxden server rent --name ${failed.name}`, `pick up where ${failed.name} stopped`] as const] : []),
      ...(unreleased ? [[`foxden server delete ${unreleased.name}`, `release ${unreleased.address!.fqdn}`] as const] : []),
      ...(live.length > 0 ? [["foxden server delete <name>", "delete one, and stop paying for it"] as const] : []),
    ]),
  );
  help(lines.join("\n"), caps);
  return 0;
}

// credentials --------------------------------------------------------------------

interface AccountChoice {
  resolved: ResolvedAccount;
  /** Typed at the prompt, and the person agreed to keep them (or said so with --save-credentials). */
  save: boolean;
  problems: Problem[];
}

async function readCredentialsFile(path: string, provider: CloudProvider, ctx: Ctx): Promise<{ values: Record<string, string>; problems: Problem[] }> {
  const problems: Problem[] = [];
  const shown = `"${truncateArg(path)}"`;
  if (!(await ctx.fs.exists(path))) return { values: {}, problems: [{ text: `no credentials file at ${shown}`, code: 2 }] };
  const mode = (await ctx.fs.stat(path)).mode;
  if (mode & 0o022) {
    return { values: {}, problems: [{ text: `${shown} can be changed by other users on this machine\n    → chmod 600 ${shellQuote(path)}   let only you change it`, code: 2 }] };
  }
  // Its owner can rewrite it whatever its mode: and so choose whose account the server is rented in.
  if (ctx.fs.ownedByOther && (await ctx.fs.ownedByOther(path))) {
    return { values: {}, problems: [{ text: `${shown} belongs to another user on this machine, who could change whose account it names; use a copy of your own`, code: 2 }] };
  }
  const read = readFieldsFile(provider, await ctx.fs.readFile(path), path);
  for (const p of read.problems) problems.push({ text: p, code: 2 });
  if (mode & 0o044 && provider.account.fields.some((f) => f.secret && read.values[f.env])) {
    note(`foxden server rent: ${shown} holds a secret and other users can read it.\n  → chmod 600 ${shellQuote(path)}   let only you read it`, "warn", ctx.caps);
  }
  return { values: read.values, problems };
}

/** The select row that means "none of these: paste another account's credentials". */
const PASTE = "\u0000paste";

/**
 * The credentials to rent (or give back) with. The shell, `--credentials-file` and a saved file come first;
 * whatever they leave unsaid comes from an account this machine is already signed in to: the one `--account`
 * names, else the one the server was rented through (`recorded`), else the only one, else the person's pick:
 * and only then is anything asked for.
 */
async function chooseAccount(
  provider: CloudProvider,
  parsed: Parsed,
  ctx: Ctx,
  interactive: boolean,
  recorded?: string,
): Promise<AccountChoice | symbol> {
  const problems: Problem[] = [];
  let file: Record<string, string> = {};
  const filePath = parsed.flags["--credentials-file"];
  if (filePath !== undefined) {
    const read = await readCredentialsFile(expandHome(filePath, ctx.env), provider, ctx);
    file = read.values;
    problems.push(...read.problems);
  }
  let saved: Record<string, string> = {};
  try {
    saved = await readSaved(provider, ctx.fs, ctx.cloud);
  } catch (err) {
    if (!(err instanceof FilePermissionError)) throw err;
    problems.push({ text: err.message, code: 2 });
  }
  // An account whose value for a field differs from the shell's, a file's or a saved run's is not offered: that
  // value would win, and the server would be rented in one account and recorded under another.
  const said = (key: string): string | undefined => (ctx.env[key] ? ctx.env[key] : file[key] ?? saved[key]);
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  const consistent = (a: FoundAccount): boolean => Object.entries(a.values).every(([k, v]) => said(k) === undefined || same(said(k)!, v));
  const all = await accountsOn(provider, ctx);
  const named = parsed.flags["--account"];
  // Named outright (--account), or the one the server was rented through: that account and nothing else, not the
  // shell, a file or a saved run, which would sign in somewhere else, find nothing, and call the server gone.
  const pinned = named ?? (recorded !== undefined && all.some((a) => a.name === recorded) ? recorded : undefined);
  const accounts = pinned !== undefined ? all : all.filter(consistent);
  // Said whether or not anything else is found here: whatever is pasted next should be for that account.
  if (recorded !== undefined && pinned === undefined && interactive) {
    note(`  It was rented through ${provider.name} account "${recorded}", which this machine is not signed in to now.`, "warn", ctx.caps);
  }
  let found: FoundAccount | null = null;
  if (pinned !== undefined) {
    found = accounts.find((a) => a.name === pinned) ?? null;
    if (found === null) {
      problems.push({
        text:
          accounts.length > 0
            ? `this machine is signed in to no ${provider.name} account "${truncateArg(pinned)}"; it has ${accounts.map((a) => a.name).join(", ")}`
            : `--account "${truncateArg(pinned)}": this machine is signed in to no ${provider.name} account at all\n    → foxden server rent --list ${provider.id}   where foxden looks, and how to sign in`,
        code: 2,
      });
    } else {
      // What the account decides: the values it hands over and, signed in by itself, the fields that sign-in covers.
      // The same field from elsewhere would win, and sign in to another account.
      const covered = found.ambient ? provider.account.fields.filter((f) => f.ambientCovers && f.tfVar === undefined).map((f) => f.env) : [];
      const fromHere = (k: string): string | undefined => (ctx.env[k] ? ctx.env[k] : file[k]);
      // The same value twice is no contradiction (an ARM_SUBSCRIPTION_ID exported and named alike).
      const clash = [...new Set([...Object.keys(found.values), ...covered])].filter((k) => {
        const here = fromHere(k);
        return here !== undefined && !(found!.values[k] !== undefined && same(here, found!.values[k]!));
      });
      if (clash.length > 0) {
        const are = clash.length === 1 ? "is" : "are";
        problems.push({
          text:
            named !== undefined
              ? `${clash.join(", ")} ${are} set here too, and --account "${found.name}" says another value; keep one`
              : `${clash.join(", ")} ${are} set here too, but it was rented through ${provider.name} account "${found.name}"; unset ${clash.length === 1 ? "it" : "them"}, or say which with --account`,
          code: 2,
        });
      }
      saved = {};
    }
  } else if (resolveAccount(provider, { env: ctx.env, file, saved, found: null }).missing.length > 0 && accounts.length > 0) {
    if (recorded !== undefined && !interactive) {
      // Another account would not find the server, and a destroy that finds nothing reports it gone.
      problems.push({
        text: `it was rented through ${provider.name} account "${recorded}", and this machine is not signed in to that one now; sign in to it again, or pass its credentials\n    → foxden server rent --list ${provider.id}   the accounts this machine has`,
        code: 2,
      });
    } else if (accounts.length === 1 && recorded === undefined) found = accounts[0]!;
    else if (!interactive && accounts[0]!.active) found = accounts[0]!;
    else if (!interactive) {
      // Several, and none its CLI would use now: whichever came first in a file is nobody's choice.
      problems.push({
        text: `this machine is signed in to ${accounts.length} ${provider.name} accounts and none is the one in use; name it: --account ${accounts.map((a) => a.name).join(" | ")}`,
        code: 2,
      });
    }
    else {
      const picked = await ctx.ask.select({
        message: recorded !== undefined ? `Which ${provider.name} account is it in?` : `Which ${provider.name} account should pay for it?`,
        options: [
          ...accounts.map((a, i) => ({
            value: a.name,
            label: a.label,
            hint: [a.where ?? "in this shell", a.active ? "the one in use" : ""].filter((t) => t !== "").join(" · "),
            // The one its CLI would use now; failing that, the first, which is where the cursor already starts.
            recommended: accounts.some((x) => x.active) ? a.active === true : i === 0,
          })),
          { value: PASTE, label: "another account", hint: "paste its credentials" },
        ],
        initialValue: accounts[0]!.name,
      });
      if (cancelled(picked)) return picked;
      found = accounts.find((a) => a.name === picked) ?? null;
    }
    if (found !== null && interactive) note(paint(ctx.caps, `  Using ${accountLine(found)}.`, "dim"), undefined, ctx.caps);
  }
  let resolved = resolveAccount(provider, { env: ctx.env, file, saved, found });

  if (resolved.missing.length > 0 && interactive) {
    note("", undefined, ctx.caps);
    const all = resolved.missing.length === provider.account.fields.filter((f) => !f.optional).length;
    const what = all ? provider.needs : resolved.missing.map((f) => f.label).join(" and ");
    note(`${provider.name} needs ${what} from your account.`, undefined, ctx.caps);
    note(paint(ctx.caps, `  It needs: ${provider.account.permissions}.`, "dim"), undefined, ctx.caps);
    const desktop = hasDesktop(ctx.caps.platform, ctx.env);
    /** One page, one line, and the click that is left on it. */
    const showPage = (field: AccountField): void => {
      if (field.getUrl === undefined) return;
      note(`  ${field.label}: ${field.getUrl}`, undefined, ctx.caps);
      if (field.getHint !== undefined) note(paint(ctx.caps, `    then ${field.getHint}`, "dim"), undefined, ctx.caps);
    };
    /** The steps one at a time, Enter to go on; a step's pages each on a line of their own. A walk beats the old
     * numbered wall here: six steps on screen at once buried the one link a person needs, and select keeps the
     * Enter-to-continue the other wizard questions already teach. */
    const walk = async (): Promise<symbol | undefined> => {
      const steps = provider.account.steps;
      for (const [i, step] of steps.entries()) {
        note("", undefined, ctx.caps);
        note(`  ${i + 1} of ${steps.length}. ${step}`, undefined, ctx.caps);
        for (const link of stepLinks(step)) note(`     ${link}`, undefined, ctx.caps);
        if (i === steps.length - 1) break;
        const next = await ctx.ask.select({
          message: "Press Enter for the next step",
          options: [
            { value: "next", label: "next step", recommended: true },
            { value: "done", label: "that is enough", hint: "go on to the prompt" },
          ],
          initialValue: "next",
        });
        if (cancelled(next)) return next;
        if (next === "done") break;
      }
      return undefined;
    };
    let walked = false;
    let offered = false;
    for (const field of [...resolved.missing]) {
      const validate = (value: string): string | undefined => {
        if (value.trim() === "") return `${field.label} is needed to go on`;
        if (field.shape && !field.shape.test(value.trim())) return field.shapeHint ?? `that does not look like a ${field.label}`;
        if (field.shellOnly?.shape.test(value.trim())) return field.shellOnly.hint;
        return undefined;
      };
      // A masked prompt cannot validate as it is typed, so a wrong paste is said and asked again: three times.
      let value = "";
      let why: string | undefined = "";
      let wrong = 0;
      let offer = !offered;
      showPage(field);
      // An empty Enter at a secret prompt is "not yet", not a wrong try: it goes back to the choice. Only a
      // pasted value that fails its shape counts, three times.
      while (wrong < 3 && why !== undefined) {
        if (offer) {
          offered = true;
          const choice = await ctx.ask.select({
            message: `Getting the ${provider.name} ${field.label}`,
            options: [
              ...(field.getUrl !== undefined && desktop ? [{ value: "open", label: "open the page in my browser", recommended: true }] : []),
              { value: "have", label: "I already have it", ...(field.getUrl !== undefined && desktop ? {} : { recommended: true }) },
              { value: "steps", label: walked ? "show the steps again" : "walk me through the steps" },
            ],
          });
          if (cancelled(choice)) return choice;
          if (choice === "steps") {
            walked = true;
            const stopped = await walk();
            if (stopped) return stopped;
            showPage(field);
            continue;
          }
          if (choice === "open" && field.getUrl !== undefined) {
            if (await openPage(ctx.runner, ctx.caps.platform, field.getUrl)) note(paint(ctx.caps, "  Opened it in your browser.", "dim"), undefined, ctx.caps);
            else note(`  Could not open a browser here. Open this page yourself:\n  ${field.getUrl}`, "warn", ctx.caps);
          }
        }
        offer = false;
        const answer = field.secret
          ? await ctx.ask.password({ message: `${provider.name} ${field.label} (paste it; it is not shown; Enter alone goes back)` })
          : await ctx.ask.text({ message: `${provider.name} ${field.label}`, validate });
        if (cancelled(answer)) return answer;
        value = answer.trim();
        if (field.secret && value === "") {
          offer = true;
          continue;
        }
        why = validate(value);
        if (why !== undefined) {
          wrong++;
          note(`  ${why}`, "warn", ctx.caps);
        }
      }
      if (why === undefined && field.secret) note(paint(ctx.caps, `  ${receipt(value)}`, "dim"), undefined, ctx.caps);
      if (why !== undefined) {
        problems.push({ text: `${field.env}: ${why}`, code: 2 });
        continue;
      }
      resolved = withPrompted(provider, resolved, field.env, value);
    }
  }
  for (const field of resolved.missing) {
    problems.push({
      text: `no ${provider.name} ${field.label}; set ${field.env} in the environment or in --credentials-file\n    → foxden server rent --list ${provider.id}   where to get it`,
      code: 2,
    });
  }
  for (const bad of resolved.invalid) problems.push({ text: bad, code: 2 });

  let save = parsed.saveCredentials && promptedSecrets(provider, resolved);
  if (!save && interactive && promptedSecrets(provider, resolved) && problems.length === 0) {
    const keep = await ctx.ask.confirm({
      message: `Keep it on this machine for next time? (${credentialsPath(ctx.cloud, provider.id)}, readable only by you; foxden needs it again to delete the server)`,
      initialValue: true,
    });
    if (cancelled(keep)) return keep;
    save = keep;
  }
  return { resolved, save, problems };
}

/** Only what was typed at the prompt: a secret from the shell or a credentials file already lives somewhere,
 * and a second copy of it is not what "keep it?" asked about. */
function typedValues(resolved: ResolvedAccount): Record<string, string> {
  return Object.fromEntries(Object.entries(resolved.values).filter(([key]) => resolved.sources[key] === "prompt"));
}

function accountFor(provider: CloudProvider, resolved: ResolvedAccount): Account {
  const fields = provider.account.fields;
  // The sign-in is foxden's to hand over (pasted, filed or saved, not the shell's): the shell's rival ones are blanked.
  // A sign-in field is a secret, or what an ambient sign-in would cover (Oracle's are all non-secret); never a tfVar.
  const signIn = (f: AccountField): boolean => f.secret || (f.ambientCovers === true && f.tfVar === undefined);
  const suppliedHere = fields.some((f) => signIn(f) && resolved.sources[f.env] !== undefined && resolved.sources[f.env] !== "environment");
  return {
    // A found account's selectors (AWS_PROFILE) beside the values: being set, they are never blanked.
    credentials: { ...resolved.values, ...(resolved.found?.env ?? {}) },
    secretKeys: fields.filter((f) => f.secret).map((f) => f.env),
    blank: suppliedHere ? (provider.account.conflicts ?? []) : [],
    tfVars: Object.fromEntries(fields.filter((f) => f.tfVar && resolved.values[f.env]).map((f) => [f.tfVar!, resolved.values[f.env]!])),
    ...(resolved.found !== null ? { foundAs: resolved.found.name } : {}),
  };
}

function expandHome(path: string, env: Env): string {
  const home = homeDir(env);
  return home !== null && (path === "~" || path.startsWith("~/")) ? `${home}${path.slice(1)}` : path;
}

// create ---------------------------------------------------------------------------

const CREATE_STEPS = [
  { id: "terraform", label: "get Terraform, the tool that rents it" },
  { id: "plan", label: "plan the server" },
  { id: "apply", label: "rent it" },
  { id: "boot", label: "wait for it to start" },
] as const;

const DESTROY_STEPS = [
  { id: "terraform", label: "get Terraform, the tool that rents it" },
  { id: "apply", label: "give it back" },
] as const;

/** The ladder the run draws, and the `Progress` sink that drives it. On a pipe the steps print one line each. */
function climbFor(steps: ReadonlyArray<{ id: string; label: string }>, ctx: Ctx, deps: CloudCommandDeps) {
  // The command's own argv: `--no-anim` is a global switch, never among the options it parsed.
  const terminal = deps.terminal ?? { caps: ctx.caps, allowMotion: motion(ctx.caps, ctx.args, ctx.env) };
  // Live on a terminal; one line a step on a pipe (stderr: stdout stays the document's); nothing under --json.
  const climb = ctx.json ? MUTE_LADDER : ladder(terminal.caps, steps, terminal);
  let at: Rung = "terraform";
  const progress = (event: Progress): void => {
    at = event.rung;
    const base = steps.find((s) => s.id === event.rung)?.label ?? event.rung;
    if (event.state === "start") climb.start(event.rung);
    else if (event.state === "detail") climb.update(event.rung, `${base}: ${event.text}`);
    else climb.done(event.rung, event.text);
  };
  return { climb, progress, at: () => at };
}

function cloudDeps(ctx: Ctx, deps: CloudCommandDeps, progress: (e: Progress) => void): CloudDeps {
  const home = homeDir(ctx.env);
  return {
    runner: ctx.runner,
    fs: ctx.fs,
    env: ctx.env,
    caps: ctx.caps,
    cloudDir: ctx.cloud,
    knownHosts: `${home}/.ssh/known_hosts`,
    now: deps.now ?? (() => new Date()),
    sleep: deps.sleep ?? defaultSleep,
    progress,
    ...(deps.waits ? { waits: deps.waits } : {}),
  };
}

/** A failure inside the run, as the one card: what stopped, what the cloud said, how to go on. */
function runFailure(err: unknown, ctx: Ctx, next: string[], extra: Record<string, unknown>): number {
  if (err instanceof RunnerError && isMissingExecutable(err)) {
    return failJson(
      ctx.json,
      `foxden server rent: ${err.argv[0]} is not installed on this machine, and renting a server needs it.\n` +
        (err.argv[0] === "ssh-keygen" || err.argv[0] === "ssh"
          ? "  → install the OpenSSH client (it comes with macOS and most Linux desktops), then run this again"
          : "  → install curl, or OpenTofu (https://opentofu.org/docs/intro/install/), then run this again"),
      { caps: ctx.caps, code: 3, extra },
    );
  }
  const message = err instanceof Error ? err.message : String(err);
  const detail = err instanceof CloudError || err instanceof TerraformError ? err.detail : "";
  const observed = detail
    .split("\n")
    .filter((l) => l.trim() !== "")
    .slice(0, 8)
    .map((l) => `  ${l}`);
  const code = err instanceof CloudError ? err.exitCode : 1;
  return failJson(ctx.json, [`foxden server rent: ${stripEscapes(message)}`, ...observed, ...next].join("\n"), { caps: ctx.caps, code, extra: { ...extra, ...(detail ? { detail } : {}) } });
}

/** Adjacent `→` lines, the second column padded from the longest command, as the copy standard asks. */
function arrows(ways: ReadonlyArray<readonly [string, string]>): string[] {
  const width = Math.max(0, ...ways.map(([cmd]) => cmd.length));
  return ways.map(([cmd, tail]) => `  → ${cmd.padEnd(width)}   ${tail}`);
}

/** null when the account's sign-in is good (or cannot be checked here), else the problem that stops the run. On a
 * terminal an expired one is renewed in place, `aws sso login` and all; a script is told the one command to run. A
 * dry run only says it: the line comes back for the plan to print. */
async function signInStillGood(
  found: FoundAccount | null,
  ctx: Ctx,
  opts: { interactive: boolean; dryRun: boolean },
): Promise<Problem | string | null> {
  const session = found?.session;
  if (!found || !session) return null;
  if ((await checkSession(ctx.runner, session)) !== "expired") return null;
  const renew = session.renew.join(" ");
  const caps = ctx.caps;
  if (opts.dryRun) return `the sign-in for ${found.label} has expired; a run would ask you to renew it (\`${renew}\`)`;
  const refusal: Problem = { text: `the sign-in for ${found.label} has expired; run \`${renew}\`, then run this again`, code: 3 };
  if (!opts.interactive) return refusal;
  if (!caps.yes) {
    const go = await ctx.ask.confirm({ message: `The sign-in for ${found.label} has expired. Sign in again now? (runs \`${renew}\`, which opens your browser)`, initialValue: true });
    if (cancelled(go) || go !== true) return refusal;
  }
  const err = defaultStreams().err;
  note(`running \`${renew}\`: finish it in the browser …`, "dim", caps);
  if (await renewSession(ctx.runner, session, (chunk) => err(stripEscapes(chunk)))) {
    note(`✓ signed in again: ${found.label}`, undefined, caps);
    return null;
  }
  return { text: `the sign-in for ${found.label} is still not valid after \`${renew}\`; run it yourself, then run this again`, code: 3 };
}

async function pickProducts(parsed: Parsed, ctx: Ctx, interactive: boolean): Promise<{ ids: string[] } | { problem: Problem } | symbol | null> {
  const flag = parsed.flags["--products"] ?? (ctx.env.FOXDEN_PRODUCTS || undefined);
  const resolve = async (words: string): Promise<{ ids: string[] } | { problem: Problem }> => {
    const selection = await resolveProducts({
      args: ["--products", words],
      // The install switch only: a server is never rented for a product init will then refuse.
      env: { FOXDEN_DISABLED_PRODUCTS: ctx.env.FOXDEN_DISABLED_PRODUCTS },
      caps: ctx.caps,
      // Sized for the apps once they are known.
      box: null,
    });
    return selection.ok
      ? { ids: selection.ids }
      : { problem: { text: selection.message.replace(/^foxden install: /, ""), code: selection.exitCode } };
  };
  if (flag !== undefined) return resolve(flag);
  if (parsed.flags["--type"] !== undefined) return { ids: [] };
  if (!interactive) return null;
  const picked = await resolveProducts({
    args: [],
    env: { FOXDEN_DISABLED_PRODUCTS: ctx.env.FOXDEN_DISABLED_PRODUCTS },
    caps: ctx.caps,
    box: null,
    person: true,
    ask: ctx.ask,
  });
  if (picked.ok) return { ids: picked.ids };
  return picked.exitCode === 130 ? Symbol("stopped") : { problem: { text: picked.message.replace(/^foxden install: /, ""), code: picked.exitCode } };
}

/**
 * `connect`'s (and so `init`'s) "rent a new server…": the same wizard, which
 * saves the box it rents. `args` are the caller's own: `--offline`,
 * `--no-anim`, and init's `--products`, so the server is sized for what init
 * will install. `next` is who carries on: init, which needs no next-step
 * lines, or a person back at their prompt, who does. A `--yes` given to the
 * caller answered its questions, never this one: the price is always asked.
 */
export async function rentForConnect(
  deps: CloudCommandDeps & { caps: Capabilities; env: Env; args?: readonly string[]; next?: "init" | "say" },
): Promise<number> {
  const cloud = cloudDir(deps.env);
  if (cloud === null) return failJson(false, "foxden server rent: no home directory to keep the server's files in; set HOME.", { caps: deps.caps, code: 3 });
  const args = deps.args ?? [];
  const ctx = ctxFor(args, { ...deps.caps, yes: false }, deps.env, false, cloud, deps);
  return create(parse(["create", ...args]), ctx, deps, { next: deps.next ?? "say" });
}

/** Which records a create may pick up: a server may stand behind each, half made. */
function unfinished(s: CloudServer): boolean {
  return s.status === "creating" || s.status === "booting" || s.status === "failed";
}

/**
 * `next` is what follows a rent: `ask` (`foxden server rent`) offers to install now; `say` prints the next commands;
 * `init` says nothing, because init is already carrying on.
 */
async function create(parsed: Parsed, ctx: Ctx, deps: CloudCommandDeps, opts: { next: "ask" | "say" | "init" }): Promise<number> {
  const { caps, json } = ctx;
  const interactive = caps.interactive && !json;
  const offline = isOffline(ctx.args, ctx.env);
  const wanted = addressMode(parsed.flags["--address"], offline);
  // The free address is a choice only where Codefox says it is giving names out, as `init` offers it (FL-51): a build
  // that names no Codefox console (the public copy's, FL-33) or a console giving none never draws a choice that rents
  // a server and then fails at its address. Asked once, and only when the choice would be drawn; `--address hosted`
  // still asks the service, and gets its own answer.
  let giving: Promise<boolean> | null = null;
  const freeOffered = (): Promise<boolean> =>
    (giving ??= freeAddressGiven({ localFs: ctx.fs, env: ctx.env, caps, fetch: deps.fetch ?? fetch }));
  if (offline) {
    // Two contradicting asks is the command that was wrong; offline alone is this machine's state.
    if ("problem" in wanted) return failJson(json, `foxden server rent: ${wanted.problem.text}`, { caps, code: wanted.problem.code });
    return failJson(json, "foxden server rent: renting a server needs the network, and foxden is offline (--offline or FOXDEN_OFFLINE).\n  → unset FOXDEN_OFFLINE, then run this again", { caps, code: 3 });
  }
  const problems: Problem[] = [];
  if ("problem" in wanted) problems.push(wanted.problem);
  /** What a script left unsaid: what it is, and the flag that says it. */
  const missing: Array<{ what: string; flag: string }> = [];

  // 0. A run that stopped part way is finished by naming it: its record says what it was for, where, and how big.
  // So is one that is up but has no free address yet: `create --name <name> --address hosted` asks for that again, and nothing else.
  const records = await listServers(ctx.fs, ctx.cloud);
  const named = parsed.flags["--name"];
  let resuming = named === undefined ? null : (records.find((s) => s.name === named && (unfinished(s) || s.status === "ready")) ?? null);

  // 1. What runs on it: the products' own floors size it.
  const chosen =
    resuming !== null && parsed.flags["--products"] === undefined && parsed.flags["--type"] === undefined
      ? { ids: resuming.products }
      : await pickProducts(parsed, ctx, interactive);
  if (typeof chosen === "symbol") return bye(caps);
  let products: string[] = [];
  if (chosen === null) missing.push({ what: "what will run on it", flag: "--products <a,b> (or --type <name>)" });
  else if ("problem" in chosen) problems.push(chosen.problem);
  else products = chosen.ids;
  let tier = parsed.flags["--tier"] ?? resuming?.tier ?? "baseline";
  const manifests = products.map((id) => loadManifest(id));
  if (manifests.length > 0 && !manifests.some((m) => m.sizing.tiers.some((t) => t.id === tier))) {
    problems.push({ text: `--tier "${truncateArg(tier)}" is not a size any of ${productNames(products)} has (they have ${[...new Set(manifests.flatMap((m) => m.sizing.tiers.map((t) => t.id)))].join(", ")})`, code: 2 });
  }
  let demand = manifests.length > 0 ? demandFor(manifests, tier) : null;

  // 2. Which cloud.
  let provider: CloudProvider | null = null;
  const providerWord = parsed.flags["--provider"];
  if (providerWord !== undefined) {
    provider = providerFor(providerWord);
    if (provider === null) return unknownProvider(providerWord, ctx);
  } else if (resuming !== null) {
    provider = providerFor(resuming.provider);
  } else if (interactive && problems.length === 0) {
    if (RELEASE_PROVIDERS.length === 1) {
      // One cloud on offer is not a choice: say which, and go on.
      provider = RELEASE_PROVIDERS[0]!;
      note(`Renting from ${provider.name}, in your own account; it bills you directly.`, undefined, caps);
    } else {
      const fits = RELEASE_PROVIDERS.map((p) => ({ p, sized: demand ? pickType(p, demand) : null })).filter((r) => demand === null || r.sized !== null);
      const ready = await Promise.all(fits.map(async (r) => readiness(r.p, ctx, await accountsOn(r.p, ctx))));
      const options = fits.map((r, i) => ({
        value: r.p.id as string,
        label: r.p.name,
        hint: [ready[i] ? `ready: ${ready[i]}` : `needs ${r.p.needs}`, r.sized ? `from ${formatUsd(r.sized.estimateMonthlyUsd)}` : "", r.p.blurb].filter((s) => s !== "").join(" · "),
      }));
      const cheapest = [...fits].sort((a, b) => (a.sized?.estimateMonthlyUsd ?? 0) - (b.sized?.estimateMonthlyUsd ?? 0))[0];
      const firstReady = fits.find((_, i) => ready[i] !== null);
      const picked = await ctx.ask.select({
        message: "Which cloud should rent it to you? (your own account; it bills you directly)",
        // One already signed in to is minutes saved; else the cheapest that fits.
        options: recommend(options, (firstReady ?? cheapest)?.p.id),
        initialValue: (firstReady ?? cheapest)?.p.id,
      });
      if (cancelled(picked)) return bye(caps);
      provider = providerFor(picked);
    }
  } else missing.push({ what: "cloud", flag: "--provider <id>" });

  let preset: ArcticPreset | undefined;
  const presetWord = parsed.flags["--preset"];
  const arcticOnly = products.length === 1 && products[0] === "recall";
  if (presetWord !== undefined && (provider?.id !== "hetzner" || !arcticOnly || parsed.flags["--type"] !== undefined || parsed.flags["--tier"] !== undefined)) {
    problems.push({ text: "--preset needs --provider hetzner --products arctic and cannot be combined with --type or --tier", code: 2 });
  } else if (presetWord !== undefined || (provider?.id === "hetzner" && arcticOnly && resuming === null && parsed.flags["--type"] === undefined && parsed.flags["--tier"] === undefined)) {
    preset = arcticPreset(presetWord ?? "standard");
    if (!preset) problems.push({ text: `unknown Arctic preset; choose ${ARCTIC_PRESETS.map((p) => p.id).join(", ")}`, code: 2 });
    else {
      tier = preset.tier;
      demand = demandFor(manifests, tier);
    }
  }

  // 3. Where, and how big.
  let region: string | null = null;
  let sized: Sized | null = null;
  if (provider !== null) {
    const regionWord = parsed.flags["--region"];
    if (regionWord !== undefined) {
      if (provider.regions.some((r) => r.id === regionWord)) region = regionWord;
      else problems.push({ text: `${provider.name} has no region "${truncateArg(regionWord)}" foxden offers (one of ${provider.regions.map((r) => r.id).join(", ")})`, code: 2 });
    } else if (resuming !== null && resuming.provider === provider.id) {
      region = resuming.region;
    } else if (interactive && problems.length === 0) {
      // Not asked: the plan below names where, and "change where it lives" is one press away. Nowhere big enough
      // leaves it null: the sizing below says so, and which clouds have one.
      region = (await regionChoices(provider, demand, ctx, deps, preset?.type)).preferred;
    } else missing.push({ what: "region", flag: "--region <id>" });

    // Finishing a run keeps the size it started with, whatever the prices have done since.
    const typeWord = parsed.flags["--type"] ?? preset?.type ?? (resuming !== null && resuming.provider === provider.id ? resuming.type : undefined);
    const where = region ?? undefined;
    if (typeWord !== undefined) {
      sized = namedType(provider, typeWord, demand ?? { diskGb: 0 }, where);
      if (sized === null) {
        const offered = provider.types.filter((t) => where === undefined || t.regions === undefined || t.regions.includes(where)).map((t) => t.name);
        problems.push({ text: `${provider.name} has no server type "${truncateArg(typeWord)}" foxden offers${where ? ` in ${where}` : ""} (one of ${offered.join(", ")})`, code: 2 });
      } else if (demand !== null && (sized.type.vcpu < demand.vcpu || sized.type.ramGb < demand.ramGb || (sized.type.includedDiskGb !== null && sized.type.includedDiskGb < diskFor(demand, provider.minDiskGb)))) {
        problems.push({ text: `${typeWord} (${sized.type.vcpu} vCPU, ${sized.type.ramGb} GB) is smaller than ${productNames(products)} need (${demand.vcpu} vCPU, ${demand.ramGb} GB, ${diskFor(demand, provider.minDiskGb)} GB provisioned disk including OS/reserve). Choose a larger type.${arcticOnly && typeWord === "cx23" ? " CX23 cannot fit the current Arctic disk floor." : ""}`, code: 2 });
      } else if (demand?.sustainedCpu === true && sized.type.cpu === "burstable") {
        problems.push({ text: `${typeWord} is burstable: once its CPU credits run out it drops to a fraction of each vCPU, and ${productNames(products)} keeps its CPUs busy for hours. Pick a size marked shared or dedicated in \`foxden server rent --list ${provider.id}\``, code: 2 });
      }
    } else if (demand !== null) {
      sized = pickType(provider, demand, where);
      if (sized === null) {
        const elsewhere = where === undefined ? [] : provider.regions.filter((r) => pickType(provider!, demand!, r.id) !== null).map((r) => r.id);
        const others = PROVIDERS.filter((p) => pickType(p, demand!) !== null).map((p) => p.id);
        const onlyBurstable = demand.sustainedCpu && pickType(provider, { ...demand, sustainedCpu: false }, where) !== null;
        problems.push({
          text: `${provider.name} has no single server ${onlyBurstable ? "with steady (not burstable) CPU " : ""}big enough for ${productNames(products)} (${demand.vcpu} vCPU, ${demand.ramGb} GB, ${demand.diskGb} GB disk)` +
            (where !== undefined ? ` in ${where}` : "") +
            (elsewhere.length > 0 ? `; it does in ${elsewhere.join(", ")}` : others.length > 0 ? `; ${others.join(", ")} ${others.length === 1 ? "has" : "have"} one` : ""),
          code: 2,
        });
      }
    }
  }

  // 4. What to call it, and the key it lets you in with.
  let name = parsed.flags["--name"];
  if (name !== undefined && !isServerName(name)) {
    problems.push({ text: `--name "${truncateArg(name)}" must be 3-28 lowercase letters, digits and single hyphens, starting with a letter`, code: 2 });
  }
  if (name === undefined && provider !== null && region !== null) {
    // The same choices as a run that stopped part way finish that run: never a second server under a new name.
    const wanted = [...products].sort().join(",");
    const same = records.find((s) => unfinished(s) && s.provider === provider!.id && s.region === region && [...s.products].sort().join(",") === wanted);
    if (same && presetWord !== undefined && preset && (same.type !== preset.type || (same.tier !== undefined && same.tier !== preset.tier))) {
      return failJson(json, `foxden server rent: ${same.name} is unfinished with a different preset. Resume it with --name ${same.name}, or use a different --name to deliberately rent another server.`, { caps, code: 2, extra: { rented: false } });
    }
    if (same !== undefined && (parsed.flags["--type"] === undefined || parsed.flags["--type"] === same.type)) {
      resuming = same;
      preset = undefined;
      tier = parsed.flags["--tier"] ?? same.tier ?? "baseline";
      demand = manifests.length > 0 ? demandFor(manifests, tier) : null;
      name = same.name;
      sized = namedType(provider, same.type, demand ?? { diskGb: 0 }, region) ?? sized;
      if (!json) note(paint(caps, `  ${same.name} stopped part way (${same.status}); finishing it, rather than renting another.`, "dim"), undefined, caps);
    }
  }
  // A given-back server whose free address was not released keeps its name: the record is what releases it.
  if (name === undefined) name = defaultName(products, new Set(records.filter((s) => s.status !== "destroyed" || s.address !== undefined).map((s) => s.name)));
  let sshKey: string | null = null;
  if (parsed.flags["--ssh-key"] !== undefined) {
    sshKey = expandHome(parsed.flags["--ssh-key"], ctx.env);
    if (!(await ctx.fs.exists(`${sshKey}.pub`))) problems.push({ text: `no public key at "${truncateArg(`${sshKey}.pub`)}"; the server is made to trust it`, code: 2 });
    // AWS and Azure import only these two, and refuse at apply: after the firewall is already made. One line:
    // the server is made to trust exactly one key.
    else if (!/^ssh-(ed25519|rsa) [A-Za-z0-9+/]+=*( [^\r\n]*)?$/.test((await ctx.fs.readFile(`${sshKey}.pub`)).trim())) {
      problems.push({ text: `"${truncateArg(`${sshKey}.pub`)}" is not one ssh-ed25519 or ssh-rsa key, the two every cloud takes; leave --ssh-key out and foxden makes one`, code: 2 });
    }
  }
  if (homeDir(ctx.env) === null) problems.push({ text: "no home directory for ~/.ssh/known_hosts; set HOME", code: 3 });

  // A name already in use is settled before the price is asked: up already, or someone else's choices.
  if (provider !== null && region !== null && sized !== null && isServerName(name)) {
    const record = records.find((s) => s.name === name) ?? null;
    if (record?.status !== "destroyed" && record?.tier && record.tier !== tier) problems.push({ text: "This server already has a selected capacity. Resume with its original tier; cloud create will not resize it.", code: 2 });
    const disposition = createDisposition(record, { provider, region, sized, name });
    if (disposition.kind === "refuse") {
      const finish =
        record?.status === "destroying"
          ? `\n    → foxden server delete ${name}   finish giving it back`
          : record?.status === "destroyed" && record.address !== undefined
            ? `\n    → foxden server delete ${name}   release it`
            : "";
      problems.push({ text: disposition.why + finish, code: 2 });
    }
    else if (disposition.kind === "exists" && problems.length === 0 && missing.length === 0) {
      // A script that runs create twice gets the server it already has, not a second bill: and, when it is up
      // without the free address it was meant to get, that address: the one thing the first run did not finish.
      const up = record!;
      let mode = "mode" in wanted ? wanted.mode : "own";
      if (up.address === undefined && parsed.flags["--address"] === undefined && interactive && !parsed.dryRun && (await freeOffered())) {
        const picked = await askAddress(ctx, up.name);
        if (cancelled(picked)) return bye(caps);
        mode = picked;
      }
      const retry = mode === "hosted" && up.address === undefined;
      if (retry && !parsed.dryRun) return addressAgain(up, products, ctx, deps, opts);
      // A name given before its box renewed it (or by a foxden from before the lease): set the box to, and only that.
      if (up.address !== undefined && up.address.renewing === undefined && !parsed.dryRun) return renewerAgain(up, ctx, deps);
      if (json) emitJson({ ...(parsed.dryRun ? { dryRun: true } : {}), rented: false, already: true, server: publicServer(up), address: up.address ? "hosted" : mode, domain: up.address?.fqdn ?? null });
      else if (retry) note(`foxden server rent: ${name} is already up at ${up.ipv4} (a run would ask Codefox for its free address); dry run, nothing changed.`, undefined, caps);
      else note(`foxden server rent: ${name} is already up at ${up.ipv4}${up.address ? ` (${up.address.fqdn})` : ""}; nothing to rent.`, undefined, caps);
      return 0;
    }
  }

  // 5. The account: asked last, once the person knows what it is for.
  let account: AccountChoice | null = null;
  let renewNote: string | null = null;
  if (provider !== null && problems.length === 0 && missing.length === 0) {
    const chosenAccount = await chooseAccount(provider, parsed, ctx, interactive && !parsed.dryRun);
    if (typeof chosenAccount === "symbol") return bye(caps);
    account = chosenAccount;
    // A dry run says what is missing; it does not refuse over it.
    if (!parsed.dryRun) problems.push(...account.problems);
    // 5¼. A sign-in that expires (AWS SSO) is checked now, not found out at `terraform plan` a minute later.
    const signedOut = await signInStillGood(account.resolved.found, ctx, { interactive, dryRun: parsed.dryRun });
    if (typeof signedOut === "string") renewNote = signedOut;
    else if (signedOut !== null) problems.push(signedOut);
  }

  for (const m of missing) problems.push({ text: `no ${m.what}; pass ${m.flag}`, code: 2 });
  if (problems.length > 0) {
    const text =
      problems.length === 1
        ? `foxden server rent: ${problems[0]!.text}`
        : `foxden server rent: ${problems.length} things to settle first (nothing was rented):\n${problems.map((p) => `  • ${p.text}`).join("\n")}`;
    const hint = missing.length > 0 ? "\n  → foxden server rent --list   every cloud, its regions and what it needs" : "";
    return failJson(json, text + hint, { caps, code: problems[0]!.code, extra: { rented: false } });
  }

  // 5½. Its web address: the operator's own domain, unless `--address hosted` asked for the free one. Not asked: the
  // plan says which, and the other is one row away. The free one is the choice that sends the server's IP to Codefox
  // and is capped at eight a week, so it is never what a run does unasked.
  let address: AddressMode = "mode" in wanted ? wanted.mode : "own";

  const p = provider!;
  let where = region!;
  let size = sized!;
  const directory = serverDir(ctx.cloud, name);
  let availability = "not_checked";
  const planFor = () => ({
    name,
    provider: p.id,
    region: where,
    type: size.type.name,
    vcpu: size.type.vcpu,
    ramGb: size.type.ramGb,
    diskGb: size.diskGb,
    estimateMonthlyUsd: size.estimateMonthlyUsd,
    products,
    tier,
    preset: preset?.id ?? null,
    capacityNote: arcticOnly ? ARCTIC_CAPACITY_NOTE : null,
    availability,
    directory,
    account: account?.resolved.found?.name ?? null,
    address,
  });
  // What the plan's own rows may change: only what no flag, and no run being finished, already decided.
  const movable = parsed.flags["--region"] === undefined && parsed.flags["--type"] === undefined && resuming === null && demand !== null;
  const switchable = parsed.flags["--address"] === undefined;
  // From `foxden server rent` itself, renting and installing are one decision: the button says both, and nothing asks again.
  const installs = opts.next === "ask" && parsed.connect && products.length > 0;
  let installNow = false;

  // 6. The plan, and the one question that spends money: with what can still change as rows beside it.
  for (;;) {
    const regions = movable ? (await regionChoices(p, demand, ctx, deps, preset?.type)).regions : [];
    if (!json) {
      showPlan(ctx, { p, where, size, products, name, directory, account, address });
      if (arcticOnly) note(`  ${preset ? `${preset.label}: ${preset.meetings} simultaneous meeting target. ` : ""}${ARCTIC_CAPACITY_NOTE}`, undefined, caps);
    }
    if (parsed.dryRun) {
      const unmet = account?.resolved.missing.map((f) => f.env) ?? [];
      if (json) {
        emitJson({ dryRun: true, plan: planFor(), missingCredentials: unmet });
        return 0;
      }
      if (unmet.length > 0) note(paint(caps, `  would ask for ${unmet.join(", ")}`, "dim"), undefined, caps);
      if (renewNote !== null) note(paint(caps, `  ${renewNote}`, "dim"), undefined, caps);
      note("foxden server rent: dry run; nothing was rented.", undefined, caps);
      return 0;
    }
    if (caps.yes) break;
    if (!interactive) {
      return failJson(
        json,
        `foxden server rent: this would rent ${size.type.name} at ${p.name} (${formatUsd(size.estimateMonthlyUsd)}), and nothing here can confirm it.\n` +
          "  → re-run with --yes to confirm, or run it on a terminal that can ask",
        { caps, code: 2, extra: { needsConfirmation: true, plan: planFor() } },
      );
    }
    const offerAddress = switchable && (await freeOffered());
    type Choice = "rent" | "where" | "address" | "preset" | "cancel";
    const picked = await ctx.ask.select<Choice>({
      message: `Rent it (${formatUsd(size.estimateMonthlyUsd)}, billed by ${p.name})?`,
      options: [
        {
          value: "rent",
          label: installs ? `rent it and install ${productNames(products)}` : "rent it",
          hint: `${formatUsd(size.estimateMonthlyUsd)}, billed by ${p.name} · ready in a few minutes`,
          recommended: true,
        },
        ...(preset !== undefined && resuming === null && presetWord === undefined ? [{ value: "preset" as Choice, label: "change Arctic capacity", hint: "Standard, Team or dedicated CPU; eight meetings are advanced" }] : []),
        ...(regions.length > 1 ? [{ value: "where" as Choice, label: "change where it lives", hint: `now ${regionLine(p, where)}` }] : []),
        ...(offerAddress
          ? [
              address === "hosted"
                ? { value: "address" as Choice, label: "use my own domain instead", hint: "you point its DNS yourself · nothing is sent to Codefox" }
                : { value: "address" as Choice, label: "use a free address instead", hint: `${name}-….hosted.codefox.ai · Codefox is sent its IP · eight a week` },
            ]
          : []),
        { value: "cancel", label: "cancel", hint: "nothing is rented" },
      ],
      initialValue: "rent",
    });
    if (cancelled(picked)) return bye(caps);
    if (picked === "rent") {
      installNow = installs;
      break;
    }
    if (picked === "cancel") {
      note("foxden server rent: not rented; nothing was created.", undefined, caps);
      // From connect or init, saying no is stopping: nothing is connected for them to go on with.
      return opts.next === "ask" ? 0 : 130;
    }
    if (picked === "preset") {
      const pickedPreset = await ctx.ask.select({
        message: "Arctic server preset (application only)",
        options: ARCTIC_PRESETS.filter((p) => p.id !== "advanced" && p.id !== "starter").map((p) => ({ value: p.id, label: p.label, hint: `${p.type}, ${p.meetings} simultaneous meeting target`, recommended: p.id === "standard" })),
        initialValue: "standard",
      });
      if (cancelled(pickedPreset)) return bye(caps);
      preset = arcticPreset(pickedPreset)!;
      tier = preset.tier;
      demand = demandFor(manifests, tier);
      const changed = namedType(p, preset.type, demand, where);
      if (changed === null) return failJson(json, `${preset.type} is not offered in ${where}; choose nbg1 or hel1 for CX presets.`, { caps, code: 2 });
      size = changed;
      continue;
    }
    if (picked === "address") {
      address = address === "hosted" ? "own" : "hosted";
      continue;
    }
    const moved = await ctx.ask.select({
      message: "Where should it live? (near the people who will use it)",
      options: regions.map(({ r, here }) => ({
        value: r.id,
        label: r.label,
        hint: [r.id, here ? formatUsd(here.estimateMonthlyUsd) : ""].filter((t) => t !== "").join(" · "),
        // The one picked for them: their account's region, else the nearest that fits.
        recommended: r.id === region,
      })),
      initialValue: where,
    });
    if (cancelled(moved)) return bye(caps);
    where = moved;
    size = regions.find((x) => x.r.id === moved)?.here ?? size;
  }
  if (p.id === "hetzner" && resuming === null) {
    try {
      const live = await new HetznerApi(account!.resolved.values.HCLOUD_TOKEN!, deps.fetch ?? fetch).listServerTypes();
      const offered = live.find((t) => t.name === size.type.name);
      if (!offered || offered.architecture !== "x86" || offered.deprecated || offered.availableIn?.(where) !== true) {
        const alternatives = demand ? typesThatFit(p, demand, where).filter((s) => live.some((t) => t.name === s.type.name && t.architecture === "x86" && !t.deprecated && t.availableIn?.(where) === true)).slice(0, 3) : [];
        return failJson(json, `foxden server rent: ${size.type.name} is not available for a new x86-64 server in ${where}. Nothing was rented. No replacement was selected.` +
          (alternatives.length ? ` Available alternatives (review before buying): ${alternatives.map((s) => `${s.type.name}, ${formatUsd(s.estimateMonthlyUsd)}; use --type ${s.type.name} --tier ${tier} without --preset`).join(" | ")}` : " Try another location or retry later."),
          { caps, code: 2, extra: { rented: false, plan: planFor(), alternatives: alternatives.map((s) => ({ type: s.type.name, estimateMonthlyUsd: s.estimateMonthlyUsd })) } });
      }
      availability = "available_at_check";
    } catch {
      return failJson(json, "foxden server rent: could not verify Hetzner availability. Check the API token and connection, then retry. Nothing was rented.", { caps, code: 1, extra: { rented: false } });
    }
  }
  const plan = planFor();
  if (account!.save) {
    const path = await saveCredentials(p, ctx.fs, ctx.cloud, typedValues(account!.resolved));
    if (!json) note(paint(caps, `  kept the credentials in ${path}`, "dim"), undefined, caps);
  }

  // 7. Rent it.
  const steps = address === "hosted" ? [...CREATE_STEPS, ADDRESS_STEP] : CREATE_STEPS;
  const { climb, progress, at } = climbFor(steps, ctx, deps);
  let server: CloudServer;
  try {
    server = await createServer(
      { provider: p, name, region: where, sized: size, products, ...(arcticOnly ? { tier } : {}), sshKey, account: accountFor(p, account!.resolved) },
      cloudDeps(ctx, deps, progress),
      (output) => explainFailure(output, p),
    );
  } catch (err) {
    climb.fail(at(), steps.find((s) => s.id === at())!.label);
    const record = await readServer(ctx.fs, ctx.cloud, name).catch(() => null);
    const made = record !== null && record.status !== "destroyed";
    return runFailure(
      err,
      ctx,
      arrows([
        [`foxden server rent --name ${name}${address === "hosted" ? " --address hosted" : ""}`, "run it again: it picks up where it stopped, and nothing is rented twice"],
        ...(made ? [[`foxden server delete ${name}`, "give back whatever was made"] as const] : []),
      ]),
      { rented: false, plan, ...(record ? { server: publicServer(record) } : {}) },
    );
  }

  // 8. Saved as the box: before the address, whose failure is not the rent's: the server is up and saved either way.
  const host = `deploy@${server.ipv4}`;
  let connected = false;
  if (parsed.connect) {
    await saveBox(ctx.fs, ctx.env, { host, identity: server.sshKey, name: server.name, connectedAt: (deps.now ?? (() => new Date()))().toISOString() }, caps);
    connected = true;
  }

  // 9. Its free address, when that is what was chosen.
  const given = address === "hosted" ? await giveItAnAddress(server, ctx, deps, climb, progress) : null;
  if (given !== null) server = given.server;
  if (json) {
    emitJson({ rented: true, server: publicServer(server), connected, box: connected ? server.name : null, host, ...addressDoc(address, given) });
    // Prose on stderr beside the document, as a refusal's is: a wrapper logging stderr is told why there is none.
    if (given?.error) note(addressWarning(server.name, given.error), "warn", caps);
    return 0;
  }
  note("", undefined, caps);
  note(`Rented ${paint(caps, server.name, "heading")} at ${paint(caps, server.ipv4 ?? "", "heading")}: ${p.name}, ${regionLine(p, server.region)}.`, undefined, caps);
  if (connected) note(paint(caps, `  Saved as ${server.name}: every foxden command now runs there, until \`foxden server forget\`.`, "dim"), undefined, caps);
  note(paint(caps, `  Its Terraform files are yours: ${directory}`, "dim"), undefined, caps);
  return endScreen(server, products, given, ctx, deps, { ...opts, installNow }, { connected, host });
}

/** The plan, one fact a line: where, how big, what it costs and who bills it, what it is for, and its address. */
function showPlan(
  ctx: Ctx,
  plan: { p: CloudProvider; where: string; size: Sized; products: string[]; name: string; directory: string; account: AccountChoice | null; address: AddressMode },
): void {
  const { caps } = ctx;
  const { p, where, size, products, name, directory, account, address } = plan;
  note("", undefined, caps);
  note(`${paint(caps, p.name, "heading")} · ${regionLine(p, where)}`, undefined, caps);
  note(`  ${sizeLine(size)}`, undefined, caps);
  note(`  ${formatUsd(size.estimateMonthlyUsd)} (estimated ${p.pricing.asOf}); ${p.name} bills your account, not foxden`, undefined, caps);
  note(paint(caps, `  ${products.length > 0 ? `sized for ${productNames(products)} · ` : ""}named ${name} · Terraform files in ${directory}`, "dim"), undefined, caps);
  if (p.id === "hetzner") note(`  ${p.pricing.note} Availability is checked before provisioning; no automatic replacement.`, undefined, caps);
  const found = account?.resolved.found;
  if (found) note(paint(caps, `  through ${found.label}`, "dim"), undefined, caps);
  note(
    address === "hosted"
      ? `  address: a free one from Codefox, ${name}-….hosted.codefox.ai (Codefox is sent its IP and name)`
      : "  address: your own domain (you point it at the server); nothing is sent to Codefox",
    undefined,
    caps,
  );
}

const ADDRESS_STEP = { id: "address", label: "give it an address" } as const;

export type AddressMode = "hosted" | "own";

/** What `--address` says, or the default: the operator's own domain, which sends nothing anywhere. The free address
 * from Codefox is only ever asked for, since it sends the server's IP over the network and Codefox gives out eight
 * a week. `--address hosted` while offline is two asks that contradict. */
export function addressMode(flag: string | undefined, offline: boolean): { mode: AddressMode } | { problem: Problem } {
  if (flag === undefined) return { mode: "own" };
  if (flag !== "hosted" && flag !== "own") {
    return { problem: { text: `--address "${truncateArg(flag)}" is not an address foxden knows: hosted (a free one from Codefox) or own (your domain)`, code: 2 } };
  }
  if (flag === "hosted" && offline) {
    return {
      problem: {
        text: "--address hosted asks Codefox for a free address over the network, and foxden is offline (--offline or FOXDEN_OFFLINE).\n  → unset FOXDEN_OFFLINE, then run this again",
        code: 2,
      },
    };
  }
  return { mode: flag };
}

function askAddress(ctx: Ctx, name: string): Promise<AddressMode | symbol> {
  return ctx.ask.select<AddressMode>({
    message: "Its web address?",
    options: [
      { value: "own", label: "my own domain", hint: "you point its DNS at the server yourself · nothing is sent", recommended: true },
      { value: "hosted", label: "a free address from Codefox", hint: `${name}-….hosted.codefox.ai, ready before you install · Codefox is sent its IP · eight a week` },
    ],
    initialValue: "own",
  });
}

interface Named {
  /** The record: holding the address when one was given. */
  server: CloudServer;
  fqdn: string | null;
  resolved: boolean;
  stopped: boolean;
  /** The box renews the name itself; when false, the name lapses in a week unless `create` is run again. */
  renewing: boolean;
  /** Why there is none: said as a warning, never as the rent's failure. */
  error: AddressError | null;
}

/** The address rung: the service, the box, the record. Never throws, a failure is the end screen's to say. */
async function giveItAnAddress(server: CloudServer, ctx: Ctx, deps: CloudCommandDeps, climb: Ladder, progress: (e: Progress) => void): Promise<Named> {
  const failed = async (err: unknown): Promise<Named> => {
    climb.fail("address", ADDRESS_STEP.label);
    // A name that went live before something else failed is in the record, with what releases it.
    const record = (await readServer(ctx.fs, ctx.cloud, server.name).catch(() => null)) ?? server;
    const error = err instanceof AddressError ? err : new AddressError(stripEscapes(err instanceof Error ? err.message : String(err)), "unexpected");
    return { server: record, fqdn: null, resolved: false, stopped: true, renewing: false, error };
  };
  const service = await hostedIssuer(ctx.fs, ctx.env, ctx.caps);
  if ("problem" in service) {
    climb.start("address");
    return failed(new AddressError(service.problem, "issuer"));
  }
  try {
    const given = await giveAddress(server, {
      runner: ctx.runner,
      fs: ctx.fs,
      cloudDir: ctx.cloud,
      fetch: deps.fetch ?? fetch,
      issuer: service.issuer,
      resolve: deps.resolve ?? ((name) => resolveA(name)),
      now: deps.now ?? (() => new Date()),
      sleep: deps.sleep ?? defaultSleep,
      progress,
      ...(deps.dnsWaits ? { waits: deps.dnsWaits } : {}),
    });
    return { server: given.server, fqdn: given.server.address!.fqdn, resolved: given.resolved, stopped: given.stopped, renewing: given.renewing, error: null };
  } catch (err) {
    return failed(err);
  }
}

/** The warning a failed address prints, in the refusal's three-line shape: the server is fine, the name is not. */
function addressWarning(name: string, err: AddressError): string {
  return [
    `foxden server rent: ${name} is up, but it has no free address; ${err.message}.`,
    ...(err.detail ? [`  Codefox said: "${err.detail}"`] : []),
    `  → foxden server rent --name ${name} --address hosted   ask for the free address again`,
  ].join("\n");
}

/** One warning, drawn as the warn card on a coloured terminal and as a note everywhere else: never a second shape. */
function warn(ctx: Ctx, message: string): void {
  if (!ctx.json && ctx.caps.interactive && ctx.caps.color !== "none") {
    defaultStreams().err(`${warnCard(ctx.caps, cardFromMessage(message)).join("\n")}\n`);
  } else note(message, "warn", ctx.caps);
}

/** What `--json` says of the address: the choice, the name it got (or null), and why not. */
function addressDoc(mode: AddressMode, named: Named | null): Record<string, unknown> {
  return {
    address: mode,
    domain: named?.fqdn ?? null,
    ...(named !== null && named.fqdn !== null ? { resolved: named.resolved, renewing: named.renewing, ...(named.stopped ? {} : { port80Free: false }) } : {}),
    ...(named?.error ? { addressError: { code: named.error.code, message: addressWarning(named.server.name, named.error), ...(named.error.detail ? { detail: named.error.detail } : {}) } } : {}),
  };
}

/** The warning a box that does not renew its name prints: the name works, for a week. */
function renewerWarning(name: string): string {
  return [
    `foxden server rent: ${name} has its free address, but could not be set to renew it, so Codefox lets it lapse in a week.`,
    `  → foxden server rent --name ${name}   set it to renew the address again`,
  ].join("\n");
}

/** `create` on a server that is up with a free address its box does not renew: the renewer, and nothing else. */
async function renewerAgain(server: CloudServer, ctx: Ctx, deps: CloudCommandDeps): Promise<number> {
  const got = await installRenewer(server, { runner: ctx.runner, fs: ctx.fs, cloudDir: ctx.cloud, now: deps.now ?? (() => new Date()) });
  if (ctx.json) {
    emitJson({ rented: false, already: true, server: publicServer(got.server), address: "hosted", domain: server.address!.fqdn, renewing: got.renewing });
    if (!got.renewing) note(renewerWarning(server.name), "warn", ctx.caps);
    return 0;
  }
  if (!got.renewing) {
    warn(ctx, renewerWarning(server.name));
    return 1;
  }
  note(`foxden server rent: ${server.name} is already up at ${server.ipv4} (${server.address!.fqdn}), and now renews its address itself.`, undefined, ctx.caps);
  return 0;
}

/** `create` on a server that is up with no free address: that address, and nothing else, no price, no rent. */
async function addressAgain(server: CloudServer, products: string[], ctx: Ctx, deps: CloudCommandDeps, opts: { next: "ask" | "say" | "init" }): Promise<number> {
  const { climb, progress } = climbFor([ADDRESS_STEP], ctx, deps);
  const named = await giveItAnAddress(server, ctx, deps, climb, progress);
  const host = `deploy@${server.ipv4}`;
  // Bare commands run there only when it is the active box: then init needs no --host, as after a rent.
  const saved = await readBoxes(ctx.fs, ctx.env, ctx.caps);
  const connected = saved.boxes.some((b) => b.name === saved.active && b.host === host);
  if (ctx.json) {
    emitJson({ rented: false, already: true, server: publicServer(named.server), ...addressDoc("hosted", named) });
    if (named.error) note(addressWarning(server.name, named.error), "warn", ctx.caps);
    return 0;
  }
  note("", undefined, ctx.caps);
  note(`${paint(ctx.caps, server.name, "heading")} was already up at ${paint(ctx.caps, server.ipv4 ?? "", "heading")}; nothing was rented.`, undefined, ctx.caps);
  return endScreen(named.server, products.length > 0 ? products : server.products, named, ctx, deps, opts, { connected, host });
}

/** The address and what comes next: the product URLs and the install line on it, or the own-domain instructions. */
async function endScreen(
  server: CloudServer,
  products: string[],
  named: Named | null,
  ctx: Ctx,
  deps: CloudCommandDeps,
  opts: { next: "ask" | "say" | "init"; installNow?: boolean },
  box: { connected: boolean; host: string },
): Promise<number> {
  const { caps } = ctx;
  const interactive = caps.interactive && !ctx.json;
  const fqdn = named?.fqdn ?? null;
  note("", undefined, caps);
  if (named?.error) {
    warn(ctx, addressWarning(server.name, named.error));
    note("", undefined, caps);
  }
  if (fqdn !== null) {
    note(`Its address is ${paint(caps, fqdn, "heading")}: free, from Codefox, and pointed at ${server.ipv4}.`, undefined, caps);
    const urls = products.map((id) => {
      const manifest = loadManifest(id);
      return [`  https://${productHost(manifest, fqdn)}`, fullName(id)];
    });
    if (urls.length > 0) note(columns(urls, caps.columns).join("\n"), undefined, caps);
    if (!named!.resolved) note(paint(caps, "  It does not resolve from here yet. DNS can take a few minutes; give it that long before installing.", "warn"), undefined, caps);
    if (!named!.renewing) warn(ctx, renewerWarning(server.name));
    if (!named!.stopped) note(paint(caps, `  Codefox's check may hold port 80 on it for up to ${RESPONDER_SECONDS / 60} minutes; install after that.`, "warn"), undefined, caps);
    note(paint(caps, "  Your own domain, later: foxden settings domain <yours> (every app moves at once).", "dim"), undefined, caps);
  } else {
    note(`Next, point your domain at ${server.ipv4}: one A record, *.your-domain, at whoever sells you the domain (it covers every app).`, undefined, caps);
  }
  // Called from `connect` on the way to `init`: the install is next anyway, and asks for the address with this one first.
  if (opts.next === "init") return 0;
  const domain = fqdn !== null ? ["--domain", fqdn] : [];
  const install = ["--host", box.host, "--identity", server.sshKey, ...(products.length > 0 ? ["--products", products.join(",")] : []), ...domain, ...(server.tier ? ["--tier", server.tier] : [])];
  if (opts.next === "ask" && interactive && box.connected && products.length > 0) {
    // "Rent it and install" already said yes; only a rent that did not (--yes, or `create` on one already up) asks.
    // Except while its free address is not ready: not resolving yet, or port 80 still held by Codefox's check:
    // when the install's preflight would refuse it: then it waits for the person, who was just told why.
    const ready = named === null || named.fqdn === null || (named.resolved && named.stopped);
    const go =
      opts.installNow === true && ready
        ? true
        : await ctx.ask.confirm({ message: ready ? `Install ${productNames(products)} on it now?` : `Install ${productNames(products)} on it now anyway?`, initialValue: ready });
    if (!cancelled(go) && go) {
      const init = deps.init ?? (async (a: string[], c: Capabilities, e: Env) => (await import("./init/index.ts")).run(a, { caps: c, env: e }));
      return init(install, caps, ctx.env);
    }
  }
  // Not saved as the box, init has to be told which one: or it installs on whatever box is saved.
  const target = box.connected ? "" : ` --host ${box.host} --identity ${server.sshKey}`;
  const words = products.length > 0 ? ` --products ${products.map(displayWord).join(",")}` : "";
  note(
    arrows([
      [`foxden install${target}${words}${server.tier ? ` --tier ${server.tier}` : ""}${fqdn !== null ? ` --domain ${fqdn}` : ""}`, "install on it"],
      [`foxden server delete ${server.name}`, "give it back, and stop paying"],
    ]).join("\n"),
    undefined,
    caps,
  );
  return 0;
}

// destroy --------------------------------------------------------------------------

async function destroy(parsed: Parsed, ctx: Ctx, deps: CloudCommandDeps): Promise<number> {
  const { caps, json } = ctx;
  const interactive = caps.interactive && !json;
  if (isOffline(ctx.args, ctx.env)) {
    return failJson(json, "foxden server rent: giving a server back needs the network, and foxden is offline (--offline or FOXDEN_OFFLINE).\n  → unset FOXDEN_OFFLINE, then run this again", { caps, code: 3 });
  }
  const servers = await listServers(ctx.fs, ctx.cloud);
  const live = servers.filter((s) => s.status !== "destroyed");
  let name = parsed.target;
  if (name === undefined) {
    if (!interactive || live.length === 0) {
      return failJson(
        json,
        live.length === 0
          ? "foxden server rent: there is nothing to destroy (no server rented with foxden on this machine)."
          : `foxden server rent: which one (${live.map((s) => s.name).join(", ")})?\n  → foxden server delete <name>   delete that one`,
        { caps },
      );
    }
    const picked = await ctx.ask.select({
      message: "Which server should be given back? (deleted, with everything on it)",
      options: live.map((s) => ({ value: s.name, label: s.name, hint: `${s.provider} ${s.type} in ${s.region}${s.ipv4 ? ` at ${s.ipv4}` : ""} · ${formatUsd(s.estimateMonthlyUsd)}` })),
    });
    if (cancelled(picked)) return bye(caps);
    name = picked;
  }
  const server = isServerName(name) ? await readServer(ctx.fs, ctx.cloud, name) : null;
  if (server === null) {
    return failJson(
      json,
      `foxden server rent: no server called "${truncateArg(name)}" was rented with foxden on this machine` +
        (live.length > 0 ? ` (${live.map((s) => s.name).join(", ")}).` : ".") +
        "\n  → foxden server list   the ones it knows",
      { caps },
    );
  }
  if (server.status === "destroyed") {
    // Gone, but its free address was not released then: that, and only that, no account, no Terraform.
    if (server.address !== undefined) return releaseOnly(server, ctx, deps);
    if (json) emitJson({ destroyed: true, already: true, server: publicServer(server) });
    else note(`foxden server rent: ${server.name} was already given back; nothing to do.`, undefined, caps);
    return 0;
  }
  const provider = providerFor(server.provider)!;
  const chosen = await chooseAccount(provider, parsed, ctx, interactive, server.account);
  if (typeof chosen === "symbol") return bye(caps);
  // Destroying runs Terraform under the same sign-in: an expired one is met here, not at its `plan`.
  const signedOut = chosen.problems.length > 0 ? null : await signInStillGood(chosen.resolved.found, ctx, { interactive, dryRun: false });
  if (signedOut !== null && typeof signedOut !== "string") chosen.problems.push(signedOut);
  if (chosen.problems.length > 0) {
    return failJson(json, [`foxden server rent: ${server.name} cannot be given back yet:`, ...chosen.problems.map((p) => `  • ${p.text}`)].join("\n"), { caps, code: chosen.problems[0]!.code });
  }
  if (!caps.yes) {
    if (interactive) {
      note(`${paint(caps, server.name, "heading")}: ${provider.name} ${server.type} in ${regionLine(provider, server.region)}${server.ipv4 ? ` at ${server.ipv4}` : ""}.`, undefined, caps);
      note(paint(caps, "  Deleting it deletes everything on it.", "warn"), undefined, caps);
      if (server.address) note(paint(caps, `  Its free address ${server.address.fqdn} is released with it.`, "dim"), undefined, caps);
      note("  → foxden backup   first, if you need anything on it back", undefined, caps);
      const typed = await ctx.ask.text({
        message: `Type ${server.name} to delete it`,
        validate: (v) => (v.trim() === server.name ? undefined : `that is not ${server.name}; type it exactly, or press Esc`),
      });
      if (cancelled(typed)) return bye(caps);
      if (typed.trim() !== server.name) {
        note("foxden server rent: not deleted.", undefined, caps);
        return 0;
      }
    } else {
      return failJson(
        json,
        `foxden server rent: this would delete ${server.name} at ${provider.name} and everything on it, and nothing here can confirm it.\n` +
          "  → re-run with --yes to confirm, or run it on a terminal that can ask",
        { caps, code: 2, extra: { needsConfirmation: true, server: publicServer(server) } },
      );
    }
  }
  if (chosen.save) await saveCredentials(provider, ctx.fs, ctx.cloud, typedValues(chosen.resolved));

  const { climb, progress, at } = climbFor(DESTROY_STEPS, ctx, deps);
  let gone: CloudServer;
  try {
    gone = await destroyServer(
      { provider, server, account: accountFor(provider, chosen.resolved), forget: parsed.forget },
      cloudDeps(ctx, deps, progress),
      (output) => explainFailure(output, provider),
    );
  } catch (err) {
    climb.fail(at(), DESTROY_STEPS.find((s) => s.id === at())?.label ?? at());
    // Terraform found nothing of it: the person knows whether it was deleted by hand, or these are the wrong keys.
    const notFound = err instanceof CloudError && err.exitCode === 2;
    return runFailure(
      err,
      ctx,
      notFound
        ? arrows([
            [`foxden server delete ${server.name}`, `again, with the credentials of the ${provider.name} account it was rented in`],
            [`foxden server delete ${server.name} --forget`, `only if you deleted it yourself, in ${provider.name}'s console`],
          ])
        : [`  → foxden server delete ${server.name}   try again: whatever is left is removed`],
      { destroyed: false, server: publicServer(server) },
    );
  }

  // The saved box goes with it, and so does the key foxden made for it alone.
  const saved = await readBoxes(ctx.fs, ctx.env, caps);
  const box = saved.boxes.find((b) => b.name === server.name && b.host === `deploy@${server.ipv4}`);
  if (box) await forgetBox(ctx.fs, ctx.env, caps, box.name);
  if (server.sshKey === `${serverDir(ctx.cloud, server.name)}/${SERVER_KEY}`) {
    await ctx.fs.unlink(server.sshKey);
    await ctx.fs.unlink(`${server.sshKey}.pub`);
  }
  // Its free address, once the server is gone (`--forget` too): left, it points at an IP the cloud may hand to
  // someone else. A failure is warned, not the destroy's: the secret stays in the record, and destroy again releases it.
  const fqdn = gone.address?.fqdn ?? null;
  let releaseError: AddressError | null = null;
  if (gone.address !== undefined) {
    try {
      gone = await releaseAddress(gone, releaseDeps(ctx, deps));
    } catch (err) {
      releaseError = asAddressError(err);
    }
  }
  const release = fqdn === null ? {} : { released: releaseError === null, ...(releaseError ? { addressError: { code: releaseError.code, message: releaseWarning(gone, fqdn, releaseError) } } : {}) };
  if (json) {
    emitJson({ destroyed: true, server: publicServer(gone), forgotBox: box !== undefined, ...release });
    if (releaseError) note(releaseWarning(gone, fqdn!, releaseError), "warn", caps);
    return 0;
  }
  note("", undefined, caps);
  note(`Gave back ${paint(caps, gone.name, "heading")}. ${provider.name} stops billing for it.`, undefined, caps);
  if (box) note(paint(caps, `  Forgot the saved server ${box.name}.`, "dim"), undefined, caps);
  if (fqdn !== null && releaseError === null) note(paint(caps, `  Released its free address ${fqdn}.`, "dim"), undefined, caps);
  note(paint(caps, `  Its Terraform files stay in ${serverDir(ctx.cloud, gone.name)} until you delete them.`, "dim"), undefined, caps);
  if (releaseError) {
    note("", undefined, caps);
    warn(ctx, releaseWarning(gone, fqdn!, releaseError));
  }
  return 0;
}

function releaseDeps(ctx: Ctx, deps: CloudCommandDeps) {
  return { fs: ctx.fs, cloudDir: ctx.cloud, fetch: deps.fetch ?? fetch, now: deps.now ?? (() => new Date()) };
}

function asAddressError(err: unknown): AddressError {
  return err instanceof AddressError ? err : new AddressError(stripEscapes(err instanceof Error ? err.message : String(err)), "unexpected");
}

/** A name not released, in the refusal's shape: what is still true, why, and the command that finishes it. */
function releaseWarning(server: CloudServer, fqdn: string, err: AddressError): string {
  return [
    `foxden server rent: ${fqdn} still points at ${server.address?.ipv4 ?? server.ipv4}, which ${server.name} no longer holds; ${err.message}.`,
    ...(err.detail ? [`  Codefox said: "${err.detail}"`] : []),
    `  → foxden server delete ${server.name}   release the name (the server is already gone)`,
  ].join("\n");
}

/** `destroy` on a server already given back whose free address was not released: release it, and nothing else. */
async function releaseOnly(server: CloudServer, ctx: Ctx, deps: CloudCommandDeps): Promise<number> {
  const fqdn = server.address!.fqdn;
  try {
    const released = await releaseAddress(server, releaseDeps(ctx, deps));
    if (ctx.json) emitJson({ destroyed: true, already: true, released: true, server: publicServer(released) });
    else note(`Released ${paint(ctx.caps, fqdn, "heading")}; ${server.name} was already given back.`, undefined, ctx.caps);
    return 0;
  } catch (err) {
    // Its only job here: the refusal's card and exit 1, the secret still in the record for the next try.
    const error = asAddressError(err);
    return failJson(ctx.json, releaseWarning(server, fqdn, error), {
      caps: ctx.caps,
      code: 1,
      extra: { destroyed: true, already: true, released: false, server: publicServer(server), addressError: { code: error.code } },
    });
  }
}
