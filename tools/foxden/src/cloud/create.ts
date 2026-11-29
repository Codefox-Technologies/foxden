/**
 * Rent one server, and give it back: the sequence behind `foxden cloud
 * create` and `destroy`, with no terminal in it. The command draws; this does,
 * through ports (`CommandRunner`, `FsPort`, a clock), so the whole thing runs
 * in tests with no Terraform, no cloud and no network.
 *
 * Create, in the order its pieces can be checked:
 *
 *   1. a Terraform to run it with (`terraform.ts`: PATH, else the pinned download);
 *   2. the server's files: a host key made here, its cloud-init, the provider's
 *      document and this server's values: written before anything is spent;
 *   3. `init` (the provider plugin), `plan`, `apply` the plan it just made;
 *   4. the address Terraform reports, trusted in known_hosts by the host key from 2;
 *   5. ssh until cloud-init has finished, so the first real connection finds
 *      the `deploy` user waiting rather than "Permission denied".
 *
 * The record (`workspace.ts`) is written at every change of phase, so a run
 * that fails names what it made; re-running the same create resumes on those
 * files: same host key, same Terraform state, and Terraform makes only what
 * is missing. Nothing is ever bought twice for one name.
 */
import type { FsPort } from "../ports/fs.ts";
import { RunnerError, type CommandRunner } from "../ports/runner.ts";
import type { Env } from "../term/capabilities.ts";
import { DEPLOY_USER, renderCloudInit } from "./cloud-init.ts";
import { generateHostKey, generateOperatorKey, trustHostKey } from "./host-key.ts";
import type { CloudProvider, ServerSpec, TerraformDocument } from "./providers/types.ts";
import { COMMON_VARIABLES } from "./providers/types.ts";
import type { Sized } from "./size.ts";
import {
  cliConfigPath,
  findTerraform,
  finishedResource,
  installTerraform,
  parseOutputs,
  PLAN_FILE,
  planCounts,
  runStep,
  TerraformError,
  type Session,
  type TerraformBinary,
} from "./terraform.ts";
import {
  DOCUMENT_FILE,
  readServer,
  SERVER_KEY,
  serverDir,
  TFVARS_FILE,
  writeServer,
  type CloudServer,
} from "./workspace.ts";

/** One rung of the ladder the command draws, and what changed on it. `address` is `hosted.ts`'s, after `boot`. */
export type Rung = "terraform" | "plan" | "apply" | "boot" | "address";
export type Progress =
  | { rung: Rung; state: "start"; text: string }
  | { rung: Rung; state: "detail"; text: string }
  | { rung: Rung; state: "done"; text: string };

export interface Account {
  /** Values by their provider-native env names: the Terraform child's environment, never a file here. */
  credentials: Record<string, string>;
  secretKeys: readonly string[];
  /** Variables to blank (the provider's `conflicts`) because foxden supplies a secret itself. */
  blank: readonly string[];
  /** Non-secret account values the document reads as variables (`tfVar`). */
  tfVars: Record<string, string>;
  /** The name of the account found on this machine it uses (an aws profile, a doctl context), if one:
   * kept on the record, so `destroy` gives the server back through the same account. */
  foundAs?: string;
}

export interface CreateRequest {
  tier?: string;
  provider: CloudProvider;
  name: string;
  region: string;
  sized: Sized;
  products: string[];
  /** The operator's own key (`--ssh-key`), or null for one made for this server alone: the default, since
   * Hetzner and DigitalOcean each refuse a public key already uploaded to the account. */
  sshKey: string | null;
  account: Account;
}

export interface CloudDeps {
  runner: CommandRunner;
  fs: FsPort;
  env: Env;
  caps: { platform: string; arch: string };
  /** `~/.config/foxden/cloud`. */
  cloudDir: string;
  /** `~/.ssh/known_hosts`. */
  knownHosts: string;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  progress: (event: Progress) => void;
  /** How often the boot wait polls, and when it gives up: a test sets both near zero. */
  waits?: { pollMs: number; giveUpMs: number };
}

export class CloudError extends Error {
  constructor(
    message: string,
    readonly exitCode: number = 1,
    /** What Terraform said, redacted: shown under the message, never instead of it. */
    readonly detail: string = "",
  ) {
    super(message);
    this.name = "CloudError";
  }
}

const DEFAULT_WAITS = { pollMs: 10_000, giveUpMs: 15 * 60_000 };

/** foxden's Terraform CLI config: plugins from the public registry, signature-checked, and from nowhere else. */
export const CLI_CONFIG = [
  "# foxden cloud's Terraform CLI config: plugins come from the public registry only, with no local mirror.",
  "provider_installation {",
  "  direct {}",
  "}",
  "",
].join("\n");

