/**
 * foxden manifest schema: one product's install/operate contract (R2).
 * The STACK_NAME rule is a type: `nameSource` is pinned to `"manifest"` with no
 * `"installDir"` variant, so a manifest cannot say "derive the stack name from
 * the install path": the derivation that orphans a data volume.
 */

import { z } from "zod/v3";

import { VALUE_SHAPES } from "../env/shape.ts";

/** `.env` keys are SCREAMING_SNAKE_CASE. */
const envKey = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]*$/, "must be a SCREAMING_SNAKE_CASE env key");

/** One env row. Each variant is `.strict()`, so a field from another kind
 * fails validation instead of being silently ignored. */
const envGenerated = z
  .object({
    key: envKey,
    kind: z.literal("generated"),
    /** hex32 = `openssl rand -hex 32`; bcrypt = `caddy hash-password` on stdin. */
    gen: z.enum(["hex32", "bcrypt"]),
    /** Double every `$` before writing: env_file values are Compose-
     * interpolated, so an un-doubled bcrypt hash is silently truncated. */
    escape: z.literal("compose-dollar").optional(),
    secret: z.boolean().optional(),
    /** Read only by that compose profile's service; not required while the install runs without it. */
    profile: z.string().min(1).optional(),
  })
  .strict();

const envDerived = z
  .object({
    key: envKey,
    kind: z.literal("derived"),
    from: z.enum(["domain", "adminEmail", "template"]),
    /** Required unless `from: template` (manifest-level refine; zod v3 union
     * members carry no refine). `email-domain` and `org-id` are the company's
     * domain (`companyDomain` in init/steps.ts), the second as the id every
     * app makes of it (`orgIdForDomain`). */
    shape: z
      .enum(["https-url", "domain", "email", "csv-emails", "email-domain", "org-id"])
      .optional(),
    /** `from: template` only: `${KEY}` substitution over already-seeded keys
     * and nothing else. */
    template: z.string().min(1).optional(),
    /** Seed an administrator address only on a fresh installation. Afterwards
     * config may correct or unset it, and reruns preserve its absence. */
    initialOnly: z.boolean().optional(),
    /** See `envGenerated.profile`. */
    profile: z.string().min(1).optional(),
  })
  .strict();

/** What a value must LOOK like, for the rows an operator types into. The names
 * come from `env/shape.ts`, which is the code that enforces them: a manifest
 * cannot name a shape nothing checks. Separate from `envDerived.shape` on
 * purpose: that enum names shapes `init` knows how to BUILD, and one shared
 * enum would let a manifest ask for a derivation nothing implements. */
const valueShape = z.enum(VALUE_SHAPES);

const envPrompted = z
  .object({
    key: envKey,
    kind: z.literal("prompted"),
    prompt: z.string().min(1),
    /** The wizard answer id (init/steps.ts) filling this row, so the plan
     * builder maps answers to keys from the manifest, not a switch. */
    answerKey: z.string().min(1).optional(),
    secret: z.boolean().optional(),
    optional: z.boolean().optional(),
    /** Refused at the write when set: `config set`/`import`/`edit`. Absent =
     * unshaped, which is the right answer wherever the provider owns the
     * format (an API key's prefix is theirs to change, not ours to pin). */
    shape: valueShape.optional(),
    /** See `envGenerated.profile`. */
    profile: z.string().min(1).optional(),
  })
  .strict();

const envFixed = z
  .object({
    key: envKey,
    kind: z.literal("fixed"),
    value: z.string(),
  })
  .strict();

const envImmutable = z
  .object({
    key: envKey,
    kind: z.literal("immutable"),
    value: z.string(),
  })
  .strict();

/** Out of scope of the kinds above without going in `unmanaged`: the operator's
 * to set, and foxden's to seed (TAG, COMPOSE_FILE). CODEFOX_APEX is the operator's
 * alone: `init` never writes it, because an apex lights every suite origin it
 * resolves, and an apex must never silently enable a feature (AGENTS.md). */
