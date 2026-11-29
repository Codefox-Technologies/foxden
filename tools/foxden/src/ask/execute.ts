/**
 * The executor behind `foxden ask`: show the plan, gate it by what each step does, run it through the CLI's own
 * command map, read the results back, stop on the first failure.
 *
 * The rules, in the order they bite:
 *  1. The plan is validated step by step against the registry (`registry.ts`) before anything is shown. A step it
 *     refuses ends the run; nothing is run from a plan with one bad step in it.
 *  2. The whole plan is shown first, with each step's effect class.
 *  3. `read` steps run unasked. One confirmation covers every `change` step in a batch (`--yes` to `ask` is that
 *     confirmation, given in advance). A `destructive` or `paid` step needs its own typed confirmation, which
 *     `--yes` does not give: it needs a terminal, and without one the step is refused.
 *  4. Every question (typed confirmations, a secret's masked prompt) is asked before the ladder starts drawing, so
 *     nothing prompts over a redrawing block.
 *  5. A step runs as `foxden <argv> --agent`, through `dispatch` (main's map), and its JSON documents are read
 *     back. `--yes` is added to a step only after the person agreed to it (the batch confirmation, or the typed
 *     word), never otherwise. A secret is a 0600 file handed over by path and deleted after its step.
 *  6. A failed step stops the run: one error card, and at most one replan offered. At most `MAX_STEPS` steps run.
 *  7. After a batch the planner is asked for follow-ups (a doctor run's fixes, for one); none ends the run.
 *
 * Nothing here touches the world directly: commands run through `dispatch`, files through `FsPort`.
 */
import type { FsPort } from "../ports/fs.ts";
import { confirmGate, cancelled, type Ask } from "../term/ask.ts";
import type { Capabilities } from "../term/capabilities.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { ladder, MUTE_LADDER, type Ladder, type LadderDeps } from "../term/ladder.ts";
import { formatDuration, plural } from "../term/format.ts";
import { paint } from "../term/render.ts";
import { quote, loggedGoal, type AuditLog } from "./audit.ts";
import { factsFrom, plannerLabel, type ActionPlan, type Planner, type StepFacts } from "./planner.ts";
import type { Situation } from "../situation.ts";
import { confirmWord, finalArgv, loggedArgv, resolveStep, type Effect, type Resolved } from "./registry.ts";

/** Steps one run may take, follow-ups and a replan included. */
export const MAX_STEPS = 12;

export interface Dispatched {
  code: number;
  /** The JSON documents the command wrote, in order. */
  docs: unknown[];
}

export interface RunDeps {
  caps: Capabilities;
  json: boolean;
  /** A person can answer a prompt: a terminal, and not `--json`. */
  interactive: boolean;
  dryRun: boolean;
  ask: Ask;
  planner: Planner;
  situation: Situation;
  /** Runs `foxden <words>` through the command map and gives back what it wrote. Never takes a shell line. */
  dispatch: (words: string[]) => Promise<Dispatched>;
  audit: AuditLog | null;
  /** Where this run acts, in words: `deploy@box`, `this box`. */
  target: string;
  /** This machine's disk, for a secret's one-step file. */
  localFs: FsPort;
  secrets: string | null;
  now: () => number;
  maxSteps?: number;
  ladderDeps?: LadderDeps;
}

export interface StepOutcome {
  index: number;
  action: string;
  label: string;
  effect: Effect;
  argv: string[];
  code: number;
  ok: boolean;
  ms: number;
  error?: string;
}

interface PlanRow {
  action: string;
  label: string;
  effect: Effect;
  reason: string;
  argv: string[];
}

const EFFECT_ROLE = { read: "dim", change: "accent", destructive: "warn", paid: "warn" } as const;

const words = (argv: readonly string[]): string => `foxden ${argv.join(" ")}`;

function summarize(facts: StepFacts): string {
  if (facts.checks === undefined) return "ok";
  const fail = facts.checks.filter((c) => c.status === "fail").length;
  const warn = facts.checks.filter((c) => c.status === "warn").length;
  if (fail + warn === 0) return `${plural(facts.checks.length, "check")} passed`;
  return [fail > 0 ? `${fail} failing` : "", warn > 0 ? plural(warn, "warning") : ""].filter((s) => s !== "").join(", ");
}

