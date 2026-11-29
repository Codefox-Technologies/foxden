/**
 * The launcher's map, as data: four hubs, their commands, the keys every screen
 * answers to, the edges a finished command offers (UX plan §3). One tree, two
 * renderings: `menu.ts` and `--help`'s Commands block, so they cannot drift;
 * `tests/unit/nav.test.ts` holds it to `main.ts`'s command map. Hubs are
 * launcher-only (`foxden check` is not a command). Nothing here draws:
 * every function is (state) → rows, and this imports neither menu nor main.
 */
import { formatAge, type DoctorSummary, type StatusSummary } from "../last-verdict.ts";
import { judgeNext } from "../next-step.ts";
import { plural } from "../term/format.ts";
import { asciify, visibleWidth, wrap } from "../term/render.ts";

/** The tier the help's widths are measured in: the wider of the two. */
const ASCII = { unicode: false };

/** One cached verdict and its age: every line built from it carries the age
 * (plan §3.2: a stale hint in the present tense is worse than none). */
export interface Cached<S> {
  summary: S;
  ageMs: number;
}

/** What `doctor`/`status` last said, off the local cache; null when absent. */
export interface Verdicts {
  doctor: Cached<DoctorSummary> | null;
  status: Cached<StatusSummary> | null;
}

/** What the launcher knows before asking: a probe that fails claims nothing. */
export interface MenuState {
  /** A product's install dir holds a `.env` on the target box. */
  installed: boolean | null;
  /** The signed-in email, or null. */
  signedIn: string | null;
  /** The connected `[user@]host[:port]`, or null for this machine. */
  host: string | null;
  /** How long ago `connect` saved this host. Null for `--host`; absent when
   * nobody looked. */
  connectedAgo?: string | null;
  /** Is this machine a Linux server itself? False on Mac/Windows. */
  localIsServer: boolean;
  /** The last-verdict cache, read once per turn; absent when nobody looked. */
  verdicts?: Verdicts;
}

/** A key the pause after a command answers to, and what it does. */
export interface Edge {
  key: string;
  label: string;
}

export interface Leaf {
  /** The typed word: a key of main's command map, and the row's label. */
  command: string;
  /** One line, at most 60 visible characters, in the CLI's voice. */
  hint: string;
  /** The `--help` description; "\n" separates renderer-indented lines. */
  help: string;
  /** Runs on the box: the `⇢` marker in `--help`, and greyed with no box. */
  onBox: boolean;
  /** `refuseOnLaptop`'s verb, on every `onBox` leaf, so `main` refuses a laptop
   * in the command's words before loading it. */
  verb?: string;
  /** Keys the pause offers. `enter`/`esc`/`^C` are its own, never declared. */
  nextEdges: ReadonlyArray<Edge>;
  /** A short note beside the row from the last-verdict cache, always aged. */
  badge?: (state: MenuState) => string | null;
  /** False: typed and in `--help`, never a launcher row (`hidden`). */
  inMenu: boolean;
  /** False: typed and completed, with its own `--help`, but off the top-level
   * `--help` (`unlisted`), which is held to one tall screen. */
  inHelp?: boolean;
  /** The verbs typed after the command word (`config set`), for tab completion. */
  subcommands?: readonly string[];
}

export interface Hub {
  /** Lowercase, one word: the label is the id. */
  id: string;
  hint: string;
  leaves: ReadonlyArray<Leaf>;
  /** Whose accessory the fox wears here (`fox/accessory.ts`), or null. Not
   * always the first leaf: `check` opens on `checkup`, wears `doctor`'s. */
  wears: string | null;
}

/** Every leaf starts with the one edge every command can take. */
const RUN_AGAIN: Edge = { key: "r", label: "run again" };

/** The doctor leaf's second edge: the fix-it loop (plan §5). Declared so the
 * parity test proves the key collides with nothing; drawn only while armed. */
export const FIX_EDGE: Edge = { key: "f", label: "fix the first warning" };

function leaf(command: string, hint: string, help: string, verb: string | null = null): Leaf {
  const l: Leaf = { command, hint, help, onBox: verb !== null, nextEdges: [RUN_AGAIN], badge: () => null, inMenu: true };
  if (verb !== null) l.verb = verb;
  return l;
}

