/**
 * `foxden email`: the products on the box sending mail from your own domain, in one step.
 *
 * Each product names its email keys differently (`RESEND_FROM_EMAIL`, `EMAIL_FROM`, `COMMUNICATIONS_EMAIL_FROM`,
 * `COMMUNICATIONS_RESEND_API_KEY`), Corsac also needs `EMAIL_BACKEND` switched from `none`, and Corsac's sender could
 * not be set at all (onboarding audit F11). The manifests say which key is which (`email.resendApiKeyEnv`, `fromEnv`,
 * `backendEnv`), so this command asks two things: the address to send from and a Resend API key, and writes each
 * product's own keys from them, recreates what changed, and says the DNS records the sending domain needs. Doctor's
 * SPF, DKIM and DMARC rows (`foxden checkup`) are the check.
 *
 * The key never travels in argv: it is typed at a masked prompt, read from `--resend-key-file` on this machine, or
 * read from stdin with `--resend-key-stdin`. Either half can be changed alone once the other is in place: a new key
 * keeps each product's sender, and a new sender keeps the key the box already holds.
 *
 * A product installed after mail was set up holds neither half. It takes the box's (`heldMail`: the one key the
 * products that hold one agree on, and the sender of those that are sending) the next time either half is set, or at
 * once with `foxden email sync`, which is what adding a product from Admin's console runs.
 */
import type { SeedOp } from "../env/seed.ts";
import { seedEnv } from "../env/seed.ts";
import { RealFs, type FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";
import { productOrRefuse } from "../product.ts";
import { cancelled, clackAsk, confirmGate } from "../term/ask.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { emitJson, failJson, help, note } from "../term/json.ts";
import { columns, paint } from "../term/render.ts";
import { emitHelp, flagFailure, truncateArg, wantsHelp } from "../term/usage.ts";
import type { OperateDeps } from "./deps.ts";
import { installedOn, recreateAll, type Installed } from "./domain.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { withRunnerGuard } from "./runner-failure.ts";
import { writeSuiteRecord } from "./suite.ts";
import { readAllStdin } from "../term/stdin.ts";

const USAGE = [
  "foxden email: usage: foxden email [set [--from <address>] [--resend-key-file <file> | --resend-key-stdin] | sync] [--yes] [--dry-run] [--json]",
  "  foxden email                       who each product on the box sends mail as, and whether it can",
  "  foxden email set                   on a terminal: the address to send from, then the Resend key",
  "  foxden email set --from hello@example.com --resend-key-file resend.key --yes",
  "  foxden email set --resend-key-stdin --yes   a new key alone, piped in; each product keeps its sender",
  "  foxden email set --from hello@example.com --yes   a new sender alone, once the box holds a key",
  "  foxden email sync --yes            a product added since: give it the key and the sender the others send with",
  "",
  "  One Resend account sends for every product (https://resend.com/api-keys; a key with",
  "  sending access). Add your domain there too: it gives you the SPF and DKIM records to make.",
].join("\n");

/** A Resend key: `re_` and its random part. Checked so a wrong paste is said before every product is recreated. */
export const RESEND_KEY = /^re_[A-Za-z0-9_]{16,}$/;
/** One mailbox, optionally with a display name: `hello@example.com` or `Acme <hello@example.com>`. */
const ADDRESS = /^(?:[^<>@\r\n]+ )?<?([^\s<>@]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+))>?$/i;

export interface EmailDeps extends OperateDeps {
  /** This machine's files: where `--resend-key-file` is read. */
  localFs?: FsPort;
  /** Test seam for `--resend-key-stdin`. */
  readStdin?: () => Promise<string>;
}

/** The products that send mail, as their manifests describe it. */
function senders(installed: readonly Installed[]): Installed[] {
  return installed.filter((p) => p.manifest.email?.used === true && p.manifest.email.resendApiKeyEnv !== undefined);
}