/** The Terraform this run uses: found, or fetched and verified. */
export async function ensureTerraform(deps: CloudDeps): Promise<TerraformBinary> {
  deps.progress({ rung: "terraform", state: "start", text: "find Terraform" });
  const tf = { runner: deps.runner, fs: deps.fs, env: deps.env, caps: deps.caps, cloudDir: deps.cloudDir };
  let bin = await findTerraform(tf);
  if (bin === null) {
    deps.progress({ rung: "terraform", state: "detail", text: "none on this machine; downloading the pinned release from HashiCorp" });
    bin = await installTerraform(tf);
  }
  await deps.fs.mkdir(deps.cloudDir, 0o700);
  await deps.fs.mkdir(`${deps.cloudDir}/plugins`, 0o700);
  // Written every run: it is foxden's own. Without a provider_installation block, Terraform first looks in its
  // implied local mirrors (~/.terraform.d/plugins and the like) and installs what it finds there unsigned.
  await deps.fs.writeFileAtomic(cliConfigPath(deps.cloudDir), CLI_CONFIG, 0o600);
  const from = bin.source === "PATH" ? `${bin.kind} on PATH` : bin.source === "FOXDEN_TERRAFORM" ? "FOXDEN_TERRAFORM" : "foxden's own copy";
  deps.progress({ rung: "terraform", state: "done", text: `${bin.kind === "tofu" ? "OpenTofu" : "Terraform"} ${bin.version} (${from})` });
  return bin;
}

/** The provider's document with the common variables declared beside its own. */
export function fullDocument(provider: CloudProvider): TerraformDocument {
  const doc = provider.document();
  const own = (doc.variable ?? {}) as Record<string, unknown>;
  const common: Record<string, unknown> = {
    name: { type: "string", description: "The server's name, and the prefix of everything made for it." },
    region: { type: "string" },
    instance_type: { type: "string" },
    disk_gb: { type: "number" },
    ssh_public_key: { type: "string" },
    user_data: { type: "string", sensitive: true, description: "cloud-init: the deploy user and the server's SSH host key." },
  };
  return { ...doc, variable: { ...common, ...own } };
}

/** This server's values, by variable name: the common six and the account's non-secret ids. */
export function tfvarsFor(spec: ServerSpec, tfVars: Record<string, string>): Record<string, string | number> {
  const out: Record<string, string | number> = {
    name: spec.name,
    region: spec.region,
    instance_type: spec.type,
    disk_gb: spec.diskGb,
    ssh_public_key: spec.sshPublicKey,
    user_data: spec.userData,
  };
  for (const [key, value] of Object.entries(tfVars)) {
    if ((COMMON_VARIABLES as readonly string[]).includes(key)) continue;
    out[key] = value;
  }
  return out;
}

/** How many things Terraform's state says it made in `dir` (data sources aside); 0 with no state yet. */
async function madeSoFar(fs: FsPort, dir: string): Promise<number> {
  const path = `${dir}/terraform.tfstate`;
  if (!(await fs.exists(path))) return 0;
  try {
    const state = JSON.parse(await fs.readFile(path)) as { resources?: Array<{ mode?: string; instances?: unknown[] }> };
    return (state.resources ?? []).filter((r) => r.mode === "managed").reduce((n, r) => n + (r.instances?.length ?? 0), 0);
  } catch {
    return 0;
  }
}

/** How many things the document makes: one per resource block (none of them uses count or for_each). */
function documentMakes(doc: TerraformDocument): number {
  const resources = (doc as { resource?: Record<string, Record<string, unknown>> }).resource ?? {};
  return Object.values(resources).reduce((n, byName) => n + Object.keys(byName).length, 0);
}

/** Is `existing` the same server this request describes: a resume, not a second purchase? */
function sameServer(existing: CloudServer, req: CreateRequest): boolean {
  return existing.provider === req.provider.id && existing.region === req.region && existing.type === req.sized.type.name;
}

