/**
 * `foxden list`: the suite's front door: every product, what it does, and
 * whether this build can install it. With a product named, that page alone
 * (derived from the manifest in `product-page.ts`). One card per product: the
 * mark in its coat left (PRD §9.2/§9.3), text right. On a real terminal the
 * catalog is a browser: deal-in, picker, hand-over; a pipe, CI, --json, an
 * agent or --non-interactive gets plain text.
 * The honesty it carries: PRD §13 ships Arctic alone in Phase 1, so
 * installability comes from `catalog.ts`: the same call `init` makes, and
 * this list cannot promise what `init` would refuse.
 */
import {
  canonicalProductId,
  disabledProducts,
  displayWord,
  listedCatalog,
  productWords,
  switchedOffLine,
  withInstallSwitch,
  type CatalogEntry,
  SUITE_GATEWAY,
} from "../catalog.ts";
import { withSavedConnection } from "../connection.ts";
import { RealFs } from "../ports/fs.ts";
import { splitTarget } from "../target.ts";
import { factsLines, installableLine, productFacts, whereFor as pageWhereFor } from "./product-page.ts";
import { bannerTheme } from "../term/banner.ts";
import { foxBlock, foxMicroBlock, foxSpinBlocks } from "../fox/index.ts";
import type { Theme } from "../fox/emit.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { defaultStreams } from "../term/streams.ts";
import { emitJson, failJson } from "../term/json.ts";
import { motion } from "../term/motion.ts";
import { didYouMean, emitHelp, flagFailure, wantsHelp } from "../term/usage.ts";
import { arrow, asciify, paint, truncate, visibleWidth, dot, ellipsis, wrap } from "../term/render.ts";
import { cancelled, clackAsk } from "../term/ask.ts";
import { sleep as defaultSleep } from "../term/sleep.ts";

/** Below this the text column has nowhere to go: no art, plain rows. */
const ART_MIN_COLUMNS = 60;

/** The deal-in: a card every `CARD_MS`, lines `LINE_MS` apart (§9.8 ceiling 3s). */
const CARD_MS = 55;
const LINE_MS = 9;
/** The product page's mark turns to face you at the banner's rate. */
const SPIN_MS = 70;

interface Card {
  art: string[];
  text: string[];
}

/** The box every "installable on …" and every offered command refers to. */
const USAGE = [
  "foxden list: usage: foxden list [<product>] [--json] [--no-pick] [--no-anim]",
  "  foxden list           every product: what it does, and whether this build can install it",
  "  foxden list fennec    one product's page: requirements, steps, every way to install it",
  "  foxden list --json    the same facts as one JSON document",
].join("\n");

export interface Where {
  /** "this box", the connected host, or the VPS yet to be named. */
  label: string;
  /** False on a laptop with nothing connected: no box to install onto. */
  hasBox: boolean;
  host: string | null;
}

/** `--host`/the saved connection, else this machine and only if it is a Linux
 * *server*: the launcher's predicate, not `platform === "linux"`, which
 * offered workstations an install `init` then refused (SB1.9 / 20.F3). */
export function whereFor(args: readonly string[], platform: string, env: Record<string, string | undefined>): Where {
  // One answer for list and the page: product-page.ts owns it.
  return pageWhereFor(splitTarget(args).host ?? null, platform, env);
}

function coatOf(entry: CatalogEntry, theme: Theme): string | null {
  const accent = entry.brand?.accent;
  if (!accent) return null;
  return theme === "dark" ? accent.dark : accent.light;
}

/** The five lines beside the mark: exactly its height, so a card is one block. */
function cardText(caps: Capabilities, entry: CatalogEntry, where: Where): string[] {
  const title =
    paint(caps, entry.name, entry.disabled ? "dim" : "heading") +
    (entry.descriptor ? paint(caps, `  ${entry.descriptor}`, "dim") : "");

  // A switched-off product says why once, over the two lines a card has: one line is cut at 80 columns.
  const [offWhy, offWayBack] = switchedOffLine(entry.name).split("; ");

  // One status line: ready to install, or switched off here. The box it needs, and where it lives in the repo, are on its page.
  const status = entry.installable
    ? installableLine(caps, entry, where.label, where.hasBox)
    : paint(caps, `${dot(caps)} ${offWhy}`, "dim");

  const next = entry.installable ? null : paint(caps, offWayBack ?? "", "dim");

  return [title, paint(caps, asciify(caps, entry.summary), "dim"), status, ...(next === null ? [] : [next])];
}

