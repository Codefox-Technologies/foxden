import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { suiteFactKeyFor } from "@codefox/shared/env/suite.ts";
import { refusal } from "../../src/commands/config.ts";
import { pairingFor, type InitFacts, type PlanOptions } from "../../src/commands/init/plan.ts";
import { publicOriginKey } from "../../src/manifest/keys.ts";
import { INSTALLABLE_IDS, MANIFEST_IDS, NOT_INSTALLABLE, loadManifest, spliceShared } from "../../src/manifest/load.ts";
import { localOrigin, manifestSchema, type Manifest } from "../../src/manifest/schema.ts";
import { parse } from "yaml";

const NAME = "([A-Za-z_][A-Za-z0-9_]*)";

// Repo root from this file's location (cwd-independent); each manifest names its env
// contract via `envExample`, so the drift test is table-driven.
function exampleKeys(repoRelativePath: string, pattern: RegExp): string[] {
  const abs = fileURLToPath(new URL(`../../../../${repoRelativePath}`, import.meta.url));
  const keys = readFileSync(abs, "utf8")
    .split("\n")
    .map((line) => pattern.exec(line)?.[1])
    .filter((k): k is string => Boolean(k));
  return [...new Set(keys)];
}

// The key regexp NEEDS its digit class: `[A-Z_]+` missed GOOGLE_SA_KEY_BASE64,
// ACQUISITION_V2 and Arctic's three SSO keys, hiding three undeclared keys — one a secret — from the
// test whose job is exactly that (audit 07, 7.16).
const envExampleKeys = (p: string) => exampleKeys(p, new RegExp(`^${NAME}=`));

/**
 * Whether the product an env example belongs to is in this tree. The public export leaves Pulse out while its
 * manifest stays compiled in (operateOnly), so a test that reads the example skips there rather than passing.
 */
const exampleInTree = (repoRelativePath: string): boolean =>
  existsSync(fileURLToPath(new URL(`../../../../${repoRelativePath.split("/").slice(0, 2).join("/")}`, import.meta.url)));

/** Keys an example file mentions only as `#KEY=` — the blind spot that kept
 * `BACKUP_RCLONE_REMOTE` out of Pampas' contract while the hand-over screen told
 * operators to `config set` it (audit 08-H2). */
const commentedEnvExampleKeys = (p: string) => exampleKeys(p, new RegExp(`^#\\s?${NAME}=`));

/**
 * Commented-out example keys a manifest does NOT declare, pinned per product. Not a
 * failure (a `#KEY=` legitimately documents an optional setting) and not a warn (nobody
 * reads one in a green run — how 08-H2 survived), so it is pinned: commenting out a key
 * fails here until someone decides which — the CLI writes it or offers `config set` →
 * the manifest, uncommented and blank; operator-only → this list.
 */
const COMMENTED_KEYS_NOT_IN_MANIFEST: Record<string, readonly string[]> = {
  recall: [],
  fennec: [],
  management: [
    "FOXDEN_RELEASE_TOKEN",
    // The free-address service: only Codefox can write records under
    // codefox.ai, so only admin.example.com sets these; a box foxden installs leaves them unset, and init never asks.
    "HOSTED_NAMES_DOMAIN",
    "HOSTED_NAMES_DNS_ZONE",
    "GODADDY_PAT",
    "GODADDY_API_KEY",
    "GODADDY_API_SECRET",
    "HOSTED_NAMES_WEEKLY_CAP",
    "HOSTED_NAMES_LIVE_CAP",
  ],
  pampas: ["FORMS_ORIGIN"],
  communications: [],
  cape: [],
  library: [],
  corsac: [
    "BACKUP_KEEP_DAYS",
    "BACKUP_ALERT_CMD",
    "BACKUP_HEARTBEAT_CMD",
  ],
  // The console's suite switcher keys moved into the manifest:
  // every product's compose now passes every suite key, so the origins and
  // CODEFOX_SUITE are part of the contract rather than operator-only extras.
  pulse: [],
};