/** A leaf whose second word is a verb: `foxden config set`, named for tab completion. */
function verbs(l: Leaf, subcommands: readonly string[]): Leaf {
  return { ...l, subcommands };
}

/** A command typed and listed in `--help`, but not offered as a launcher row. */
function hidden(l: Leaf): Leaf {
  return { ...l, inMenu: false };
}

/** Hidden, and off the top-level `--help` too: a transitional ops command
 * whose results `doctor` already shows. `foxden <command> --help` still works. */
function unlisted(l: Leaf): Leaf {
  return { ...hidden(l), inHelp: false };
}

// The last-verdict cache, as words: counts and ages only (already filtered).

/** `1 failure, 2 warnings`: or null when doctor found nothing to fix. */
function doctorProblems(s: DoctorSummary): string | null {
  const parts: string[] = [];
  if (s.fail > 0) parts.push(plural(s.fail, "failure"));
  if (s.warn > 0) parts.push(plural(s.warn, "warning"));
  return parts.length > 0 ? parts.join(", ") : null;
}

/** The doctor row's badge: what it found, and when. */
function doctorBadge(state: MenuState): string | null {
  const cached = state.verdicts?.doctor;
  if (!cached) return null;
  const found = doctorProblems(cached.summary) ?? `${plural(cached.summary.pass, "check")} passed`;
  return `${found} · ${formatAge(cached.ageMs)}`;
}

/** The status row's badge: the services, their health, and when. */
function statusBadge(state: MenuState): string | null {
  const cached = state.verdicts?.status;
  if (!cached) return null;
  const s = cached.summary;
  const health = s.unhealthy > 0 ? plural(s.unhealthy, "unhealthy") : "healthy";
  return `${plural(s.services, "service")} · ${health} · ${formatAge(cached.ageMs)}`;
}

/** A newest backup older than this is a problem worth leading with; a younger one is not worth a word. */
const BACKUP_STALE_HOURS = 48;

/** The root's third context line, or null with nothing cached. What is wrong comes first (failures, unhealthy
 * services, a stale backup); a box with nothing wrong says so and when it was checked, with no service count, version
 * or backup age. The age is the OLDER of status and doctor: a mixed row is as old as its stale half. */
export function homeLine(state: MenuState): string | null {
  const status = state.verdicts?.status ?? null;
  const doctor = state.verdicts?.doctor ?? null;
  if (!status && !doctor) return null;
  const problems: string[] = [];
  const found = doctor ? doctorProblems(doctor.summary) : null;
  if (found !== null) problems.push(found);
  if (status && status.summary.unhealthy > 0) problems.push(`${plural(status.summary.unhealthy, "service")} unhealthy`);
  const backupAgeH = status?.summary.backupAgeH;
  if (backupAgeH !== null && backupAgeH !== undefined && backupAgeH > BACKUP_STALE_HOURS) {
    problems.push(`backup ${formatAge(backupAgeH * 3_600_000)} old`);
  }
  const ages = [status?.ageMs, doctor?.ageMs].filter((age): age is number => age !== undefined);
  const checked = `checked ${formatAge(Math.max(...ages))}`;
  return problems.length > 0 ? `${problems.join(" · ")} · ${checked}` : `all well, ${checked}`;
}

/** The value of the one row the cache can add above the doors. */
export const FIX_ROW = "fix";

/** The fix row when doctor found something, else null. Runs doctor, whose pause offers the walk. */
export function fixRow(state: MenuState): Row | null {
  const cached = state.verdicts?.doctor;
  if (!cached) return null;
  const problems = doctorProblems(cached.summary);
  if (problems === null) return null;
  const them = cached.summary.fail + cached.summary.warn === 1 ? "it" : "them";
  return {
    value: FIX_ROW,
    label: `fix ${problems}`,
    hint: `doctor found ${them} ${formatAge(cached.ageMs)}; walk ${them} one by one`,
    disabled: false,
  };
}

/** The four doors, in order. Every `help` line ≤ 65 visible chars (column 15 in 80).
 * A leaf with `inMenu: false` is typed and listed in `--help`, never a row: each door shows only the commands a
 * person picks from a menu, and the rest: the parts `checkup` already runs, a version string, stay one word away. */