/** What a create would do with the record already there: start, resume, nothing, or refuse (with why). */
export function createDisposition(
  existing: CloudServer | null,
  req: Pick<CreateRequest, "provider" | "region" | "sized" | "name">,
): { kind: "new" | "resume" | "exists" } | { kind: "refuse"; why: string } {
  // A free address whose release failed is the last thing a given-back record holds: a new server under that name
  // would start a record without it, and the secret that releases it would be gone.
  if (existing !== null && existing.status === "destroyed" && existing.address !== undefined) {
    return { kind: "refuse", why: `the last ${req.name} was given back, but its free address ${existing.address.fqdn} was not released yet` };
  }
  if (existing === null || existing.status === "destroyed") return { kind: "new" };
  const same = sameServer(existing, req as CreateRequest);
  if (existing.status === "ready") {
    return same
      ? { kind: "exists" }
      : { kind: "refuse", why: `${req.name} already exists: ${existing.provider} ${existing.type} in ${existing.region}${existing.ipv4 ? ` at ${existing.ipv4}` : ""}` };
  }
  if (existing.status === "destroying") {
    return { kind: "refuse", why: `${req.name} was being destroyed when foxden last ran, and that has to finish first` };
  }
  if (!same) {
    return {
      kind: "refuse",
      why: `${req.name}'s last run was for ${existing.provider} ${existing.type} in ${existing.region} and stopped part way (${existing.status}); resume it with the same choices, or destroy it first`,
    };
  }
  return { kind: "resume" };
}

async function waitFor<T>(what: string, deps: CloudDeps, probe: () => Promise<T | null>): Promise<T> {
  const { pollMs, giveUpMs } = deps.waits ?? DEFAULT_WAITS;
  const started = deps.now().getTime();
  for (;;) {
    const got = await probe();
    if (got !== null) return got;
    if (deps.now().getTime() - started >= giveUpMs) {
      throw new CloudError(`gave up waiting for ${what} after ${Math.round(giveUpMs / 60_000)} minutes`);
    }
    await deps.sleep(pollMs);
  }
}

function asCloudError(err: unknown, provider: CloudProvider, explain: (output: string) => string | null): CloudError {
  if (err instanceof CloudError) return err;
  if (err instanceof TerraformError) {
    const plain = explain(err.detail);
    return new CloudError(plain ?? `${provider.name}: ${err.message}`, 1, err.detail);
  }
  return new CloudError(err instanceof Error ? err.message : String(err));
}

/** Every ssh foxden runs against a server it rented: its own key, never prompting, never trusting a host key it has
 * not pinned: the one written into known_hosts before the first connection. */
export function rentedSshArgv(sshKey: string, ip: string, remoteCommand: string): string[] {
  return [
    "ssh",
    "-o", "BatchMode=yes",
    "-o", "StrictHostKeyChecking=yes",
    "-o", "ConnectTimeout=10",
    "-i", sshKey,
    "--", `${DEPLOY_USER}@${ip}`,
    remoteCommand,
  ];
}

/** The ssh that asks "has cloud-init finished?". */
export function bootProbeArgv(sshKey: string, ip: string): string[] {
  return rentedSshArgv(sshKey, ip, "test -f /var/lib/cloud/instance/boot-finished");
}

