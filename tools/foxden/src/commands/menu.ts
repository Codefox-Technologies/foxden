/**
 * The launcher for bare `foxden`: banner, context lines, `nav.ts`'s doors; a
 * pick returns the command name to `main`. State shapes the doors (PRD §7
 * steps 0-1): blocked rows greyed, not hidden. Probes stay dumb (a file, a
 * `.env`): network or Docker would make the greeting wait (§9.8 rule 3).
 * Screens are `@clack/core` selects drawn here: clack's `select` has no seam
 * for `/` `?` `q`. Non-interactive stdout gets help instead.
 */
import { SelectPrompt, type AutocompletePrompt } from "@clack/core";
import { autocomplete } from "@clack/prompts";
import type { Readable, Writable } from "node:stream";
import type { Capabilities, Env } from "../term/capabilities.ts";
import { defaultStreams } from "../term/streams.ts";
import type { FsPort } from "../ports/fs.ts";
import { readCredentials } from "../auth/credentials.ts";
import { readConnection, savedAge } from "../connection.ts";
import { bannerTheme, compactBanner, playBanner, type BannerBox } from "../term/banner.ts";
import { claimCursor } from "../term/cursor.ts";
import { accessoryFor, applyAccessory } from "../fox/accessory.ts";
import { emitFox, type Theme } from "../fox/emit.ts";
import { FOX_STANDARD_DARK, FOX_STANDARD_LIGHT } from "../fox/fox.data.ts";
import { closeEyes, foxBlinkBlock, foxBlock, foxGestures, foxGlanceBlock } from "../fox/index.ts";
import { errorBlock, playFrames, sleepingBreath, type Player } from "../fox/state.ts";
import { readLastVerdict, type DoctorSummary, type StatusSummary } from "../last-verdict.ts";
import { warnCard } from "../term/card.ts";
import { collectJson, type EmitJson } from "../term/json.ts";
import { statusLine } from "../term/live.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { dispatchFix, fixGuards, runnableFixes, type RunnableFix } from "./fixit.ts";
import type { CheckResult } from "./doctor/checks.ts";
import { changedLines, paintLines, startBlinking, type Blinker } from "../term/blinker.ts";
import { queryCursorRow } from "../term/cursor-position.ts";
import { MOTION, motion } from "../term/motion.ts";
import { clackAsk } from "../term/ask.ts";
import { armKeyWait, waitForKey } from "../term/pause.ts";
import { asciify, columns, dot, paint, symbol, truncate, visibleWidth } from "../term/render.ts";
import { optedInLocal } from "./laptop.ts";
import {
  FIX_EDGE,
  FIX_ROW,
  HUBS,
  NAV_KEYS,
  breadcrumb,
  homeLine,
  hubFor,
  hubReason,
  hubRows,
  keyLegend,
  keyTable,
  leafFor,
  leaves,
  nextStep,
  rootRows,
  type Hub,
  type MenuState,
  type Row,
  type Verdicts,
} from "./nav.ts";

export type { MenuState, Verdicts } from "./nav.ts";

/** Is this machine the box it would operate? Linux alone is not (audit 20.F3).
 * One predicate, shared with `refuseOnLaptop`. */
export function localIsServer(platform: string, env: Record<string, string | undefined>): boolean {
  return platform === "linux" && optedInLocal(env);
}

/** Lines above the menu: who, where, last-verdict recap (cut to width). */
export function contextLines(caps: Capabilities, state: MenuState): string[] {
  // Dots behind `caps.unicode`, prose through `asciify`: both reached a
  // `TERM=dumb` terminal as-is.
  const on = paint(caps, caps.unicode ? "●" : "*", "ok");
  const off = paint(caps, caps.unicode ? "○" : "o", "dim");
  const dim = (t: string) => paint(caps, asciify(caps, t), "dim");

  const account = state.signedIn
    ? on + dim(" signed in as ") + paint(caps, state.signedIn, "accent")
    : off + dim(" not signed in");

  let box: string;
  if (state.host) {
    const where = paint(caps, state.host, "accent");
    box =
      state.installed === true
        ? on + dim(" connected to ") + where + dim("; the suite is installed there")
        : state.installed === false
          ? on + dim(" connected to ") + where + dim("; nothing installed there yet")
          : on + dim(" connected to ") + where;
  } else if (!state.localIsServer) {
    // One 80-column line (audit 12 §N6: was 96); `hubRows`' connect row says
    // the rest. Only "no box named": 20.F3: "not a Linux server" is false on
    // a Linux workstation.
    box = off + dim(" no box connected, and this machine is not assumed to be one");
  } else {
    box =
      state.installed === true
        ? on + dim(" the suite is installed on this box")
        : state.installed === false
          ? off + dim(" nothing installed on this box yet")
          : off + dim(" this box");
  }
  const lines = ["  " + account, "  " + box];
  const home = homeLine(state);
  if (home) lines.push("  " + dim(truncate(asciify(caps, home), Math.max(10, caps.columns - 2), caps.unicode ? "…" : "...")));
  return lines;
}

export interface Screen {
  hub: Hub | null;
  title: string;
  reason: string | null;
  rows: Row[];
  initial: string;
  /** The row the state says to take next, tagged `recommended` so it still
   * reads as the answer once the cursor has moved off it. Absent when the
   * cursor only fell on the first row that can run. */
  recommended?: string;
}