function buildCard(caps: Capabilities, theme: Theme, entry: CatalogEntry, withArt: boolean, where: Where): Card {
  const art = withArt ? foxMicroBlock(caps, theme, coatOf(entry, theme)).split("\n") : [];
  return { art: art.filter((line) => line.length > 0), text: cardText(caps, entry, where) };
}

/** Art left, text right; art padded to the widest so the text column lines up,
 * measured on VISIBLE width since the art carries ANSI colour. */
function renderCard(caps: Capabilities, card: Card, gutter: number): string[] {
  const tail = ellipsis(caps);
  if (card.art.length === 0) {
    return card.text.map((line) => `  ${truncate(line, Math.max(16, caps.columns - 2), tail)}`);
  }
  const artWidth = Math.max(...card.art.map(visibleWidth));
  const height = Math.max(card.art.length, card.text.length);
  const textTop = Math.max(0, Math.floor((height - card.text.length) / 2));
  // Ellipsised, never wrapped: a wrapped line returns to column 0 and runs
  // under the art. (The sizing tail it drops is repeated on the page.)
  const room = Math.max(16, caps.columns - 2 - artWidth - gutter);
  const lines: string[] = [];
  for (let i = 0; i < height; i++) {
    const art = card.art[i] ?? "";
    const text = truncate(card.text[i - textTop] ?? "", room, tail);
    const pad = " ".repeat(artWidth - visibleWidth(art) + gutter);
    lines.push(`  ${art}${pad}${text}`.trimEnd());
  }
  return lines;
}

/** The suite's one MCP server, on the page of the product that hosts it (Admin). */
function mcpLine(caps: Capabilities, entry: CatalogEntry): string | null {
  if (entry.id !== SUITE_GATEWAY.product) return null;
  // Two fields, not one: joined they read as a relative address with nothing
  // behind it (audit 08 §L1). NAME is what `claude mcp add` registers.
  return (
    paint(caps, "MCP  ", "dim") +
    paint(caps, SUITE_GATEWAY.name, "accent") +
    paint(caps, `  ${dot(caps)}  https://<your ${entry.name} domain>${SUITE_GATEWAY.path}`, "dim") +
    paint(caps, `  ${dot(caps)}  browser sign-in, every app you hold`, "dim")
  );
}

/** A product's page: the card's facts, the sizing floor, its MCP server and
 * the commands that follow. Pure: the caller decides pacing. */
export function detailLines(
  caps: Capabilities,
  entry: CatalogEntry,
  where: Where = { label: "this box", hasBox: true, host: null },
  full = false,
): string[] {
  const lines: string[] = [
    paint(caps, entry.name, "heading") +
      (entry.descriptor ? paint(caps, `  ${entry.descriptor}`, "dim") : ""),
    paint(caps, asciify(caps, entry.summary), "dim"),
    "",
    paint(caps, "lives in  ", "dim") + entry.path,
  ];
  if (entry.brand?.species) lines.push(paint(caps, "species   ", "dim") + entry.brand.species);

  lines.push("");
  lines.push(installableLine(caps, entry, where.label, where.hasBox));
  // A switched-off product has no facts: installableLine above already said why.
  const facts = productFacts(entry, where.label, where.hasBox);
  if (facts) {
    lines.push("");
    lines.push(...factsLines(caps, facts, full));
  }

  const mcp = mcpLine(caps, entry);
  if (mcp) {
    lines.push("");
    lines.push(mcp);
  }
  return lines;
}

/** The picker's rows: one per product in catalog order. */
export function pickerOptions(
  entries: readonly CatalogEntry[],
): Array<{ value: string; label: string; hint: string }> {
  return entries.map((entry) => ({
    value: entry.id,
    label: entry.name + (entry.descriptor ? `  ${entry.descriptor}` : ""),
    hint: entry.installable ? "installable here" : "switched off here",
  }));
}