export const HUBS: ReadonlyArray<Hub> = [
  {
    id: "setup",
    hint: "install products, and the server they run on",
    wears: "init",
    leaves: [
      // Not a row: the launcher's cursor already sits on the next step. Typed, it is that judgement as one line.
      hidden(leaf("next", "the one thing to do now, and why", "Not sure? The one command to run now, and why; --run runs it")),
      // Off the top-level `--help` too (80 lines, full): typed, completed and `ask --help`, like `db`.
      unlisted(leaf("ask", "say what you want done; it plans, asks, then runs", "Say what you want done: it plans, asks, then runs it (no AI model yet)")),
      leaf(
        "init",
        "install products on the box: wizard, or unattended",
        "Install Foxden apps on the box: a wizard, or unattended",
        "installs onto",
      ),
      leaf("try", "try the suite free, on Codefox's server: no install", "Try the suite free, on Codefox's server: nothing to install"),
      verbs(
        leaf(
          "cloud",
          "rent a server in your own cloud account, then connect to it",
          "Rent a server in your own cloud account, and connect to it",
        ),
        ["create", "list", "destroy", "providers"],
      ),
      verbs(
        leaf(
          "connect",
          "select an SSH host; every box command then runs there",
          "Point foxden at a VPS over SSH; saved boxes: `use`, `forget`",
        ),
        ["use", "forget"],
      ),
      verbs(
        leaf(
          "mcp",
          "connect Claude to the suite through foxden",
          "Connect Claude to the suite: foxden, one sign-in for every app",
        ),
        ["install", "list", "status", "remove"],
      ),
      hidden(
        leaf(
          "list",
          "catalogue: each product's requirements and install path",
          "Every product in the suite, what each needs, and how it installs\n(on a terminal: browse a page, install from it; --no-pick: text)",
        ),
      ),
    ],
  },
  {
    id: "check",
    hint: "is it healthy: one verdict, then the logs",
    wears: "doctor",
    leaves: [
      {
        ...leaf(
          "checkup",
          "is it healthy? doctor, status, mail, backups: one verdict",
          "Doctor, status, deliverability and a backup verify: one verdict",
          "examines",
        ),
        badge: (state) => doctorBadge(state) ?? statusBadge(state),
      },
      leaf("logs", "read, follow or search the logs", "Read, follow or search the logs: --grep, --errors, -C", "reads"),
      hidden({
        ...leaf(
          "doctor",
          "check the box: specs, ports, DNS, health",
          "Check the box: specs, ports, DNS, disk, config, health\n(--service, --check, --fail-only narrow the run)",
          "examines",
        ),
        nextEdges: [RUN_AGAIN, FIX_EDGE],
        badge: doctorBadge,
      }),
      hidden({
        ...leaf("status", "running services, their versions and health", "What is running, which version, healthy or not", "reads"),
        badge: statusBadge,
      }),
      hidden(
        leaf(
          "support-bundle",
          "one redacted diagnostics file for a support thread",
          "One redacted file describing the box, for a support thread",
          "describes",
        ),
      ),
    ],
  },
  {
    id: "manage",
    hint: "update, settings, your domain and email, backups",
    wears: "restart",
    leaves: [
      leaf(
        "update",
        "update the products, snapshot first",
        // One line: the top-level help is held to 80.
        "Update the PRODUCTS, snapshot first; --all, --auto on|off",
        "updates the products on",
      ),
      verbs(
        leaf(
          "config",
          "the product's .env: list, get, set, unset, import, edit",
          "The product's .env, typed: list, get, set, unset, import, edit",
          "reads the contract on",
        ),
        ["list", "get", "set", "unset", "import", "edit"],
      ),
      verbs(
        leaf("domain", "the web address: move every product to your own domain", "The products' web address; `domain set <yours>` moves them all", "manages the web address of"),
        ["set"],
      ),
      verbs(
        leaf("email", "send mail from your own address: one key, every product", "Mail from your own address; `email set` sets every product up", "sets up the mail sent from"),
        ["set"],
      ),
      hidden(
        verbs(
          leaf("suite", "the facts every product shares, typed once", "Shared facts typed once; `suite sync` writes them to products", "shares facts between the products on"),
          ["sync"],
        ),
      ),
      hidden(
        verbs(
          leaf("link", "the data links between products, wired from one box key", "Links between products; `link set` wires them from a box key", "wires the links between the products on"),
          ["set"],
        ),
      ),
      verbs(
        leaf("backup", "run, schedule, verify or restore backups", "Run, schedule or verify backups; `backup restore <archive>`\nrebuilds the product from one", "backs up"),
        ["restore", "offsite"],
      ),
      // Not a row and not in the top-level `--help` (80 lines, already full): typed,
      // completed and `db --help`; checkup's doctor carries its three rows.
      unlisted(
        verbs(
          leaf(
            "db",
            "each product's Postgres: majors, app login, upgrade",
            "Each product's own Postgres: server, data and compose majors,\napp login, drill; `db upgrade --product <id>` moves 16 to 17",
            "reads the databases on",
          ),
          ["status", "upgrade"],
        ),
      ),
      leaf(
        "restart",
        "restart the stack, or some services, and wait for health",
        "Restart the stack or some services; wait for the health gate",
        "restarts the stack on",
      ),
      // Not a row and off the top-level `--help` (80 lines, full): an operator turns it on once, and
      // `console --help` says what that lets Admin do.
      unlisted(
        verbs(
          leaf(
            "console",
            "let Admin's console change this server's settings: on, off",
            "Whether Admin's console may change this server's settings;\n`console on` lets it, `console off` stops it",
            "lets the console change the settings of",
          ),
          ["on", "off", "status", "link"],
        ),
      ),
      hidden(
        leaf(
          "services",
          "every optional integration the suite can talk to",
          "Every optional integration the suite can talk to (sign-in, AI,\nemail, enrichment) and what each is set to (--check ⇢ probes)",
        ),
      ),
    ],
  },
  {
    id: "account",
    hint: "your sign-in and this binary: login, self-update",
    wears: null,
    leaves: [
      leaf("login", "sign in via browser approval (no password, ever)", "Sign this machine in to Codefox (browser approval, no password)"),
      leaf("logout", "revoke this machine's token and forget it", "Forget and revoke this machine's token"),
      leaf(
        "self-update",
        "replace this binary with the latest release; box untouched",
        "Replace this binary with the latest foxden release; box untouched",
      ),
      hidden(leaf("completion", "tab completion for bash, zsh or fish", "Tab completion script: `foxden completion bash|zsh|fish`")),
      hidden(
        leaf(
          "terminal",
          "what this terminal supports: colour, unicode, motion",
          "How this terminal draws (colour, unicode, motion) and why",
        ),
      ),
    ],
  },
];