/** The root; cursor on the fix row when the cache earned one at check. */
export function rootScreen(state: MenuState): Screen {
  const rows = rootRows(state);
  const step = nextStep(state).hub;
  const initial = step === "check" && rows[0]!.value === FIX_ROW ? FIX_ROW : step;
  return { hub: null, title: "foxden", reason: null, rows, initial, recommended: initial };
}

/** A hub, its cursor on the state's next step when it lives here, else the first row that can run. */
export function hubScreen(caps: Capabilities, hub: Hub, state: MenuState): Screen {
  const rows = hubRows(hub, state);
  const step = nextStep(state);
  const marked = step.hub === hub.id ? rows.find((r) => r.value === step.leaf && !r.disabled) : undefined;
  const initial = (marked ?? rows.find((r) => !r.disabled) ?? rows[0]!).value;
  return {
    hub,
    title: breadcrumb(caps, hub.id),
    reason: hubReason(hub, state),
    rows,
    initial,
    ...(marked ? { recommended: marked.value } : {}),
  };
}

/** Every glyph, chosen once behind `caps.unicode` (`term/render.ts`). */
function glyphs(caps: Capabilities) {
  return caps.unicode
    ? { head: "◆", bar: "│", end: "└", cursor: "▸" }
    : { head: ">", bar: "|", end: "+", cursor: ">" };
}

/** One screen's frame: pure, so a test reads it. Submitted = dim title only. */
export function renderScreen(caps: Capabilities, screen: Screen, cursor: number, state: string): string {
  const g = glyphs(caps);
  const dim = (t: string) => paint(caps, t, "dim");
  if (state === "cancel") return "";
  if (state === "submit") return dim(`${g.head}  ${screen.title}`);
  // Hints/reasons carry no `Capabilities`: fold here, at the render boundary.
  const fold = (t: string) => asciify(caps, t);
  const head =
    `${paint(caps, g.head, "accent")}  ${paint(caps, screen.title, "accent")}` +
    (screen.reason ? dim(fold(`: ${screen.reason}`)) : "");
  const labelWidth = Math.max(...screen.rows.map((r) => visibleWidth(r.label)));
  // Gutter, cursor and two gaps come off the hint width: a wrapped row
  // desyncs clack's frame diff.
  const hintWidth = Math.max(10, caps.columns - (labelWidth + 8));
  const lines = screen.rows.map((row, i) => {
    const here = i === cursor;
    const label = fold(row.label).padEnd(labelWidth);
    // Leads the hint: at 80 columns the hint is cut from the right, and this is the half that saves the thinking.
    // A hint that already opens "start here" says the same thing in its own words.
    const tag = row.value === screen.recommended && !row.disabled && !row.hint.startsWith("start here");
    const tagged = tag ? `recommended${row.hint ? ` ${dot(caps)} ${row.hint}` : ""}` : row.hint;
    const hint = tagged ? truncate(fold(tagged), hintWidth, caps.unicode ? "…" : "...") : "";
    const body = row.disabled
      ? dim(`${label}  ${hint}`)
      : here
        ? `${paint(caps, label, "accent")}  ${dim(hint)}`
        : `${label}  ${dim(hint)}`;
    return `${dim(g.bar)}  ${here ? paint(caps, g.cursor, "accent") : " "} ${body}`.trimEnd();
  });
  return [head, ...lines, `${dim(g.end)}  ${dim(keyLegend(caps, screen.hub === null))}`].join("\n");
}

export function keysOverlay(caps: Capabilities): string {
  const rows = keyTable(caps).map(([key, what]): [string, string] => [paint(caps, key, "accent"), paint(caps, what, "dim")]);
  return columns(rows).map((line) => "  " + line).join("\n");
}

export type Answer =
  | { kind: "pick"; value: string }
  | { kind: "key"; key: string }
  | { kind: "esc" }
  | { kind: "interrupt" };

/** A row value, a `NAV_KEYS` key or `"esc"`, or a symbol for ^C. */
export type SelectAnswer = string | symbol;

export interface MenuDeps {
  /** Test seam; `onKey` hears every keypress (wakes the fox). */
  select?: (opts: { message: string; options: ReadonlyArray<Row>; onKey?: () => void }) => Promise<SelectAnswer>;
  autocomplete?: (opts: { message: string; options: ReadonlyArray<{ value: string; label: string; hint: string }> }) => Promise<SelectAnswer>;
  /** Test seam: "any key" under `?`; null = ^C. */
  waitKey?: () => Promise<{ key: string } | null>;
  /** Test seam: intro-skip wait; armed by default only on the owned screen. */
  skipIntro?: () => { promise: Promise<{ key: string } | null>; cancel(): void };
  /** Test seam: age of the saved connection (file, never the net). */
  probeConnection?: () => Promise<string | null>;
  /** Where a command was picked from; enter returns there. */
  onPick?: (origin: string | null) => void;
  /** The words typed into the palette that matched no row, handed to `foxden ask`. */
  onAsk?: (query: string) => void;
  sleep?: (ms: number) => Promise<void>;
  /** Test seam: install probe; null = could not tell. */
  probeInstalled?: () => Promise<boolean | null>;
  /** Test seam: signed-in email, from the credentials file, never the network. */
  probeSignedIn?: () => Promise<string | null>;
  /** Test seam: last-verdict cache, off THIS machine's disk. */
  probeVerdicts?: () => Promise<Verdicts>;
  setTimeoutImpl?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutImpl?: (h: ReturnType<typeof setTimeout>) => void;
  /** Overrides `caps.platform`: can this machine be the box. */
  platform?: string;
  /** Overrides the run's `env` for the local opt-in. */
  env?: Env;
  write?: (s: string) => void;
  /** Terminal height for the ambient-blink guard; default `caps.rows`. */
  rows?: number;
  startBlinking?: typeof startBlinking;
  /** The box the launcher is driving (`--host` or the saved connection). */
  host?: string | null;
  /** Later turns: re-ask with context line and menu only, no clear/mark/anim. */
  bare?: boolean;
  /** Test seam: cursor row before the banner; null = terminal did not say. */
  cursorRow?: () => Promise<number | null>;
  /** Launcher owns the screen (alt buffer): every turn draws from row 1, so the
   * mark's row is known without asking the terminal. */
  screen?: boolean;
  /** Open this hub instead of the root: a hub id, or the command that ran. */
  backTo?: string | null;
  io?: { input?: Readable; output?: Writable };
}

