/**
 * A product's page: what the box needs, how big, what it runs beside, what the
 * wizard asks, what install does, every way to start it: all DERIVED from the
 * manifest and the same `stepsForSelection` the wizard asks by, never
 * hand-written, so the page cannot promise a step `init` will not take.
 * Pure: no I/O, no `process`; `list.ts` decides where it lands.
 */
import type { CatalogEntry } from "../catalog.ts";
import { loadManifest } from "../manifest/load.ts";
import type { Manifest } from "../manifest/schema.ts";
import { displayWord, switchedOffLine } from "../catalog.ts";
import type { Capabilities } from "../term/capabilities.ts";
import { plural } from "../term/format.ts";
import { asciify, dot, paint, symbol, visibleWidth, wrap } from "../term/render.ts";
import { ADMIN_PRODUCT_ID } from "./init/select-products.ts";
import { startsAutoUpdating } from "./init/plan.ts";
import { stepsForSelection, type InitStep } from "./init/steps.ts";
import { localIsServer } from "./menu.ts";

/** Which box a page is about: the connected host, this machine, or none. */
export interface Where {
  /** The words the page uses: the host, "this box", or the laptop line. */
  label: string;
  /** False on an unconnected laptop: `ways in` starts with `foxden connect`. */
  hasBox: boolean;
  host: string | null;
}

/** Being Linux is not being the box: a Linux laptop was offered "the wizard, on
 * this box" where `init` refuses. One predicate: `menu.ts`'s `localIsServer`. */
export function whereFor(host: string | null, platform: string, env: Record<string, string | undefined>): Where {
  if (host) return { label: host, hasBox: true, host };
  if (localIsServer(platform, env)) return { label: "this box", hasBox: true, host: null };
  return { label: "a Linux VPS (connect to one first)", hasBox: false, host: null };
}

/** The install one-liner served by the auth app. */
export const INSTALL_ONE_LINER = "curl -fsSL https://admin.codefox.ai/cli | bash";

export interface Question {
  /** The operator's words: "registry pull token", not the flag. */
  label: string;
  /** The non-interactive spelling (§4.2). */
  flag: string;
  /** The same answer as an env var, in the shell or an `--env-file` line. */
  envVar: string;
  secret: boolean;
  optional: boolean;
}

export interface WayIn {
  label: string;
  command: string;
}

export interface ProductFacts {
  id: string;
  name: string;
  installDir: string;
  tiers: Array<{ id: string; vcpu: number; ramGb: number; diskGb: number }>;
  /** What the box must have or allow. */
  needs: string[];
  /** Co-tenancy: what joins it, what it cannot share with. */
  runsWith: string[];
  /** What the wizard will ask, in the order it asks. */
  asks: Question[];
  /** What `init` does, in order. */
  does: string[];
  /** Every way to start the install. */
  ways: WayIn[];
}

/** `--registry-token-file` → "registry token"; `--admin-email` → "admin email". */
export function questionLabel(step: InitStep): string {
  return step.flag
    .replace(/^--/, "")
    .replace(/-file$/, "")
    .replace(/-/g, " ");
}

function questions(manifest: Manifest): Question[] {
  return stepsForSelection([manifest]).map((step) => ({
    label: questionLabel(step),
    flag: step.flagKind === "file" ? `${step.flag} <path>` : `${step.flag} <…>`,
    envVar: step.envVar,
    secret: step.secret === true,
    optional: step.optional === true,
  }));
}

/** The page's facts for an installable product; `where` names the box the
 * commands would run on. */