const envOptionalKind = z
  .object({
    key: envKey,
    kind: z.literal("optional"),
    /** See `envPrompted.shape`. */
    shape: valueShape.optional(),
    /** What the key is for, where no wizard step asks it (a kill switch the
     * console draws as a switch needs its one sentence beside it). */
    about: z.string().min(1).optional(),
  })
  .strict();

const envRowSchema = z.discriminatedUnion("kind", [
  envGenerated,
  envDerived,
  envPrompted,
  envFixed,
  envImmutable,
  envOptionalKind,
]);

export type EnvRow = z.infer<typeof envRowSchema>;

const overlaySchema = z
  .object({
    id: z.string().min(1),
    file: z.string().min(1),
    /** The sizing tier this overlay belongs to: `init` applies it when the box fits exactly that tier. */
    appliesWhen: z.object({ tier: z.string().min(1) }).strict(),
  })
  .strict();

const boxPostgresSchema = z
  .object({
    /** The overlay's path under the install directory; it moves the product's services onto the box server. */
    overlay: z.string().regex(/^(?!\/)(?!.*\.\.)[^\s]+$/, "a relative path inside the install directory"),
    /** The name `box-postgres.sh` knows the product by (its `provision <tenant>`), and the name of its network.
     * This and the next two default to the manifest's id where they equal it. */
    tenant: z.string().regex(/^[a-z][a-z0-9_]*$/).optional(),
    /** The product's database and its owner login on the server, as the overlay's UPDATER_SNAPSHOT names them. */
    database: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/).optional(),
    owner: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/).optional(),
  })
  .strict();

/** `stack.boxPostgres` once loaded: every name filled in. */
export interface BoxPostgres {
  overlay: string;
  tenant: string;
  database: string;
  owner: string;
}

const stackSchema = z
  .object({
    name: z.string().min(1),
    /** Always a manifest constant, never `basename(installDir)` (decision C). */
    nameSource: z.literal("manifest"),
    composeFiles: z.array(z.string().min(1)).min(1),
    /** Other files a compose file names by a path relative to the install directory, staged beside it from this binary
     * (Library's renderer reads `./renderer/seccomp.json` as its seccomp profile). Each needs its `src/stack/files.ts`
     * entry; tests/unit/stack-files.test.ts fails one that is missing. */
    files: z.array(z.string().regex(/^(?!\/)(?!.*\.\.)[^\s]+$/, "a relative path inside the install directory")).default([]),
    profiles: z.array(z.string().min(1)),
    overlays: z.array(overlaySchema),
    /** Services a release took out of the compose files. `foxden update` removes their containers before the build is
     * applied (the updater never removes orphans, and a moved host port would fail its `up -d`), and starts them
     * again if the build rolls back (src/stack/retire.ts). */
    retiredServices: z.array(z.string().regex(/^[a-z0-9][a-z0-9_.-]*$/)).default([]),
    /** The product's place on the box's one Postgres (packages/postgres/box): present when it ships a
     * `deploy/shared-db.compose.yml` overlay. `init` provisions the product there and puts the overlay last in
     * `COMPOSE_FILE`, and the operate commands keep it in every compose call a box that names it runs. */
    boxPostgres: boxPostgresSchema.optional(),
  })
  .strict();

/** vCPU, RAM and free disk under /opt, in GB of 1024³ bytes. */
export const resourcesSchema = z
  .object({
    vcpu: z.number().positive(),
    ramGb: z.number().positive(),
    diskGb: z.number().positive(),
  })
  .strict();

const tierSchema = z
  .object({
    id: z.string().min(1),
    /** The floor: the server this product runs on alone, the box's shared part (`manifests/_box.yaml`) included. */
    vcpu: z.number().positive(),
    ramGb: z.number().positive(),
    diskGb: z.number().positive(),
    /** What the product adds to a server that already runs another Foxden product: its own containers and its
     * database's working set, without the OS, Docker, the box's Postgres server, its updater, its ingress and the
     * headroom every box carries once. The floor covers `_box.yaml`'s `shared` plus this (sizing.test.ts). */
    adds: resourcesSchema,
  })
  .strict();