/** Lines besides mark and rows: banner tail 5, context+blank 3, title/footer 2,
 * prompt 1, slack 3. One row wrong scrolls the mark away. */
const CHROME_LINES = 14;

/** Shortest terminal that holds the launcher still at `screenRows`; under it
 * the mark's row goes stale and the blink must not run. */
export function ambientBlinkFits(foxHeight: number, rows: number, screenRows: number): boolean {
  return rows >= foxHeight + CHROME_LINES + screenRows;
}

/** Does any install dir hold a `.env`? The operate commands' own probe; never
 * throws: unreadable disk or dropped SSH means "don't claim". */
export async function probeInstalled(fs: FsPort): Promise<boolean | null> {
  try {
    const { installedProducts } = await import("./resolve-product.ts");
    const { readInstallRecord } = await import("../install-record.ts");
    // The record read once and threaded through: without it every product's
    // `locateInstall` reads it again: 12 extra remote ops per menu turn, and
    // the launcher asks this every time it comes back from a command.
    return (await installedProducts(fs, await readInstallRecord(fs))).length > 0;
  } catch {
    return null;
  }
}

/** Signed-in email, or null. Past its advisory expiry reads as signed out:
 * don't greet with a login the next command refuses. */
export async function probeSignedIn(
  fs: FsPort,
  env: Record<string, string | undefined>,
  caps: Capabilities,
  now: () => number = Date.now,
): Promise<string | null> {
  try {
    const creds = await readCredentials(fs, env, caps);
    if (!creds) return null;
    if (creds.expiresAt && Date.parse(creds.expiresAt) < now()) return null;
    return creds.email || "(signed in)";
  } catch {
    return null;
  }
}

/** What `doctor` and `status` last said about `host`, off this machine's cache.
 * `summary.product` is a manifest id on disk, a name on screen (`recall` →
 * `Arctic`), swapped here at the one read; unknown ids pass. Never throws. */
export async function probeVerdicts(fs: FsPort, env: Record<string, string | undefined>, caps: Capabilities, host: string | null): Promise<Verdicts> {
  const none: Verdicts = { doctor: null, status: null };
  try {
    const [doctor, status] = await Promise.all([readLastVerdict(fs, env, caps, host, "doctor"), readLastVerdict(fs, env, caps, host, "status")]);
    // `readLastVerdict` shapes the summary by command; the type says only one of two.
    const out: Verdicts = {
      doctor: doctor ? { summary: doctor.verdict.summary as DoctorSummary, ageMs: doctor.ageMs } : null,
      status: status ? { summary: status.verdict.summary as StatusSummary, ageMs: status.ageMs } : null,
    };
    if (out.status) {
      const { loadManifest, manifestIds } = await import("../manifest/load.ts");
      const id = out.status.summary.product;
      if (manifestIds().includes(id)) out.status.summary.product = loadManifest(id).name;
    }
    return out;
  } catch {
    return none;
  }
}

/** The mark wearing `command`'s tool, open and shut: the blinker repaints
 * differing lines, so a plain shut frame would strip the hat for a blink. */
export function wornMark(caps: Capabilities, theme: Theme, command: string): { open: string; shut: string } | null {
  const accessory = accessoryFor(command);
  if (!accessory || !caps.fox || caps.color === "none") return null;
  const grid = applyAccessory(theme === "dark" ? FOX_STANDARD_DARK : FOX_STANDARD_LIGHT, accessory);
  return {
    open: emitFox(grid, { color: caps.color, theme }),
    shut: emitFox(closeEyes(grid), { color: caps.color, theme }),
  };
}

/** Rows the pause needs besides the mark: 5 + 3 + four of output. */
const PAUSE_FOX_ROOM = 12;

/** The error recoat (`fox/state.ts`) at a failed pause, static. "" on success,
 * cancel, fox off, or a terminal too short for mark AND card (a 16-row fox at
 * 24 rows pushed the reason off the top). `rows` 0 = unknown. */
