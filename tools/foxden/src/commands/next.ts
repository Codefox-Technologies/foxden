/**
 * `foxden next`: the one thing to do now, and why. The launcher already puts
 * its cursor on the next step; this is the same judgement for a person who
 * typed a command instead, and for an agent, which reads it as `next.run`.
 *
 * It reads what the launcher reads, and nothing more: the saved box, whether
 * anything is installed there, the sign-in, and the last doctor verdict from
 * this machine's cache. `--run` runs the step it names; on a terminal it asks,
 * with yes recommended. A step that needs something only you have (a server's
 * address, an answers file) is named with a placeholder and never run.
 */
import { judgeNext, type NextState, type NextStep, type Step } from "../next-step.ts";
import { nextState, situation, type Situation } from "../situation.ts";
import type { FsPort } from "../ports/fs.ts";
import { cancelled, clackAsk, type Ask } from "../term/ask.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { paint } from "../term/render.ts";
import { emitHelp, flagFailure, wantsHelp, wantsJson } from "../term/usage.ts";

const USAGE = [
  "foxden next: usage: foxden next [--run] [--all] [--json]",
  "  foxden next         the one command to run now, and why",
  "  foxden next --all   and what else would do",
  "  foxden next --run   run it (on a terminal, plain `foxden next` asks first)",
].join("\n");

const FLAGS = { boolean: ["--run", "--all"], positionals: 0 } as const;

export { judgeNext as decideNext, type NextState, type NextStep, type Step };

export interface NextDeps {
  caps?: Capabilities;
  env: Env;
  ask?: Ask;
  interactive?: boolean;
  /** Reads the situation. Defaults to the launcher's own probes. */
  situation?: (args: string[], caps: Capabilities, env: Env) => Promise<Situation>;
  /** Runs `foxden <argv…>` through main's command map, with this run's box. Absent (the launcher), nothing is run. */
  dispatch?: (argv: string[]) => Promise<number>;
}

/** The box a run acts on: its host (null for "this box" or none) and its disk, or no disk when there is no box. */
export async function boxTargetOf(args: string[], caps: Capabilities, env: Env): Promise<{ host: string | null; boxFs: FsPort | null }> {
  const { splitTarget, resolveTarget } = await import("../target.ts");
  const { localIsServer } = await import("./menu.ts");
  const host = splitTarget(args).host ?? null;
  let boxFs: FsPort | null = null;
  if (host !== null || localIsServer(caps.platform, env)) {
    try {
      boxFs = resolveTarget(args, env, caps.platform).fs;
    } catch {
      boxFs = null;
    }
  }
  return { host, boxFs };
}

/** The launcher's probes, for one run. Every one of them answers unknown rather than failing. */
export async function probeSituation(args: string[], caps: Capabilities, env: Env): Promise<Situation> {
  const { RealFs } = await import("../ports/fs.ts");
  const { host, boxFs } = await boxTargetOf(args, caps, env);
  return situation({ fs: new RealFs(), boxFs, host, env, caps });
}

const words = (step: Step) => `foxden ${step.argv.join(" ")}`;

export async function run(args: string[], deps: NextDeps): Promise<number> {
  const caps = deps.caps ?? processCapabilities(args, deps.env);
  if (wantsHelp(args)) return emitHelp(args, "next", USAGE, caps);
  const badFlag = flagFailure("foxden next", args, caps, FLAGS);
  if (badFlag !== null) return badFlag;
  const json = wantsJson(args);
  const interactive = (deps.interactive ?? caps.interactive) && !json;
  const seen = await (deps.situation ?? probeSituation)(args, caps, deps.env);
  const state = nextState(seen);
  const step = judgeNext(state, interactive);
  const wantsRun = args.includes("--run");

  if (wantsRun && !step.runnable) {
    return failJson(
      json,
      `foxden next: the next step needs something only you have, so it is not run for you.\n  → ${words(step)}   ${step.why}`,
      { caps, extra: { next: step } },
    );
  }

  // `--run --json` owes one document: the command's own. The choice is said on stderr.
  if (wantsRun && json && deps.dispatch) {
    if (!caps.quiet) note(`foxden next: running \`${words(step)}\` (${step.why})`, "dim", caps);
    return deps.dispatch(step.argv);
  }

  if (json) {
    emitJson({
      next: { ...step, run: words(step), also: step.also.map((s) => ({ ...s, run: words(s) })) },
      state: { host: state.host, installed: state.installed },
      situation: seen,
    });
    return 0;
  }

  // One step; the alternatives are asked for (`--all`), not offered every time.
  const also = args.includes("--all") ? step.also : [];
  const pad = Math.max(words(step).length, ...also.map((s) => words(s).length)) + 3;
  note(`${paint(caps, `→ ${words(step).padEnd(pad)}`, "accent")}${step.why}`, undefined, caps);
  for (const s of also) note(paint(caps, `  ${words(s).padEnd(pad)}${s.why}`, "dim"), undefined, caps);

  if (!deps.dispatch || !step.runnable) return 0;
  let go = wantsRun || caps.yes;
  if (!go && interactive) {
    const answer = await (deps.ask ?? clackAsk).confirm({ message: `Run \`${words(step)}\` now?`, initialValue: true });
    if (cancelled(answer)) return 130;
    go = answer;
  }
  return go ? deps.dispatch(step.argv) : 0;
}
