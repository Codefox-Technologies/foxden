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
import { displayWord } from "../catalog.ts";
import { plural } from "../term/format.ts";
import { ADMIN_PRODUCT_ID } from "./init/select-products.ts";
import { startsAutoUpdating } from "./init/plan.ts";
import { stepsForSelection, type InitStep } from "./init/steps.ts";

/** The install one-liner served by the auth app. */
const INSTALL_ONE_LINER = "curl -fsSL https://admin.codefox.ai/cli | bash";

interface Question {
  /** The operator's words: "registry pull token", not the flag. */
  label: string;
  /** The non-interactive spelling (§4.2). */
  flag: string;
  /** The same answer as an env var, in the shell or an `--env-file` line. */
  envVar: string;
  secret: boolean;
  optional: boolean;
}

interface WayIn {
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
    "Docker Engine + Compose, installed for you when the server has neither",
  ];
  if (manifest.ingress.mode === "self") {
    needs.push("ports 80 and 443 free: it ships its own TLS proxy and takes both");
    needs.push("a domain with an A record pointing at the server (Let's Encrypt issues the certificate)");
  } else {
    needs.push(
      `ports 80 and 443 for the shared foxden ingress (installed beside it); the app itself listens on loopback :${manifest.ingress.upstreamPort}`,
    );
    needs.push(`${manifest.ingress.subdomain}.<your domain> with an A record pointing at the server`);
  }
  needs.push(
    `outbound HTTPS to ${manifest.images.default.split("/")[0]}: ${plural(images.length, "image")} to pull (a registry login only if yours are private)`,
  );

  const runsWith: string[] = [];
  if (entry.id === ADMIN_PRODUCT_ID) {
    runsWith.push("joins any server that gets two or more apps, automatically: it is the suite's one sign-in");
  } else if (manifest.ingress.mode === "shared") {
    runsWith.push(
      `shares a server with the other ingress apps; beside any of them, ${loadManifest(ADMIN_PRODUCT_ID).title} is added automatically (one sign-in for the suite)`,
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
    does.push("start the updater (foxden-updater), which `foxden update` drives");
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
    { label: `the wizard, on ${where}`, command: `foxden install ${displayWord(entry.id)}` },
  ];
  if (!hasBox) {
    ways.unshift({ label: "first, name the VPS it goes on", command: "foxden server add user@host" });
  } else {
    ways.push({ label: "on a different VPS, from here", command: `foxden --host user@host install --products ${displayWord(entry.id)}` });
  }
  ways.push({
    label: "unattended: every answer as a flag (secrets from files, never argv)",
    command: `foxden install --non-interactive --products ${displayWord(entry.id)} ${required.map((q) => q.flag).join(" ")}`,
  });
  ways.push({
    label: `unattended, from one file: ${required.map((q) => `${q.envVar}=…`).join(" ")}, one per line (or an env dump on stdin: --env-file -)`,
    command: `foxden install --non-interactive --products ${displayWord(entry.id)} --env-file <file>`,
  });
  ways.push({
    label: "on the server itself, with nothing but a shell",
    command: `${INSTALL_ONE_LINER}  &&  foxden install ${displayWord(entry.id)}`,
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