/** What a page can lead to: only what this build can do. */
export function actionOptions(
  entry: CatalogEntry,
  where: Where = { label: "this box", hasBox: true, host: null },
): Array<{ value: string; label: string; hint: string }> {
  const options: Array<{ value: string; label: string; hint: string }> = [];
  if (entry.installable && where.hasBox) {
    options.push({ value: "init", label: `install it on ${where.label}`, hint: `foxden init --products ${displayWord(entry.id)}` });
  } else if (entry.installable) {
    // No box: offer the connection; the install follows it.
    options.push({ value: "connect", label: "connect to a VPS and install it there", hint: "foxden connect, then init" });
  }
  // The gateway reaches every product, so every page offers it.
  options.push({
    value: "mcp",
    label: `connect Claude to the suite (${SUITE_GATEWAY.name})`,
    hint: "foxden mcp install",
  });
  options.push({ value: "back", label: "back to the catalog", hint: "" });
  options.push({ value: "quit", label: "quit", hint: "" });
  return options;
}

/** Does the deal-in play? Motion follows the mark (§9.8): whatever silences
 * the fox silences it, plus `--no-anim` / `FOXDEN_NO_ANIM`. */
export function animates(
  caps: Capabilities,
  args: readonly string[],
  env: Record<string, string | undefined>,
): boolean {
  return caps.fox && motion(caps, args, env);
}

/** A closed pipe is the end of the story, not a crash: the deal-in writes the
 * stream directly, and `foxden list | head` closes it mid-catalog. Bun raises a
 * stream `error`, other runtimes throw: hence both guards; others surface. */
export function epipeSafe(sink: (s: string) => void): (s: string) => void {
  return (s) => {
    try {
      sink(s);
    } catch (err) {
      if ((err as { code?: string }).code !== "EPIPE") throw err;
    }
  };
}

/** stdout, guarded: term/streams.ts throws EPIPE synchronously on a closed pipe. */
function stdoutWriter(): (s: string) => void {
  return epipeSafe(defaultStreams().out);
}

export interface ListDeps {
  /** Test seam: where every line goes. */
  write?: (s: string) => void;
  /** Test seam: the deal-in delay. */
  sleep?: (ms: number) => Promise<void>;
  /** Test seam: defaults to clack's select. */
  select?: (opts: {
    message: string;
    options: ReadonlyArray<{ value: string; label: string; hint?: string }>;
  }) => Promise<string | symbol>;
  /** Forces the browser on or off (defaults to the terminal). */
  interactive?: boolean;
  /** Pre-`caps` spelling of the platform, still honoured over `caps.platform`. */
  platform?: string;
  /** The terminal `main` resolved once (plan §10b). */
  caps?: Capabilities;
  /** Test seams for the hand-overs a page makes. */
  runInit?: (args: string[]) => Promise<number>;
  runConnect?: (args: string[]) => Promise<number>;
  localFs?: import("../ports/fs.ts").FsPort;
  /** The run's environment, threaded from `main` (plan §10b). */
  env?: Env;
}

/** The product a positional names: catalog id or display name; null if none. */
export function findEntry(entries: readonly CatalogEntry[], word: string): CatalogEntry | null {
  const needle = word.trim().toLowerCase();
  if (!needle) return null;
  const id = canonicalProductId(needle);
  return (
    (id !== null ? entries.find((e) => e.id === id) : undefined) ??
    entries.find((e) => e.brand?.id === needle) ??
    null
  );
}

/** Print lines, optionally a beat apart: the delay is the only difference. */
async function reveal(
  lines: readonly string[],
  write: (s: string) => void,
  sleep: ((ms: number) => Promise<void>) | null,
  ms: number,
): Promise<void> {
  for (const line of lines) {
    write(line + "\n");
    if (sleep) await sleep(ms);
  }
}