export function pauseFox(caps: Capabilities, theme: Theme, code: number, rows = 0): string {
  if (code === 0 || code === 130) return "";
  const fox = errorBlock(caps, theme);
  if (!fox) return "";
  if (rows > 0 && rows < fox.split("\n").length + PAUSE_FOX_ROOM) return "";
  return fox;
}

interface LiveMarkDeps {
  write: (s: string) => void;
  setTimeoutImpl: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutImpl: (h: ReturnType<typeof setTimeout>) => void;
  startBlinking: typeof startBlinking;
}

/** The mark while a screen waits: blinking, then asleep after
 * `MOTION.sleepAfterMs`. `stop()` before anything else takes the screen. */
function liveMark(
  frames: { open: string; shut: string; glances?: readonly string[]; twitches?: readonly string[]; breath: readonly { block: string; holdMs: number }[] },
  row: number,
  deps: LiveMarkDeps,
): { key(): void; stop(): void } {
  const blink = (): Blinker =>
    deps.startBlinking(
      { open: frames.open, shut: frames.shut, glances: frames.glances, twitches: frames.twitches, row },
      { write: deps.write, setTimeoutImpl: deps.setTimeoutImpl, clearTimeoutImpl: deps.clearTimeoutImpl },
    );
  let blinker = blink();
  let sleeper: Player | null = null;
  let stopped = false;
  const sleep = (): void => {
    if (stopped) return;
    blinker.stop();
    sleeper = playFrames(frames.breath, {
      open: frames.open,
      row,
      write: deps.write,
      setTimeoutImpl: deps.setTimeoutImpl,
      clearTimeoutImpl: deps.clearTimeoutImpl,
    });
  };
  let timer = deps.setTimeoutImpl(sleep, MOTION.sleepAfterMs);
  return {
    key() {
      if (stopped) return;
      deps.clearTimeoutImpl(timer);
      if (sleeper) {
        sleeper.stop();
        sleeper = null;
        blinker = blink();
      }
      timer = deps.setTimeoutImpl(sleep, MOTION.sleepAfterMs);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      deps.clearTimeoutImpl(timer);
      sleeper?.stop();
      blinker.stop();
    },
  };
}

/** ^C, as distinct from quit/`q`/esc at the root: 130 vs 0. */
export const CANCELLED: unique symbol = Symbol("foxden.menu.cancelled");

function navKey(char: string | undefined, atRoot: boolean): string | null {
  const hit = NAV_KEYS.find((k) => k.key === char && (atRoot || !k.atRoot));
  return hit ? hit.key : null;
}

/** A `@clack/core` select whose keys we hear. Esc and ^C are both clack's
 * cancel; the `key` event fires first, saying which. A `NAV_KEYS` key cancels
 * the prompt ourselves, remembering the key. */
function selectScreen(
  caps: Capabilities,
  screen: Screen,
  io: { input?: Readable; output?: Writable },
  onKey?: () => void,
): Promise<SelectAnswer> {
  let pending: SelectAnswer | null = null;
  const prompt = new SelectPrompt<Row>({
    options: screen.rows,
    initialValue: screen.initial,
    input: io.input,
    output: io.output,
    render(this: Omit<SelectPrompt<Row>, "prompt">) {
      return renderScreen(caps, screen, this.cursor, this.state);
    },
  });
  prompt.on("key", (char, info) => {
    onKey?.();
    if (info?.name === "escape") pending = "esc";
    else if (info?.sequence === "\x03" || (info?.ctrl && info.name === "c")) pending = CANCELLED;
    else {
      const key = navKey(char, screen.hub === null);
      if (key) {
        pending = key;
        prompt.state = "cancel";
      }
    }
  });
  return prompt.prompt().then((value) => (typeof value === "symbol" ? (pending ?? CANCELLED) : (value as string)));
}

export interface PaletteOption {
  value: string;
  label: string;
  hint: string;
}

/** Command word and label only, never the hint: clack's default filter read
 * hints too, so `vers` matched connect and ran the wrong command. */
export function paletteMatch(search: string, option: { value: string; label?: string | undefined }): boolean {
  const q = search.trim().toLowerCase();
  if (q === "") return true;
  return option.value.toLowerCase().includes(q) || (option.label ?? "").toLowerCase().includes(q);
}

/** Ranks only (`paletteMatch` filters): prefix matches first, rest in hub order. */
export function rankPalette<T extends Pick<PaletteOption, "value">>(search: string, options: ReadonlyArray<T>): T[] {
  const q = search.trim().toLowerCase();
  if (q === "") return [...options];
  const leads = (o: T): boolean => o.value.toLowerCase().startsWith(q);
  return [...options.filter(leads), ...options.filter((o) => !leads(o))];
}

/** The value prefix of the palette's one free-text row. No command word contains a colon. */
export const ASK_ROW = "ask:";

/** What the palette lists for a search: the ranked matches, or, when nothing matches, the one row that hands the
 * typed words to `foxden ask`. Not a new door: it is the existing command, reached from where the words were typed. */
export function paletteRows(search: string, options: ReadonlyArray<PaletteOption>): PaletteOption[] {
  const q = search.trim();
  const hits = rankPalette(q, options.filter((o) => paletteMatch(q, o)));
  if (hits.length > 0 || q === "") return hits;
  return [{ value: ASK_ROW + q, label: `ask foxden: ${q}`, hint: "plan it from your own words" }];
}

