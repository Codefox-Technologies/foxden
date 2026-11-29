/**
 * Running a plan, and remembering the jobs the web started.
 *
 * A plan's steps are `foxden` commands. Each is run the way the fleet layer runs a box (`fleet/box-call.ts`): this
 * same binary, argv as an array through the runner, the answer read back from `--json`. Nothing of a command is
 * copied here.
 *
 * An operation is a job: it is answered at once with an id and runs on after the request that started it has gone,
 * because the thing it changes may be Admin itself. One runs at a time; a second is refused while the first is
 * running. Jobs live in this process's memory, kept two hours after they finish: the host's log is the lasting
 * record.
 */
import { lastJsonDoc } from "../fleet/box-call.ts";
import { RunnerError, type CommandRunner } from "../ports/runner.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { JOB_TTL_MS } from "./contract.ts";
import type { Outcome, Plan, Step, StepAnswer } from "./ops.ts";
import { plainFailure } from "./plain.ts";

export interface RunDeps {
  runner: CommandRunner;
  /** This binary: every step is `<bin> --agent [--yes] <command…>`. */
  bin: string;
  /** Laid over the service's own environment for each child. */
  childEnv: Record<string, string>;
}

/** A value a request carried, wherever it turns up in text that is about to leave: replaced, never shown. Short
 * words are left alone (`on`, `admin`), since hiding them would garble a sentence and they are no secret. */
export function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) if (secret.length >= 8) out = out.split(secret).join("(hidden)");
  return out;
}

/** Text off a child's stderr as it may leave the box: no escape sequence of any kind. `stripEscapes` keeps colour for
 * a terminal; a JSON answer has no use for it. */
function plain(text: string): string {
  return stripEscapes(text).replace(/\u001b\[[0-9;]*m/g, "");
}

function scrubDoc<T>(doc: T, secrets: readonly string[]): T {
  if (secrets.every((s) => s.length < 8)) return doc;
  // A value inside a JSON string is that value JSON-escaped: both spellings are replaced.
  const escaped = secrets.map((s) => JSON.stringify(s).slice(1, -1));
  return JSON.parse(scrub(JSON.stringify(doc), [...secrets, ...escaped])) as T;
}

async function runStep(step: Step, mode: "read" | "op", deps: RunDeps, secrets: readonly string[]): Promise<StepAnswer> {
  // A change is confirmed here because the person confirmed it in the console; a read never needs it.
  const argv = [deps.bin, "--agent", ...(mode === "op" ? ["--yes"] : []), ...step.argv];
  let result;
  try {
    result = await deps.runner.run(argv, { timeoutMs: step.timeoutMs, env: deps.childEnv, ...(step.stdin !== undefined ? { stdin: step.stdin } : {}) });
  } catch (err) {
    const message = err instanceof RunnerError ? `${err.kind}: ${err.message}` : err instanceof Error ? err.message : String(err);
    return { label: step.label, code: null, doc: null, error: scrub(plain(message), secrets) };
  }
  const doc = lastJsonDoc(result.stdout);
  if (doc !== null) return { label: step.label, code: result.code, doc: scrubDoc(doc, secrets), error: null };
  const tail = plain(result.stderr).trim().split("\n").filter((l) => l !== "").slice(-1)[0] ?? "";
  return { label: step.label, code: result.code, doc: null, error: scrub(`the command gave no answer${tail ? `: ${tail.slice(0, 400)}` : ""}`, secrets) };
}

/** Every step in order, then the plan's own reading of them. */
export async function runPlan(plan: Plan, mode: "read" | "op", deps: RunDeps): Promise<Outcome> {
  const answers: StepAnswer[] = [];
  for (const step of plan.steps) {
    const answer = await runStep(step, mode, deps, plan.secrets);
    answers.push(answer);
    const failed = answer.code !== 0 || answer.doc === null || answer.doc.ok === false;
    if (failed && plan.stopOnFailure) break;
  }
  const outcome = plan.fold(answers);
  // What failed is shown to a person in the console: each `error` is the sentence alone, and its `hints` are what
  // to do about it, never the same words twice and never a command (`plain.ts`). A read that answered is the
  // command's own document, untouched.
  return outcome.ok ? outcome : { ok: false, result: plainFailure(outcome.result) };
}

export type JobState = "running" | "done" | "failed";

export interface Job {
  id: string;
  op: string;
  state: JobState;
  startedAt: string;
  finishedAt: string | null;
  /** The command's `--json` document, or null while it runs. */
  result: Record<string, unknown> | null;
}

export class Jobs {
  private readonly jobs = new Map<string, Job>();
  private current: { job: Job; settled: Promise<void> } | null = null;

  constructor(private readonly deps: { now: () => number; newId: () => string }) {}

  /** The job running now, or null. */
  running(): Job | null {
    return this.current?.job ?? null;
  }

  get(id: string): Job | null {
    this.prune();
    return this.jobs.get(id) ?? null;
  }

  /** Starts `work` and returns its job at once. The caller has checked nothing else is running. */
  start(op: string, work: () => Promise<Outcome>, onFinish: (job: Job) => Promise<void>): Job {
    this.prune();
    const job: Job = { id: this.deps.newId(), op, state: "running", startedAt: new Date(this.deps.now()).toISOString(), finishedAt: null, result: null };
    this.jobs.set(job.id, job);
    const settled = (async () => {
      try {
        const outcome = await work();
        job.state = outcome.ok ? "done" : "failed";
        job.result = outcome.result;
      } catch (err) {
        job.state = "failed";
        job.result = { ok: false, error: `the control service could not run it: ${err instanceof Error ? err.message : String(err)}` };
      }
      job.finishedAt = new Date(this.deps.now()).toISOString();
      this.current = null;
      await onFinish(job).catch(() => undefined);
    })();
    this.current = { job, settled };
    return job;
  }

  /** Resolves once nothing is running: a test's way to wait for a job, and nothing else's. */
  async idle(): Promise<void> {
    while (this.current !== null) await this.current.settled;
  }

  private prune(): void {
    const cutoff = this.deps.now() - JOB_TTL_MS;
    for (const [id, job] of this.jobs) {
      if (job.finishedAt !== null && Date.parse(job.finishedAt) < cutoff) this.jobs.delete(id);
    }
  }
}
