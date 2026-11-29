/**
 * `foxden ask [goal…]`: say what you want done, in words, and foxden plans it, shows the plan, and runs it.
 *
 * A rule planner (`ask/planner.ts`) maps a small set of goals ("fix my box", "update", "back it up", "install",
 * "connect claude") plus what foxden can see (`situation.ts`) onto actions in a fixed registry (`ask/registry.ts`).
 * There is no model planner: the suite's AI runs only through Codefox Admin's gateway, which this CLI
 * has no signed route to, and it never calls a vendor itself. One line says so on the first plan. The plan is only
 * registry actions with validated arguments, behind the gates below.
 *
 * The safety model, in `ask/execute.ts`: the plan is shown whole first; reads run unasked; one confirmation
 * covers the changes; a destructive or paid step needs its own typed word; `--yes` is passed to a step only after
 * the person agreed; secrets are asked for hidden and handed over as a 0600 file; a failed step stops the run
 * with one card and at most one replan; and every run leaves a 0600 JSONL audit file (on the box when a box is the
 * target). Steps run as `foxden <argv> --agent` through the same command map as everything else: nothing here
 * spawns a process or builds a shell line.
 */
import { openAudit, secretDir } from "../ask/audit.ts";
import { executeAsk, MAX_STEPS, type Dispatched } from "../ask/execute.ts";
import { goalWords } from "../ask/flags.ts";
import { rulePlanner, RULE_CAPABILITIES, type Planner } from "../ask/planner.ts";
import type { FsPort } from "../ports/fs.ts";
import type { Situation } from "../situation.ts";
import { cancelled, clackAsk, type Ask } from "../term/ask.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { captureJson, failJson } from "../term/json.ts";
import { emitHelp, flagFailure, wantsHelp, wantsJson } from "../term/usage.ts";
import { boxTargetOf, probeSituation } from "./next.ts";

const USAGE = [
  "foxden ask: usage: foxden ask [goal…] [--dry-run] [--yes] [--json]",
  '  foxden ask "fix my box"      doctor, then the fix each failing check names',
  "  foxden ask update            update the products, snapshot first",
  '  foxden ask --dry-run "..."   the plan, and nothing run',
  "",
  "  A small set of goals is understood by rules, and the rest is answered with what foxden can do.",
  "  No model plans: AI runs only through Codefox Admin's gateway, which foxden does not reach.",
  "  The plan is shown whole first. Reading steps run unasked;",
  "  one yes covers the changes (--yes is that yes, given in advance); a step that cannot be",
  "  undone or spends money needs its own typed word, which --yes does not give. A failed step",
  `  stops the run (at most ${MAX_STEPS} steps), with one replan offered. Each run leaves a private audit`,
  "  file: /var/log/foxden/ask on the box, else this machine's foxden config directory.",
  `  It can: ${RULE_CAPABILITIES}.`,
].join("\n");

const FLAGS = { boolean: ["--dry-run"], positionals: 60 } as const;

export interface AskDeps {
  caps?: Capabilities;
  env: Env;
  ask?: Ask;
  interactive?: boolean;
  planner?: Planner;
  /** Reads the situation. Defaults to the launcher's own probes. */
  situation?: (args: string[], caps: Capabilities, env: Env) => Promise<Situation>;
  /** Runs `foxden <words…>` through main's command map, with this run's box. Absent, nothing can be run. */
  dispatch?: (words: string[]) => Promise<number>;
  /** This machine's disk, and the box's, for the audit log and a secret's one-step file. */
  localFs?: FsPort;
  boxFs?: FsPort | null;
  host?: string | null;
  now?: () => number;
}

const MAX_GOAL = 500;
/** Said once, on the first plan: why the rules planned it. */
export const NO_MODEL = "planned by rules: AI-assisted planning needs Codefox Admin's gateway, which foxden does not reach.";

export async function run(args: string[], deps: AskDeps): Promise<number> {
  const caps = deps.caps ?? processCapabilities(args, deps.env);
  if (wantsHelp(args)) return emitHelp(args, "ask", USAGE, caps);
  const badFlag = flagFailure("foxden ask", args, caps, FLAGS);
  if (badFlag !== null) return badFlag;
  const json = wantsJson(args);
  const interactive = (deps.interactive ?? caps.interactive) && !json;
  const ask = deps.ask ?? clackAsk;

  let goal = goalWords(args).join(" ").trim().slice(0, MAX_GOAL);
  if (goal === "") {
    if (!interactive) {
      return failJson(json, 'foxden ask: say what you want done.\n  → foxden ask "fix my box"   or `foxden ask --help` for what it can do', { caps });
    }
    const typed = await ask.text({ message: "What do you want to do?", placeholder: "fix my box" });
    if (cancelled(typed)) return 130;
    goal = typed.trim().slice(0, MAX_GOAL);
    if (goal === "") return failJson(false, 'foxden ask: nothing was said.\n  → foxden ask "fix my box"', { caps });
  }
  const dispatch = deps.dispatch;
  if (dispatch === undefined) {
    return failJson(json, `foxden ask: this runs from the command line.\n  → foxden ask "${goal.slice(0, 40)}"`, { caps });
  }

  const planner: Planner = deps.planner ?? ((g, s, l) => ({ ...rulePlanner(g, s, l), ...(l === undefined ? { notice: NO_MODEL } : {}) }));

  const dryRun = args.includes("--dry-run");
  const env = deps.env;
  const [seen, boxed] = await Promise.all([
    (deps.situation ?? probeSituation)(args, caps, env),
    deps.boxFs !== undefined ? Promise.resolve({ host: deps.host ?? null, boxFs: deps.boxFs }) : boxTargetOf(args, caps, env),
  ]);
  const localFs = deps.localFs ?? new (await import("../ports/fs.ts")).RealFs();
  const now = deps.now ?? Date.now;
  // A dry run writes nothing, not even the log.
  const audit = dryRun ? null : await openAudit({ boxFs: boxed.boxFs, localFs, env, now });

  return executeAsk(goal, {
    caps,
    json,
    interactive,
    dryRun,
    ask,
    planner,
    situation: seen,
    dispatch: async (words): Promise<Dispatched> => {
      const [code, docs] = await captureJson(() => dispatch(words));
      return { code, docs };
    },
    audit,
    target: boxed.host ?? (boxed.boxFs !== null ? "this box" : "this machine"),
    localFs,
    secrets: secretDir(env),
    now,
  });
}