/** clack's autocomplete, ranked by `rankPalette`, matched by `paletteMatch`.
 * Its cancel symbol covers esc and ^C alike, so keys are heard on the input
 * too: "closed" is not "leave". */
function paletteAutocomplete(
  opts: { message: string; options: ReadonlyArray<PaletteOption> },
  io: { input?: Readable; output?: Writable },
): Promise<SelectAnswer> {
  const input = io.input ?? defaultStreams().stdin;
  let interrupted = false;
  const onKey = (_c: string | undefined, info: { sequence?: string; ctrl?: boolean; name?: string } | undefined): void => {
    if (info?.sequence === "\x03" || (info?.ctrl && info.name === "c")) interrupted = true;
  };
  input.on("keypress", onKey);
  const entries: PaletteOption[] = opts.options.map((o) => ({ value: o.value, label: o.label, hint: o.hint }));
  return autocomplete<string>({
    message: opts.message,
    options: function (this: Pick<AutocompletePrompt<PaletteOption>, "userInput">) {
      return paletteRows(this.userInput, entries);
    },
    filter: (search, option) => option.value.startsWith(ASK_ROW) || paletteMatch(search, option),
    ...(io.input ? { input: io.input } : {}),
    ...(io.output ? { output: io.output } : {}),
  })
    .then((value) => (typeof value === "symbol" ? (interrupted ? CANCELLED : "esc") : value))
    .finally(() => input.off("keypress", onKey));
}

function readAnswer(answer: SelectAnswer, atRoot: boolean): Answer {
  if (typeof answer === "symbol") return { kind: "interrupt" };
  if (answer === "esc") return { kind: "esc" };
  const key = navKey(answer, atRoot);
  if (key) return { kind: "key", key };
  return { kind: "pick", value: answer };
}

/** Banner, then the doors until a pick. Returns the name, `null` for quit,
 * `CANCELLED` for ^C. */
