/** The `--json` output contract (decision F, PRD §4.1): one JSON document on stdout, all prose on stderr.
 * Three rules from the machine-interface audit (03 §7, §10, §11):
 * - Every document carries `v` (schema version) and `ok` (the field to branch on). `emitJson` stamps both
 *   (`ok` defaults true, an explicit `ok` wins); as the caller's job it was absent from eight success documents.
 * - A refusal prints on BOTH channels: prose on stderr, the same string as `error`, so a wrapper logging
 *   stderr never gets silence. `failJson` is that pair and the CLI's only refusal helper; it returns the exit code.
 * - `error` carries the whole actionable message, `→` lines included; `hints` is derived from those lines. */

/** THE COPY STANDARD: read before writing a message anywhere in the CLI. Here because every refusal passes through
 * this file; the copy audit (12 §M2, upgrade #3) found three registers and four heading conventions coexisting.
 * 1. THE THREE-LINE REFUSAL SHAPE:
 *        foxden <command>: <what happened, one sentence, full stop>
 *          <why, when not obvious: one line>
 *          → <the exact command that fixes it>   <what it will do>
 *    First line always carries the `foxden <command>: ` prefix; `→` lines are indented two spaces, and `failJson`
 *    derives `hints` from them: an affordance written any other way is invisible to a machine caller.
 * 2. `→` IS THE ONLY AFFORDANCE GRAMMAR (not `Next:`, not an inline "run `foxden install`"). Two adjacent arrow lines
 *    pad their second column from the actual command length: see `commands/laptop.ts`.
 * 3. PREFIX + LOWERCASE ON STDERR: `foxden <command>: <lowercase>`. Sentence case is for success on stdout.
 * 4. AN APP GOES BY WHAT IT IS FOR: `Customers`, never `Fennec` alone and never the id `fennec`. `catalog.ts`'s
 *    `plainName`, `fullName` ("Customers (Fennec)", once, where the product's name helps) and `displayWord` (what a
 *    person types) are the only conversions; a path on disk (`/opt/recall`) is a supporting fact, never the name.
 * 5. NO PRD CITATIONS OR INTERNAL DOCUMENT REFERENCES: they name a document the customer cannot open.
 * 6. THE BANNED NOUNS (audit 12 §H4), unless the same line says what they mean: sovereignty matrix · eject runner ·
 *    manifest · health gate · the .env contract · sizing floor · co-tenants · tier · box updater · preflight ·
 *    one-shot · check id tuples · the bare `kind` words (prompted, derived, generated, unmanaged, immutable, fixed).
 *    A poetic name may survive as a subtitle after the plain description in that command's own `--help`: never as
 *    the only definition, and never in the top-level help or the first screen.
 * 7. TWO WORDS FOR TWO THINGS: **the server** is what is looked after, **this computer** is where foxden runs.
 * 8. QUOTE EVERY INTERPOLATED USER VALUE (`"${truncateArg(word)}"`): it stops an RTL or CJK argument reordering the
 *    sentence, and reads as data. */

import { cardFromMessage, errorCard } from "./card.ts";
import type { Capabilities } from "./capabilities.ts";
import { asciify, paint, visibleWidth, wrap, type Role } from "./render.ts";
import { defaultStreams } from "./streams.ts";

/** Stamped on every document as `v`. Bump only for a breaking change. */
export const SCHEMA_VERSION = 1;

/** Set while `captureJson` is collecting instead of printing. */
let sink: ((doc: unknown) => void) | null = null;
/** Set while a captured run's prose is dropped too: its caller reads the document and says what matters. */
let hushed = false;

/** Where a command writes its one document. A command run inside another's document takes this as a dep (`DoctorDeps.emit`). */
export type EmitJson = (doc: unknown) => void;

function stamped(doc: unknown): unknown {
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) return doc;
  return { v: SCHEMA_VERSION, ok: true, ...(doc as Record<string, unknown>) };
}

export function emitJson(doc: unknown): void {
  const out = stamped(doc);
  if (sink) {
    sink(out);
    return;
  }
  defaultStreams().out(`${JSON.stringify(out)}\n`);
}

/** A capturing `emit` and its array, for a caller running another command inside its own document: `restore`, whose
 * final gate is `doctor --json` but which still owes one document (audit 03 §5). Stamps as `emitJson` does. No global. */
export function collectJson(): { emit: EmitJson; docs: unknown[] } {
  const docs: unknown[] = [];
  return { emit: (doc) => docs.push(stamped(doc)), docs };
}

/** Runs `fn` with every `emitJson` collected rather than written. Tracker 1.22 moved `doctor` onto an injected `emit`
 * (`collectJson`); this is the fallback for a command with no such seam (only a `connect` test). Caveat: `sink` is
 * process-wide, so two commands emitting concurrently interleave: give the command an `emit` dep instead. `hush` drops
 * what the run says on stderr as well: a look whose caller reads the documents and says what matters itself. */
export async function captureJson<T>(fn: () => Promise<T>, opts: { hush?: boolean } = {}): Promise<[T, unknown[]]> {
  const docs: unknown[] = [];
  const before = { sink, hushed };
  sink = (doc) => docs.push(doc);
  hushed = hushed || opts.hush === true;
  try {
    return [await fn(), docs];
  } finally {
    ({ sink, hushed } = before);
  }
}