/**
 * Words that were commands of their own and are now a verb of another (or a flag): still typed, still routed by
 * `main`, never a row and never a line of their own in `--help`, so a script or a habit keeps working while the
 * surface shows each job once. The value is the spelling to use now.
 */
export const ALIASES: Readonly<Record<string, string>> = {
  use: "connect use",
  disconnect: "connect forget",
  restore: "backup restore",
  version: "--version",
};

/** A command's second word that runs what an alias names: `connect use` → `use`. */
export const FOLDED_VERBS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  connect: { use: "use", forget: "disconnect" },
  backup: { restore: "restore" },
};

/** `foxden help` takes a command NAME, so it is not in the command map but is
 * documented once in the Commands block: the plan §7 exception. */
const HELP_ROW = { command: "help", help: "This text, or one command's: `foxden help status`" };

export function leaves(): Leaf[] {
  return HUBS.flatMap((hub) => [...hub.leaves]);
}

export function leafFor(command: string): Leaf | null {
  return leaves().find((l) => l.command === command) ?? null;
}

export function hubFor(command: string): Hub | null {
  return HUBS.find((hub) => hub.leaves.some((l) => l.command === command)) ?? null;
}

// Keys

/** Keys the screens answer to besides clack's own. Declared, not caught: the
 * parity test proves each is handled and collides with nothing clack owns. */
export const NAV_KEYS: ReadonlyArray<{ key: string; label: string; atRoot: boolean }> = [
  { key: "/", label: "jump to any command", atRoot: false },
  { key: "?", label: "this list", atRoot: false },
  { key: "q", label: "quit", atRoot: true },
];

/** Keys clack owns. No `nextEdges` or `NAV_KEYS` entry may claim one. */
export const CLACK_KEYS: ReadonlySet<string> = new Set(["enter", "esc", "^C", "up", "down"]);

// Glyphs chosen behind `caps.unicode`; render.test.ts sweeps them.
const ARROWS = "↑↓";
const RETURN = "⏎";
const CRUMB = "›";