export async function chooseCommand(
  caps: Capabilities,
  version: string,
  argv: string[],
  env: Record<string, string | undefined>,
  deps: MenuDeps = {},
): Promise<string | null | typeof CANCELLED> {
  const theme = bannerTheme(argv, env);
  const bare = deps.bare === true;
  // `bare` = intro already played: suppresses the banner animation, not the
  // mark's ambient life.
  const moving = motion(caps, argv, env);
  const animate = !bare && moving;
  const write = deps.write ?? defaultStreams().out;
  const io = deps.io ?? {};

  // The mark blinks only where it stays drawn: needs its absolute row (asked of
  // the terminal, never forced by clearing) and rows below, both before printing.
  const rows = deps.rows ?? caps.rows ?? 0;
  const foxHeight = foxBlock(caps, theme).split("\n").length;
  const screen = deps.screen === true;
  if (screen) write("\x1b[2J\x1b[H");
  // The mark lives only on the first screen of a run: every later one is the compact header, so the fox never
  // costs a redraw again.
  const wantsAmbient = !bare && moving && caps.fox;
  const startRow = screen ? 1 : wantsAmbient ? await (deps.cursorRow ?? queryCursorRow)() : null;
  const rowsBelow = startRow === null ? 0 : rows - startRow + 1;

  const isServer = localIsServer(deps.platform ?? caps.platform, deps.env ?? env);
  const host = deps.host ?? null;
  // Which box the banner's last line is about.
  const box: BannerBox = host ? "named" : isServer ? "this" : "none";

  // Probe while the banner plays: the greeting never waits on disk.
  const probing = deps.probeInstalled
    ? deps.probeInstalled()
    : import("../ports/fs.ts").then(({ RealFs }) => probeInstalled(new RealFs()));
  const signing = deps.probeSignedIn
    ? deps.probeSignedIn()
    : import("../ports/fs.ts").then(({ RealFs }) => probeSignedIn(new RealFs(), env, caps));
  // The cache is this machine's, whichever box is connected (last-verdict.ts).
  const recalling = deps.probeVerdicts
    ? deps.probeVerdicts()
    : import("../ports/fs.ts").then(({ RealFs }) => probeVerdicts(new RealFs(), env, caps, host));
  const pointing = deps.probeConnection
    ? deps.probeConnection()
    : import("../ports/fs.ts").then(({ RealFs }) => probeConnection(new RealFs(), env, caps, host));
  // A key skips the intro (§2 rule 3). Owned screen only (`armKeyWait` on a
  // pipe answers at once); via the pause's seam so stdin drains first.
  const skip =
    deps.skipIntro ??
    (screen && animate
      ? () => armKeyWait("", "any", { write: () => {}, ...(io.input ? { stdin: io.input as NodeJS.ReadStream } : {}) })
      : undefined);
  // Owned screen: mark drawn every turn. Shared: a later turn sits under the
  // last output, with a rule marking where the launcher resumed.
  if (bare && screen) write(compactBanner(caps, version) + "\n\n");
  const played =
    bare
      ? { foxRow: 0, interrupted: false }
      : await playBanner(caps, theme, version, {
          animate,
          sleep: deps.sleep,
          write: deps.write,
          startRow: wantsAmbient && startRow !== null ? startRow : null,
          rows,
          box,
          // The ambient blinker takes the mark as soon as the menu draws, so
          // the intro's own blink would be the same gesture twice: the second
          // one costing 310 ms in front of the prompt. Only a run without
          // ambient life keeps it.
          blink: !(wantsAmbient && startRow !== null),
          ...(skip ? { skip } : {}),
        });
  // ^C at the intro is ^C at the menu: 130.
  if (played.interrupted) return CANCELLED;
  const installed = await probing;
  const signedIn = await signing;
  const verdicts = await recalling;
  const connectedAgo = await pointing;
  if (bare && !screen) write("\n" + bareRule(caps) + "\n");

  const state: MenuState = {
    installed,
    signedIn,
    host,
    connectedAgo,
    localIsServer: isServer,
    verdicts,
  };
  const context = (): void => {
    for (const line of contextLines(caps, state)) write(line + "\n");
    write("\n");
  };
  context();

  const palette = deps.autocomplete ?? ((opts) => paletteAutocomplete(opts, io));
  const anyKey = deps.waitKey ?? (() => waitForKey("", "any"));

  // Each screen leaves a trail (title + clack's newline); the mark stays above.
  let trail = 0;
  // What the mark's rows hold: plain until a hub dresses it; repainted only
  // where safe (`ambient`), a lingering hat beats eyes on a row.
  const plain = foxBlock(caps, theme);
  let shown = plain;
  // Owned screen: every transition clears and redraws from row 1, else trails
  // stack until one `?` scrolls the fox off at 24 rows. A full clear is not an
  // in-place repaint, so it is allowed under --no-anim; the mark stays at
  // 1 + offset, keeping the blink's address true.
  // Past the first screen the mark is gone: one line of header, the context, the door, nothing to animate.
  let foxDrawn = true;
  const redraw = (): void => {
    write("\x1b[2J\x1b[H");
    write(compactBanner(caps, version) + "\n\n");
    context();
    trail = 0;
    shown = plain;
    foxDrawn = false;
  };
  const clock = {
    setTimeoutImpl: deps.setTimeoutImpl ?? ((fn: () => void, ms: number) => setTimeout(fn, ms)),
    clearTimeoutImpl: deps.clearTimeoutImpl ?? ((h: ReturnType<typeof setTimeout>) => clearTimeout(h)),
  };
  const show = async (next: Screen): Promise<Answer> => {
    // Chrome arithmetic uses this screen's rows, not a flat list's.
    const ambient = foxDrawn && wantsAmbient && startRow !== null && ambientBlinkFits(foxHeight, rowsBelow, next.rows.length + trail);
    let life: { key(): void; stop(): void } | null = null;
    if (ambient) {
      // The hub's tool goes on (or off) before the screen is drawn.
      const worn = next.hub?.wears ? wornMark(caps, theme, next.hub.wears) : null;
      const open = worn?.open ?? plain;
      if (open !== shown) {
        const lines = open.split("\n");
        paintLines(write, played.foxRow, changedLines(shown.split("\n"), [lines]), lines);
        shown = open;
      }
      life = liveMark(
        worn
          ? { open: worn.open, shut: worn.shut, breath: sleepingBreath(caps, theme) }
          : {
              open: plain,
              shut: foxBlinkBlock(caps, theme),
              glances: [foxGlanceBlock(caps, theme, -1), foxGlanceBlock(caps, theme, 1)],
              twitches: foxGestures(caps, theme)?.twitches,
              breath: sleepingBreath(caps, theme),
            },
        played.foxRow,
        { write, startBlinking: deps.startBlinking ?? startBlinking, ...clock },
      );
    }
    const onKey = (): void => life?.key();
    let answer: SelectAnswer;
    try {
      answer = deps.select
        ? await deps.select({ message: next.title, options: next.rows, onKey })
        : await selectScreen(caps, next, io, onKey);
    } finally {
      life?.stop();
    }
    trail += 2;
    return readAnswer(answer, next.hub === null);
  };

  const dispatch = (command: string, origin: string | null): string => {
    deps.onPick?.(origin);
    handOver(caps, command, write, host);
    return command;
  };

  let at: Hub | null = deps.backTo
    ? (HUBS.find((h) => h.id === deps.backTo || h.leaves.some((l) => l.command === deps.backTo)) ?? null)
    : null;
  let first = true;
  for (;;) {
    if (screen && !first) redraw();
    first = false;
    const answer = await show(at ? hubScreen(caps, at, state) : rootScreen(state));
    switch (answer.kind) {
      case "interrupt":
        return CANCELLED;
      case "esc":
        if (!at) return null;
        at = null;
        continue;
      case "key": {
        if (answer.key === "q") return null;
        if (answer.key === "?") {
          // Its own screen; cursor hidden (it used to sit at column 0).
          const showCursor = claimCursor(write);
          write("\n" + keysOverlay(caps) + "\n\n  " + paint(caps, "any key to go back", "dim") + "\n");
          trail += keyTable(caps).length + 4;
          const key = await anyKey();
          showCursor();
          if (key === null) return CANCELLED;
          continue;
        }
        // `/`: the palette over every leaf, esc back. Only rows the hubs
        // would let the operator pick: greyed is not an answer.
        // Commands kept off the doors (doctor, status, version…) are still one jump away.
        const offered = leaves().filter((l) => {
          const hub = hubFor(l.command);
          if (hub === null) return false;
          if (!l.inMenu) return !l.onBox || state.host !== null || state.localIsServer;
          return hubRows(hub, state).some((r) => r.value === l.command && !r.disabled);
        });
        const picked = await palette({
          message: "jump to",
          options: offered.map((l) => ({ value: l.command, label: l.command, hint: l.hint })),
        });
        trail += 2;
        if (typeof picked === "symbol") return CANCELLED;
        if (picked.startsWith(ASK_ROW) && picked.length > ASK_ROW.length) {
          deps.onAsk?.(picked.slice(ASK_ROW.length));
          return dispatch("ask", at?.id ?? null);
        }
        // A jump remembers its origin, so enter at the pause returns here,
        // not to the command's own hub.
        if (offered.some((l) => l.command === picked)) return dispatch(picked, at?.id ?? null);
        continue;
      }
      case "pick": {
        if (answer.value === "quit") return null;
        if (answer.value === "back") {
          at = null;
          continue;
        }
        // The fix row runs doctor, whose pause offers `f`: the walk through what it found.
        if (!at && answer.value === FIX_ROW) return dispatch("doctor", null);
        const door = at ? undefined : HUBS.find((h) => h.id === answer.value);
        if (door) {
          at = door;
          continue;
        }
        // A hub's own row, or at the root a command named outright. Greyed: or not on this door at all, is not
        // an answer.
        const row = at ? hubRows(at, state).find((r) => r.value === answer.value) : undefined;
        if (at ? row !== undefined && !row.disabled : leafFor(answer.value) !== null) return dispatch(answer.value, at?.id ?? null);
        continue;
      }
    }
  }
}