describe.each(MANIFEST_IDS.map((id) => [id] as const))("manifests/%s.yaml", (id) => {
  test("loads and validates against the schema", () => {
    const manifest = loadManifest(id);
    expect(manifest.id).toBe(id);
    expect(manifest.stack.nameSource).toBe("manifest");
  });

  test("id and name match packages/shared/src/apps/registry.ts (no fork)", () => {
    const manifest = loadManifest(id);
    const entry = SUITE_APPS.find((app) => app.id === manifest.id);
    expect(entry).toBeDefined();
    expect(entry?.name).toBe(manifest.name);
  });

  test("a shared-ingress subdomain matches the registry's (no second source)", () => {
    // Two spellings of one host label serve a product on a name the others link
    // nowhere, so registry and manifest `subdomain` are pinned together.
    const manifest = loadManifest(id);
    if (manifest.ingress.mode !== "shared") return;
    const entry = SUITE_APPS.find((app) => app.id === manifest.id);
    expect(entry).toBeDefined();
    expect(manifest.ingress.subdomain).toBe(entry!.subdomain);
  });

  test("the suite record's mail facts reach the keys this manifest's email block names", () => {
    // `foxden suite sync` writes RESEND_API_KEY and EMAIL_FROM under the product's spelling (SUITE_FACT_SPELLINGS);
    // with no spelling for LIBRARY_EMAIL_FROM it handed Library the key alone, and Library refused to boot (FL-25).
    const email = loadManifest(id).email;
    if (!email?.used) return;
    if (email.resendApiKeyEnv) expect(suiteFactKeyFor(id as AppId, "RESEND_API_KEY")).toBe(email.resendApiKeyEnv);
    if (email.fromEnv) expect(suiteFactKeyFor(id as AppId, "EMAIL_FROM")).toBe(email.fromEnv);
  });

  test("a Resend callback path has a public origin to hang off", () => {
    // doctor expects the webhook at that row's .env value + the path; with no row it can name no URL and passes on
    // whatever webhook the key happens to hold.
    const manifest = loadManifest(id);
    if (!manifest.email?.webhookCallbackPath) return;
    expect(publicOriginKey(manifest)).not.toBeNull();
  });

  test.skipIf(!exampleInTree(loadManifest(id).envExample))("every KEY= in the env example is managed or unmanaged, and no manifest key is absent from it", () => {
    const manifest = loadManifest(id);
    const fileKeys = new Set(envExampleKeys(manifest.envExample));
    expect(fileKeys.size).toBeGreaterThan(0);

    const managedKeys = manifest.env.map((row) => row.key);
    const manifestKeys = new Set([...managedKeys, ...manifest.unmanaged]);

    const missingFromManifest = [...fileKeys].filter((k) => !manifestKeys.has(k));
    expect(missingFromManifest).toEqual([]);

    const missingFromFile = [...manifestKeys].filter((k) => !fileKeys.has(k));
    expect(missingFromFile).toEqual([]);

    // The refine guarantees no key is in both; the counts show the shape on failure.
    expect(managedKeys.length + manifest.unmanaged.length).toBe(fileKeys.size);
  });

  test.skipIf(!exampleInTree(loadManifest(id).envExample))("a commented-out #KEY= in the env example is either in the manifest or a pinned operator-only key", () => {
    const manifest = loadManifest(id);
    const manifestKeys = new Set([...manifest.env.map((row) => row.key), ...manifest.unmanaged]);
    const pinned = new Set(COMMENTED_KEYS_NOT_IN_MANIFEST[id] ?? []);

    const undeclared = commentedEnvExampleKeys(manifest.envExample).filter((k) => !manifestKeys.has(k));
    expect(undeclared.filter((k) => !pinned.has(k))).toEqual([]);
    // The other direction: a stale pin is how a list like this stops meaning anything.
    expect([...pinned].filter((k) => !undeclared.includes(k))).toEqual([]);
  });
});

/**
 * The keys a product's compose passes to its containers that its contract deliberately leaves out, each with why.
 * Every other one is a key the product reads and `foxden config set` must therefore accept (FL-25: Pampas' captcha
 * and SMTP keys, Communications' Turnstile pair and Arctic's bot accounts were passed, read, and refused).
 */
const PASSED_NOT_IN_CONTRACT: Record<string, Record<string, string>> = {
  management: {
    AUTH_GOOGLE_CLIENT_ID: "a retired name, renamed at boot with a warning",
    AUTH_GOOGLE_CLIENT_SECRET: "a retired name, renamed at boot with a warning",
    CODEFOX_BOX_KEY: "foxden's own key, which every link derives from; no command writes it by hand",
    ...Object.fromEntries(
      ["FOXDEN_RELEASE_TOKEN", "HOSTED_NAMES_DOMAIN", "HOSTED_NAMES_DNS_ZONE", "GODADDY_PAT", "GODADDY_API_KEY", "GODADDY_API_SECRET", "HOSTED_NAMES_WEEKLY_CAP", "HOSTED_NAMES_LIVE_CAP"]
        .map((k) => [k, "Codefox's own Admin only (releases and the free-address service); a box foxden installs never sets it"]),
    ),
  },
  pampas: {
    FORMS_ORIGIN: "one origin (founder ruling 2026-08-28): the shared ingress serves forms.<domain> alone",
    ...Object.fromEntries(
      ["PAMPAS_AI_MODEL", "OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_ZDR", "OPENROUTER_PROVIDER_ORDER", "OPENROUTER_ALLOW_FALLBACKS"]
        .map((k) => [k, "retired (AI is Admin's gateway); passed only so the boot names it"]),
    ),
  },
  communications: {
    POSTGRES_DB: "the database's name; changing it points the stack at a database that is not there",
    POSTGRES_USER: "the database owner's name; changing it locks the stack out of its own data",
  },
  cape: {
    TWILIO_EDGE: "passed so Cape refuses it at boot (it moves every REST call off api.twilio.com)",
    TWILIO_REGION: "passed so Cape refuses it at boot (it moves every REST call off api.twilio.com)",
  },
  pulse: { BETTER_AUTH_SECRET: "APP_SECRET's retired name, copied across by the API" },
};

/** Contract keys no app container reads, each with why: the box's own (the updater sidecar's, compose's, the backup
 * and monitor scripts') by prefix, and the rest by name. */
const BOX_ONLY = /^(UPDATER_|BACKUP_|MONITOR_|COMPOSE_)/;
const IN_CONTRACT_NOT_PASSED: Record<string, Record<string, string>> = {
  fennec: {
    DATABASE_URL: "the owner's URL; compose builds each service's own inline",
    SEED_OWNER_NAME: "read by the seed scripts alone, never the running app",
  },
  management: { DATABASE_URL: "the owner's URL; compose builds each service's own inline" },
  pampas: {
    DATABASE_URL: "the owner's URL; compose builds each service's own inline",
    PAMPAS_PUBLIC_FORMS: "set only by the public demo suite's own compose",
  },
  cape: { CAPE_RECORDINGS_REMOTE: "read by deploy/backup.sh --recordings on the box" },
  library: {
    LIBRARY_FILES_REMOTE: "read by the box's backup script",
    LIBRARY_PUBLIC_LINKS: "set only by the public demo suite's own compose",
  },
  pulse: { GITHUB_APP_PRIVATE_KEY_PATH: "a host path the container cannot see; GITHUB_APP_PRIVATE_KEY carries the key inline" },
};

/** What a manifest's compose files hand the app containers (the updater sidecar aside, which reads the whole .env):
 * keys passed by name, keys interpolated anywhere, and whether some container reads the whole .env. */