/** The dim footer under every screen. Root says `esc quit`; elsewhere back. */
export function keyLegend(caps: { unicode: boolean }, atRoot: boolean): string {
  const gap = caps.unicode ? "   " : "  ";
  const move = caps.unicode ? `${ARROWS} move` : "up/down move";
  const open = caps.unicode ? `${RETURN} open` : "enter open";
  const esc = atRoot ? "esc quit" : "esc back";
  return [move, open, esc, "/ jump", "? keys"].join(gap);
}

/** The `?` overlay: every key, one per line. */
export function keyTable(caps: { unicode: boolean }): Array<[string, string]> {
  return [
    [caps.unicode ? ARROWS : "up/down", "move"],
    [caps.unicode ? RETURN : "enter", "open a door, or run the row"],
    ["esc", "back one level; at the root, quit"],
    ...NAV_KEYS.map((k): [string, string] => [k.key, k.atRoot ? `${k.label} (at the root)` : k.label]),
    ["^C", "leave foxden"],
  ];
}

/** `foxden › check`. Plain text: the caller paints the two halves. */
export function breadcrumb(caps: { unicode: boolean }, hubId: string): string {
  return `foxden ${caps.unicode ? CRUMB : ">"} ${hubId}`;
}

// State shaping: today's rules, moved from menu.ts

export interface Row {
  value: string;
  label: string;
  hint: string;
  /** Greyed and not selectable. The reason is said once in the breadcrumb. */
  disabled: boolean;
}

/** Is there a box for a box command to run on? */
function hasBox(state: MenuState): boolean {
  return state.host !== null || state.localIsServer;
}

/** `mcp` is unmarked `⇢` but still needs a box: it reads the box's install. */
function needsBox(l: Leaf): boolean {
  return l.onBox || l.command === "mcp";
}

/** Where to go next: the default cursor at the root and inside that hub. */
export function nextStep(state: MenuState): { hub: string; leaf: string } {
  // The same judgement `foxden next` makes, from the launcher's state. The cursor never points at the doctor fix (the
  // fix row above the hubs does), so the last verdict is left out: an installed box lands on checkup either way.
  const step = judgeNext({ host: state.host, localIsServer: state.localIsServer, installed: state.installed, doctor: null }, true);
  return step.argv[0] === "init" ? { hub: "setup", leaf: "init" } : { hub: "check", leaf: "checkup" };
}

/** The root rows: the fix row when the cache earns one, four doors, quit. */
export function rootRows(state: MenuState): Row[] {
  const rows = HUBS.map((hub): Row => ({ value: hub.id, label: hub.id, hint: hub.hint, disabled: false }));
  // Signing in is optional: renting, installing and the free address all work without it. Only foxden's own updates
  // (self-update: the binary is published privately) need it, so the door says so rather than standing first.
  const account = rows.find((r) => r.value === "account");
  if (!state.signedIn && account) account.hint = "optional: only foxden's own updates need a sign-in";
  const fix = fixRow(state);
  if (fix) rows.unshift(fix);
  rows.push({ value: "quit", label: "quit", hint: "", disabled: false });
  return rows;
}

/** One hub's rows for this state, then back: login/logout by signedIn,
 * connect's hint by host, box commands greyed with no box. The label is
 * always the command word: what `--help` lists and what the operator types. */
