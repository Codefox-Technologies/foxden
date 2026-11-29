/**
 * `foxden connect forget [name] [--all] [--json]`: forget a saved box: the
 * active one, the one named, or every one. Forgetting the active box leaves none
 * active until `foxden connect use` or `foxden connect` names one. `foxden
 * disconnect` is the old word for it, still routed here (nav.ts ALIASES). Nothing on the box
 * is touched and nothing is revoked: only an address is remembered. Unlike
 * `logout`, which does have a token to kill.
 */
import { clearConnection, forgetBox, readBoxes, splitBox } from "../connection.ts";
import { RealFs, type FsPort } from "../ports/fs.ts";
import { processCapabilities, type Capabilities } from "../term/capabilities.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { emitHelp, flagFailure, GLOBAL_FLAGS, truncateArg, wantsHelp } from "../term/usage.ts";
import { splitTarget } from "../target.ts";

const USAGE = "foxden connect forget: usage: foxden connect forget [name] [--all] [--json]";

/** The full page, for `--help` only: see the same split in `connect.ts`. */
const HELP = [
  USAGE,
  "",
  "Options",
  "  --all    forget every saved box, not only the active one",
  "  --json   one JSON document on stdout: {connected, was:<host|null>, forgot}",
  "",
  "Examples",
  "  foxden connect forget            forget the active box; none is active after",
  "  foxden connect forget zed-meet   forget the box saved as zed-meet",
  "  foxden connect forget --all      forget every saved box",
  "",
  "What it does, and does not",
  "  It removes the box from ~/.config/foxden/connection.json, the file",
  "  `foxden connect` wrote; the file goes with the last box.",
  "  Nothing on the box is touched and nothing is revoked: that file holds",
  "  addresses and the paths to your keys, never a secret and never a key",
  "  itself. Your access to the box is unchanged; foxden simply stops aiming",
  "  at it, and a bare `foxden status` asks you to name a box again.",
  "",
  "  This is deliberately unlike `foxden logout`, which does have a token to",
  "  kill. Forgetting a box forgets; logging out revokes.",
  "",
  "  What the box remembers is the box's: the record of where each product was",
  "  installed lives on the box, so connecting to it again finds a product at a",
  "  custom --install-dir without being told twice.",
  "",
  "  → foxden connect --where   which box is active right now, before you forget it",
  "  → foxden connect use       every saved box",
  "  → foxden connect           point at one again",
].join("\n");

export interface DisconnectDeps {
  fs?: FsPort;
  env?: Record<string, string | undefined>;
  /** The terminal `main` resolved once (plan §10b). */
  caps?: Capabilities;
}

/** The one positional, skipping the values global flags carry. */
function positional(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (GLOBAL_FLAGS.valued.includes(arg)) i++;
    else if (!arg.startsWith("-")) return arg;
  }
  return undefined;
}

export async function run(args: string[], deps: DisconnectDeps = {}): Promise<number> {
  const caps = deps.caps ?? processCapabilities(args, deps.env);
  if (wantsHelp(args)) {
    return emitHelp(args, "disconnect", HELP, caps);
  }
  // `--box <name>` is the name spelled as a flag.
  const { box, rest } = splitBox(args);
  const badFlag = flagFailure("foxden connect forget", rest, caps, { positionals: 1, boolean: ["--all"] });
  if (badFlag !== null) return badFlag;
  const json = rest.includes("--json");
  const all = rest.includes("--all");
  // `--host` names a box for one command; forgetting acts on a SAVED box.
  // It used to be ignored, which forgot the wrong one.
  if (splitTarget(rest).host !== undefined) {
    return failJson(
      json,
      "foxden connect forget: --host operates a remote box for one command; the saved box is forgotten here, on this machine.\n" +
        "  → foxden connect forget   the same, without --host", { caps },
    );
  }
  const name = positional(rest) ?? box;
  if (all && name !== undefined) {
    return failJson(json, `foxden connect forget: --all forgets every box; "${truncateArg(name)}" names one. Pass either.`, { caps });
  }
  const env = deps.env ?? {};
  const fs = deps.fs ?? new RealFs();

  if (all) {
    const saved = await readBoxes(fs, env, caps);
    await clearConnection(fs, env);
    const was = saved.boxes.find((b) => b.name === saved.active)?.host ?? null;
    if (json) emitJson({ connected: false, was, forgot: saved.boxes.map((b) => b.name) });
    else if (saved.boxes.length > 0) {
      note(`Forgot every saved box (${saved.boxes.map((b) => b.name).join(", ")}). No box is connected; name one with \`foxden connect\`.`, undefined, caps);
    } else note("Not connected to any box; name one with `foxden connect`.", undefined, caps);
    return 0;
  }

  const { forgot, left } = await forgetBox(fs, env, caps, name);
  if (name !== undefined && !forgot) {
    const names = left.boxes.map((b) => b.name).join(", ");
    return failJson(
      json,
      `foxden connect forget: no saved box is named "${truncateArg(name)}"` + (names ? `; saved: ${names}.` : "; none is saved."),
      { caps },
    );
  }

  const others = left.boxes.map((b) => b.name);
  if (json) emitJson({ connected: left.active !== null, was: forgot?.host ?? null, forgot: forgot?.name ?? null });
  // Never "foxden operates this machine": every operate command refuses to
  // (`refuseOnLaptop`); the honest sentence is that no box is connected.
  else if (forgot && left.active !== null) {
    note(`Forgot ${forgot.name} (${forgot.host}). Still pointed at ${left.active}.`, undefined, caps);
  } else if (forgot) {
    note(
      `Disconnected from ${forgot.host}. No box is connected; ` +
        (others.length > 0 ? `still saved: ${others.join(", ")}; \`foxden connect use <name>\` picks one.` : "name one with `foxden connect`."),
      undefined,
      caps,
    );
  } else if (others.length > 0) {
    note(`Not connected to any box; still saved: ${others.join(", ")}; \`foxden connect use <name>\` picks one.`, undefined, caps);
  } else note("Not connected to any box; name one with `foxden connect`.", undefined, caps);
  return 0;
}