export async function createServer(
  req: CreateRequest,
  deps: CloudDeps,
  explain: (output: string) => string | null,
): Promise<CloudServer> {
  const { provider } = req;
  const dir = serverDir(deps.cloudDir, req.name);
  const existing = await readServer(deps.fs, deps.cloudDir, req.name);
  const disposition = createDisposition(existing, req);
  if (disposition.kind === "refuse") throw new CloudError(`${disposition.why}.`, 2);
  if (disposition.kind === "exists") return existing!;

  const stamp = deps.now().toISOString();
  const ownKey = `${dir}/${SERVER_KEY}`;
  // A resume keeps the key the box may already trust; a new server: a destroyed one's name included, takes this request's.
  if (disposition.kind === "resume" && req.sshKey !== null && req.sshKey !== existing!.sshKey) {
    throw new CloudError(`${req.name} was started with the key ${existing!.sshKey}; run it again without --ssh-key to finish it, or destroy it first`, 2);
  }
  const sshKey = disposition.kind === "resume" ? existing!.sshKey : (req.sshKey ?? ownKey);
  const server: CloudServer =
    disposition.kind === "resume"
      ? { ...existing!, status: "creating", updatedAt: stamp }
      : {
          name: req.name,
          provider: provider.id,
          region: req.region,
          type: req.sized.type.name,
          diskGb: req.sized.diskGb,
          products: req.products,
          ...(req.tier ? { tier: req.tier } : {}),
          sshKey,
          status: "creating",
          ipv4: null,
          serverId: null,
          hostKeyPublic: null,
          estimateMonthlyUsd: req.sized.estimateMonthlyUsd,
          ...(req.account.foundAs !== undefined ? { account: req.account.foundAs } : {}),
          createdAt: stamp,
          updatedAt: stamp,
        };
  delete server.error;
  const save = async (patch: Partial<CloudServer>): Promise<void> => {
    Object.assign(server, patch, { updatedAt: deps.now().toISOString() });
    await writeServer(deps.fs, deps.cloudDir, server);
  };

  try {
    const bin = await ensureTerraform(deps);

    // 2. The files: on a resume, the values file already holds the host key the box was made with.
    deps.progress({ rung: "plan", state: "start", text: `plan the server at ${provider.name}` });
    await save({});
    const tfvarsPath = `${dir}/${TFVARS_FILE}`;
    if (!(await deps.fs.exists(`${sshKey}.pub`))) {
      // A key is made only where foxden keeps its own, and only before any box was told to trust one: an operator's
      // key with no .pub is theirs to mend: never overwritten, and a box's key that has gone cannot be replaced.
      if (sshKey !== ownKey || (disposition.kind === "resume" && server.hostKeyPublic !== null)) {
        throw new CloudError(`no public key at ${sshKey}.pub (the server is made to trust it)`, 2);
      }
      await generateOperatorKey(deps.runner, deps.fs, sshKey, req.name);
    }
    if (disposition.kind === "new" || !(await deps.fs.exists(tfvarsPath)) || server.hostKeyPublic === null) {
      const authorizedKey = (await deps.fs.readFile(`${sshKey}.pub`)).trim();
      const hostKey = await generateHostKey(deps.runner, deps.fs, dir);
      const spec: ServerSpec = {
        name: req.name,
        region: req.region,
        type: req.sized.type.name,
        diskGb: req.sized.diskGb,
        sshPublicKey: authorizedKey,
        userData: renderCloudInit({ authorizedKey, hostKey, ...(provider.bootCommands ? { runcmd: provider.bootCommands } : {}) }),
      };
      await deps.fs.writeFileAtomic(tfvarsPath, `${JSON.stringify(tfvarsFor(spec, req.account.tfVars), null, 2)}\n`, 0o600);
      await save({ hostKeyPublic: hostKey.public });
    } else {
      // A resume keeps the host key and cloud-init the box may already have, and takes the account's ids afresh:
      // a corrected project or compartment has to reach the document, or every retry fails the same way.
      const kept = JSON.parse(await deps.fs.readFile(tfvarsPath)) as Record<string, string | number>;
      const ids = Object.fromEntries(Object.entries(req.account.tfVars).filter(([k]) => !(COMMON_VARIABLES as readonly string[]).includes(k)));
      await deps.fs.writeFileAtomic(tfvarsPath, `${JSON.stringify({ ...kept, ...ids }, null, 2)}\n`, 0o600);
    }
    const document = fullDocument(provider);
    await deps.fs.writeFileAtomic(`${dir}/${DOCUMENT_FILE}`, `${JSON.stringify(document, null, 2)}\n`, 0o600);

    // 3. init, plan, apply
    const session: Session = { bin, dir, credentials: req.account.credentials, secretKeys: req.account.secretKeys, blank: req.account.blank };
    const tf = { runner: deps.runner, cloudDir: deps.cloudDir, env: deps.env };
    deps.progress({ rung: "plan", state: "detail", text: `fetching the ${provider.terraform.source} plugin` });
    await runStep(tf, session, "init");
    deps.progress({ rung: "plan", state: "detail", text: `asking ${provider.name} what it would take` });
    const before = await madeSoFar(deps.fs, dir);
    try {
      const plan = await runStep(tf, session, "plan");
      const counts = planCounts(plan.stdout);
      const total = counts?.add ?? 0;
      // What the last run made must still be there. A plan to make more than is missing means Terraform cannot see
      // some of it: credentials for another account, whose 404s it takes for "gone", and would rent it twice.
      const missing = documentMakes(document) - before;
      if (disposition.kind === "resume" && before > 0 && total > missing) {
        throw new CloudError(
          `${provider.name} cannot find ${Math.min(total - missing, before)} of the ${before} things foxden made for ${req.name} with these credentials: ` +
            `they are probably for another account, where going on would rent it a second time. Nothing was changed; ` +
            `run it again with the credentials it was started with.`,
          2,
        );
      }
      deps.progress({ rung: "plan", state: "done", text: counts ? `${total} thing${total === 1 ? "" : "s"} to create` : "planned" });

      deps.progress({ rung: "apply", state: "start", text: `create it at ${provider.name}` });
      let done = 0;
      await runStep(tf, session, "apply", (line) => {
        const finished = finishedResource(line);
        if (finished !== null) {
          done++;
          deps.progress({ rung: "apply", state: "detail", text: total > 0 ? `${done} of ${total}: ${finished}` : finished });
        }
      });
    } finally {
      // The plan file holds every variable's value; it has done its job, or a failed plan left it half-written.
      await deps.fs.unlink(`${dir}/${PLAN_FILE}`);
    }
    const outputs = parseOutputs((await runStep(tf, session, "output")).stdout);
    const ip = outputs.ipv4 ?? "";
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
      throw new CloudError(`${provider.name} made the server but Terraform reported no IPv4 address for it`);
    }
    await save({ status: "booting", ipv4: ip, serverId: outputs.server_id ?? null });
    deps.progress({ rung: "apply", state: "done", text: `${req.sized.type.name} in ${req.region}, at ${ip}` });

    // 4–5. trust it, then wait for it
    deps.progress({ rung: "boot", state: "start", text: `wait for ${ip} to finish starting` });
    await trustHostKey(deps.runner, deps.fs, deps.knownHosts, ip, server.hostKeyPublic!);
    await waitFor(`${ip} to finish starting`, deps, async () => {
      try {
        const res = await deps.runner.run(bootProbeArgv(sshKey, ip), { timeoutMs: 30_000 });
        return res.code === 0 ? true : null;
      } catch {
        // A timeout is a box still booting, not a failure.
        return null;
      }
    });
    await save({ status: "ready" });
    deps.progress({ rung: "boot", state: "done", text: `${DEPLOY_USER}@${ip} answers, and is who foxden made it` });
    return server;
  } catch (err) {
    // A missing binary stays a RunnerError: the command says which one, and that it is this machine's.
    const failure = err instanceof RunnerError ? err : asCloudError(err, provider, explain);
    await save({ status: "failed", error: failure.message });
    throw failure;
  }
}