function composeReach(manifest: Manifest): { passed: Set<string>; interpolated: Set<string>; wholeEnv: boolean } {
  const passed = new Set<string>();
  const interpolated = new Set<string>();
  let wholeEnv = false;
  for (const file of manifest.stack.composeFiles) {
    const text = readFileSync(fileURLToPath(new URL(`../../../../${manifest.productPath}/${file}`, import.meta.url)), "utf8");
    for (const m of text.matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)) interpolated.add(m[1]!);
    const doc = parse(text, { merge: true, maxAliasCount: -1 }) as { services?: Record<string, { env_file?: unknown; environment?: unknown }> };
    for (const [name, service] of Object.entries(doc.services ?? {})) {
      if (name === "updater") continue;
      if (JSON.stringify(service.env_file ?? "").includes(".env")) wholeEnv = true;
      const env = service.environment;
      if (Array.isArray(env)) {
        for (const line of env) if (!String(line).includes("=")) passed.add(String(line));
      } else if (env && typeof env === "object") {
        for (const [key, value] of Object.entries(env)) {
          if (value === null) passed.add(key);
          else for (const m of String(value).matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)) passed.add(m[1]!);
        }
      }
    }
  }
  return { passed, interpolated, wholeEnv };
}

describe.each(MANIFEST_IDS.map((id) => [id] as const))("manifests/%s.yaml against its compose", (id) => {
  const manifest = loadManifest(id);
  const inTree = existsSync(fileURLToPath(new URL(`../../../../${manifest.productPath}/${manifest.stack.composeFiles[0]}`, import.meta.url)));
  const contract = new Set([...manifest.env.map((r) => r.key), ...manifest.unmanaged]);

  test.skipIf(!inTree)("every key the compose passes is one `foxden config set` accepts, or a named exception", () => {
    const { passed } = composeReach(manifest);
    const exceptions = PASSED_NOT_IN_CONTRACT[id] ?? {};
    const missing = [...passed].filter((k) => !contract.has(k) && !(k in exceptions) && k !== manifest.images.registryEnv);
    expect(missing).toEqual([]);
    expect(Object.keys(exceptions).filter((k) => !passed.has(k) || contract.has(k))).toEqual([]);
  });

  test.skipIf(!inTree)("every contract key reaches a container, or is the box's own", () => {
    const { passed, interpolated, wholeEnv } = composeReach(manifest);
    if (wholeEnv) return;
    const exceptions = IN_CONTRACT_NOT_PASSED[id] ?? {};
    const unreached = [...contract].filter((k) => !passed.has(k) && !interpolated.has(k) && !BOX_ONLY.test(k) && !(k in exceptions));
    expect(unreached).toEqual([]);
    expect(Object.keys(exceptions).filter((k) => passed.has(k) || interpolated.has(k) || !contract.has(k))).toEqual([]);
  });
});

/** The generated secrets each manifest promises to mint. The drift test compares
 * `env[].key ∪ unmanaged` flat, so a key MOVED from `env` to `unmanaged` passes while
 * `init` silently stops writing a secret the stack demands. Presence is not the
 * contract; kind is (audit 07, 7.17). */
const GENERATED_SECRETS: Record<string, string[]> = {
  recall: ["BOT_SERVICE_SECRET", "AUTH_SECRET", "ARCTIC_UPDATER_SECRET", "ARCTIC_BASIC_AUTH_HASH", "CRON_SECRET", "POSTGRES_PASSWORD", "ARCTIC_SETUP_TOKEN"],
  fennec: ["POSTGRES_PASSWORD", "FENNEC_DB_APP_PASSWORD", "APP_SECRET", "ACQUISITION_WORKER_SECRET", "UPDATER_SECRET"],
  management: [
    "APP_SECRET",
    "POSTGRES_PASSWORD",
    "ADMIN_DB_APP_PASSWORD",
    "ADMIN_SETUP_TOKEN",
    "FEED_SECRET_RECALL",
    "FEED_SECRET_FENNEC",
    "FEED_SECRET_CORSAC",
    "FEED_SECRET_PULSE",
    "FEED_SECRET_PAMPAS",
    "FEED_SECRET_COMMUNICATIONS",
    "FEED_SECRET_CAPE",
    "FEED_SECRET_LIBRARY",
    "UPDATER_SECRET",
  ],
  pampas: ["APP_SECRET", "POSTGRES_PASSWORD", "PAMPAS_DB_APP_PASSWORD", "UPDATER_SECRET", "PAMPAS_SETUP_TOKEN"],
  corsac: ["APP_SECRET", "POSTGRES_PASSWORD", "CORSAC_DB_APP_PASSWORD", "UPDATER_SECRET", "CORSAC_SETUP_TOKEN"],
  communications: ["APP_SECRET", "POSTGRES_PASSWORD", "COMMUNICATIONS_DB_APP_PASSWORD", "COMMUNICATIONS_SETUP_TOKEN", "UPDATER_SECRET"],
  cape: ["APP_SECRET", "POSTGRES_PASSWORD", "CAPE_DB_APP_PASSWORD", "CAPE_ENGINE_SECRET", "UPDATER_SECRET", "CAPE_SETUP_TOKEN"],
  library: ["APP_SECRET", "POSTGRES_PASSWORD", "LIBRARY_DB_APP_PASSWORD", "UPDATER_SECRET", "LIBRARY_SETUP_TOKEN"],
  pulse: ["POSTGRES_PASSWORD", "PULSE_DB_APP_PASSWORD", "MINIO_PASSWORD", "APP_SECRET", "UPDATER_SECRET"],
};

