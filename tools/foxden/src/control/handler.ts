/**
 * The control service's request handling: one function from a request to an answer.
 *
 * Everything the service decides is here and nothing here listens: `adapters/control-socket.ts` is the socket, this
 * is what it calls. So the whole of it (who is let in, what a replay gets, which names exist, what a refused
 * parameter says, how a job lives) is tested with no socket, no process and no box.
 *
 *   GET  /v1/info                 version, installed products, the reads and operations this version offers
 *   GET  /v1/read/<name>[?product=<id>]   a read-only command's document
 *   POST /v1/ops/<op>             { "params": { … } }  starts a job
 *   GET  /v1/jobs/<id>            that job
 *
 * Every request is checked first (`auth.ts`); an unsigned one learns nothing, not even whether a path exists.
 */
import { installedOn } from "../commands/domain.ts";
import { INGRESS_DIR } from "../commands/init/plan.ts";
import { effectiveValue } from "../env/parse.ts";
import { OFFSITE_RECORD_PATH, parseRecord } from "../offsite.ts";
import type { FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";
import { NonceMemory, verifyRequest } from "./auth.ts";
import { CONTROL_CONFIG_HOME, OPS, READS, type ControlRequest, type ControlResponse } from "./contract.ts";
import { Jobs, runPlan, type Job, type RunDeps } from "./jobs.ts";
import { installedIds, planOp, planRead, type Box } from "./ops.ts";

export interface ControlDeps {
  /** The control key as written in its file. */
  key: string;
  /** This binary. */
  bin: string;
  version: string;
  runner: CommandRunner;
  /** The box's files: which products are installed and what each `.env` holds, for judging a request. */
  fs: FsPort;
  now: () => number;
  newId: () => string;
  /** One line of the host's log. Never throws into a request. */
  log: (line: Record<string, unknown>) => Promise<void>;
}

/** What each child runs with, over the service's own environment: this machine is the box, no product is preselected,
 * and the config home is the service's own, so nothing root saved on the box (a connection to another server, a
 * sign-in) aims or colours a command the web asked for. */
export const CHILD_ENV: Record<string, string> = { FOXDEN_LOCAL: "1", FOXDEN_PRODUCT: "", XDG_CONFIG_HOME: CONTROL_CONFIG_HOME };

/** The box as a request is judged against it: what is installed, the address it was installed with (Admin's
 * first-owner address, else the certificate contact the installer wrote into the ingress), and whether an off-site
 * destination is set. A few small files, read through the port. */
export async function readBox(fs: FsPort): Promise<Box> {
  const installed = await installedOn(fs);
  const admin = installed.find((p) => p.manifest.id === "management");
  let adminEmail = effectiveValue(admin?.env.get("BOOTSTRAP_ADMIN_EMAIL") ?? "").trim();
  const caddyfile = `${INGRESS_DIR}/Caddyfile`;
  if (adminEmail === "" && (await fs.exists(caddyfile))) adminEmail = /^\s*email\s+(\S+)\s*$/m.exec(await fs.readFile(caddyfile))?.[1] ?? "";
  const record = (await fs.exists(OFFSITE_RECORD_PATH)) ? await fs.readFile(OFFSITE_RECORD_PATH) : null;
  return { installed, adminEmail: adminEmail === "" ? null : adminEmail, offsite: parseRecord(record) !== null };
}

const UNAUTHORIZED: ControlResponse = { status: 401, body: { ok: false, error: "unauthorized" } };
const UNKNOWN: ControlResponse = { status: 404, body: { ok: false, error: "unknown" } };

function publicJob(job: Job): Record<string, unknown> {
  return { id: job.id, op: job.op, state: job.state, startedAt: job.startedAt, finishedAt: job.finishedAt, result: job.result };
}

export interface ControlService {
  handle(req: ControlRequest): Promise<ControlResponse>;
  /** Resolves when no job is running. */
  idle(): Promise<void>;
}

export function createControlService(deps: ControlDeps): ControlService {
  const nonces = new NonceMemory();
  const jobs = new Jobs({ now: deps.now, newId: deps.newId });
  const run: RunDeps = { runner: deps.runner, bin: deps.bin, childEnv: CHILD_ENV };
  const at = (): string => new Date(deps.now()).toISOString();
  const log = (line: Record<string, unknown>): Promise<void> => deps.log({ at: at(), ...line }).catch(() => undefined);
  const box = (): Promise<Box> => readBox(deps.fs);

  async function read(name: string, query: URLSearchParams): Promise<ControlResponse> {
    const extra = [...query.keys()].filter((k) => k !== "product");
    if (extra.length > 0) return { status: 400, body: { ok: false, error: `${name}: the only parameter a read takes is product.`, hints: [] } };
    const planned = planRead(name, query.get("product") ?? undefined, await box(), deps.now);
    if (planned === null) return UNKNOWN;
    if (!planned.ok) {
      await log({ kind: "read", read: name, state: "refused" });
      return { status: 400, body: { ok: false, error: planned.error, hints: planned.hints } };
    }
    const outcome = await runPlan(planned.plan, "read", run);
    await log({ kind: "read", read: name, ...planned.plan.logged, state: outcome.ok ? "done" : "failed" });
    if (outcome.ok) return { status: 200, body: { ok: true, result: outcome.result } };
    const error = typeof outcome.result.error === "string" ? outcome.result.error : `${name}: the command gave no answer`;
    const hints = Array.isArray(outcome.result.hints) ? outcome.result.hints : [];
    // Already plain: `runPlan` made a failed read's `error` and `hints` so.
    return { status: 502, body: { ok: false, error, hints } };
  }

  async function op(name: string, body: string): Promise<ControlResponse> {
    if (!(OPS as readonly string[]).includes(name)) return UNKNOWN;
    let parsed: unknown;
    try {
      parsed = body.trim() === "" ? {} : JSON.parse(body);
    } catch {
      return { status: 400, body: { ok: false, error: `${name}: the body is not JSON.`, hints: [] } };
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { status: 400, body: { ok: false, error: `${name}: the body is an object: { "params": { … } }.`, hints: [] } };
    }
    const planned = planOp(name, (parsed as Record<string, unknown>).params ?? {}, await box())!;
    if (!planned.ok) {
      await log({ kind: "op", op: name, state: "refused", error: planned.error.split("\n")[0] });
      return { status: 400, body: { ok: false, error: planned.error, hints: planned.hints } };
    }
    // One change at a time: two commands rewriting the same .env, or recreating the same stack, is how a box is left
    // half set. The second is refused, not queued, so the person sees it and decides.
    const busy = jobs.running();
    if (busy !== null) {
      await log({ kind: "op", op: name, state: "refused", error: "another change is running", running: busy.id });
      return {
        status: 409,
        body: { ok: false, error: `${name}: another change is running (${busy.op}, started ${busy.startedAt}). Wait for it to finish, then ask again.`, hints: [], job: busy.id },
      };
    }
    const { plan } = planned;
    const started = deps.now();
    const job = jobs.start(
      name,
      () => runPlan(plan, "op", run),
      (done) => log({ kind: "op", op: name, params: plan.logged, job: done.id, state: done.state, seconds: Math.round((deps.now() - started) / 1000) }),
    );
    // Said at the start too: a job the box was rebooted under still leaves a line.
    await log({ kind: "op", op: name, params: plan.logged, job: job.id, state: "started" });
    return { status: 202, body: { ok: true, job: job.id } };
  }

  async function route(req: ControlRequest): Promise<ControlResponse> {
    const mark = req.path.indexOf("?");
    const pathname = mark === -1 ? req.path : req.path.slice(0, mark);
    const query = new URLSearchParams(mark === -1 ? "" : req.path.slice(mark + 1));
    const method = req.method.toUpperCase();
    const [, v1, kind, name, ...rest] = pathname.split("/");
    if (v1 !== "v1" || rest.length > 0) return UNKNOWN;
    if (method === "GET" && kind === "info" && name === undefined) {
      return { status: 200, body: { ok: true, version: deps.version, products: installedIds(await box()), reads: [...READS], ops: [...OPS] } };
    }
    if (name === undefined || name === "") return UNKNOWN;
    if (method === "GET" && kind === "read") return read(name, query);
    if (method === "POST" && kind === "ops") return op(name, req.body);
    if (method === "GET" && kind === "jobs") {
      const job = jobs.get(name);
      return job === null ? UNKNOWN : { status: 200, body: { ok: true, job: publicJob(job) } };
    }
    return UNKNOWN;
  }

  return {
    async handle(req) {
      const refused = verifyRequest(deps.key, req, nonces, deps.now());
      if (refused !== null) {
        await log({ kind: "unauthorized", reason: refused, method: req.method.slice(0, 10), path: req.path.split("?")[0]!.slice(0, 120) });
        return UNAUTHORIZED;
      }
      try {
        return await route(req);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await log({ kind: "error", path: req.path.split("?")[0]!.slice(0, 120), error: message.split("\n")[0] });
        return { status: 500, body: { ok: false, error: `the control service could not answer: ${message.split("\n")[0]}`, hints: [] } };
      }
    },
    idle: () => jobs.idle(),
  };
}
