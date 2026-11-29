/**
 * The one next-step judgement, over the facts a `Situation` (src/situation.ts) reads. Kept apart from the probes so the
 * launcher's rows (`commands/nav.ts`) can call it without importing the world: this file imports nothing heavy.
 */
import { formatAge, type DoctorSummary } from "./last-verdict.ts";
import { plural } from "./term/format.ts";

/** What the next step is judged from: the launcher's own state, minus what only a menu needs. */
export interface NextState {
  /** The box commands run on: the saved or named host, or null. */
  host: string | null;
  /** This machine is the box (Linux, and opted in or detected). */
  localIsServer: boolean;
  /** Anything installed on the box: null when it could not be asked. */
  installed: boolean | null;
  /** The last doctor run against this box, from this machine's cache. */
  doctor: { summary: DoctorSummary; ageMs: number } | null;
}

export interface Step {
  /** The words after `foxden`. */
  argv: string[];
  why: string;
  /** False when the words hold a placeholder only the operator can fill. */
  runnable: boolean;
}

export interface NextStep extends Step {
  /** Other steps that would also be right, for whoever knows something this does not. */
  also: Step[];
}

/** The judgement, pure: state in, one step out. `interactive` is whether a person can answer the step's own questions. */
export function judgeNext(state: NextState, interactive: boolean): NextStep {
  const hasBox = state.host !== null || state.localIsServer;
  const where = state.host ?? "this box";
  if (!hasBox) {
    return interactive
      ? {
          argv: ["init"],
          why: "nothing to operate yet: init picks your products, then rents a server or connects to yours, then installs",
          runnable: true,
          also: [
            { argv: ["connect", "<user@host>"], why: "you already have a server", runnable: false },
            { argv: ["cloud"], why: "rent a server first, install later", runnable: true },
          ],
        }
      : {
          argv: ["connect", "<user@host>"],
          why: "every box command needs a server: save yours once, and every command runs there",
          runnable: false,
          also: [
            { argv: ["cloud", "create", "--products", "<ids>"], why: "no server yet: rent one in your own cloud account", runnable: false },
            { argv: ["list"], why: "what each product needs before you choose", runnable: true },
          ],
        };
  }
  if (state.installed === false) {
    return interactive
      ? {
          argv: ["init"],
          why: `nothing is installed on ${where} yet: the wizard asks only what needs a person`,
          runnable: true,
          also: [{ argv: ["list"], why: "what each product needs before you choose", runnable: true }],
        }
      : {
          argv: ["init", "--env-file", "<install.env>"],
          why: `nothing is installed on ${where} yet: an answers file installs without a question`,
          runnable: false,
          also: [{ argv: ["list", "<product>"], why: "the answers that product needs", runnable: false }],
        };
  }
  const d = state.doctor;
  if (d !== null && d.summary.fail + d.summary.warn > 0) {
    const foundWords = [d.summary.fail > 0 ? plural(d.summary.fail, "failure") : "", d.summary.warn > 0 ? plural(d.summary.warn, "warning") : ""]
      .filter((s) => s !== "")
      .join(", ");
    return {
      argv: ["doctor"],
      why: `doctor found ${foundWords} on ${where} ${formatAge(d.ageMs)}: what is wrong, with its fix`,
      runnable: true,
      also: [{ argv: ["checkup"], why: "the whole verdict again, if something has changed since", runnable: true }],
    };
  }
  return {
    argv: ["checkup"],
    why:
      state.installed === null
        ? `${where} did not say what is installed: checkup asks it everything at once`
        : `installed on ${where}: one verdict on its health, mail and backups`,
    runnable: true,
    also: [
      { argv: ["update"], why: "see whether a newer build is published, snapshot first", runnable: true },
      { argv: ["logs", "--errors"], why: "what has gone wrong lately", runnable: true },
    ],
  };
}