/** The sending domain of an address, or null when it is not one. */
export function sendingDomain(address: string): string | null {
  return ADDRESS.exec(address.trim())?.[2]?.toLowerCase() ?? null;
}

/** What a product holds under one of its mail keys, trimmed; blank when it has no such key. */
const holds = (p: Installed, key: string | undefined): string => (key === undefined ? "" : (p.env.get(key) ?? "").trim());

/**
 * The key and the sender this box already sends with, for a product that holds neither (one installed after mail was
 * set up). The key is the one value the products that hold a key agree on; the sender is the one address the
 * products that are sending agree on (a key, and the switch on `resend` where there is one), so the address `init`
 * seeds into Corsac before anything sends is never taken for the box's sender. Two different values are no answer.
 */
export function heldMail(installed: readonly Installed[]): { key?: string; from?: string } {
  const one = (values: string[]): string | undefined => {
    const distinct = [...new Set(values.filter((v) => v !== ""))];
    return distinct.length === 1 ? distinct[0] : undefined;
  };
  const sending = senders(installed);
  const ready = sending.filter((p) => {
    const email = p.manifest.email!;
    return holds(p, email.resendApiKeyEnv) !== "" && (email.backendEnv === undefined || holds(p, email.backendEnv) === "resend");
  });
  const key = one(sending.map((p) => holds(p, p.manifest.email!.resendApiKeyEnv)));
  const from = one(ready.map((p) => holds(p, p.manifest.email!.fromEnv)));
  return { ...(key !== undefined ? { key } : {}), ...(from !== undefined ? { from } : {}) };
}

/**
 * What `set` writes into each product's `.env`, by product id: the Resend key under the product's own name for it, the
 * address where the product has a sender of its own, and the backend switch where there is one. Only what changes.
 *
 * A half that was given replaces what a product holds. A half that was not is left exactly as the product holds it,
 * except that a product holding none takes `held`'s: what the box already sends with.
 */
export function emailOps(
  installed: readonly Installed[],
  from: string | undefined,
  key: string | undefined,
  held: { key?: string; from?: string } = {},
): Map<string, SeedOp[]> {
  const out = new Map<string, SeedOp[]>();
  for (const p of senders(installed)) {
    const email = p.manifest.email!;
    const ops: SeedOp[] = [];
    const set = (k: string | undefined, given: string | undefined, inherited: string | undefined): string => {
      const now = holds(p, k);
      const value = given ?? (now === "" ? inherited : undefined);
      if (k !== undefined && value !== undefined && now !== value) ops.push({ key: k, value });
      return value ?? now;
    };
    const keyAfter = set(email.resendApiKeyEnv, key, held.key);
    const fromAfter = set(email.fromEnv, from, held.from);
    // Library will not start holding one half without the other: it waits until both can be written.
    if (email.paired === true && (keyAfter === "") !== (fromAfter === "")) continue;
    // The switch is turned only for a product that holds a key once this is written: `resend` with no key sends nothing
    // and, in Pampas and Corsac, does not start.
    if (keyAfter !== "") set(email.backendEnv, "resend", undefined);
    if (ops.length > 0) out.set(p.manifest.id, ops);
  }
  return out;
}

/** The records a sending domain needs: Resend's two (it shows the exact values), and a DMARC policy to start from. */
export function recordsFor(domain: string): Array<[string, string, string]> {
  return [
    ["TXT", domain, "SPF: the value Resend shows for this domain (it names amazonses.com)"],
    ["TXT", `resend._domainkey.${domain}`, "DKIM: the public key Resend shows"],
    ["TXT", `_dmarc.${domain}`, "v=DMARC1; p=none; (tighten to quarantine once mail is landing)"],
  ];
}

export async function run(args: string[], deps: EmailDeps): Promise<number> {
  return withRunnerGuard("foxden email", args, deps.caps ?? processCapabilities(args, deps.env ?? {}), () => runEmail(args, deps));
}