/** Age of the saved connection in `savedAge`'s words, null when `host` is not
 * the saved box. Never throws. */
export async function probeConnection(fs: FsPort, env: Record<string, string | undefined>, caps: Capabilities, host: string | null): Promise<string | null> {
  if (!host) return null;
  try {
    const saved = await readConnection(fs, env, caps);
    if (!saved || saved.host !== host) return null;
    return savedAge(saved.connectedAt, new Date()).words;
  } catch {
    return null;
  }
}

/** The rule between the last output and the menu. */
export function bareRule(caps: Capabilities): string {
  return "  " + paint(caps, (caps.unicode ? "─" : "-").repeat(48), "dim");
}

/** Hand-over beat: one line naming the command and box, output below. Nothing
 * here clears or moves the cursor: it used to, filling scrollback with blanks. */
export function handOver(
  caps: Capabilities,
  command: string,
  write: (s: string) => void,
  host: string | null = null,
): void {
  const accessory = accessoryFor(command);
  if (!accessory) return;
  // Captions say "this box"; on a connected VPS that is the wrong box.
  const caption = host ? accessory.caption.replace("this box", host) : accessory.caption;
  const glyph = caps.unicode ? "◆" : "*";
  write("\n  " + paint(caps, `${glyph} ${command}`, "accent") + paint(caps, `: ${caption}`, "dim") + "\n\n");
}

/** Verdict and duration once a command returns, so a silent one leaves a trace. */
export function outcomeLine(caps: Capabilities, command: string, code: number, elapsedMs: number): string {
  const took = elapsedMs >= 1000 ? `${(elapsedMs / 1000).toFixed(1)}s` : `${elapsedMs}ms`;
  const dot = caps.unicode ? "·" : "-";
  const time = paint(caps, ` ${dot} ${took}`, "dim");
  if (code === 0) return "  " + paint(caps, `${symbol(caps, "ok")} ${command}`, "ok") + time;
  if (code === 130) return "  " + paint(caps, `${dot} ${command} cancelled`, "dim");
  const why = code === 2 ? "refused" : code === 3 ? "box not ready" : "failed";
  return "  " + paint(caps, `${symbol(caps, "fail")} ${command} ${why} (exit ${code})`, "error") + time;
}

/** The pause block: outcome line, blank, edges (enter to its hub, `nextEdges`,
 * esc to root, ^C out). The `f` edge is drawn AND accepted only per `fixArmed`. */
export function pauseBlock(
  caps: Capabilities,
  command: string,
  code: number,
  elapsedMs: number,
  fixArmed = false,
  /** Where enter goes: hub id, null = root (palette pick), undefined = own hub. */
  backTo?: string | null,
): { text: string; accepted: string[] } {
  const leaf = leafFor(command);
  const hub = HUBS.find((h) => h.leaves.some((l) => l.command === command));
  const own = (leaf?.nextEdges ?? []).filter((e) => e !== FIX_EDGE || fixArmed);
  const home = backTo === null;
  const edges: Array<[string, string]> = [["enter", home ? "back to the menu" : `back to ${backTo ?? hub?.id ?? "the menu"}`]];
  for (const edge of own) edges.push([edge.key, edge.label]);
  // With enter already going to the root, an esc saying the same is noise.
  if (!home) edges.push(["esc", "back to the menu"]);
  edges.push(["^C", "leave foxden"]);
  const line = edges.map(([key, what]) => `${key}: ${what}`).join("   ");
  return {
    text: outcomeLine(caps, command, code, elapsedMs) + "\n\n  " + paint(caps, line, "dim"),
    accepted: ["enter", "esc", ...own.map((e) => e.key)],
  };
}

// The fix-it loop (plan §5): the `f` edge at doctor's pause.

/** Most cached ids the loop offers. */
export const FIX_IDS_MAX = 8;

