/**
 * `foxden connect use [name] [--json]`: which saved box bare commands run on.
 * `connect` saves each box it reaches and makes it the active one; `connect use`
 * switches among the saved boxes without reaching any of them, and
 * `--box <name>` aims a single command at another. Reads and writes
 * `~/.config/foxden/connection.json` and nothing else. `foxden use` is the
 * old word for it, still routed here (nav.ts ALIASES).
 */
import { readBoxes, savedAge, splitBox, useBox, type SavedBoxes } from "../connection.ts";
import { RealFs, type FsPort } from "../ports/fs.ts";
import { splitTarget } from "../target.ts";
import { clackAsk } from "../term/ask.ts";
import { processCapabilities, type Capabilities } from "../term/capabilities.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { paint } from "../term/render.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { emitHelp, flagFailure, GLOBAL_FLAGS, truncateArg, wantsHelp } from "../term/usage.ts";

const USAGE = "foxden connect use: usage: foxden connect use [name] [--json]";

/** The full page, for `--help` only: see the same split in `connect.ts`. */
const HELP = [
  USAGE,
  "",
  "Options",
  "  --json   one JSON document: {active, boxes:[{name, host, active, …}]}",
  "",
  "Examples",
  "  foxden connect use               every saved box; on a terminal, pick one",
  "  foxden connect use zed-meet      bare commands now run on zed-meet",
  "  foxden --box zed-meet status     one command there; the active box stays",
  "",
  "Where the names come from",
  "  `foxden connect` saves each box it reaches, under --name <name>, or the",
  "  host's own name (deploy@prod-box:2222 is saved as prod-box), and",
  "  makes it the active one. `connect use` switches between saved boxes",
  "  without reaching any of them; `foxden connect <host>` checks one still",
  "  answers.",
  "",
  "  → foxden connect --where    the active box, and how old that belief is",
  "  → foxden connect forget <name>  forget one saved box",
].join("\n");

export interface UseDeps {
  fs?: FsPort;
  env?: Record<string, string | undefined>;
  /** The terminal `main` resolved once (plan §10b). */
  caps?: Capabilities;
  /** Test seam: defaults to clack's select. */
  choose?: (opts: {
    message: string;
    options: ReadonlyArray<{ value: string; label: string; hint?: string }>;
  }) => Promise<string | symbol>;
  now?: () => Date;
}

/** The one positional, skipping the values global flags carry (`--product x`). */
function positional(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (GLOBAL_FLAGS.valued.includes(arg)) i++;
    else if (!arg.startsWith("-")) return arg;
  }
  return undefined;
}

export async function run(args: string[], deps: UseDeps = {}): Promise<number> {
  const caps = deps.caps ?? processCapabilities(args, deps.env);
  if (wantsHelp(args)) return emitHelp(args, "use", HELP, caps);
  // `--box <name>` is the same name spelled as a flag: `foxden --box zed connect use` is `foxden connect use zed`.
  const { box, rest } = splitBox(args);
  const badFlag = flagFailure("foxden connect use", rest, caps, { positionals: 1 });
  if (badFlag !== null) return badFlag;
  const json = rest.includes("--json");
  if (splitTarget(rest).host !== undefined) {
    return failJson(
      json,
      "foxden connect use: --host operates a remote box for one command; this picks among the boxes saved on this machine.\n" +
        "  → foxden connect use <name>   switch to a saved box",
      { caps },
    );
  }
  const typed = positional(rest);
  if (typed !== undefined && box !== undefined && typed !== box) {
    return failJson(json, `foxden connect use: "${truncateArg(typed)}" and --box ${truncateArg(box)} name two boxes; name one.`, { caps });
  }
  const env = deps.env ?? {};
  const fs = deps.fs ?? new RealFs();
  const now = (deps.now ?? (() => new Date()))();
  const saved = await readBoxes(fs, env, caps);

  let wanted = typed ?? box;
  if (wanted === undefined) {
    if (json || !caps.interactive || saved.boxes.length === 0) return list(saved, json, caps, now);
    const picked = await (deps.choose ?? defaultChoose)({
      message: "Which box should bare commands run on?",
      options: saved.boxes.map((b) => ({
        value: b.name,
        label: b.name,
        hint: `${stripEscapes(b.host)}${b.name === saved.active ? " · active" : ""} · saved ${savedAge(b.connectedAt, now).words}`,
      })),
    });
    if (typeof picked === "symbol") {
      note("foxden connect use: cancelled; nothing changed.", undefined, caps);
      return 130;
    }
    wanted = picked;
  }

  const hit = await useBox(fs, env, caps, wanted);
  if (!hit) {
    const names = saved.boxes.map((b) => b.name).join(", ");
    return failJson(
      json,
      `foxden connect use: no saved box is named "${truncateArg(wanted)}"` +
        (names ? `; saved: ${names}.` : "; none is saved.") +
        "\n  → foxden connect <host> --name <name>   save a box under that name",
      { caps },
    );
  }
  if (json) {
    emitJson({ active: hit.name, host: hit.host });
    return 0;
  }
  note(`Now pointed at ${paint(caps, hit.name, "heading")} (${stripEscapes(hit.host)}). Every box command runs there.`, undefined, caps);
  return 0;
}

function list(saved: SavedBoxes, json: boolean, caps: Capabilities, now: Date): number {
  if (json) {
    emitJson({
      active: saved.active,
      boxes: saved.boxes.map((b) => ({
        name: b.name,
        host: b.host,
        identity: b.identity ?? null,
        connectedAt: b.connectedAt || null,
        active: b.name === saved.active,
      })),
    });
    return 0;
  }
  if (saved.boxes.length === 0) {
    note("No boxes saved. Name one with `foxden connect`.", undefined, caps);
    note("  → foxden connect deploy@203.0.113.7   save a box; every command then runs there", undefined, caps);
    return 0;
  }
  const width = Math.max(...saved.boxes.map((b) => b.name.length));
  for (const b of saved.boxes) {
    const mark =
      b.name === saved.active ? paint(caps, caps.unicode ? "●" : "*", "ok") : paint(caps, caps.unicode ? "○" : "o", "dim");
    const detail = `${stripEscapes(b.host)} · saved ${savedAge(b.connectedAt, now).words}`;
    note(`${mark} ${b.name.padEnd(width)}  ${paint(caps, detail, "dim")}`, undefined, caps);
  }
  // The two hints are for a person with no box active; with one, the list is the answer.
  if (saved.active === null) {
    note(paint(caps, "  No box is active. Bare box commands need one.", "warn"), undefined, caps);
    note("", undefined, caps);
    note("  → foxden connect use <name>       switch the box bare commands run on", undefined, caps);
    note("  → foxden --box <name> <command>   one command on another saved box", undefined, caps);
  }
  return 0;
}

function defaultChoose(opts: {
  message: string;
  options: ReadonlyArray<{ value: string; label: string; hint?: string }>;
}): Promise<string | symbol> {
  return clackAsk.select({ ...opts, maxItems: 12 });
}