export function productFacts(entry: CatalogEntry, where: string, hasBox: boolean): ProductFacts | null {
  if (!entry.installable) return null;
  const manifest = loadManifest(entry.id);
  const images = manifest.images.repos;

  const needs: string[] = [
    "a Linux server on Ubuntu/Debian (apt), reached as root or with passwordless sudo",
    "Docker Engine + Compose, installed for you when the box has neither",
  ];
  if (manifest.ingress.mode === "self") {
    needs.push("ports 80 and 443 free: it ships its own TLS proxy and takes both");
    needs.push("a domain with an A record pointing at the box (Let's Encrypt issues the certificate)");
  } else {
    needs.push(
      `ports 80 and 443 for the shared foxden ingress (installed beside it); the app itself listens on loopback :${manifest.ingress.upstreamPort}`,
    );
    needs.push(`${manifest.ingress.subdomain}.<your domain> with an A record pointing at the box`);
  }
  needs.push(
    `outbound HTTPS to ${manifest.images.default.split("/")[0]}: ${plural(images.length, "image")} to pull (a registry login only if yours are private)`,
  );

  const runsWith: string[] = [];
  if (entry.id === ADMIN_PRODUCT_ID) {
    runsWith.push("joins any box that gets two or more products, automatically: it is the suite's one sign-in");
  } else if (manifest.ingress.mode === "shared") {
    runsWith.push(
      `shares a box with the other ingress products; beside any of them, ${loadManifest(ADMIN_PRODUCT_ID).name} is added automatically (one sign-in for the suite)`,
    );
  }
  if (manifest.ingress.mode === "self") {
    runsWith.push("its own TLS proxy when installed alone; a shared proxy and customer Admin when selected with the suite");
  }

  const generated = manifest.env.filter((r) => r.kind === "generated").length;
  const derived = manifest.env.filter((r) => r.kind === "derived").length;
  const prompted = manifest.env.filter((r) => r.kind === "prompted").length;
  const envParts = [
    generated > 0 ? `${plural(generated, "secret")} generated` : null,
    derived > 0 ? `${derived} derived from your answers` : null,
    prompted > 0 ? `${prompted} you supply` : null,
  ].filter((p): p is string => p !== null);

  const does: string[] = [
    "install Docker if it is missing (apt)",
    `fetch the stack files for ${manifest.productPath}, pinned to this foxden release`,
    `write ${manifest.installDir}/.env (0600): ${envParts.join(", ")}`,
    `docker login ${manifest.images.default.split("/")[0]} when you gave registry credentials (optional)`,
    `pull ${plural(images.length, "image")}: ${images.join(", ")}`,
  ];
  // A TAG row pins the release; only `foxden update` moves the pin.
  if (manifest.env.some((r) => r.key === "TAG")) does.push("pin TAG to the commit :latest resolves to (foxden update moves it)");
  if (manifest.migrate) does.push(`run the database migrations (compose service \`${manifest.migrate.service}\`)`);
  if (manifest.ingress.mode === "shared") {
    does.push(`bring up the shared ingress for ${manifest.ingress.subdomain}.<your domain> (TLS by Let's Encrypt)`);
  }
  does.push(`start the stack (${manifest.stack.name}) and wait for ${manifest.health.url} to report healthy`);
  does.push(`install the nightly backup (${manifest.backup.script}, cron ${manifest.backup.cron})`);
  if (manifest.updater) {
    does.push("start the updater sidecar that `foxden update` drives");
    if (manifest.updater.manualOnly === true) {
      does.push("leave automatic updates off: it rolls only when you run foxden update, never by itself");
    } else if (startsAutoUpdating(manifest)) {
      does.push("switch automatic updates on for a new install: each new build, snapshot first, rolled back if unhealthy (foxden update --auto off stops them; an install that exists keeps its choice)");
    } else {
      does.push("keep it current: foxden update --auto on (off until you say so)");
    }
  }

  const required = questions(manifest).filter((q) => !q.optional);
  const ways: WayIn[] = [
    { label: `the wizard, on ${where}`, command: `foxden init --products ${displayWord(entry.id)}` },
  ];
  if (!hasBox) {
    ways.unshift({ label: "first, name the VPS it goes on", command: "foxden connect user@host" });
  } else {
    ways.push({ label: "on a different VPS, from here", command: `foxden --host user@host init --products ${displayWord(entry.id)}` });
  }
  ways.push({
    label: "unattended: every answer as a flag (secrets from files, never argv)",
    command: `foxden init --non-interactive --products ${displayWord(entry.id)} ${required.map((q) => q.flag).join(" ")}`,
  });
  ways.push({
    label: `unattended, from one file: ${required.map((q) => `${q.envVar}=…`).join(" ")}, one per line (or an env dump on stdin: --env-file -)`,
    command: `foxden init --non-interactive --products ${displayWord(entry.id)} --env-file <file>`,
  });
  ways.push({
    label: "on the box itself, with nothing but a shell",
    command: `${INSTALL_ONE_LINER}  &&  foxden init --products ${displayWord(entry.id)}`,
  });

  return {
    id: entry.id,
    name: entry.name,
    installDir: manifest.installDir,
    tiers: [...manifest.sizing.tiers]
      .sort((a, b) => a.vcpu - b.vcpu)
      .map((t) => ({ id: t.id, vcpu: t.vcpu, ramGb: t.ramGb, diskGb: t.diskGb })),
    needs,
    runsWith,
    asks: questions(manifest),
    does,
    ways,
  };
}