export interface DestroyRequest {
  provider: CloudProvider;
  server: CloudServer;
  account: Account;
  /** Mark it destroyed even when Terraform finds nothing of it: the person deleted it in the cloud's console. */
  forget?: boolean;
}

/**
 * `plan -destroy`, read, then applied; then the address forgotten in known_hosts. The directory stays, its record
 * saying `destroyed`. A plan that finds none of what was made is refused, not applied: credentials for another
 * account see nothing, Terraform takes that for "already gone", and the server would go on billing unwatched.
 */
export async function destroyServer(
  req: DestroyRequest,
  deps: CloudDeps,
  explain: (output: string) => string | null,
): Promise<CloudServer> {
  const { provider } = req;
  const server: CloudServer = { ...req.server };
  const save = async (patch: Partial<CloudServer>): Promise<void> => {
    Object.assign(server, patch, { updatedAt: deps.now().toISOString() });
    await writeServer(deps.fs, deps.cloudDir, server);
  };
  const dir = serverDir(deps.cloudDir, server.name);
  try {
    const bin = await ensureTerraform(deps);
    const session: Session = { bin, dir, credentials: req.account.credentials, secretKeys: req.account.secretKeys, blank: req.account.blank };
    const tf = { runner: deps.runner, cloudDir: deps.cloudDir, env: deps.env };
    deps.progress({ rung: "apply", state: "start", text: `remove ${server.name} from ${provider.name}` });
    await runStep(tf, session, "init");
    const before = await madeSoFar(deps.fs, dir);
    try {
      const counts = planCounts((await runStep(tf, session, "plan-destroy")).stdout);
      if (before > 0 && counts !== null && counts.destroy === 0 && req.forget !== true) {
        throw new CloudError(
          `${provider.name} finds none of the ${before} things foxden made for ${server.name} with these credentials: either they are ` +
            `for another account, where it is still running and billing, or it was deleted by hand. Nothing was changed.`,
          2,
        );
      }
      // Only now can part of it be gone, and a create must not "resume" it back.
      await save({ status: "destroying" });
      let done = 0;
      await runStep(tf, session, "apply", (line) => {
        const finished = finishedResource(line);
        if (finished !== null) deps.progress({ rung: "apply", state: "detail", text: `${++done} removed: ${finished}` });
      });
    } finally {
      await deps.fs.unlink(`${dir}/${PLAN_FILE}`);
    }
    if (server.ipv4 !== null && (await deps.fs.exists(deps.knownHosts))) {
      await deps.runner.run(["ssh-keygen", "-R", server.ipv4, "-f", deps.knownHosts], { timeoutMs: 30_000 });
    }
    await save({ status: "destroyed" });
    deps.progress({ rung: "apply", state: "done", text: `${server.name} is gone; ${provider.name} stops billing for it` });
    return server;
  } catch (err) {
    const failure = err instanceof RunnerError ? err : asCloudError(err, provider, explain);
    // A failure before anything was removed leaves the record as it was; one after stays `destroying`.
    if (server.status === "destroying") await save({ error: failure.message });
    throw failure;
  }
}
