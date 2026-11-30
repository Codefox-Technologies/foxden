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
     * members carry no refine). `org-id`: `org_` + the email domain slugged to
     * [a-z0-9_], matching the auth app's ^org_[a-z0-9_]+$ boot validation. */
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

export const envRowSchema = z.discriminatedUnion("kind", [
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
  })
  .strict();

const tierSchema = z
  .object({
    id: z.string().min(1),
    vcpu: z.number().positive(),
    ramGb: z.number().positive(),
    diskGb: z.number().positive(),
  })
  .strict();

const sizingSchema = z
  .object({
    tiers: z.array(tierSchema).min(1),
    /** Warn band above the tier floor, in GB. */
    headroomGb: z.number().nonnegative(),
    /** Keeps its CPUs busy for hours (Arctic's meeting bots), so `foxden cloud` never rents it a burstable type. */
    sustainedCpu: z.boolean().optional(),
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
     * already, minted by `foxden init`, and a new one parts .env from what runs. */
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
       * (Fennec's `/mcp` -> 3011 beside the app on 3010). */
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
    })
    .strict(),
]);

/** The link that creates the first admin when the password is the only door (Arctic, `/signin?setup=<token>`). The
 * token is a generated row in `.env`; the hand-over screen is the one place it is shown. */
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
     * password signs people in (Fennec, FNC-508); the hand-over screen says where to read it. */
    printsSetupLink: z.boolean().optional(),
  })
  .strict();

const updaterSchema = z
  .object({
    container: z.string().min(1),
    /** The env key the product's own app reads to reach its sidecar (Arctic's
     * Settings -> Updates). Absent for a product with no in-app update screen;
     * the CLI never reads it. */
    urlEnv: envKey.optional(),
    secretEnv: envKey,
    appId: z.string().min(1),
    /** The product rolls only when someone runs `foxden update`: its compose names no UPDATER_IMAGE, so the sidecar's
     * automatic loop never arms. Init leaves automatic updates off and says so (Cape: an unattended roll would cut
     * live calls). */
    manualOnly: z.boolean().optional(),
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
 * set and each alternative: so the contract check and `foxden services` read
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
    /** The product CAN send mail but runs fine without it (Arctic: a write-up
     * shared by email, invitations). While `resendApiKeyEnv` is blank the four
     * email checks skip instead of warning about a domain nothing sends from;
     * the moment the key is set they apply in full. Absent = mail is part of
     * the product and an unconfigured box is a finding (Fennec, Corsac). */
    optional: z.boolean().optional(),
    sendingDomainEnv: envKey.optional(),
    resendApiKeyEnv: envKey.optional(),
    /** The key holding the address mail is sent FROM, where the product has one of its own: what `foxden email set
     * --from` writes. Absent where the sending identity is someone's mailbox rather than a sender (Fennec's owner). */
    fromEnv: envKey.optional(),
    /** A switch that must read `resend` before anything is sent (Corsac seeds `none`): `foxden email set` turns it. */
    backendEnv: envKey.optional(),
    /** The product refuses to boot holding the Resend key without the sender, or the sender without the key
     * (Library), so `foxden suite sync` writes the two together or neither (`suite-record.ts` `waits`). */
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
     * `foxden init`. For a product whose install path has never been built
     * (Pulse; Library was one until the build phase's release 6). Turning it off is that ruling, and nothing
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
    /** The packages/updater sidecar. Absent = `foxden update` refuses. */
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
  );

export type Manifest = z.infer<typeof manifestSchema>;

/** The app's loopback origin (`health.url`'s), the one address a host-side job uses to call the product. Never the
 * public address: that one is behind the Basic-Auth gate (standalone Caddy or the shared edge) and answers 401. */
export function localOrigin(manifest: Pick<Manifest, "health">): string {
  return new URL(manifest.health.url).origin;
}