describe.each(MANIFEST_IDS.map((id) => [id] as const))("manifests/%s.yaml generated secrets", (id) => {
  test("mints exactly the secrets pinned for it, and every one is still marked secret", () => {
    const manifest = loadManifest(id);
    const generated = manifest.env.filter((row) => row.kind === "generated");
    expect(generated.map((row) => row.key).sort()).toEqual([...(GENERATED_SECRETS[id] ?? [])].sort());
    // `secret: true` keeps the value out of logs, the bundle and the hand-over screen;
    // losing it leaks on the next `support-bundle`, and set equality cannot see that.
    expect(generated.filter((row) => row.secret !== true).map((row) => row.key)).toEqual([]);
  });

  test("no pinned generated secret has been demoted to unmanaged (init would stop seeding it)", () => {
    const manifest = loadManifest(id);
    const unmanaged = new Set(manifest.unmanaged);
    expect([...(GENERATED_SECRETS[id] ?? [])].filter((key) => unmanaged.has(key))).toEqual([]);
  });
});

describe("manifests/ holds no file nobody tests", () => {
  test("every .yaml is compiled in", () => {
    const files = readdirSync(fileURLToPath(new URL("../../manifests/", import.meta.url))).filter((f) => f.endsWith(".yaml") && !f.startsWith("_")) // _shared.yaml is row sets, not a product
      .map((f) => f.replace(/\.yaml$/, "")).sort();
    expect(files).toEqual([...MANIFEST_IDS].sort());
  });
});

describe("operateOnly: compiled in for the operate commands, never installed", () => {
  test("NOT_INSTALLABLE is exactly the manifests that say so, read the way zod reads them", () => {
    // load.ts reads the flag off the raw text so importing it parses nothing;
    // this is what keeps that read honest against the schema's.
    expect(NOT_INSTALLABLE).toEqual(MANIFEST_IDS.filter((id) => loadManifest(id).operateOnly));
    expect(INSTALLABLE_IDS).toEqual(MANIFEST_IDS.filter((id) => !loadManifest(id).operateOnly));
  });
  test("which products those are: each one a ruling, not a default", () => {
    // Pulse: rolled by its own deploy through the
    // sidecar, with no install path built yet (its .env has secrets minted on
    // other boxes, and no wizard step asks for them). Library was one until the
    // build phase's release 6, when init learned to stage its renderer's profile.
    expect(NOT_INSTALLABLE).toEqual(["pulse"]);
  });
});

describe("cape.yaml specifics (stage 11)", () => {
  test("D3 (5 Nov 2026): compiled in, and installed by init", () => {
    expect(MANIFEST_IDS).toContain("cape");
    expect(loadManifest("cape").name).toBe("Cape");
    expect(NOT_INSTALLABLE).not.toContain("cape");
    expect(INSTALLABLE_IDS).toContain("cape");
  });
  test("ships the updater sidecar, gated on the deploy health URL that sees the engine", () => {
    const m = loadManifest("cape");
    expect(m.updater).toEqual({ container: "updater", secretEnv: "UPDATER_SECRET", appId: "cape-updater", manualOnly: true });
    expect(m.health).toEqual({ url: "http://127.0.0.1:3430/api/healthz/deploy", versionField: "version" });
    expect(m.ingress).toEqual({ mode: "shared", subdomain: "calls", upstreamPort: 3430 });
    // The compose file's updater carries the same id, and stops the engine and app before its snapshot.
    const compose = readFileSync(fileURLToPath(new URL("../../../../products/cape/docker-compose.deploy.yml", import.meta.url)), "utf8");
    expect(compose).toContain("UPDATER_APP_ID: cape-updater");
    expect(compose).toContain("UPDATER_HEALTH_URL: http://app:3000/api/healthz/deploy");
    expect(compose).toContain("UPDATER_STOP_FIRST: engine app");
    expect(compose).toContain('"127.0.0.1:${CAPE_PORT:-3430}:3000"');
  });
  test("never regenerates APP_SECRET on restore — it seals stored documents and the saved phone account", () => {
    const m = loadManifest("cape");
    expect(m.restore.regenerateSecrets).not.toContain("APP_SECRET");
    expect(m.restore.regenerateSecrets).toEqual([]);
  });
  test("D33 is the founder's: nothing pins the phone network", () => {
    const m = loadManifest("cape");
    expect(m.env.find((row) => row.key === "CAPE_VOICE_DRIVER")?.kind).toBe("optional");
  });
});

describe("library.yaml specifics (installed by init since the build phase's release 6)", () => {
  test("compiled in, and installed by init", () => {
    expect(MANIFEST_IDS).toContain("library");
    expect(loadManifest("library").name).toBe("Vulpes");
    expect(NOT_INSTALLABLE).not.toContain("library");
    expect(INSTALLABLE_IDS).toContain("library");
  });
  test("stages the renderer's seccomp profile beside the compose file that names it", () => {
    const m = loadManifest("library");
    expect(m.stack.files).toEqual(["renderer/seccomp.json"]);
    const compose = readFileSync(fileURLToPath(new URL("../../../../products/library/docker-compose.deploy.yml", import.meta.url)), "utf8");
    for (const file of m.stack.files) expect(compose).toContain(`./${file}`);
  });
  test("a fresh install can make its first admin: the setup token is generated, and the hand-over shows the link", () => {
    const m = loadManifest("library");
    expect(m.env.find((row) => row.key === "LIBRARY_SETUP_TOKEN")).toMatchObject({ kind: "generated", gen: "hex32", secret: true });
    expect(m.setupLink).toEqual({ tokenKey: "LIBRARY_SETUP_TOKEN", path: "/setup?token=" });
  });
  test("ships the updater sidecar its compose file names, gated on the app and the collab service", () => {
    const m = loadManifest("library");
    expect(m.updater).toEqual({ container: "updater", secretEnv: "UPDATER_SECRET", appId: "library-updater" });
    expect(m.health).toEqual({ url: "http://127.0.0.1:3480/api/health", versionField: "version" });
    expect(m.ingress).toEqual({ mode: "shared", subdomain: "library", upstreamPort: 3480, routes: [{ pathPrefix: "/collab", upstreamPort: 3481 }] });
    const compose = readFileSync(fileURLToPath(new URL("../../../../products/library/docker-compose.deploy.yml", import.meta.url)), "utf8");
    expect(compose).toContain("UPDATER_APP_ID: library-updater");
    expect(compose).toContain("UPDATER_HEALTH_URL: http://app:3480/api/health");
    expect(compose).toContain("UPDATER_HEALTHY_SERVICES: collab");
    expect(compose).toContain("UPDATER_STOP_FIRST: collab app extractor");
    expect(compose).toContain('"127.0.0.1:${LIBRARY_PORT:-3480}:3480"');
    expect(compose).toContain('"127.0.0.1:${LIBRARY_COLLAB_PORT:-3481}:3481"');
  });
  // The public copy holds back the deploy workflows; there is no slot to compare with there.
  const libraryDeploy = fileURLToPath(new URL("../../../../.github/workflows/library-deploy.yml", import.meta.url));
  test.skipIf(!existsSync(libraryDeploy))("its backup's cron is the slot library-deploy.yml installs", () => {
    const workflow = readFileSync(libraryDeploy, "utf8");
    const [min, hour] = loadManifest("library").backup.cron.split(" ");
    expect(workflow).toContain(`backup-at: "${min} ${hour}"`);
  });
});