const sizingSchema = z
  .object({
    tiers: z.array(tierSchema).min(1),
    /** Warn band above the tier floor, in GB. */
    headroomGb: z.number().nonnegative(),
    /** Keeps its CPUs busy for hours (Arctic's meeting bots), so `foxden server rent` never rents it a burstable type. */
    sustainedCpu: z.boolean().optional(),
    /** Starts each unit of work above its smallest tier only when the box has the memory and CPU free at that moment
     * (Arctic admits every meeting from the box's live load), so beside other products it reserves only its smallest
     * tier's CPU and RAM, and a larger tier is a ceiling held to its floor against the whole box (`claimFor`). */
    liveAdmission: z.boolean().optional(),
  })
  .strict();

const healthSchema = z
  .object({
    /** The app's loopback address on the box (`http://127.0.0.1:<port>/...`), past every edge and password gate. Its
     * origin is `localOrigin`: the one address a host-side job (a cron, the updater, a probe) uses to reach the app. */
    url: z
      .string()
      .url()
      .refine((u) => /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(u), {
        message: "health.url must be the app's loopback address (http://127.0.0.1:<port>/...): host-side jobs reach the app through it, and the public address sits behind the password gate",
      }),
    /** Field name in the health JSON body carrying the served commit. */
    versionField: z.string().min(1),
  })
  .strict();

const imagesSchema = z
  .object({
    /** Env var naming the registry host, so a fork/mirror can override it. */
    registryEnv: envKey,
    default: z.string().min(1),
    repos: z.array(z.string().min(1)).min(1),
  })
  .strict();

const backupSchema = z
  .object({
    script: z.string().min(1),
    cron: z.string().min(1),
    /** Defaults to `` `${manifest.id}-` `` (commands/backup.ts); set it when the
     * product's backup.sh names artifacts differently (fennec: `codefox_crm-*`). */
    artifactPrefix: z.string().min(1).optional(),
    /** Backup log path on the box; defaults to a `stack.name`-derived path. */
    logPath: z.string().min(1).optional(),
    /** What the nightly line does not back up, for `foxden backup` to say (Cape's recordings): it is
     * covered only once every `needs` key is set and a schedule runs the script with `runs` (its own mode). Without
     * `runs` the nightly line keeps them on the box and copies them off it once every `needs` key is set (Vulpes'
     * uploaded files). */
    leavesOut: z
      .object({ what: z.string().min(1), needs: z.array(envKey).min(1), runs: z.string().regex(/^--[a-z-]+$/).optional(), fix: z.string().min(1) })
      .strict()
      .optional(),
  })
  .strict();

/** `foxden backup restore`: the eject-manifest runner (R14). The CLI orchestrates;
 * each product's `deploy/restore.sh` owns the archive format, and a missing
 * script refuses with the exact fix like `backup`. */
const restoreSchema = z
  .object({
    /** Runs INSIDE the box, given the archive path: backup.sh's argv contract. */
    script: z.string().min(1),
    /** `kind: generated` keys (refine below) that a new host cannot re-wrap, so
     * they are regenerated: losing whatever the old value opened. Written after
     * restore.sh has started the stack, so never a key a running container reads
     * (the updater's secret, a runtime login's password): this box's own
     * already, minted by `foxden install`, and a new one parts .env from what runs. */
    regenerateSecrets: z.array(envKey).default([]),
    /** Upstream credentials about the OLD host the operator must transfer by
     * hand; `key` is the env row when there is one (an OAuth redirect URI has
     * none: leave it unset). */
    providerHandoff: z
      .array(
        z
          .object({
            name: z.string().min(1),
            note: z.string().min(1),
            key: envKey.optional(),
          })
          .strict(),
      )
      .default([]),
  })
  .strict();

/** `self`: own compose stack ships a TLS proxy and binds 80/443 (Arctic).
 * `shared`: loopback-only port, the Caddy ingress proxies `<subdomain>.<domain>`
 * and owns 80/443: which is why `ports` may be empty. */
const ingressSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("self"),
    /** Optional shared-proxy layout, selected only by the combined installer. */
    coInstall: z.object({
      subdomain: z.string().min(1),
      upstreamPort: z.number().int().positive(),
    }).strict().optional(),
  }).strict(),
  z
    .object({
      mode: z.literal("shared"),
      subdomain: z.string().min(1),
      upstreamPort: z.number().int().positive(),
      /** Path-prefixed side routes proxied ahead of the default upstream
       * (a side service's path -> its own loopback port, beside the app's). */
      routes: z
        .array(
          z
            .object({
              pathPrefix: z.string().regex(/^\/.+/, "must start with /"),
              upstreamPort: z.number().int().positive(),
            })
            .strict(),
        )
        .optional(),
      /** A catch-all https site for hosts the box does not name (the addresses a product's own users point at it,
       * such as pages on a company's own subdomain), its certificates fetched on demand after Caddy asks the product, at
       * `ask` followed by a secret, whether the host is one it was given. The secret is written into the Caddyfile's ask
       * address and into the product's `.env` as `keyEnv` (one of its `unmanaged` keys), the second only once Caddy has
       * taken the first: without it the product's door answers nothing, and the product keeps the feature off. One
       * product on a box at most. */
      onDemand: z
        .object({
          ask: z.string().regex(/^\/[A-Za-z0-9_./-]+$/, "must be a path starting with /"),
          keyEnv: envKey,
        })
        .strict()
        .optional(),
    })
    .strict(),
]);

/** The link that creates the first admin when the password is the only door (Arctic, `/signin?setup=<token>`). The
 * token is a generated row in `.env`; the end of the install and `foxden admin` are where it is shown. */
const setupLinkSchema = z
  .object({
    tokenKey: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
    path: z.string().regex(/^\/.+/, "must start with /"),
  })
  .strict();

/** The one-shot `compose run --rm <service>` that migrates, if any. */
const migrateSchema = z
  .object({
    service: z.string().min(1),
    /** The one-shot prints the first owner's one-time setup link in its log when nothing but the
     * password signs people in (Fennec, FNC-508). */
    printsSetupLink: z.boolean().optional(),
  })
  .strict();

/** A value that lands in one of the box updater's rows (`apps/<appId>.env`): plain `KEY=value`, no quotes, one line. */
const ROW_VALUE = /^[A-Za-z0-9_./:-]+$/;
const rowValue = z.string().regex(ROW_VALUE, "a value in the updater's row takes only letters, digits and _ . / : -");
const serviceList = z.array(z.string().regex(/^[A-Za-z0-9_-]+$/, "a compose service name")).min(1);

/**
 * This product's row in the box's one updater (packages/updater, `/opt/foxden-updater/apps/<appId>.env`). The
 * constants that used to ride on the product's own `updater` compose service live here now, so the box updater
 * is told them once by `foxden install` and `foxden update`, and no product compose file carries an updater.
 */
const updaterSchema = z
  .object({
    /** The env key the product's own app reads to reach its updater (Arctic's
     * Settings -> Updates). Absent for a product with no in-app update screen;
     * the CLI never reads it. */
    urlEnv: envKey.optional(),
    secretEnv: envKey,
    appId: z.string().min(1).pipe(rowValue),
    /** The product rolls only when someone runs `foxden update`: its row names no `image`, so the updater's automatic
     * loop never arms. Init leaves automatic updates off and says so (Cape: an unattended roll would cut
     * live calls). */
    manualOnly: z.boolean().optional(),
    /** The own-database snapshot driver (`pg:<service>[:<database>:<user>]`), what the updater dumps before it applies. */
    snapshot: rowValue,
    /** The app's health URL inside the product's network, with the compose SERVICE name as its host. */
    healthUrl: rowValue,
    /** The repository `:latest` that automatic updates follow. Absent for a manual-only product and for Arctic, whose
     * loop is in the app. */
    image: rowValue.optional(),
    /** The key in the product's `.env` that names its registry host. */
    registryEnv: envKey,
    /** The free-disk floor in GB when the product's `.env` sets none (blank: 4). */
    minFreeGb: z.number().int().positive().optional(),
    /** Services stopped for the snapshot, before anything migrates (Cape, Library). */
    stopFirst: serviceList.optional(),
    /** Drain the app and worker and run preflight and restore hooks on a dedicated stack. */
    drain: z.literal(true).optional(),
    /** Services that must report healthy besides the app (Library's collab, Culpeo's worker). */
    healthyServices: serviceList.optional(),
    /** The `.env` key naming the build this product runs, when it is not `TAG` (a suite sharing one compose project). */
    tagVar: envKey.optional(),
    /** How many health polls an update waits before it rolls back. */
    rollbackPolls: z.number().int().positive().optional(),
    /** The services an update recreates, when not every one the compose files name. */
    services: serviceList.optional(),
  })
  .strict();