/** Check-id shape (`checks.ts`, kebab-case). Cached ids come off disk and become
 * argv (`--check <id>`): unvalidated, `--host x` would retarget the run. */
const CHECK_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Ids doctor last flagged, failures first, capped; the cache has no fix info. */
export function fixIds(summary: DoctorSummary): string[] {
  return [...summary.failing, ...summary.warning].slice(0, FIX_IDS_MAX);
}

/** Whether doctor's pause offers `f`: doctor returned 0 or 1 (refusal/cancel
 * leaves a stale cache), no `fixGuards` reason, cache names a row. "Connected"
 * is nav.ts's `hasBox` sense: host alone missed a self-operating Linux box. */
export function fixArmed(
  caps: Capabilities,
  ctx: { command: string; code: number; yes: boolean; host: string | null; localIsServer?: boolean; ids: readonly string[] },
): boolean {
  if (ctx.command !== "doctor" || (ctx.code !== 0 && ctx.code !== 1)) return false;
  if (fixGuards(caps, { yes: ctx.yes, connected: ctx.host !== null || ctx.localIsServer === true }) !== null) return false;
  return ctx.ids.length > 0;
}

/** Doctor's `--json` `checks[]`: read as data even though we just built them. */
export function checksIn(doc: unknown): CheckResult[] {
  if (!doc || typeof doc !== "object") return [];
  const checks = (doc as { checks?: unknown }).checks;
  if (!Array.isArray(checks)) return [];
  const rows: CheckResult[] = [];
  for (const raw of checks) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.observed !== "string") continue;
    if (r.status !== "pass" && r.status !== "warn" && r.status !== "fail") continue;
    const row: CheckResult = { id: r.id, status: r.status, observed: r.observed };
    if (typeof r.fix === "string") row.fix = r.fix;
    const fixCommand = r.fixCommand as { argv?: unknown } | undefined;
    if (fixCommand && Array.isArray(fixCommand.argv) && fixCommand.argv.every((w) => typeof w === "string")) {
      row.fixCommand = { argv: fixCommand.argv as string[], idempotent: true };
    }
    rows.push(row);
  }
  return rows;
}

export interface FixLoopDeps {
  ids: readonly string[];
  /** The command map's `run` with global flags folded in; `emit` captures the
   * document instead of printing. */
  run: (name: string, args: string[], emit?: EmitJson) => Promise<number>;
  commandNames: ReadonlySet<string>;
  write: (s: string) => void;
  select?: (opts: { message: string; options: ReadonlyArray<{ value: string; label: string; hint?: string }> }) => Promise<string | symbol>;
  motion?: boolean;
}

/** `<id>: <prose fix>`. The prose is the box's own words: filtered, never parsed. */
function fixLabel(caps: Capabilities, runnable: RunnableFix): string {
  return runnable.prose ? `${runnable.id}: ${asciify(caps, stripEscapes(runnable.prose))}` : runnable.id;
}

/** One turn at doctor's pause: ask doctor ONCE for `--json` (captured, never
 * printed: per-id `--check` was up to eight full gathers), keep the cached
 * rows, run the chosen `fixCommand`, re-run only that check. Prose-only rows
 * are shown, never dispatched; non-check ids dropped (`CHECK_ID`). */
export async function fixLoop(caps: Capabilities, deps: FixLoopDeps): Promise<void> {
  const { write } = deps;
  const select = deps.select ?? clackAsk.select;
  const ids = new Set(deps.ids.filter((id) => CHECK_ID.test(id)));
  let fixes: RunnableFix[] = [];
  if (ids.size > 0) {
    const pulse = statusLine(caps, `re-reading ${ids.size === 1 ? "the row" : `${ids.size} rows`} doctor flagged`, {
      write,
      motion: deps.motion ?? true,
    });
    try {
      const { emit, docs } = collectJson();
      await deps.run("doctor", ["--json"], emit);
      fixes = runnableFixes(checksIn(docs[0]).filter((r) => ids.has(r.id)));
    } finally {
      pulse.stop();
    }
  }
  if (fixes.length === 0) {
    const card = warnCard(caps, { title: "no fix foxden can run for these; the fix lines above say what to do" });
    write("\n" + card.map((l) => `  ${l}`).join("\n") + "\n\n");
    return;
  }
  const chosen = await select({
    message: "which fix?",
    options: fixes.map((r) => ({ value: r.id, label: fixLabel(caps, r), hint: `run: foxden ${r.argv.join(" ")}` })),
  });
  if (typeof chosen === "symbol") return;
  const runnable = fixes.find((r) => r.id === chosen);
  if (!runnable) return;
  const glyph = caps.unicode ? "◆" : "*";
  write("\n  " + paint(caps, `${glyph} foxden ${runnable.argv.join(" ")}`, "accent") + paint(caps, ` (for ${runnable.id})`, "dim") + "\n\n");
  const ran = await dispatchFix(runnable, deps.commandNames, (name, args) => deps.run(name, args));
  if (!ran.ok) {
    write("  " + paint(caps, `${symbol(caps, "fail")} not run: ${ran.why}`, "error") + "\n\n");
    return;
  }
  // Only that check, never the whole board.
  write("\n");
  await deps.run("doctor", ["--check", runnable.id]);
  write("\n");
}