/** The five products on the shared updater sidecar (Arctic runs its own image
 * and its own auto-update switch, ARCTIC_AUTO_UPDATE, which lib/auto-update.ts
 * reads while no admin has chosen). */
const SIDECAR_IDS = ["fennec", "pampas", "corsac", "management", "communications"] as const;
const FLAG01 = { kind: "optional", shape: "flag01" } as const;
const WHOLE = { kind: "optional", shape: "whole-number" } as const;

// entrypoint.sh turns the loop on only for a literal `1`, and config.sh refuses a
// non-digit number at startup, so an unshaped row lets `config set` write a value
// that is silently off or a sidecar that will not start.
test.each([
  ...SIDECAR_IDS.flatMap(
    (id) =>
      [
        [id, "UPDATER_AUTO_UPDATE", FLAG01],
        [id, "UPDATER_MIN_FREE_GB", WHOLE],
        [id, "UPDATER_SNAPSHOT_KEEP", WHOLE],
      ] as const,
  ),
  ["recall", "ARCTIC_AUTO_UPDATE", FLAG01],
  ["recall", "UPDATER_MIN_FREE_GB", WHOLE],
  // The admin's own domain on a fresh box, never an example file's value, such as
  // your-org.com.
  ...(["fennec", "pampas", "corsac", "recall"] as const).map(
    (id) => [id, "ALLOWED_EMAIL_DOMAINS", { kind: "derived", from: "adminEmail", shape: "email-domain" }] as const,
  ),
] as const)("manifests/%s.yaml shapes %s the way the sidecar enforces it", (id, key, row) => {
  expect(loadManifest(id).env.find((r) => r.key === key)).toEqual({ key, ...row });
});

describe.each(MANIFEST_IDS.map((id) => [id] as const))("manifests/%s.yaml keys the CLI itself reads or writes", (id) => {
  test("the updater secret is a generated row", () => {
    const manifest = loadManifest(id);
    if (!manifest.updater) return;
    expect(manifest.env.find((r) => r.key === manifest.updater!.secretEnv)).toMatchObject({ kind: "generated" });
  });

  test.skipIf(!exampleInTree(loadManifest(id).envExample))("the registry override is a compose default, never a line the example leaves undeclared", () => {
    // `update` reads images.registryEnv from .env, and compose falls back to
    // images.default when it is unset. The example does not carry it; if it ever
    // does, it has to be a declared key, not an unknown one `config` refuses.
    const manifest = loadManifest(id);
    const key = manifest.images.registryEnv;
    const declared = manifest.env.some((r) => r.key === key) || manifest.unmanaged.includes(key);
    const mentioned = [...envExampleKeys(manifest.envExample), ...commentedEnvExampleKeys(manifest.envExample)];
    expect(declared || !mentioned.includes(key)).toBe(true);
  });

  test("every key the Admin pairing writes is in the contract", () => {
    // pairingFor writes these by name; an undeclared one is a line `config` then
    // calls unknown and refuses to change.
    const inputs = MANIFEST_IDS.map((mid) => ({
      manifest: loadManifest(mid),
      facts: { envValues: {} } as unknown as InitFacts,
      options: {} as PlanOptions,
    }));
    const written = Object.keys(pairingFor(inputs, "example.com")[id] ?? {});
    const manifest = loadManifest(id);
    const known = new Set([...manifest.env.map((r) => r.key), ...manifest.unmanaged]);
    expect(written.filter((k) => !known.has(k))).toEqual([]);
  });
});