/** The product page: the mark turning in place, frame over frame, then the page. */
async function showProduct(
  caps: Capabilities,
  theme: Theme,
  entry: CatalogEntry,
  withArt: boolean,
  write: (s: string) => void,
  sleep: ((ms: number) => Promise<void>) | null,
  where: Where,
  full = false,
): Promise<void> {
  write("\n");
  if (withArt) {
    const coat = coatOf(entry, theme);
    const mark = foxBlock(caps, theme, coat);
    const height = mark.split("\n").length;
    const frames = sleep ? foxSpinBlocks(caps, theme, coat) : [mark];
    for (let i = 0; i < frames.length; i++) {
      if (i > 0) write(`\x1b[${height}A`);
      write(frames[i]! + "\n");
      if (sleep && i < frames.length - 1) await sleep(SPIN_MS);
    }
    write("\n");
  }
  // product-page.ts wraps its sections; this catches the title/verdict/MCP lines.
  const page = detailLines(caps, entry, where, full).flatMap((line) =>
    line ? wrap(`  ${line}`, Math.max(24, caps.columns), 2) : [""],
  );
  await reveal(page, write, sleep, LINE_MS);
  write("\n");
}

/** The browse loop: pick, read, pick what next. 0 on quit/cancel, else the
 * handed-over command's exit code. */
async function browse(
  caps: Capabilities,
  theme: Theme,
  entries: readonly CatalogEntry[],
  args: readonly string[],
  withArt: boolean,
  write: (s: string) => void,
  deps: ListDeps,
  sleep: ((ms: number) => Promise<void>) | null,
  where: Where,
  /** Open straight on this product's page (`foxden list <id>`). */
  start: CatalogEntry | null = null,
): Promise<number> {
  const ask = deps.select ?? ((opts: Parameters<NonNullable<ListDeps["select"]>>[0]) => clackAsk.select(opts));

  let entry: CatalogEntry | null = start;
  for (;;) {
    if (!entry) {
      const picked = await ask({
        message: "Look at a product?",
        options: [...pickerOptions(entries), { value: "quit", label: "quit", hint: "" }],
      });
      if (cancelled(picked) || picked === "quit") return 0;
      entry = entries.find((e) => e.id === picked) ?? null;
      if (!entry) return 0;
      await showProduct(caps, theme, entry, withArt, write, sleep, where, args.includes("--full"));
    }

    const action = await ask({
      message: `${entry.name}: what next?`,
      options: actionOptions(entry, where),
    });
    if (cancelled(action) || action === "quit") return 0;
    if (action === "back") {
      entry = null;
      continue;
    }
    return runNext(action as string, entry, args, deps, caps);
  }
}

/** Hand over to the command the page offered: named here, not a second copy of
 * main's dispatch map. `init` carries the product; `connect` is the laptop case
 * (name the box, then install there with no further menu). */
export async function runNext(
  action: string,
  entry: CatalogEntry,
  args: readonly string[],
  deps: ListDeps = {},
  caps: Capabilities,
): Promise<number> {
  // Globals survive; list-only and positional flags would confuse the receiver.
  const globals = args.filter((a) => a !== "--no-pick" && a !== "--no-anim" && a !== entry.id);
  const init = deps.runInit ?? (async (a: string[]) => (await import("./init/index.ts")).run(a));
  if (action === "init") return init(["--products", entry.id, ...globals]);
  if (action === "connect") {
    const connect = deps.runConnect ?? (async (a: string[]) => (await import("./connect.ts")).run(a));
    const code = await connect([]);
    if (code !== 0) return code;
    const onBox = await withSavedConnection(globals, deps.localFs ?? new RealFs(), deps.env ?? {}, caps);
    return init(["--products", entry.id, ...onBox]);
  }
  if (action === "mcp") return (await import("./mcp.ts")).run(["install", ...globals], { env: deps.env ?? {} });
  return 0;
}