export function hubRows(hub: Hub, state: MenuState): Row[] {
  // Not "this box" on an unconnected laptop: the greyed row denies exactly that.
  const where = state.host ?? (state.localIsServer ? "this box" : "the box you connect to");
  const rows: Row[] = [];
  for (const l of hub.leaves) {
    if (!l.inMenu) continue;
    // The same `⇢` as `--help`: this row runs on the box, an unmarked one on this machine.
    const row: Row = { value: l.command, label: l.onBox ? `${l.command} ⇢` : l.command, hint: l.hint, disabled: false };
    switch (l.command) {
      case "login":
        if (state.signedIn) continue;
        break;
      case "logout":
        if (!state.signedIn) continue;
        row.hint = `${state.signedIn}: revoke and forget this machine's token`;
        break;
      case "connect":
        if (state.host) {
          row.hint = `currently ${state.host}; switch to a different host`;
        } else if (!state.localIsServer) {
          row.hint = "a Linux server you already have, over SSH";
        }
        break;
      case "cloud":
        if (!hasBox(state)) row.hint = "start here: no server yet? rent one in your own cloud";
        break;
      case "list":
        // No box: browsing works, installing lands elsewhere.
        if (!hasBox(state)) row.hint = "browse the suite; install lands on the VPS you connect to";
        break;
      case "init":
        row.hint =
          state.installed === true
            ? `installed on ${where}; re-run to add, repair, reconfigure`
            : hasBox(state)
              ? `pick products for ${where}, answer, apply`
              : "start here: pick products, rent or name a server, install";
        break;
      case "update":
        // `update` and `self-update` name different nouns, so name the object;
        // with no box the leaf's own hint fits.
        if (hasBox(state)) row.hint = `${where}: snapshot first, back if it fails`;
        break;
    }
    // `init` is the exception: with no box it connects first (`connectsFirst`).
    if (needsBox(l) && !hasBox(state) && l.command !== "init") row.disabled = true;
    // The badge leads: at 80 columns the hint is cut from the right.
    const badge = l.badge?.(state);
    if (badge) row.hint = `${badge}: ${row.hint}`;
    rows.push(row);
  }
  rows.push({ value: "back", label: "back", hint: "", disabled: false });
  return rows;
}

/** Where a box command runs, in the words every surface uses: `⇢ deploy@box`, or this machine by opt-in. */
export function whereLine(host: string | null): string {
  return `⇢ ${host ?? "this machine (FOXDEN_LOCAL)"}`;
}

/** The breadcrumb's tail: where this hub's `⇢` rows run, or why they are greyed; null for a hub with none. */
export function hubReason(hub: Hub, state: MenuState): string | null {
  // The box door's crumb is `connect --where`'s answer: which box, how old.
  if (hub.id === "setup" && state.host) {
    return state.connectedAgo ? `pointed at ${state.host}, saved ${state.connectedAgo}` : `pointed at ${state.host} by --host, for this run`;
  }
  if (!hub.leaves.some((l) => l.inMenu && needsBox(l))) return null;
  // One sentence, whether some rows are grey or all of them.
  if (!hasBox(state)) return "no box connected; ⇢ rows need one";
  return `⇢ rows run on ${state.host ?? "this machine (FOXDEN_LOCAL)"}`;
}

// --help

/** The description column: two spaces of gutter and a name padded to 13. */
const HELP_COLUMN = 15;
/** `foxden --help` is held to 80 columns; a description wraps inside them. */
const HELP_WIDTH = 80;

/** The `--help` Commands block, grouped by hub. Box commands marked `⇢`;
 * descriptions wrap to `HELP_WIDTH` under their column, never to column 0. */
export function helpCommandsBlock(): string {
  const lines = ["Commands   ⇢ runs on the connected box (foxden connect, or --host)", "           unmarked: runs on this machine"];
  const row = (command: string, onBox: boolean, help: string): void => {
    const name = onBox ? (command.length > 11 ? `${command} ⇢` : `${command.padEnd(11)}⇢ `) : command.padEnd(13);
    // A name too long for the column (support-bundle) drops to the next line.
    const head = `  ${name}`;
    // Wrapped to the ASCII tier's width: `⇢`/`→` fold to two chars and overflow.
    const body = help
      .split("\n")
      .flatMap((line) => wrap(line, HELP_WIDTH - HELP_COLUMN - (onBox ? 1 : 0) - (asciify(ASCII, line).length - visibleWidth(line))));
    if (head.length > HELP_COLUMN) {
      lines.push(head.trimEnd());
      for (const more of body) lines.push(`${" ".repeat(HELP_COLUMN)}${more}`);
      return;
    }
    lines.push(`${head}${body[0]}`);
    for (const more of body.slice(1)) lines.push(`${" ".repeat(HELP_COLUMN)}${more}`);
  };
  for (const hub of HUBS) {
    // No colour reaches HELP (verbatim under --json), so a mark sets the heading off.
    lines.push(`  · ${hub.id}`);
    for (const l of hub.leaves) if (l.inHelp !== false) row(l.command, l.onBox, l.help);
    if (hub.id === "account") row(HELP_ROW.command, false, HELP_ROW.help);
  }
  // One line: each alias's own --help names the spelling to use now.
  lines.push(`  Older words still run: ${Object.keys(ALIASES).join(", ")}`);
  return lines.join("\n");
}