async function runEmail(args: string[], deps: EmailDeps): Promise<number> {
  const env: Env = deps.env ?? {};
  const caps: Capabilities = deps.caps ?? processCapabilities(args, env);
  if (wantsHelp(args)) return emitHelp(args, "email", USAGE, caps);
  const badFlag = flagFailure("foxden email", args, caps, {
    boolean: ["--dry-run", "--yes", "-y", "--resend-key-stdin"],
    valued: ["--from", "--resend-key-file"],
    positionals: () => 1,
  });
  if (badFlag !== null) return badFlag;
  const json = args.includes("--json");
  const product = productOrRefuse(args, caps, env);
  if (!product) return 2;
  const verb = product.rest.find((a, i) => !a.startsWith("-") && !["--from", "--resend-key-file"].includes(product.rest[i - 1] ?? ""));
  if (verb !== undefined && verb !== "set" && verb !== "show" && verb !== "sync") {
    return failJson(json, `foxden email: unknown verb "${truncateArg(verb)}" (show, set or sync).\n  → foxden email --help   what each does`, { caps });
  }
  const refused = refuseOnLaptop({
    command: "foxden email",
    verb: "sets up the mail sent from",
    target: product.target,
    injectedRunner: deps.runner !== undefined,
    json,
    platform: deps.platform ?? caps.platform,
    caps,
    env,
  });
  if (refused !== null) return refused;
  const fs = deps.fs ?? product.target.fs;
  const installed = await installedOn(fs);
  const sending = senders(installed);
  if (sending.length === 0) {
    return failJson(
      json,
      installed.length === 0
        ? "foxden email: nothing is installed on this box yet.\n  → foxden init   install a product first"
        : "foxden email: nothing installed on this box sends mail.",
      { caps, code: 3, extra: { installed: installed.length > 0 } },
    );
  }
  if (verb !== "set" && verb !== "sync") return show(sending, caps, json);
  return set(args, sending, installed, { caps, env, json, fs, deps, runner: deps.runner ?? product.target.runner, host: product.target.host, sync: verb === "sync" });
}

function show(sending: readonly Installed[], caps: Capabilities, json: boolean): number {
  const rows = sending.map(({ manifest, env }) => {
    const email = manifest.email!;
    const keySet = (env.get(email.resendApiKeyEnv!) ?? "").trim() !== "";
    const backend = email.backendEnv === undefined ? null : (env.get(email.backendEnv) ?? "").trim() || null;
    const from = email.fromEnv === undefined ? null : (env.get(email.fromEnv) ?? "").trim() || null;
    const ready = keySet && (backend === null ? email.backendEnv === undefined : backend === "resend");
    return { id: manifest.id, name: manifest.name, from, ownSender: email.fromEnv !== undefined, keySet, backend, ready };
  });
  if (json) {
    emitJson({ products: rows, ready: rows.every((r) => r.ready) });
    return 0;
  }
  const lines = [
    ...columns(
      rows.map((r) => [
        `  ${r.name}`,
        r.from ?? paint(caps, r.ownSender ? "(no address yet)" : "(no sender of its own)", "dim"),
        r.ready ? paint(caps, "sending", "ok") : paint(caps, r.keySet ? `not sending (${r.backend ?? "off"})` : "no Resend key", "warn"),
      ]),
      caps.columns,
    ),
    "",
    rows.every((r) => r.ready)
      ? "  → foxden checkup   whether the sending domain's SPF, DKIM and DMARC are in place"
      : "  → foxden email set   send from your own address: the address, a Resend key, done",
  ];
  help(lines.join("\n"), caps);
  return 0;
}

interface SetCtx {
  caps: Capabilities;
  env: Env;
  json: boolean;
  fs: FsPort;
  deps: EmailDeps;
  runner: CommandRunner;
  host: string | null;
  /** `email sync`: neither half is given; a product that holds none takes what the box already sends with. */
  sync: boolean;
}