/** The `→ next command` lines, without the arrow. Both spellings: `asciify` folds `→` to `->`. */
export function hintsIn(message: string): string[] {
  return message
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("→") || line.startsWith("->"))
    .map((line) => line.replace(/^(→|->)/, "").trim());
}

export interface FailOptions {
  /** Machine-readable detail beside `error` in the document. */
  extra?: Record<string, unknown>;
  /** Exit code. 2: "the command was wrong", by default. */
  code?: number;
  /** How the stderr line is painted. Plain by default; the card ignores it. */
  role?: Role;
  /** The terminal the refusal is drawn for: the caller's, never the process's (plan §10b). */
  caps: Capabilities;
}

/** The CLI's one refusal: the message on stderr and, under `--json`, the same string as `error` with `→` lines as
 * `hints`; returns the exit code. There were five of these (03 §7), so whether a refusal carried `hints` depended on
 * which an author reached for. On an interactive coloured terminal the prose is drawn as the M6 error card (card.ts);
 * every other tier (pipe, `--json`, `--quiet`, NO_COLOR, `--ascii`) prints as `note`: that is what scripts read.
 * `--json` is the CALLER's argv, not the process's: a launcher-run `doctor --check <id> --json` drew a card on stderr
 * beside the document it captured. */
export function failJson(json: boolean, message: string, opts: FailOptions): number {
  const { caps } = opts;
  if (!json && caps.interactive && caps.color !== "none") {
    defaultStreams().err(`${errorCard(caps, cardFromMessage(message)).join("\n")}\n`);
  } else {
    note(message, opts.role, caps);
  }
  if (json) {
    const hints = hintsIn(message);
    emitJson({ ok: false, error: message, ...(hints.length > 0 ? { hints } : {}), ...opts.extra });
  }
  return opts.code ?? 2;
}

/** `failJson`, or the same refusal through a caller's `emit` seam. `checkup`
 * runs `status` and `backup` inside its own document, so a refusal there owes
 * a note plus ONE collected document: never a second write to stdout. Both
 * commands carried this closure byte for byte; one copy is what keeps the two
 * refusal shapes from drifting apart. */
export function refuseThrough(
  emit: EmitJson | undefined,
  json: boolean,
  caps: Capabilities,
  quiet: boolean,
): (message: string, opts?: Omit<FailOptions, "caps">) => number {
  return (message, opts = {}) => {
    if (emit === undefined) return failJson(json, message, { ...opts, caps });
    if (!quiet) note(message, undefined, caps);
    const hints = hintsIn(message);
    if (json) emit({ ok: false, error: message, ...(hints.length > 0 ? { hints } : {}), ...opts.extra });
    return opts.code ?? 2;
  };
}

/** Prose on stderr: the choke point every refusal passes through, which is why the ASCII fold lives here. */
export function note(msg: string, role: Role | undefined, caps: Capabilities): void {
  if (hushed) return;
  const text = fitNote(caps, asciify(caps, msg));
  defaultStreams().err(`${role ? paint(caps, text, role) : text}\n`);
}

/** A note's lines wrapped to the terminal width: a 60-column pty broke "this machine" as "mach/ine". A wrapped `→`
 * line hangs its tail under the command, not the arrow. Terminal only, and a line that fits comes back byte-identical. */
function fitNote(caps: Capabilities, text: string): string {
  if (!caps.interactive) return text;
  return text
    .split("\n")
    .flatMap((line) => {
      if (visibleWidth(line) <= caps.columns) return [line];
      const arrow = /^\s*(→|->) /.exec(line);
      return wrap(line, caps.columns, arrow ? arrow[1]!.length + 1 : 0);
    })
    .join("\n");
}

/** Help the operator ASKED for (`--help`): stdout, so `foxden logs --help | less` works. Usage for a mis-typed
 * command stays on `note` (stderr, exit 2). Folds to ASCII centrally: `foxden --help --ascii` shipped 12 `⇢`, 12 `, `,
 * 4 `→` and 3 `…` because top-level HELP reached stdout without `asciify`. Double folding is idempotent. */
export function help(msg: string, caps: Capabilities): void {
  defaultStreams().out(`${asciify(caps, msg)}\n`);
}

/** Help folded to the terminal's width (80 when unknown): a long line goes on under its description column, so the
 * columns stay readable (soft-launch test: fifteen commands' help ran past an 80-column terminal). */
export function foldHelp(text: string, columns: number): string {
  return text
    .split("\n")
    .flatMap((line) => {
      if (visibleWidth(line) <= columns) return [line];
      const lead = /^ */.exec(line)![0].length;
      // "  foxden update --dry-run       say what would change": the description starts after the first wide gap.
      const gap = /^ *\S.*?\S( {2,})\S/.exec(line);
      const column = gap ? gap.index + gap[0].length - 1 : lead;
      const indent = column - lead < columns - lead - 20 ? column - lead : 0;
      return wrap(line, columns, indent);
    })
    .join("\n");
}