/** The last error and first hint a command's documents carried, quoted: another program wrote them. */
function errorIn(docs: readonly unknown[]): { error?: string; hint?: string } {
  let error: string | undefined;
  let hint: string | undefined;
  for (const d of docs) {
    if (typeof d !== "object" || d === null) continue;
    const doc = d as Record<string, unknown>;
    if (typeof doc.error === "string") error = quote(doc.error.split("\n")[0] ?? "", 240);
    if (Array.isArray(doc.hints) && typeof doc.hints[0] === "string") hint = quote(doc.hints[0], 160);
  }
  return { ...(error !== undefined ? { error } : {}), ...(hint !== undefined ? { hint } : {}) };
}

export async function executeAsk(goal: string, deps: RunDeps): Promise<number> {
  const { caps, json, ask } = deps;
  const cap = deps.maxSteps ?? MAX_STEPS;
  const loud = !json && !caps.quiet;
  const outcomes: StepOutcome[] = [];
  const shown: PlanRow[] = [];
  const runId = new Date(deps.now()).toISOString().replace(/[:.]/g, "-");
  let auditWarned = false;
  let ran = 0;
  let replans = 0;

  const log = async (entry: Record<string, unknown>): Promise<void> => {
    if (deps.audit === null) return;
    try {
      await deps.audit.add(entry);
    } catch {
      if (!auditWarned && loud) note("foxden ask: the audit log could not be written to; carrying on with what only reads", "warn", caps);
      auditWarned = true;
    }
  };

  let plan: ActionPlan = await deps.planner(goal, deps.situation);
  const document = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    goal: loggedGoal(goal),
    planner: plannerLabel(plan),
    intent: plan.intent,
    target: deps.target,
    dryRun: deps.dryRun,
    plan: shown,
    steps: outcomes,
    replans,
    audit: deps.audit?.path ?? null,
    ...extra,
  });
  const finish = async (code: number, how: string): Promise<number> => {
    await log({ kind: "end", how, code, steps: outcomes.length });
    if (json) emitJson(document({ ok: code === 0 }));
    return code;
  };
  const refuse = async (message: string, code: number, extra: Record<string, unknown> = {}): Promise<number> => {
    await log({ kind: "end", how: "refused", code, error: quote(message.split("\n")[0] ?? "", 240) });
    return failJson(json, message, { caps, code, extra: document({ ...extra }) });
  };

  await log({ kind: "run", goal: loggedGoal(goal), planner: plannerLabel(plan), ...(plan.notice !== undefined ? { notice: plan.notice } : {}), intent: plan.intent, target: deps.target, dryRun: deps.dryRun });
  if (loud) {
    note(`${paint(caps, "foxden ask:", "heading")} ${quote(goal, 80)}  ${paint(caps, `(${plannerLabel(plan)})`, "dim")}`, undefined, caps);
    if (plan.notice !== undefined) note(paint(caps, `  ${plan.notice}`, "dim"), undefined, caps);
  }

  for (;;) {
    // 1. Validate the whole plan against the registry before showing or running any of it.
    const resolved: Resolved[] = [];
    for (const step of plan.steps) {
      const r = resolveStep(step);
      if (!r.ok) {
        return refuse(`foxden ask: the plan holds a step that is not allowed, so none of it ran: ${r.why}.\n  → foxden ask --help   what it can do`, 1);
      }
      resolved.push(r);
    }
    const rows: PlanRow[] = resolved.map((r, i) => ({
      action: r.id,
      label: r.label,
      effect: r.effect,
      reason: plan.steps[i]!.reason,
      argv: loggedArgv(r, r.argv),
    }));
    shown.push(...rows);

    // 2. The plan, whole, before anything runs.
    if (resolved.length === 0) {
      await log({ kind: "plan", steps: [], say: plan.say });
      if (plan.exit !== undefined && plan.exit !== 0) {
        const lines = [`foxden ask: ${plan.say ?? "there is nothing I can run for that."}`];
        if (plan.suggest) lines.push(`  → ${plan.suggest.words}   ${plan.suggest.why}`);
        return refuse(lines.join("\n"), plan.exit);
      }
      if (loud && plan.say) note(`  ${plan.say}`, undefined, caps);
      return finish(0, "nothing to do");
    }
    if (loud) present(plan, rows, caps);
    await log({ kind: "plan", intent: plan.intent, steps: rows.map((r) => ({ action: r.action, effect: r.effect, argv: r.argv, reason: r.reason })) });
    if (deps.dryRun) {
      if (loud) note(paint(caps, "  dry run: nothing was run.", "dim"), undefined, caps);
      return finish(0, "dry run");
    }
    if (ran + resolved.length > cap) {
      return refuse(`foxden ask: that is more than ${cap} steps in one run, which is more than I will do unasked.\n  → foxden ask "<a smaller goal>"   one thing at a time`, 1);
    }

    // 3. Gate by effect. Everything a person must answer is asked here, before the ladder draws.
    const auditOk = deps.audit !== null;
    const changing = resolved.filter((r) => r.effect !== "read");
    if (changing.length > 0 && !auditOk) {
      return refuse("foxden ask: nothing here could keep an audit log, so only steps that read will run.\n  → foxden ask --dry-run   the plan, without running it", 1);
    }
    const batchChanges = resolved.filter((r) => r.effect === "change");
    if (batchChanges.length > 0 && !caps.yes) {
      const gate = await confirmGate({
        canAsk: deps.interactive,
        ask,
        question: `Run ${plural(batchChanges.length, "change")} on ${deps.target}?`,
        initialValue: true,
        declined: "foxden ask: nothing was run.",
        json,
        caps,
        refusal: `foxden ask: this plan changes ${deps.target}`,
        extra: document({ ok: false }),
      });
      if (gate !== "go") {
        await log({ kind: "consent", answer: gate === 0 ? "no" : "refused" });
        return gate;
      }
      await log({ kind: "consent", answer: "yes", changes: batchChanges.length });
    } else if (batchChanges.length > 0) {
      await log({ kind: "consent", answer: "yes", via: "--yes" });
    }
    const secretFor = new Map<number, string>();
    for (const [i, r] of resolved.entries()) {
      if (r.effect === "destructive" || r.effect === "paid") {
        const word = confirmWord(r);
        if (!deps.interactive) {
          return refuse(
            `foxden ask: ${r.label} ${r.effect === "paid" ? "spends money" : "cannot be undone"}, and nothing here can confirm it by typing.\n  → run \`foxden ask\` on a terminal, or ${words(r.argv)} yourself`,
            2,
            { needsConfirmation: true },
          );
        }
        note(`  ${paint(caps, words(r.argv), "warn")}   ${r.effect === "paid" ? "this spends money at a cloud" : "this cannot be undone"}`, undefined, caps);
        const typed = await ask.text({
          message: `Type ${word} to run it`,
          validate: (v) => (v.trim() === word ? undefined : `that is not ${word}: type it exactly, or press Esc`),
        });
        if (cancelled(typed)) return 130;
        if (typed.trim() !== word) {
          await log({ kind: "consent", step: i, action: r.id, answer: "no" });
          note("foxden ask: nothing was run.", undefined, caps);
          return 0;
        }
        await log({ kind: "consent", step: i, action: r.id, answer: "typed" });
      }
      if (r.secret !== null) {
        if (!deps.interactive || deps.secrets === null) {
          return refuse(`foxden ask: ${r.label} needs a value only you have, asked for hidden, and nothing here can ask.\n  → run \`${words(r.argv.map((w) => (w === "<asked>" ? "<file>" : w)))}\` yourself`, 2);
        }
        const value = await ask.password({ message: r.secret.prompt });
        if (cancelled(value)) return 130;
        if (value === "") return refuse(`foxden ask: no value was given for ${r.label}.\n  → foxden ask   to try again`, 2);
        secretFor.set(i, value);
      }
    }

    // 4. Run: one ladder for the batch, each step through the command map.
    const climb: Ladder =
      json || caps.quiet ? MUTE_LADDER : ladder(caps, resolved.map((r, i) => ({ id: `s${i}`, label: r.label })), deps.ladderDeps ?? {});
    let last: StepFacts | undefined;
    let replanned = false;
    for (const [i, r] of resolved.entries()) {
      const id = `s${i}`;
      climb.start(id);
      const started = deps.now();
      let file: string | undefined;
      let code = 1;
      let docs: unknown[] = [];
      let thrown: string | undefined;
      let argvShown = loggedArgv(r, r.argv);
      try {
        const value = secretFor.get(i);
        if (value !== undefined && r.secret !== null) {
          file = `${deps.secrets}/${runId}-${ran}.secret`;
          await deps.localFs.mkdir(deps.secrets!, 0o700);
          await deps.localFs.writeFileAtomic(file, r.secret.render(value), 0o600);
          await deps.localFs.chmod(file, 0o600);
        }
        const argv = finalArgv(r, file);
        argvShown = loggedArgv(r, argv);
        // `--yes` only because the person agreed: the batch confirmation, or the typed word, was given above.
        const run = [...argv, ...(r.effect === "read" ? [] : ["--yes"]), "--agent"];
        await log({ kind: "step", index: ran, action: r.id, effect: r.effect, argv: [...argvShown, ...(r.effect === "read" ? [] : ["--yes"]), "--agent"] });
        const got = await deps.dispatch(run);
        code = got.code;
        docs = got.docs;
      } catch (err) {
        thrown = quote(err instanceof Error ? err.message : String(err), 240);
      } finally {
        if (file !== undefined) await deps.localFs.unlink(file).catch(() => undefined);
      }
      ran++;
      const ms = deps.now() - started;
      const ok = thrown === undefined && r.def.okCodes.includes(code);
      const facts = factsFrom(r.id, code, ok, docs);
      last = facts;
      const found = errorIn(docs);
      const error = thrown ?? found.error;
      outcomes.push({ index: ran, action: r.id, label: r.label, effect: r.effect, argv: argvShown, code, ok, ms, ...(error !== undefined ? { error } : {}) });
      await log({ kind: "result", index: ran, action: r.id, code, ok, ms, ...(error !== undefined ? { error } : {}) });
      if (ok) {
        climb.done(id, `${summarize(facts)}  ${formatDuration(ms)}`);
        continue;
      }
      climb.fail(id, `exit ${code}`);
      // 5. One failure ends the run: one card, and at most one replan.
      const exit = code >= 1 && code <= 3 ? code : 1;
      const hint = found.hint ?? "foxden doctor --fail-only   what is wrong, with each fix";
      const message =
        `foxden ask: step ${i + 1} of ${resolved.length} (${r.label}) did not work${thrown !== undefined ? "" : `: it exited ${code}`}.` +
        (error !== undefined ? `\n  ${error}` : "") +
        `\n  → ${hint}`;
      if (json) {
        await log({ kind: "end", how: "failed", code: exit });
        return failJson(true, message, { caps, code: exit, extra: document({ ok: false }) });
      }
      const code2 = failJson(false, message, { caps, code: exit });
      const again = await deps.planner(goal, deps.situation, facts);
      if (replans < 1 && deps.interactive && again.steps.length > 0) {
        const answer = await ask.confirm({ message: `Try a new plan (${again.steps.map((s) => s.action).join(", ")})?`, initialValue: true });
        if (!cancelled(answer) && answer) {
          replans++;
          await log({ kind: "replan", from: r.id });
          plan = again;
          await log({ kind: "planner", planner: plannerLabel(plan) });
          replanned = true;
          break;
        }
      }
      await log({ kind: "end", how: "failed", code: code2 });
      return code2;
    }
    // A broken-out loop above is a replan: go round again with its plan.
    if (replanned) continue;

    // 6. What the batch found out may call for more (a doctor run's fixes); none means done.
    const follow = await deps.planner(goal, deps.situation, last);
    if (follow.steps.length === 0) {
      if (loud && follow.say) note(`  ${follow.say}`, undefined, caps);
      if (loud) note(paint(caps, `  done: ${plural(outcomes.length, "step")} ran${deps.audit ? `, logged at ${deps.audit.path}` : ""}.`, "dim"), undefined, caps);
      return finish(0, "done");
    }
    plan = follow;
    await log({ kind: "planner", planner: plannerLabel(plan) });
  }
}

/** The plan as the person reads it: understood intent, then each step with its effect and why. */
function present(plan: ActionPlan, rows: PlanRow[], caps: Capabilities): void {
  if (plan.say) note(`  ${plan.say}`, undefined, caps);
  const label = Math.max(...rows.map((r) => r.label.length));
  rows.forEach((r, i) => {
    const mark = caps.unicode ? "○" : "-";
    note(`  ${mark} ${i + 1}  ${paint(caps, r.effect.padEnd(11), EFFECT_ROLE[r.effect])}${r.label.padEnd(label + 2)}${paint(caps, r.reason, "dim")}`, undefined, caps);
  });
  if (plan.then) note(paint(caps, `    then: ${plan.then}`, "dim"), undefined, caps);
}