// Sovereignty matrix (R11 + R13): every external service declares which of the
// three fulfilment modes it supports: Codefox-operated, operator-supplied, or
// none-with-degradation. Optional, so old manifests still validate.
// R11/R13/R14 are LABELS, not sections: the repo PRD stops at R10.

const sovereigntyCodefoxOperatedSchema = z
  .object({
    available: z.literal(true),
    when: z.string().min(1),
    /** The keys that put a box on this mode: a sign-in issuer. Set, they win
     * over `operatorSupplied` (a product delegating sign-in stops drawing its
     * own providers). Absent = the mode a box reads as when no operator-supplied
     * set is complete. */
    envKeys: z.array(envKey).min(1).optional(),
  })
  .strict();

const sovereigntyOperatorSuppliedSchema = z
  .object({
    available: z.literal(true),
    envKeys: z.array(envKey).min(1),
    /** Other key sets that are each a complete way in on their own: a second
     * sign-in provider beside the first (Arctic's OIDC, Fennec's Entra). One
     * AND list could not say "Google or OIDC". */
    alternatives: z.array(z.array(envKey).min(1)).optional(),
  })
  .strict();

const sovereigntyNoneSchema = z
  .object({
    available: z.literal(true),
    degrade: z.string().min(1),
  })
  .strict();

const sovereigntySchema = z
  .object({
    codefoxOperated: sovereigntyCodefoxOperatedSchema.optional(),
    operatorSupplied: sovereigntyOperatorSuppliedSchema.optional(),
    none: sovereigntyNoneSchema.optional(),
  })
  .strict()
  .refine(
    (s) => Boolean(s.codefoxOperated || s.operatorSupplied || s.none),
    { message: "at least one sovereignty mode must be declared" },
  );

const serviceSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]*$/, "must be a kebab id"),
    label: z.string().min(1),
    sovereignty: sovereigntySchema,
    /** Wizard step order; absent = after ordered services, in manifest order. */
    wizardStep: z.number().int().nonnegative().optional(),
    /** Checks doctor dispatches; every id must be one runChecks knows. */
    doctorChecks: z.array(z.string().min(1)),
    dataLeavesBox: z
      .object({
        codefoxOperated: z.string().min(1).optional(),
        operatorSupplied: z.string().min(1).optional(),
        none: z.string().min(1).optional(),
      })
      .strict(),
  })
  .strict();

export type ServiceRow = z.infer<typeof serviceSchema>;

/** Every env key a service's modes name: its codefox keys, its operator-supplied
 * set and each alternative: so the contract check and `foxden settings` read
 * one list. */
export function sovereigntyKeys(service: Pick<ServiceRow, "sovereignty">): string[] {
  const s = service.sovereignty;
  return [
    ...(s.codefoxOperated?.envKeys ?? []),
    ...(s.operatorSupplied?.envKeys ?? []),
    ...(s.operatorSupplied?.alternatives ?? []).flat(),
  ];
}

/** Bot-identity provisioning (R11). Arctic only: its meeting-bot Google account
 * has a 14-day session wall, healed only via the handover URL declared here. */
const botIdentitySchema = z
  .object({
    /** Doctor reads this file's mtime; the bot service touches it on each
     * re-authentication. */
    sessionAgeCheckPath: z.string().min(1),
    /** Session hard-fail age; doctor warns 4 days out. */
    maxAgeDays: z.number().int().positive(),
  })
  .strict();