describe("config set accepts the keys the products read and init writes", () => {
  // Each was refused as "not in the contract; the product would ignore it", or as
  // pinned, while the product read it.
  test.each([
    ["pampas", "GOOGLE_CLIENT_ID"],
    ["pampas", "RESEND_API_KEY"],
    ["pampas", "CODEFOX_AUTH_ORIGIN"],
    ["corsac", "SMTP_URL"],
    ["corsac", "EMAIL_BACKEND"],
    ["corsac", "ALLOWED_EMAIL_DOMAINS"],
    ["corsac", "CODEFOX_AUTH_ORIGIN"],
    ["fennec", "ALLOWED_EMAIL_DOMAINS"],
    ["fennec", "CODEFOX_AUTH_ORIGIN"],
    ["management", "FENNEC_ORIGIN"],
    ["management", "SIGNIN_ALLOWED_DOMAINS"],
    ["recall", "ARCTIC_AUTO_UPDATE"],
    ["recall", "CODEFOX_APEX"],
    ["recall", "ALLOWED_EMAIL_DOMAINS"],
  ] as const)("%s %s", (id, key) => {
    expect(refusal(loadManifest(id), key)).toBeNull();
  });

  test("Culpeo's old AI keys are retired: config set refuses them by name, and Admin's origin is still the operator's", () => {
    for (const key of ["COMMUNICATIONS_AI_PROVIDER", "COMMUNICATIONS_AI_BASE_URL", "COMMUNICATIONS_AI_INSTANCE_DAILY_LIMIT", "COMMUNICATIONS_AI_API_KEY", "COMMUNICATIONS_AI_MODEL_FAST"]) {
      expect(refusal(loadManifest("communications"), key)).toMatch(new RegExp(`^${key} is retired in Culpeo`));
    }
    expect(refusal(loadManifest("communications"), "CODEFOX_AUTH_ORIGIN")).toBeNull();
  });

  test.each(["communications", "pampas", "recall", "fennec", "corsac", "cape", "library", "pulse"] as const)("%s refuses the retired standalone AI keys", (id) => {
    for (const key of ["AI_API_KEY", "ANTHROPIC_API_KEY", "AI_MODEL_FAST", "AI_MODEL_BEST", "AI_PROVIDER", "AI_BASE_URL"]) {
      expect(refusal(loadManifest(id), key)).toMatch(new RegExp(`^${key} is retired in `));
    }
  });

  test("Admin keeps its gateway's vendor keys", () => {
    for (const key of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"]) expect(refusal(loadManifest("management"), key)).toBeNull();
  });

  test("Pampas' old model key and OpenRouter's are retired", () => {
    for (const key of ["PAMPAS_AI_MODEL", "OPENROUTER_API_KEY", "OPENROUTER_MODEL"]) {
      expect(refusal(loadManifest("pampas"), key)).toMatch(new RegExp(`^${key} is retired in Pampas`));
    }
  });

  test("Arctic's direct-vendor AI keys are retired, its old model key and its realtime model too", () => {
    const recall = loadManifest("recall");
    for (const key of ["RECALL_AI_PROVIDER", "OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_ZDR", "ANTHROPIC_MODEL", "AI_MODEL_REALTIME"]) {
      expect(refusal(recall, key)).toMatch(new RegExp(`^${key} is retired in Arctic`));
    }
  });

  test("an admin-email row that is not a list stays init's, and says the thing that fixes it", () => {
    // A re-run moves these, so "re-run foxden init" is the fix.
    expect(refusal(loadManifest("recall"), "ARCTIC_ACME_EMAIL")).toMatch(/re-running foxden init/);
    expect(refusal(loadManifest("fennec"), "SEED_OWNER_EMAIL")).toMatch(/re-running foxden init/);
    expect(refusal(loadManifest("management"), "BOOTSTRAP_ADMIN_EMAIL")).toBeNull();
    // HOME_ORG_ID is the one a re-run deliberately leaves alone, so it must
    // not be the advice.
    expect(refusal(loadManifest("management"), "HOME_ORG_ID")).toMatch(/seeds it once/);
    expect(refusal(loadManifest("management"), "HOME_ORG_ID")).not.toMatch(/re-running foxden init/);
  });
});

describe("pampas.yaml specifics", () => {
  test("declares POSTGRES_PASSWORD as a generated secret (compose `:?` demands it)", () => {
    const manifest = loadManifest("pampas");
    const row = manifest.env.find((r) => r.key === "POSTGRES_PASSWORD");
    expect(row).toEqual({ key: "POSTGRES_PASSWORD", kind: "generated", gen: "hex32", secret: true });
  });
});

describe("corsac.yaml specifics", () => {
  test("keeps the compose project's real name, so the volumes it already has are the ones it keeps", () => {
    // corsac-deploy.yml runs compose from /opt/corsac with no `name:`, so the project
    // — and backup.sh's volume prefix — is the basename; `codefox-corsac` orphans both.
    const manifest = loadManifest("corsac");
    expect(manifest.stack.name).toBe("corsac");
    expect(manifest.stack.composeFiles).toEqual(["compose.prod.yaml"]);
    expect(manifest.ingress).toMatchObject({ mode: "shared", subdomain: "sign", upstreamPort: 3400 });
  });

  test("never regenerates APP_SECRET on restore — it wraps the seal key at rest", () => {
    // Pampas regenerates APP_SECRET on eject; Corsac must not — the seal certificate's
    // private half is ciphertext under it, so a new one unsigns every sealed artifact.
    // The updater's secret and the runtime login's password are this box's own and
    // kept too (the restore-wide test below says why).
    const manifest = loadManifest("corsac");
    expect(manifest.restore.regenerateSecrets).toEqual([]);
    expect(manifest.env.find((r) => r.key === "APP_SECRET")).toMatchObject({ kind: "generated", secret: true });
  });

  test("a fresh install boots with EMAIL_BACKEND=none, and an operator can switch it on", () => {
    // compose.prod.yaml defaults EMAIL_BACKEND to `resend`, which env.ts refuses without
    // RESEND_API_KEY, so an install seeding nothing would not boot. The `none` comes from
    // the example `init` copies; the row is optional so `config set EMAIL_BACKEND resend`
    // is not refused as pinned.
    const manifest = loadManifest("corsac");
    expect(manifest.env.find((r) => r.key === "EMAIL_BACKEND")).toEqual({ key: "EMAIL_BACKEND", kind: "optional" });
    const example = readFileSync(fileURLToPath(new URL(`../../../../${manifest.envExample}`, import.meta.url)), "utf8");
    expect(example).toMatch(/^EMAIL_BACKEND=none$/m);
    expect(manifest.unmanaged).toContain("RESEND_API_KEY");
    expect(manifest.email).toMatchObject({ used: true, sendingDomainEnv: "EMAIL_FROM", resendApiKeyEnv: "RESEND_API_KEY" });
  });
});

describe("legacyInstallDirs", () => {
  test("defaults to none — a manifest that names no legacy dir is looked for in one place", () => {
    for (const id of ["fennec", "management", "pampas", "corsac"]) {
      expect(loadManifest(id).legacyInstallDirs).toEqual([]);
    }
  });

  test("recall names the fleet box's hand-deployed /opt/codefox-recall, and keeps /opt/recall for a fresh install", () => {
    // The fixture diffs `init` against install.sh, whose /opt/recall stays the install
    // dir; the legacy entry stops doctor calling a running Arctic "not installed".
    const manifest = loadManifest("recall");
    expect(manifest.installDir).toBe("/opt/recall");
    expect(manifest.legacyInstallDirs).toEqual(["/opt/codefox-recall"]);
    // Never the install dir itself — that would make the probe order meaningless.
    expect(manifest.legacyInstallDirs).not.toContain(manifest.installDir);
  });
});

describe("fennec.yaml specifics", () => {
  test("never regenerates APP_SECRET on restore — the database it restores is keyed by it", () => {
    // Stored Google tokens are encrypted under it and MCP keys hashed with it, so a
    // restore under a new one would lock every user out of both. The worker's and
    // the updater's pairings and the runtime login's password are this box's own and
    // kept too (the restore-wide test below says why).
    const manifest = loadManifest("fennec");
    expect(manifest.restore.regenerateSecrets).toEqual([]);
    expect(manifest.restore.providerHandoff.map((h) => h.key)).toContain("APP_SECRET");
  });

  test("routes /mcp to the MCP service's own loopback port, not the app's", () => {
    const manifest = loadManifest("fennec");
    expect(manifest.ingress).toMatchObject({
      mode: "shared",
      upstreamPort: 3010,
      routes: [{ pathPrefix: "/mcp", upstreamPort: 3011 }],
    });
  });
});

describe("restore keeps what the running stack holds", () => {
  // Recovery drill: the re-key ran after restore.sh had started the stack, so
  // every product's updater kept the old UPDATER_SECRET (doctor: "the updater did not
  // answer") and the database role the old password, until a restart by hand. These
  // values are this box's own, minted by `foxden init`, and no archive carries them.
  test("no product re-keys its updater's secret, a runtime login's password or any other value", () => {
    for (const id of MANIFEST_IDS) {
      expect([id, loadManifest(id).restore.regenerateSecrets]).toEqual([id, []]);
    }
  });
});

describe("management.yaml specifics", () => {
  test("preserves service pairings when restoring the database", () => {
    expect(loadManifest("management").restore.regenerateSecrets).toEqual([]);
    expect(loadManifest("recall").restore.regenerateSecrets).toEqual([]);
  });
  test("HOME_ORG_ID and SIGNIN_ALLOWED_DOMAINS derive from the operator's adminEmail (no codefox.ai carryover)", () => {
    const manifest = loadManifest("management");
    expect(manifest.env.find((r) => r.key === "HOME_ORG_ID")).toEqual({
      key: "HOME_ORG_ID",
      kind: "derived",
      from: "adminEmail",
      shape: "org-id",
    });
    expect(manifest.env.find((r) => r.key === "SIGNIN_ALLOWED_DOMAINS")).toEqual({
      key: "SIGNIN_ALLOWED_DOMAINS",
      kind: "derived",
      from: "adminEmail",
      shape: "email-domain",
    });
    expect(manifest.unmanaged).not.toContain("SIGNIN_ALLOWED_DOMAINS");
  });
});

describe("backup artifactPrefix matches what each product's backup.sh actually writes", () => {
  // The code default is `${manifest.id}-` (commands/backup.ts), but fennec and
  // management name artifacts by the stack's historical prefix — unpinned, `foxden
  // backup` reports no artifacts forever.
  test.each([
    ["fennec", "codefox_crm-"],
    ["management", "codefox_auth-"],
  ] as const)("%s pins %s and the script writes it", (id, prefix) => {
    const manifest = loadManifest(id);
    expect(manifest.backup.artifactPrefix).toBe(prefix);
    const script = readFileSync(
      fileURLToPath(new URL(`../../../../${manifest.productPath}/${manifest.backup.script}`, import.meta.url)),
      "utf8",
    );
    // The script is a shim since the one backup and restore body (`backup-restore.sh` beside it): the shim names
    // the stem, and the body writes `<stem>-<stamp>.dump`.
    expect(script).toMatch(new RegExp(`^BR_DUMP_STEM=${prefix.slice(0, -1)}\\b`, "m"));
    const body = readFileSync(
      fileURLToPath(new URL(`../../../../${manifest.productPath}/deploy/backup-restore.sh`, import.meta.url)),
      "utf8",
    );
    expect(body).toContain("$BR_DUMP_STEM-$STAMP.dump");
  });
});

describe("recall.yaml specifics", () => {
  test("keeps the constant stack name and its own ingress", () => {
    const manifest = loadManifest("recall");
    expect(manifest.stack.name).toBe("codefox-recall");
    expect(manifest.ingress).toEqual({ mode: "self", coInstall: { subdomain: "meet", upstreamPort: 3000 } });
    expect(manifest.updater).toBeDefined();
  });

  test("every prompted row carries a wizard answerKey", () => {
    const manifest = loadManifest("recall");
    const prompted = manifest.env.filter((row) => row.kind === "prompted");
    expect(prompted.length).toBe(8);
    for (const row of prompted) {
      expect(row.answerKey).toBeDefined();
    }
  });
});

describe("manifestSchema", () => {
  const validManifest = {
    id: "recall",
    name: "Arctic",
    installDir: "/opt/recall",
    productPath: "products/arctic",
    envExample: "products/arctic/.env.prod.example",
    stack: {
      name: "codefox-recall",
      nameSource: "manifest",
      composeFiles: ["docker-compose.yml"],
      profiles: ["tls"],
      overlays: [],
    },
    sizing: {
      tiers: [{ id: "baseline", vcpu: 2, ramGb: 4, diskGb: 40 }],
      headroomGb: 1,
    },
    ports: [80, 443],
    ingress: { mode: "self" },
    health: { url: "http://127.0.0.1:3000/api/health", versionField: "version" },
    images: {
      registryEnv: "RECALL_REGISTRY",
      default: "ghcr.io/codefox-technologies/foxden-suite",
      repos: ["codefox-recall-app"],
    },
    backup: { script: "deploy/backup.sh", cron: "35 1 * * *" },
    restore: { script: "deploy/restore.sh" },
    updater: {
      container: "updater",
      urlEnv: "ARCTIC_UPDATER_URL",
      secretEnv: "ARCTIC_UPDATER_SECRET",
      appId: "arctic-updater",
    },
    env: [{ key: "AUTH_SECRET", kind: "generated", gen: "hex32" }],
    unmanaged: [],
  };

  /** The well-formed manifest with these fields replaced (`undefined` removes one), through the schema. */
  const parse = (over: Record<string, unknown> = {}) => {
    const m: Record<string, unknown> = { ...structuredClone(validManifest), ...over };
    for (const [k, v] of Object.entries(over)) if (v === undefined) delete m[k];
    return manifestSchema.safeParse(m);
  };
  const shared = { updater: undefined, ports: [], ingress: { mode: "shared", subdomain: "crm", upstreamPort: 3010 } };
  const routed = (routes: unknown[]) => ({ ...shared, ingress: { ...shared.ingress, routes } });
  const template = (row: Record<string, unknown>) => ({
    env: [{ key: "DATABASE_URL", kind: "derived", from: "template", template: "postgresql://crm:${POSTGRES_PASSWORD}@db:5432/codefox_crm", ...row }],
  });

  // health.url is the loopback origin every host-side job calls the app on (`localOrigin`). A public address there sent
  // Arctic's calendar-sync tick through the Basic-Auth gate, which answered 401 every minute.
  test("health.url must be the app's loopback address: the one origin host-side jobs use", () => {
    expect(parse({ health: { url: "https://meet.example.com/api/health", versionField: "version" } }).success).toBe(false);
    expect(parse({ health: { url: "http://10.0.0.5:3000/api/health", versionField: "version" } }).success).toBe(false);
    expect(parse({ health: { url: "http://localhost:3000/api/health", versionField: "version" } }).success).toBe(true);
    for (const id of MANIFEST_IDS) expect(localOrigin(loadManifest(id))).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  test.each<[string, Record<string, unknown>]>([
    ["a well-formed manifest", {}],
    ["a shared-ingress manifest with no ports and no updater", { ...shared, migrate: { service: "migrate" } }],
    ["a shared ingress with path routes", routed([{ pathPrefix: "/mcp", upstreamPort: 3011 }])],
    ["a template-derived row", template({})],
  ])("accepts %s", (_what, over) => {
    expect(parse(over).success).toBe(true);
  });

  test.each<[string, Record<string, unknown>]>([
    ["a route with no port", routed([{ pathPrefix: "/mcp" }])],
    ["a route prefix without its slash", routed([{ pathPrefix: "mcp", upstreamPort: 3011 }])],
    ["a shared ingress missing its upstreamPort", { ingress: { mode: "shared", subdomain: "crm" } }],
    ["a template-derived row carrying a shape", template({ template: "postgresql://db", shape: "https-url" })],
    ["a non-template derived row missing its shape", { env: [{ key: "APP_URL", kind: "derived", from: "domain" }] }],
    ["a manifest missing stack.name", { stack: { ...validManifest.stack, name: undefined } }],
    ["gen on a non-generated row", { env: [{ key: "APP_URL", kind: "derived", from: "domain", shape: "https-url", gen: "hex32" }] }],
    ["an unknown env row kind", { env: [{ key: "SOME_KEY", kind: "computed" }] }],
    ["a regenerateSecrets key that is not a generated row", { restore: { script: "deploy/restore.sh", regenerateSecrets: ["NOT_A_ROW"] } }],
  ])("rejects %s", (_what, over) => {
    expect(parse(over).success).toBe(false);
  });

  test("restore.regenerateSecrets and providerHandoff default to []", () => {
    const parsed = parse({ restore: { script: "deploy/restore.sh" } });
    expect(parsed.success && parsed.data.restore).toMatchObject({ regenerateSecrets: [], providerHandoff: [] });
  });
});

describe("manifests/_shared.yaml", () => {
  test("a `shared:` marker resolves to that set's rows, at the marker's position", () => {
    // Position is the contract: an env list's order is the order `.env` is written in.
    const env = [{ key: "FIRST", kind: "optional" }, { shared: "updater-pull" }, { key: "LAST", kind: "optional" }];
    const spliced = spliceShared("fennec", env) as { key: string }[];
    expect(spliced.map((row) => row.key)).toEqual([
      "FIRST",
      "UPDATER_REGISTRY_USERNAME",
      "UPDATER_REGISTRY_TOKEN",
      "LAST",
    ]);
  });

  test("a set no manifest declares is named, not silently dropped", () => {
    expect(() => spliceShared("fennec", [{ shared: "no-such-set" }])).toThrow(
      /manifests\/fennec\.yaml names no shared env set "no-such-set"/,
    );
  });
});

test("config set types Fennec's PEOPLE_MANAGED_BY: admin or fennec, nothing else", async () => {
  const { valueRefusal } = await import("../../src/commands/config.ts");
  const fennec = loadManifest("fennec");
  expect(refusal(fennec, "PEOPLE_MANAGED_BY")).toBeNull();
  expect(valueRefusal(fennec, "PEOPLE_MANAGED_BY", "admin")).toBeNull();
  expect(valueRefusal(fennec, "PEOPLE_MANAGED_BY", "fennec")).toBeNull();
  expect(valueRefusal(fennec, "PEOPLE_MANAGED_BY", "codefox")).toContain("PEOPLE_MANAGED_BY wants `admin`");
});
