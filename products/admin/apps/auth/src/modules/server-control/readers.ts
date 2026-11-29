/**
 * What the console draws from the control service's reads. Each read answers with the `--json` document of a
 * `foxden` command; these take the few facts a page shows and nothing else, and read them forgivingly: a field a
 * given CLI version does not send is simply not shown. Pure, so the shapes are pinned by tests and not by a box.
 */
const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/**
 * One product's newest backup. `offsite` says a destination is set; `copied` says whether that newest backup is in
 * it (true or false), and is null when no destination is set or the server is too old to say. `copyError` is why the
 * last copy failed.
 */
export interface BackupRow { product: string; at: Date | null; bytes: number | null; scheduled: boolean; offsite: boolean; copied: boolean | null; copyError: string | null; error: string | null }
export interface BackupsView {
  rows: BackupRow[]; oldest: Date | null; missing: string[]; unscheduled: string[];
  /** No destination is set for these: their backups stay on this server. */
  onsiteOnly: string[];
  /** The newest backup of these is in the bucket. The only products the page counts as copied. */
  copied: string[];
  /** A destination is set and the newest backup of these is not there yet. */
  uncopied: string[];
  /** The last copy of these failed. */
  copyFailed: string[];
  destination: { provider: string | null; bucket: string | null } | null;
}

/** Where a product's newest backup is, as the page says it. Never "copied" on the strength of a destination alone. */
export type CopyState = "copied" | "pending" | "failed" | "local" | "unknown";
export function copyState(row: BackupRow): CopyState {
  if (row.error) return "unknown";
  if (!row.offsite) return "local";
  if (row.copyError) return "failed";
  if (row.copied === true) return "copied";
  // A destination is set and the server does not say whether the copy arrived (an older foxden): not known.
  return row.copied === false ? "pending" : "unknown";
}

/**
 * `backups`: for each product, its newest backup, whether the server takes one on a schedule, whether a destination
 * off this server is set and whether the newest backup is in it. A product the server could not read is a row with
 * its error and nothing else.
 */
export function backupsView(raw: unknown): BackupsView | null {
  const doc = rec(raw);
  if (!Array.isArray(doc.products)) return null;
  const rows = doc.products.map((item): BackupRow => {
    const row = rec(item);
    const latest = rec(row.latest);
    const at = str(latest.at);
    return {
      product: str(row.product) ?? "",
      at: at && !Number.isNaN(Date.parse(at)) ? new Date(at) : null,
      bytes: num(latest.bytes),
      scheduled: row.scheduled === true,
      offsite: row.offsite === true,
      copied: typeof row.copied === "boolean" ? row.copied : null,
      copyError: str(row.copyError),
      error: row.ok === false ? (str(row.error) ?? "The server could not read its backups.") : null,
    };
  }).filter((row) => row.product);
  const dated = rows.flatMap((row) => (row.at ? [row.at] : []));
  const named = (keep: (row: BackupRow) => boolean) => rows.filter(keep).map((row) => row.product);
  return {
    rows,
    oldest: dated.length > 0 ? new Date(Math.min(...dated.map((date) => date.getTime()))) : null,
    missing: named((row) => !row.at),
    unscheduled: named((row) => !row.error && !row.scheduled),
    onsiteOnly: named((row) => copyState(row) === "local"),
    copied: named((row) => copyState(row) === "copied"),
    uncopied: named((row) => copyState(row) === "pending"),
    copyFailed: named((row) => copyState(row) === "failed"),
    // Where the copies go, as the server names it: a provider and a bucket, never a key.
    destination: doc.offsite && typeof doc.offsite === "object" ? { provider: str(rec(doc.offsite).provider), bucket: str(rec(doc.offsite).bucket) } : null,
  };
}

export interface UpdateRow {
  product: string; newer: boolean; auto: boolean | null;
  /** Whether the server could compare the running build with the newest published one: only then is "up to date" known. */
  checked: boolean;
}

/** `updates`: whether a newer version of each product is published, and whether it installs new versions by itself. */
export function updatesView(raw: unknown): Map<string, UpdateRow> {
  const rows = list(rec(raw).products).map((item) => {
    const row = rec(item);
    return { product: str(row.product) ?? "", newer: row.newer === true, auto: typeof row.auto === "boolean" ? row.auto : null, checked: str(row.running) !== null && str(row.latest) !== null };
  }).filter((row) => row.product);
  return new Map(rows.map((row) => [row.product, row]));
}