/**
 * Outbound-email contract (R12). SPF/DMARC run when `used: true`, DKIM only with
 * a non-empty `dkimSelectors`, the Resend webhook check only when
 * `resendApiKeyEnv` is set AND the .env carries a value.
 * `sendingDomainEnv` is the sending identity (domain, address, or RFC 5322
 * display line); doctor extracts the domain (facts.ts). Unset it falls back to
 * the wizard's `--domain`.
 */
const emailSchema = z
  .object({
    used: z.boolean(),
    sendingDomainEnv: envKey.optional(),
    /** While it is blank (and no SMTP server is named) the product sends nothing, and the email checks skip. */
    resendApiKeyEnv: envKey.optional(),
    /** The key holding the address mail is sent FROM, where the product has one of its own: what `foxden settings email
     * --from` writes. Absent where the sending identity is someone's mailbox rather than a sender (Fennec's owner). */
    fromEnv: envKey.optional(),
    /** A switch that must read `resend` before anything is sent (Corsac seeds `none`): `foxden settings email` turns it. */
    backendEnv: envKey.optional(),
    /** The product refuses to boot holding the Resend key without the sender, or the sender without the key
     * (Library), so `foxden settings sync` writes the two together or neither (`suite-record.ts` `waits`). */
    paired: z.boolean().optional(),
    /** Appended to the product's public origin (its derived https-url row's
     * `.env` value, `publicOriginKey` in manifest/keys.ts) for the expected
     * webhook callback URL: the product's host, never the sending domain. */
    webhookCallbackPath: z
      .string()
      .regex(/^\/.+/, "must start with /")
      .optional(),
    dkimSelectors: z.array(z.string().min(1)).default([]),
  })
  .strict();