export async function run(args: string[], deps: ListDeps = {}): Promise<number> {
  const caps = deps.caps ?? processCapabilities(args);
  if (wantsHelp(args)) {
    return emitHelp(args, "list", asciify(caps, USAGE), caps);
  }
  // One at a time: `list fennec arctic` answered about Fennec and exit 0 (02 §MEDIUM-3).
  const badFlag = flagFailure("foxden list", args, caps, { boolean: ["--no-pick", "--full"], positionals: 1 });
  if (badFlag !== null) return badFlag;
  const env = deps.env ?? {};
  const off = disabledProducts(env);
  if ("error" in off) return failJson(caps.json, off.error.replace(/^foxden:/, "foxden list:"), { caps, code: 2 });
  // What this build installs: an operate-only product is operated by name, never listed.
  const entries = withInstallSwitch(listedCatalog(), off.ids);
  const where = whereFor(args, deps.platform ?? caps.platform, env);

  // Skip the word after any valued global: `list --theme light` read "light" as the product.
  const VALUED = new Set(["--host", "--identity", "--product", "--theme"]);
  let positional: string | undefined;
  // `--` ends the flags: a dash-leading word is named after it.
  let rest = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (VALUED.has(arg)) i++;
    else if (arg === "--") rest = true;
    else if ((rest || !arg.startsWith("-")) && positional === undefined) positional = arg;
  }
  const only = positional !== undefined ? findEntry(entries, positional) : null;
  if (positional !== undefined && positional.trim() === "") {
    // `foxden list ""` answered `no product called "".`: a bug report, not a question (12 §N5).
    return failJson(
      caps.json,
      `foxden list: which product?\n  ${arrow(caps)} the suite: ${entries.map((e) => displayWord(e.id)).join(", ")}.`, { caps },
    );
  }
  if (positional !== undefined && !only) {
    const near = didYouMean(positional.trim().toLowerCase(), productWords());
    const message =
      `foxden list: no product called "${positional}".` +
      (near ? ` Did you mean \`${near}\`?` : "") +
      `\n  ${arrow(caps)} the suite: ${entries.map((e) => displayWord(e.id)).join(", ")}.`;
    return failJson(caps.json, message, { caps });
  }

  if (caps.json && only) {
    emitJson({
      id: only.id,
      name: only.name,
      descriptor: only.descriptor,
      family: only.family,
      path: only.path,
      summary: only.summary,
      installable: only.installable,
      disabled: only.disabled === true,
      where: where.label,
      facts: productFacts(only, where.label, where.hasBox),
    });
    return 0;
  }

  if (caps.json) {
    emitJson({
      products: entries.map((e) => ({
        id: e.id,
        name: e.name,
        descriptor: e.descriptor,
        family: e.family,
        species: e.brand?.species ?? null,
        path: e.path,
        summary: e.summary,
        installable: e.installable,
        disabled: e.disabled === true,
        sizing: e.sizing,
      })),
      summary: {
        total: entries.length,
        installable: entries.filter((e) => e.installable).length,
      },
    });
    return 0;
  }

  const write = deps.write ?? stdoutWriter();
  const theme = bannerTheme(args, env);
  // caps.columns, not process.stdout.columns: capabilities.ts is the one reader.
  const withArt = caps.fox && caps.columns >= ART_MIN_COLUMNS;
  const sleep = animates(caps, args, env)
    ? (deps.sleep ?? defaultSleep)
    : null;
  const interactive =
    (deps.interactive ?? caps.interactive) && !args.includes("--no-pick");

  // One product asked for: its page, then (on a terminal) what next.
  if (only) {
    await showProduct(caps, theme, only, withArt, write, sleep, where, args.includes("--full"));
    if (!interactive) return 0;
    return browse(caps, theme, entries, args, withArt, write, deps, sleep, where, only);
  }

  write("\n");
  const room = Math.max(24, caps.columns - 2);
  for (const line of wrap(`${paint(caps, "Foxden", "heading")}: ${entries.length} apps, one server, one sign-in`, room)) {
    write(`  ${line}\n`);
  }

  const families: ReadonlyArray<{ key: CatalogEntry["family"]; title: string; blurb: string }> = [
    { key: "den", title: "The den", blurb: "what your people open" },
    { key: "machine", title: "The machine", blurb: "what runs underneath" },
  ];

  for (const family of families) {
    const members = entries.filter((e) => e.family === family.key);
    if (members.length === 0) continue;
    write("\n");
    write(`  ${paint(caps, family.title, "heading")}${paint(caps, `: ${family.blurb}`, "dim")}\n`);
    for (const entry of members) {
      write("\n");
      await reveal(renderCard(caps, buildCard(caps, theme, entry, withArt, where), 3), write, sleep, LINE_MS);
      if (sleep) await sleep(CARD_MS);
    }
  }

  write("\n");
  write(`  ${paint(caps, "foxden list <product>", "accent")}${paint(caps, "  what one needs, and how to install it", "dim")}\n`);
  if (!interactive) return 0;
  return browse(caps, theme, entries, args, withArt, write, deps, sleep, where);
}
