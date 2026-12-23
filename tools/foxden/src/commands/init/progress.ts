/**
 * The work as a person follows it: the server, each app, the web addresses. An install is some seventy steps, and a
 * line for each is a wall nobody reads; these few say what is happening now and how far along it is. A log and
 * `--dry-run` still get every step.
 */
import { ADMIN_APP_ID, plainName } from "../../catalog.ts";
import type { Capabilities } from "../../term/capabilities.ts";
import { ladder, type LadderDeps } from "../../term/ladder.ts";
import { truncate } from "../../term/render.ts";
import type { PlanStep, StepProgress } from "./plan.ts";

/** What a server needs once, whichever app comes first. */
const SERVER_STEPS: ReadonlySet<string> = new Set(["firewall", "apt-deps", "docker-install", "docker-daemon-json", "journald-cap"]);

/** What a step is doing, beside the name of the app it does it for. A step not named here is over in a moment. */
const DOING: Readonly<Record<string, string>> = {
  "apt-deps": "system packages",
  "docker-install": "Docker",
  "box-postgres": "the database server",
  "box-postgres-provision": "its database",
  "compose-pull": "downloading",
  "db-migrate": "its database",
  "compose-up": "starting",
  "health-gate": "starting",
  "box-updater": "the updater",
  "ingress:up": "certificates",
};

interface Chapter {
  id: string;
  label: string;
  /** The last of its steps: when that is done, so is the chapter. */
  last: string;
}

/** The app a step is for (`fennec:compose-up`), or null for the server's own. `alone`: an install of one app, whose
 * steps carry no name. */
function appOf(id: string, alone: string | null): string | null {
  const at = id.indexOf(":");
  if (id === "dns" || id.startsWith("ingress:")) return null;
  return at === -1 ? alone : id.slice(0, at);
}

const bare = (id: string): string => (id.startsWith("ingress:") ? id : id.slice(id.indexOf(":") + 1));

/** Each step's chapter, and the chapters in the order they begin. */
function chapters(steps: readonly PlanStep[], alone: string | null, before: ReadonlySet<string>): { of: Map<string, string>; list: Chapter[] } {
  const of = new Map<string, string>();
  const list: Chapter[] = [];
  let begun = false;
  for (const { id } of steps) {
    const app = appOf(id, alone);
    // The first app's own preparations are the server's; for the ones after it they are already done.
    const server = !begun && SERVER_STEPS.has(bare(id));
    if (!server) begun = true;
    const key = server ? "server" : bare(id) === "suite" ? "siblings" : (app ?? "addresses");
    const label = key === "server" ? "Getting the server ready" : key === "siblings" ? "Telling the apps already here" : key === "addresses" ? "Web addresses" : app === ADMIN_APP_ID && before.has(app) ? "Telling Admin" : plainName(key);
    const known = list.find((c) => c.id === key);
    if (known === undefined) list.push({ id: key, label, last: id });
    else known.last = id;
    of.set(id, key);
  }
  return { of, list };
}

export interface Follow {
  start(step: PlanStep): void;
  progress(p: StepProgress): void;
  /** What a step is waiting for, in place of what it is doing. */
  say(text: string): void;
  done(step: PlanStep): void;
  fail(step: PlanStep): void;
  stop(): void;
}

/** `before`: the apps that were on the server already. */
export function follow(caps: Capabilities, steps: readonly PlanStep[], deps: LadderDeps, alone: string | null, before: ReadonlySet<string>): Follow {
  const { of, list } = chapters(steps, alone, before);
  const climb = ladder(caps, list.map(({ id, label }) => ({ id, label })), deps);
  const started = new Set<string>();
  let current = "";
  // How often a start is looked at says nothing about how far along it is: the seconds beside it do.
  let counted = true;
  const label = (): string => list.find((c) => c.id === current)!.label;
  return {
    start(step) {
      current = of.get(step.id)!;
      counted = bare(step.id) !== "health-gate";
      const doing = DOING[bare(step.id)];
      const text = doing === undefined ? label() : `${label()}: ${doing}`;
      if (started.has(current)) climb.update(current, text);
      else climb.start(current, text);
      started.add(current);
    },
    progress(p) {
      if (counted) climb.progress(current, { ...p, label: truncate(p.label, Math.max(8, caps.columns - 44), caps.unicode ? "…" : "...") });
    },
    say: (text) => climb.update(current, `${label()}: ${text}`),
    done(step) {
      const chapter = list.find((c) => c.id === of.get(step.id))!;
      if (chapter.last !== step.id) return;
      // A run that goes on from where one stopped may find a whole chapter done.
      if (!started.has(chapter.id)) climb.skip(chapter.id, "already done");
      else climb.done(chapter.id, chapter.label);
    },
    fail(step) {
      const doing = DOING[bare(step.id)];
      climb.fail(of.get(step.id)!, `${label()}${doing === undefined ? "" : `: ${doing}`}`);
    },
    stop: () => climb.stop(),
  };
}