export const manifestSchema = z
  .object({
    /** Must equal an id in packages/shared/src/apps/registry.ts (parity test,
     * so this file stays dependency-free). */
    id: z.string().min(1),
    name: z.string().min(1),
    /** Compiled in for the operate commands (`update`, `status`, `backup`,
     * `restore`, `logs`, `doctor`, …) but never offered or accepted by
     * `foxden install`. For a product whose install path has never been built
     * (Library was one until the build phase's release 6). Turning it off is that ruling, and nothing
     * else; `NOT_INSTALLABLE` (load.ts) is derived from it. */
    operateOnly: z.boolean().default(false),
    installDir: z.string().min(1),
    /** Extra dirs the operate commands search for `<dir>/.env`, for stacks
     * deployed before this manifest: the fleet's hand-deployed Arctic is at
     * /opt/codefox-recall, and a doctor knowing only /opt/recall called it "not
     * installed". A hit swaps `installDir` only (resolve-product.ts): which is
     * why `stack.name` is a constant (decision C). */
    legacyInstallDirs: z.array(z.string().min(1)).default([]),
    productPath: z.string().min(1),
    /** Env contract file the drift test compares `env` + `unmanaged` against. */
    envExample: z.string().min(1),
    stack: stackSchema,
    sizing: sizingSchema,
    /** Host ports the product binds; empty for shared-ingress products. */
    ports: z.array(z.number().int().positive()),
    /** The compose profile whose service publishes `ports` (Arctic's in-stack Caddy: "tls"). An install whose
     * COMPOSE_PROFILES leaves it out is fronted by the box's own web server, by design: the ports are not its
     * to hold, and the env rows marked with the same `profile` are read by nothing. */
    portsProfile: z.string().min(1).optional(),
    ingress: ingressSchema,
    health: healthSchema,
    images: imagesSchema,
    backup: backupSchema,
    restore: restoreSchema,
    /** The box updater (packages/updater). Absent = `foxden update` refuses. */
    updater: updaterSchema.optional(),
    migrate: migrateSchema.optional(),
    setupLink: setupLinkSchema.optional(),
    /** Outbound-email contract (R12). Absent = no email checks run. */
    email: emailSchema.optional(),
    env: z.array(envRowSchema),
    /** Keys the CLI never touches; a drift test asserts every `.env.*.example`
     * key is in this list or `env`. */
    unmanaged: z.array(envKey),
    /** Sovereignty matrix (R11/R13, see the note above); when present doctor
     * dispatches `doctorChecks` and the wizard reads `wizardStep`. */
    services: z.array(serviceSchema).optional(),
    /** R11: only Arctic today. See botIdentitySchema. */
    botIdentity: botIdentitySchema.optional(),
  })
  .strict()
  .refine((m) => new Set(m.env.map((r) => r.key)).size === m.env.length, {
    message: "env rows must have unique keys",
    path: ["env"],
  })
  .refine(
    (m) => {
      const managed = new Set(m.env.map((r) => r.key));
      return m.unmanaged.every((k) => !managed.has(k));
    },
    {
      message: "a key cannot appear in both env and unmanaged",
      path: ["unmanaged"],
    },
  )
  .refine(
    (m) => {
      const tierIds = new Set(m.sizing.tiers.map((t) => t.id));
      return m.stack.overlays.every((o) => tierIds.has(o.appliesWhen.tier));
    },
    {
      message: "overlay appliesWhen.tier must reference a sizing.tiers id",
      path: ["stack", "overlays"],
    },
  )
  .refine(
    (m) =>
      m.env.every((row) => {
        if (row.kind !== "derived") return true;
        if (row.initialOnly && (row.from !== "adminEmail" || row.shape !== "email")) return false;
        return row.from === "template"
          ? row.template !== undefined && row.shape === undefined
          : row.shape !== undefined && row.template === undefined;
      }),
    {
      message:
        "a derived row needs template (and no shape) when from=template, shape (and no template) otherwise; initialOnly requires adminEmail with email shape",
      path: ["env"],
    },
  )
  .refine(
    (m) => {
      // Every key a sovereignty mode names must exist in the env contract: a
      // typo would silently make the sovereignty matrix lie.
      if (!m.services) return true;
      const known = new Set([...m.env.map((r) => r.key), ...m.unmanaged]);
      return m.services.every((s) => sovereigntyKeys(s).every((k) => known.has(k)));
    },
    {
      message: "services[].sovereignty env keys (envKeys, alternatives) must all appear in env or unmanaged",
      path: ["services"],
    },
  )
  .refine(
    // The on-demand key is the CLI's to write, once Caddy carries it: never a value the operator types or init seeds.
    (m) => m.ingress.mode !== "shared" || m.ingress.onDemand === undefined || m.unmanaged.includes(m.ingress.onDemand.keyEnv),
    { message: "ingress.onDemand.keyEnv must be one of the manifest's unmanaged keys", path: ["ingress", "onDemand", "keyEnv"] },
  )
  .refine(
    (m) => {
      // Unique service ids, else doctor double-dispatches a service's checks.
      if (!m.services) return true;
      return new Set(m.services.map((s) => s.id)).size === m.services.length;
    },
    { message: "services[].id must be unique", path: ["services"] },
  )
  .refine(
    (m) => {
      // Only kind=generated rows: regenerating anything else would erase
      // operator-supplied credentials.
      const generated = new Set(m.env.filter((r) => r.kind === "generated").map((r) => r.key));
      return m.restore.regenerateSecrets.every((k) => generated.has(k));
    },
    {
      message: "restore.regenerateSecrets must name env rows of kind=generated",
      path: ["restore", "regenerateSecrets"],
    },
  )
  .transform((m) => {
    const box = m.stack.boxPostgres;
    const { boxPostgres: _, ...rest } = m.stack;
    const stack: typeof rest & { boxPostgres?: BoxPostgres } = rest;
    if (box !== undefined) {
      stack.boxPostgres = { overlay: box.overlay, tenant: box.tenant ?? m.id, database: box.database ?? m.id, owner: box.owner ?? m.id };
    }
    return { ...m, stack };
  });

export type Manifest = z.infer<typeof manifestSchema> & {
  /** The plain name every message uses (Customers); `name` is the product's own (Fennec). */
  title: string;
  /** The word for it in a command, as every hint prints it (customers). */
  word: string;
};

/** The app's loopback origin (`health.url`'s), the one address a host-side job uses to call the product. Never the
 * public address: that one is behind the Basic-Auth gate (standalone Caddy or the shared edge) and answers 401. */
export function localOrigin(manifest: Pick<Manifest, "health">): string {
  return new URL(manifest.health.url).origin;
}