/** The page's lines below the title block; the caller indents. EVERY section
 * goes through `wrap`: one that did not emitted a 257-cell line into 80. */
export function factsLines(caps: Capabilities, facts: ProductFacts, full = false): string[] {
  const dim = (t: string) => paint(caps, t, "dim");
  const head = (t: string) => paint(caps, t, "heading");
  const d = dot(caps);
  const lines: string[] = [];
  // The caller indents by two; every line adds its own bullet gutter on top.
  const room = Math.max(24, caps.columns - 4);
  /** One line, wrapped, its tail hanging under the text not at column 0. */
  const push = (prefix: string, text: string, hang = 0) => {
    const indent = visibleWidth(prefix);
    for (const [i, line] of wrap(asciify(caps, text), room - indent, 0).entries()) {
      lines.push(i === 0 ? `${prefix}${line}` : `${" ".repeat(indent + hang)}${line}`);
    }
  };

  lines.push(head("box"));
  if (facts.tiers.length === 1) {
    const t = facts.tiers[0]!;
    push("  ", `smallest box: ${t.vcpu} vCPU ${d} ${t.ramGb} GB RAM ${d} ${t.diskGb} GB disk`);
  } else {
    const t = facts.tiers[0]!;
    push("  ", `smallest box: ${t.vcpu} vCPU ${d} ${t.ramGb} GB RAM ${d} ${t.diskGb} GB disk  ${dim(`(${t.id})`)}`);
    for (const tier of facts.tiers.slice(1)) {
      push("  ", `${dim("or")} ${tier.vcpu} vCPU ${d} ${tier.ramGb} GB RAM ${d} ${tier.diskGb} GB disk  ${dim(`(${tier.id})`)}`);
    }
  }

  // The smallest box and the ways to install are the page. What it needs, runs with, asks and does is `--full`.
  if (full) {
  lines.push("");
  lines.push(head("needs"));
  for (const need of facts.needs) push(`  ${dim(d)} `, need);

  if (facts.runsWith.length > 0) {
    lines.push("");
    lines.push(head("runs with"));
    for (const line of facts.runsWith) push(`  ${dim(d)} `, line);
  }

  lines.push("");
  lines.push(head("the wizard asks for"));
  // Wrapped: at 40 columns it ran off the edge and broke mid-word.
  const asks = facts.asks.map((q) => q.label + (q.secret ? dim(" (secret)") : "") + (q.optional ? dim(" (optional)") : ""));
  let row = "";
  for (const ask of asks) {
    const next = row === "" ? ask : `${row}${dim(` ${d} `)}${ask}`;
    if (row !== "" && visibleWidth(next) > room) {
      push("  ", row);
      row = ask;
    } else {
      row = next;
    }
  }
  // One ask alone can exceed 40 columns, so the row still gets wrapped.
  if (row !== "") push("  ", row);

  lines.push("");
  lines.push(head("install will"));
  facts.does.forEach((step, i) => push(`  ${dim(`${i + 1}.`)} `, step));

  }

  lines.push("");
  lines.push(head("ways in"));
  // Three at most: the wizard (or connecting first), another server, unattended. The rest is `--full`.
  for (const way of full ? facts.ways : facts.ways.slice(0, 3)) {
    // Hangs two in, so a continuation cannot read as the next command.
    push("  ", paint(caps, way.command, "accent"), 2);
    push("    ", dim(way.label));
  }
  if (!full) {
    lines.push("");
    lines.push(dim(`foxden list ${displayWord(facts.id)} --full   what it needs, what the wizard asks and what the install does`));
  }
  return lines;
}

/** The "installable" verdict line for a card or a page. */
export function installableLine(
  caps: Capabilities,
  entry: CatalogEntry,
  where: string,
  /** Kept for the caller's shape: the no-box label carries its own dash. */
  _hasBox: boolean,
): string {
  if (entry.disabled) return paint(caps, asciify(caps, `${dot(caps)} ${switchedOffLine(entry.name)}`), "dim");
  // A manifest with no install path (Cape, Pulse: `operateOnly`) is still operated
  // here, so "no manifest" would be untrue of it; sizing comes only from a manifest.
  if (!entry.installable && entry.sizing !== null)
    return paint(caps, asciify(caps, `${dot(caps)} operated by foxden, not installed by it`), "dim");
  if (!entry.installable)
    return paint(caps, asciify(caps, `${dot(caps)} not installable with this build: no manifest compiled in`), "dim");
  return `${paint(caps, symbol(caps, "ok"), "ok")} installable on ${asciify(caps, where)}`;
}