function flagValue(args: readonly string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  if (i >= 0) return args[i + 1];
  return args.find((a) => a.startsWith(`${flag}=`))?.slice(flag.length + 1);
}

async function set(args: readonly string[], sending: readonly Installed[], installed: readonly Installed[], ctx: SetCtx): Promise<number> {
  const { caps, json, fs, deps } = ctx;
  const interactive = caps.interactive && !json;
  const dryRun = args.includes("--dry-run");
  const ask = deps.ask ?? clackAsk;

  // The address: the flag, else asked, offered as what a product already sends from.
  let from = flagValue(args, "--from");
  const keyFile = flagValue(args, "--resend-key-file");
  const keyStdin = args.includes("--resend-key-stdin");
  const held = heldMail(installed);
  if (ctx.sync && (from !== undefined || keyFile !== undefined || keyStdin)) {
    return failJson(json, "foxden email sync: it takes no address and no key; it hands out the ones this box already sends with.\n  → foxden email set   a new address or a new key", { caps });
  }
  if (keyFile !== undefined && keyStdin) {
    return failJson(json, "foxden email: --resend-key-file and --resend-key-stdin both give the key; pass one of them.", { caps });
  }
  if (from === undefined && interactive && !ctx.sync) {
    const current = sending.map((p) => (p.manifest.email?.fromEnv ? p.env.get(p.manifest.email.fromEnv) : undefined)).find((v) => v && v.trim() !== "");
    const answer = await ask.text({
      message: "Send mail from which address? (on a domain you own, e.g. hello@example.com)",
      ...(current ? { initialValue: current.trim() } : {}),
      validate: (v) => (sendingDomain(v) === null ? "an email address, e.g. hello@example.com or Acme <hello@example.com>" : undefined),
    });
    if (cancelled(answer)) return 130;
    from = answer.trim();
  }
  // With no address, a key given on its own is a change of key: each product keeps the sender it has.
  if (from === undefined && keyFile === undefined && !keyStdin && !ctx.sync) return failJson(json, "foxden email: which address to send from? Pass --from <address>", { caps });
  const domain = from === undefined ? null : sendingDomain(from);
  if (from !== undefined && domain === null) return failJson(json, `foxden email: "${truncateArg(from)}" is not an email address (e.g. hello@example.com)`, { caps });

  // The key: a file on this machine, stdin, else a masked prompt. Never argv.
  let key: string | undefined;
  if (keyFile !== undefined) {
    const local = deps.localFs ?? new RealFs();
    if (!(await local.exists(keyFile))) return failJson(json, `foxden email: no file at "${truncateArg(keyFile)}"`, { caps });
    key = (await local.readFile(keyFile)).trim();
  } else if (keyStdin) {
    key = (await (deps.readStdin ?? readAllStdin)()).trim();
  } else if (interactive && !dryRun && !ctx.sync) {
    note("Resend sends for every product: https://resend.com/api-keys → Create API Key → sending access.", undefined, caps);
    const answer = await ask.password({ message: "Resend API key (paste it; it is not shown)" });
    if (cancelled(answer)) return 130;
    key = answer.trim();
  }
  // With no key, a sender given on its own is a change of sender, once the box holds a key: every product that
  // sends holds one, or those that do agree on it and the rest take theirs.
  const keyed = held.key !== undefined || sending.every((p) => holds(p, p.manifest.email!.resendApiKeyEnv) !== "");
  if (key === undefined && !dryRun && !keyed && !ctx.sync) {
    return failJson(json, "foxden email: no Resend key; pass --resend-key-file <file> (the key alone, chmod 600), or pipe it with --resend-key-stdin", { caps });
  }
  if (key !== undefined && !RESEND_KEY.test(key)) {
    return failJson(json, "foxden email: that does not look like a Resend API key (it starts with re_); nothing was changed.", { caps });
  }

  const ops = emailOps(installed, from, key ?? (dryRun && !keyed && !ctx.sync ? "re_unchanged_in_a_dry_run" : undefined), held);
  const changed = sending.filter((p) => ops.has(p.manifest.id));
  const plan = {
    from: from ?? null,
    domain,
    products: sending.map((p) => ({ id: p.manifest.id, name: p.manifest.name, keys: (ops.get(p.manifest.id) ?? []).map((o) => o.key) })),
    records: domain === null ? [] : recordsFor(domain).map(([type, name, value]) => ({ type, name, value })),
  };
  const what = ctx.sync ? "Hand out the mail key and sender" : from === undefined ? "Set the Resend key" : `Send from ${paint(caps, from, "heading")}`;
  if (!json) {
    note("", undefined, caps);
    note(`${what} on ${ctx.host ?? "this box"}:`, undefined, caps);
    for (const p of plan.products) note(`  ${p.name}: ${p.keys.length > 0 ? p.keys.join(", ") : paint(caps, "already set", "dim")}`, undefined, caps);
    if (changed.length > 0) note(paint(caps, "  Each product that changes is recreated, so it is down for a moment.", "dim"), undefined, caps);
  }
  if (dryRun) {
    if (json) emitJson({ dryRun: true, plan });
    else note("foxden email: dry run; nothing was changed.", undefined, caps);
    return 0;
  }
  if (changed.length > 0 && !caps.yes) {
    const gate = await confirmGate({
      canAsk: interactive,
      ask,
      question: ctx.sync ? "Hand them out?" : from === undefined ? "Set this Resend key?" : `Send from ${from}?`,
      initialValue: true,
      declined: "foxden email: nothing was changed.",
      json,
      caps,
      refusal: `foxden email: this would recreate ${changed.map((p) => p.manifest.name).join(", ")} on ${ctx.host ?? "this box"}`,
      extra: { plan },
    });
    if (gate !== "go") return gate;
  }

  for (const p of changed) await seedEnv(fs, `${p.manifest.installDir}/.env`, ops.get(p.manifest.id)!);
  try {
    await recreateAll(ctx.runner, fs, changed.map((p) => p.manifest));
  } catch (err) {
    return failJson(json, `foxden email: ${(err as Error).message}.\n  → foxden email set   run it again: what is already set is left as it is`, { caps, code: 1, extra: { changed: true, plan } });
  }
  // The box's shared record says what the products now send with, so doctor stops calling them different (soft-launch
  // test: a sender set from Admin's Connections left suite.env on the install-time address, and every
  // checkup read "running, but" for it). Admin's form runs this command, so both ways in are covered.
  if (!ctx.sync && (from !== undefined || key !== undefined)) {
    await writeSuiteRecord(fs, [
      ...(from !== undefined ? [{ key: "EMAIL_FROM", value: from }] : []),
      ...(key !== undefined ? [{ key: "RESEND_API_KEY", value: key }] : []),
    ]);
  }

  if (json) {
    emitJson({ changed: changed.length > 0, plan });
    return 0;
  }
  note("", undefined, caps);
  if (from === undefined || domain === null) {
    note(`${changed.length > 0 ? "Set" : "Already set"}: every product that sends mail holds the Resend key; each keeps its sender.`, undefined, caps);
    note("  → foxden email   who each product sends as, and whether it can", undefined, caps);
    return 0;
  }
  note(`${changed.length > 0 ? "Set" : "Already set"}: mail goes out from ${paint(caps, from, "heading")} once ${domain} is verified at Resend.`, undefined, caps);
  note(`Add ${domain} at https://resend.com/domains and make the records it shows, at whoever sells you the domain:`, undefined, caps);
  note(columns(recordsFor(domain).map(([type, name, value]) => [`  ${type}`, name, value]), caps.columns).join("\n"), undefined, caps);
  note("  → foxden checkup   whether SPF, DKIM and DMARC are in place (minutes after you make them)", undefined, caps);
  return 0;
}