/** Marks of the command line in a sentence: a quoted command, a foxden call, a flag, a settings file, a manifest field. */
const COMMAND = /`|\bfoxden\b|(^|\s)--[a-z]|\.env\b|\bchmod\b|\bmanifest\b|\bre-run\b|\bcron\b|\bstderr\b/i;

/** A clause as a sentence: a full stop, and a capital where it starts with a plain word (never on a name such as a domain). */
const sentence = (text: string) => { const said = text.trim().replace(/[.;,:\s]+$/, ""); return said ? `${/^[a-z]+([\s,:;]|$)/.test(said) ? said.charAt(0).toUpperCase() + said.slice(1) : said}.` : ""; };

/**
 * The server's words with the command line taken out. The check and its fixes are written for a terminal
 * (`foxden doctor`); a console never tells a person to run something, so a clause that names a command, a flag or
 * a settings file is dropped and the rest is kept. Null when nothing is left.
 */
export function plainWords(text: string | null | undefined): string | null {
  if (!text) return null;
  const kept = text.split(/;\s+|(?<=[.!?])\s+|\n+/).map((clause) => clause.trim()).filter((clause) => clause && !/^(→|->)/.test(clause) && !COMMAND.test(clause)).map(sentence).filter(Boolean);
  return kept.length > 0 ? kept.join(" ") : null;
}

export interface HealthItem {
  /** What it is about, in a few words. */
  label: string;
  state: "warn" | "fail";
  /** What the server saw. */
  seen: string;
  /** What to do about it, where a person can do something. Never a command. */
  todo: string | null;
  /** The page of this console that deals with it. */
  link: { href: string; label: string } | null;
  /** The products it is about, by id. Empty when it is about the server itself. */
  products: string[];
}

export interface HealthView {
  /** What needs a person, failures first. The same thing seen in several products is one item naming them. */
  open: HealthItem[];
  /** Reminders and optional extras: true, and nothing is wrong without them. Never counted as things to look at. */
  notes: HealthItem[];
  passed: number;
  total: number;
  failing: number;
  warnings: number;
}

/** A check's id in words: `mail.dkim` reads "Mail dkim". */
const words = (id: string) => { const text = id.replace(/[._-]+/g, " ").trim(); return text ? text.charAt(0).toUpperCase() + text.slice(1) : "Check"; };

/** What each check the server runs is about, as a person would name it. An id that is not here is said in its own words. */
const CHECK_LABELS: Readonly<Record<string, string>> = {
  "env-file": "Settings", "backup-fresh": "Backups", "backup-cron": "Backup schedule", "backup-passphrase": "Backup encryption",
  "escrow-warning": "Secrets kept only on this server", "email-spf": "Email: SPF record", "email-dkim": "Email: DKIM record",
  "email-dmarc": "Email: DMARC record", "email-webhook-registered": "Email delivery reports", "retired-keys": "Old settings",
  dns: "Web address", "ports-80-443": "Web ports", health: "Answering", sizing: "Server size", "stack-name": "Install name",
  "stack-files": "Install files", "mcp-connected": "Assistant connection", "egress-ghcr": "Reaching the release server",
};

const BACKUPS = { href: "/server/backups", label: "Open Backups" } as const;

type Said = { label?: string; seen: string; todo?: string; link?: HealthItem["link"]; note?: boolean };

/** How long, from the check's own short form: `3.2d` is "3.2 days", `30.0h` is "30 hours". */
function age(short: string): string {
  const parts = /^([0-9.]+)([hd])$/.exec(short);
  if (!parts) return short;
  const shown = String(Number(Number(parts[1]).toFixed(1)));
  return `${shown} ${parts[2] === "h" ? "hour" : "day"}${shown === "1" ? "" : "s"}`;
}

/**
 * The checks whose words the console knows, each as what was seen, what to do and the page that does it. The ids
 * and sentences are `tools/foxden/src/commands/doctor/checks.ts`'s. Null for a result this does not know, which is
 * then said in the server's own words with the commands taken out.
 */
function known(id: string, observed: string, product: string | null): Said | null {
  switch (id) {
    case "env-file":
      if (/missing required value/.test(observed)) {
        const n = (observed.split(":")[1] ?? "").split(",").filter((key) => key.trim()).length;
        return { seen: `${n > 1 ? `${n} settings` : "A setting"} it cannot run without ${n > 1 ? "are" : "is"} missing.`, link: product ? { href: `/products/${product}`, label: "Open its settings" } : null };
      }
      if (/missing backup\/monitor var/.test(observed)) {
        return /BACKUP_RCLONE_REMOTE/.test(observed)
          ? { label: "Off-site copy of backups", seen: "Its backups are kept on this server only.", todo: "Set where a copy of every backup goes, so losing this server does not lose the data.", link: { href: "/server/backups#offsite", label: "Set up on Backups" }, note: true }
          : { label: "Backup alerts", seen: "Nobody is told when one of its backups fails.", note: true };
      }
      if (/its mode is/.test(observed)) return { label: "Settings file", seen: "Other accounts on the server can read its settings file.", todo: "Ask whoever runs the server to make the file readable by its owner only." };
      if (/foxden pins/.test(observed)) return { seen: "It was set up by hand, before the installer kept its settings. Nothing is broken.", note: true };
      return null;
    case "backup-fresh": {
      if (/^no backup artifact/.test(observed)) return { seen: "It has no backup yet.", todo: "Take one now, so its data can be put back.", link: BACKUPS };
      const old = /newest artifact is (\S+) old, but/.exec(observed);
      return old ? { seen: `Its newest backup is ${age(old[1]!)} old, older than its schedule allows.`, todo: "Take one now, and look again tomorrow to see that the nightly one ran.", link: BACKUPS } : null;
    }
    case "backup-cron":
      return /not scheduled/.test(observed) ? { seen: "Its backups are not on a schedule.", todo: "Back it up by hand until the schedule is back.", link: BACKUPS } : null;
    case "backup-passphrase":
      if (/is unset/.test(observed)) return { seen: "Its backups are not encrypted: the server holds no passphrase for them." };
      if (/does not exist/.test(observed)) return { seen: "The passphrase that opens its backups is missing from the server.", todo: "Put it back from your own copy. A new passphrase does not open the backups already taken." };
      return null;
    case "escrow-warning":
      return { seen: "Some of its secrets exist only in this server's settings. A backup does not hold them, and nothing can make them again.", todo: "Keep a copy of them somewhere safe, away from this server.", note: true };
    case "email-spf":
    case "email-dkim":
    case "email-dmarc":
      return /no sending domain known/.test(observed) ? { label: "Email", seen: "No sender is set, so its domain's mail records could not be checked.", link: { href: "/server/connections#email", label: "Set up email" } } : null;
    case "email-webhook-registered":
      return /is not set; bounce\/delivery/.test(observed) ? { seen: "It is not told when an email it sent bounces.", note: true } : null;
    case "retired-keys":
      return { seen: "Its settings still hold lines an older version read. They are ignored now.", note: true };
    default:
      return null;
  }
}

/**
 * `doctor`: the server's check of itself, as a person reads it. What was seen is kept apart from what to do; a
 * check the console knows is said in plain words with the page that deals with it, and any other in the server's
 * words with the commands taken out. Optional extras and reminders are `notes`, never counted as things to look at.
 */
export function healthView(raw: unknown): HealthView | null {
  const checks = list(rec(raw).checks).map(rec);
  if (checks.length === 0) return null;
  const open = new Map<string, HealthItem>();
  const notes = new Map<string, HealthItem>();
  for (const row of checks) {
    if (row.status !== "fail" && row.status !== "warn") continue;
    const id = str(row.id) ?? "";
    const observed = str(row.observed) ?? "";
    const fix = str(row.fix);
    const product = str(row.product);
    const said = known(id, observed, product);
    const seen = said?.seen ?? plainWords(observed) ?? "The server did not say more than that this needs a look.";
    const todo = said ? (said.todo ?? null) : plainWords(fix);
    // The server says which warnings are advisory (`advisory`); a server that predates the flag is read by its words.
    const note = row.status === "warn" && (row.advisory === true || (row.advisory === undefined && (said ? said.note === true : /\(optional\)|nothing is broken/i.test(`${observed} ${fix ?? ""}`))));
    const item: HealthItem = { label: said?.label ?? CHECK_LABELS[id] ?? words(id), state: row.status, seen, todo, link: said?.link ?? null, products: product ? [product] : [] };
    // The same thing seen in three products is one line naming the three, as on Products.
    const key = [item.label, item.state, item.seen, item.todo, item.link?.href].join("\u0000");
    const into = note ? notes : open;
    const before = into.get(key);
    if (!before) into.set(key, item);
    else if (product && !before.products.includes(product)) before.products.push(product);
  }
  const order = { fail: 0, warn: 1 } as const;
  const items = [...open.values()].sort((a, b) => order[a.state] - order[b.state]);
  return {
    open: items,
    notes: [...notes.values()],
    passed: checks.filter((row) => row.status !== "fail" && row.status !== "warn").length,
    total: checks.length,
    failing: items.filter((item) => item.state === "fail").length,
    warnings: items.filter((item) => item.state === "warn").length,
  };
}

/** A command's refusal as a person reads it: its sentences, without its own name in front or its lines of commands. */
function saidBy(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const lines = text.split("\n").map((line) => line.trim()).filter((line) => line && !/^(→|->)/.test(line));
  const said = lines.join(" ").replace(/^foxden( [a-z-]+){1,3}: /, "").trim();
  if (!said) return null;
  return `${said.charAt(0).toUpperCase()}${said.slice(1)}${/[.!?]$/.test(said) ? "" : "."}`;
}

/**
 * Why a job failed, from the document it ended with: the
 * command's own sentence and its first hint that is not a command; for a job of several products or steps, each
 * one that failed with its reason. Null when the document names no reason.
 */
export function jobFailure(result: unknown, name: (product: string) => string = (product) => product): string | null {
  const doc = rec(result);
  const own = saidBy(doc.error);
  if (own) {
    const hint = list(doc.hints).map(saidBy).find((line): line is string => line !== null && !COMMAND.test(line) && !own.includes(line));
    return [own, hint].filter(Boolean).join(" ");
  }
  const failed = list(doc.products).map(rec).filter((row) => row.ok === false);
  if (failed.length > 0) {
    return failed.slice(0, 4).map((row) => `${name(str(row.product) ?? "A product")}: ${jobFailure(row) ?? "It did not finish, and did not say why."}`).join(" ");
  }
  const step = list(doc.steps).map(rec).find((row) => row.ok === false);
  return step ? jobFailure(step.result, name) : null;
}

/**
 * Where Admin itself is reached once a job has moved the suite (`domain-set`), when the job's document says: the
 * move's plan names each product's new address by id (`plan.origins`), Admin's under `management`. Only an https
 * origin is taken, since the browser is sent there; anything else is as good as not said.
 */
export function jobAdminOrigin(result: unknown): string | null {
  const doc = rec(result);
  const origin = str(rec(rec(doc.plan).origins).management) ?? str(rec(doc.origins).management);
  return origin && /^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/i.test(origin) ? origin : null;
}

/**
 * The domain every address is under, when they share one: `admin.company.com` and `crm.company.com` are under
 * `company.com`. Null for addresses under different domains, or ones that are not names (an IP address, localhost).
 */
export function sharedDomain(addresses: readonly string[]): string | null {
  const parents = new Set<string>();
  for (const address of addresses) {
    try { parents.add(new URL(address).hostname.split(".").slice(1).join(".")); } catch { return null; }
  }
  const [only] = [...parents];
  return parents.size === 1 && only !== undefined && only.includes(".") && !/^[0-9.]+$/.test(only) ? only : null;
}

export interface Installable { product: string; name: string; fits: boolean; why: string | null }

/**
 * Why a product cannot be added, as a person reads it. The server says the kind (`reason`) beside its own
 * sentence, which is the installer's: it names answers by their internal ids and, for a server that is too small,
 * a product that is not the one being added. Those two kinds are said here; any other keeps the server's words.
 */
function whyNot(row: Record<string, unknown>): string | null {
  const why = str(row.why);
  const reason = str(row.reason);
  if (reason === "answers" || (reason === null && why !== null && /needs an? answers? this box does not hold/.test(why))) {
    const facts = list(row.facts).filter((fact): fact is string => typeof fact === "string");
    const needs = [facts.some((fact) => /GOOGLE/.test(fact)) ? "Google" : null, facts.some((fact) => /ENTRA|MICROSOFT/.test(fact)) ? "Microsoft" : null].filter(Boolean);
    return needs.length > 0
      ? `It needs ${needs.join(" and ")} connected first, on Connections.`
      : "It needs a setting this server does not hold yet, so it cannot be added from here for now.";
  }
  if (reason === "sizing" && why !== null) {
    const numbers = why.split(/(?<=\.)\s+/).slice(1).map((part) => sentence(part.replace(/\bthis box\b/gi, "this server"))).join(" ");
    return `This server is too small to run it beside your other products.${numbers ? ` ${numbers}` : ""}`;
  }
  return why === null ? null : sentence(why.replace(/\bthis box\b/gi, "this server"));
}

/** `installable`: the products this server does not have, and whether each would fit on it. */
export function installableView(raw: unknown): Installable[] {
  return list(rec(raw).products).map((item) => {
    const row = rec(item);
    return { product: str(row.product) ?? "", name: str(row.name) ?? str(row.product) ?? "", fits: row.fits === true, why: whyNot(row) };
  }).filter((row) => row.product);
}

export interface Redirects { google: string[]; microsoft: string[] }

/** `redirects`: every address to register with Google and with Microsoft, for the products on this server. */
export function redirectsView(raw: unknown): Redirects {
  const urls = (key: "google" | "microsoft") => [...new Set(list(rec(raw).products).flatMap((item) => list(rec(item)[key]).filter((url): url is string => typeof url === "string" && /^https?:\/\//.test(url))))];
  return { google: urls("google"), microsoft: urls("microsoft") };
}

export interface ConfigKey {
  key: string;
  /** What the key is for, in the manifest's words; null when it has none. */
  about: string | null;
  secret: boolean;
  set: boolean;
  required: boolean;
  /** Whether the console may change it. A key the server keeps to the command line says why in `refusal`. */
  web: boolean;
  refusal: string | null;
  hint: string | null;
  /** Shared by every product: set once on Connections, not here. */
  shared: boolean;
  /** `flag01` or `presence` for a key that is simply on or off, else null: those draw as a switch. */
  shape: string | null;
  /** A flag-shaped key's position. Still null when the server predates `on`. */
  on: boolean | null;
}

/**
 * Whether clearing a key turns something on: by its name, a key that switches something off (`DISABLED_MODULES`,
 * `MCP_DISABLED`). Its Clear confirm then says what comes back, not what stops working.
 */
export function clearsToOn(key: string): boolean {
  return /(^|_)DISABLED?(_|$)/.test(key);
}

/** `config`: a product's own server settings, by name and state. The server never sends a value — a flag's
 * position (`on`) is a switch's state, not its value. */
export function configView(raw: unknown): ConfigKey[] | null {
  const doc = rec(raw);
  if (!Array.isArray(doc.keys)) return null;
  return list(doc.keys).map(rec).filter((row) => row.retired !== true).map((row): ConfigKey => ({
    key: str(row.key) ?? "", about: str(row.about), secret: row.secret === true, set: row.set === true, required: row.required === true,
    web: row.web === true && row.settable !== false, refusal: str(row.refusal), hint: str(row.shapeHint), shared: row.suite != null && row.suite !== false,
    shape: str(row.shape), on: row.on === undefined ? null : row.on === true,
  })).filter((row) => row.key);
}

/** The email sender and the Google and Microsoft clients, under each product's own spelling: set once, on Connections. */
const ON_CONNECTIONS = /(^|_)RESEND_API_KEY$|(^|_)RESEND_FROM_EMAIL$|(^|_)EMAIL_FROM$|^(AUTH_)?GOOGLE_|^ENTRA_|^AUTH_MICROSOFT_/;

export interface ConfigGroups {
  /** What the product cannot do its work without, and the console can set. */
  needed: ConfigKey[];
  /** What a person can change here and the product describes: the page's own list. */
  main: ConfigKey[];
  /** What a person can change here that comes with no description. */
  more: ConfigKey[];
  /** What the server keeps to itself: shown by name and state, never changed here. */
  kept: ConfigKey[];
  /** How many settings were left out because every product shares them (email, Google, Microsoft). */
  onConnections: number;
}

/**
 * A product's settings in the order a person uses them, not the order of its file: what is missing first, then
 * what can be changed and says what it is for, then the rest. What every product shares is not listed at all.
 */
export function configGroups(keys: readonly ConfigKey[]): ConfigGroups {
  const own = keys.filter((row) => !row.shared && !ON_CONNECTIONS.test(row.key));
  const needed = own.filter((row) => row.web && row.required && !row.set);
  const changeable = own.filter((row) => row.web && !needed.includes(row));
  return {
    needed,
    main: changeable.filter((row) => row.about !== null),
    more: changeable.filter((row) => row.about === null),
    kept: own.filter((row) => !row.web),
    onConnections: keys.length - own.length,
  };
}

