/** Zod-only, no `node:*`: Next, Bun and Vite all import it. */

import { z } from "zod/v3";
import { SUITE_APPS, originFor } from "../apps/registry.ts";
import type { AppId } from "../contracts/events.ts";
import { formatSender } from "../email/envelope.ts";
import { allowedEmailDomains, entraConfigured, entraCredentials, googleOAuthConfigured, inferEmailBackend } from "./predicates.ts";

export { allowedEmailDomains, entraConfigured, entraCredentials, googleOAuthConfigured, inferEmailBackend };
import { freeMailDomainIssue } from "../tenancy/domains.ts";

/** Drop empty-string values: compose's `${VAR:-}` delivers unset as `""`, which `.url().optional()` refuses. */
export function stripBlanks(
  raw: Record<string, string | undefined>,
): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== ""));
}

/** Fill each suite origin not set individually from `CODEFOX_APEX`; without an apex the input is unchanged. */
export function withSuiteOrigins(
  raw: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const filled = { ...raw };
  for (const app of SUITE_APPS) {
    if (filled[app.originEnvVar]) continue;
    const derived = originFor(app.id, raw);
    if (derived) filled[app.originEnvVar] = derived;
  }
  return filled;
}

/** The root secret every per-purpose key derives from; 32-character floor suite-wide. */
export const appSecretShape = {
  APP_SECRET: z
    .string()
    .min(32, "APP_SECRET must be at least 32 characters")
    // A shipped placeholder long enough to pass the floor must still be refused.
    .refine((v) => !isPlaceholderSecret(v), "APP_SECRET is a placeholder, not a secret"),
} as const;

/** A value that reads as an instruction to replace it rather than a secret. */
export function isPlaceholderSecret(value: string): boolean {
  return /change[-_ ]?me|replace[-_ ]?me|generate[-_ ]?with|todo/i.test(value);
}

/** Both halves or neither; check `googleOAuthConfigured` in a `superRefine` (not baked in: Fennec gates it behind `GOOGLE_PROVIDER`). */
export const googleOAuthShape = {
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
  /**
   * The origin Google returns to when Codefox hosts this Foxden; it sends the browser on to this Admin
   * (`integrations/relay.ts`). Written by the host, never by hand.
   */
  CODEFOX_OAUTH_RELAY: z.string().regex(/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/, "CODEFOX_OAUTH_RELAY must be an https origin").optional(),
} as const;


/** The client pair, and an optional list of tenants whose members join outright (`entraCredentials`). */
export const entraOAuthShape = {
  ENTRA_CLIENT_ID: z.string().min(1).optional(),
  ENTRA_CLIENT_SECRET: z.string().min(1).optional(),
  ENTRA_ALLOWED_TENANTS: z.string().min(1).optional(),
} as const;


const SIGN_IN_DOMAINS_UNSET =
  "ALLOWED_EMAIL_DOMAINS is unset: set it to your organisation's sign-in domain(s), comma-separated (for example example.com)";

/**
 * The domains whose verified Google accounts become members. Required, with no default: a default would admit
 * another company's accounts to a box that never set it. A free-mail domain is refused, since it admits every
 * account at the provider.
 */
export const signInDomainsShape = {
  ALLOWED_EMAIL_DOMAINS: z.preprocess(
    (value) => value === undefined ? "" : value,
    z.string().min(1, SIGN_IN_DOMAINS_UNSET).superRefine((value, ctx) => {
      // gmail.com and the like: refused here, not ignored, so the box says why instead of admitting a provider.
      const issue = freeMailDomainIssue("ALLOWED_EMAIL_DOMAINS", value);
      if (issue) ctx.addIssue({ code: "custom", message: issue });
    }),
  ),
} as const;

/** For a product where unset is an ordinary state: an empty list admits nobody by domain. Never a default. */
export const optionalSignInDomainsShape = {
  ALLOWED_EMAIL_DOMAINS: z.string().min(1).optional(),
} as const;

/**
 * The address whose first sign-in through a proving door makes the first admin (`auth/first-owner.ts`). Ordinary
 * once the install is set up. Blank is unset. A value that is not an address is a warning, not a refusal: a typo
 * in an old line must not stop a running instance from starting.
 */
export const firstOwnerShape = {
  SEED_OWNER_EMAIL: z
    .string()
    .optional()
    .transform((raw) => {
      const email = raw?.trim().toLowerCase();
      if (!email) return undefined;
      if (z.string().email().safeParse(email).success) return email;
      console.warn("[env] SEED_OWNER_EMAIL is not an email address — ignored, so no first admin is named");
      return undefined;
    }),
} as const;


/**
 * `shadow` by default: `enforce` from day one denies users the console has no fact about. The floor of 32 must
 * agree with Admin's `FEED_SECRET_*`.
 */
export const accessFeedShape = {
  CODEFOX_AUTH_ORIGIN: z.string().url().optional(),
  CODEFOX_AUTH_FEED_SECRET: z.string().min(32).optional(),
  ACCESS_ENFORCEMENT: z.enum(["off", "shadow", "enforce"]).default("shadow"),
} as const;

/**
 * `admin` makes Codefox Admin the master for roles and reactivation; the product's own word keeps its People page
 * in charge. Check with `peopleFromAdminIssues` in the product's `superRefine`.
 */
export function peopleManagedByShape<const Local extends string>(local: Local) {
  return {
    PEOPLE_MANAGED_BY: z.preprocess((value) => value === undefined ? local : value, z.enum(["admin", local])),
  } as const;
}

/** MCP audit rail: origin only — it signs with `CODEFOX_AUTH_FEED_SECRET`, the same trust relationship. */
export const mcpAuditShape = {
  ADMIN_ORIGIN: z.string().url().optional(),
} as const;

/**
 * Private hosts and ranges Admin's event router may reach. Off while unset. Read by `parsePrivateTargets`
 * (`net/outbound.ts`); link-local and cloud metadata are refused whatever it says.
 */
export const suiteEventsPrivateShape = {
  SUITE_EVENTS_PRIVATE_TARGETS: z.string().optional(),
} as const;

/** Outbound email via Resend, plus the svix secret on its delivery webhook. */
export const resendShape = {
  RESEND_API_KEY: z.string().min(1).optional(),
  RESEND_WEBHOOK_SECRET: z.string().min(1).optional(),
} as const;

/** The three mail backends `@codefox/shared/email/transport` switches between. */
export const EMAIL_BACKENDS = ["smtp", "resend", "none"] as const;

const emailKeys = {
  SMTP_URL: z.string().optional(),
  RESEND_API_KEY: resendShape.RESEND_API_KEY,
  /** The From header; each product derives its own default when unset. */
  EMAIL_FROM: z.string().optional(),
} as const;

/**
 * The backend defaults to `none`, not to `inferEmailBackend`'s guess, so a box that has a key but never named a
 * backend does not start sending on upgrade. Check with `emailBackendIssues`.
 */
export const emailShape = {
  EMAIL_BACKEND: z.enum(EMAIL_BACKENDS).default("none"),
  ...emailKeys,
} as const;

/** `emailShape` with no default: the box must name its backend (Corsac, whose installs always do). */
export const requiredEmailShape = {
  EMAIL_BACKEND: z.enum(EMAIL_BACKENDS),
  ...emailKeys,
} as const;

/** The set-together refines for `emailShape`, as messages for a `superRefine`. */
export function emailBackendIssues(env: {
  EMAIL_BACKEND?: string;
  SMTP_URL?: string;
  RESEND_API_KEY?: string;
}): string[] {
  const issues: string[] = [];
  if (env.EMAIL_BACKEND === "smtp" && !env.SMTP_URL) issues.push("SMTP_URL required when EMAIL_BACKEND=smtp");
  if (env.EMAIL_BACKEND === "resend" && !env.RESEND_API_KEY) issues.push("RESEND_API_KEY required when EMAIL_BACKEND=resend");
  return issues;
}

/**
 * Only a secret: the origin comes from `originFor`. An apex must never silently enable it, so the button stays
 * hidden until the secret is set. The floor of 32 must agree with the intake's `BUG_INTAKE_SECRET`.
 */
export const bugIntakeShape = {
  /** Declared so zod keeps the value `withSuiteOrigins` filled in. */
  PULSE_ORIGIN: z.string().url().optional(),
  PULSE_BUG_INTAKE_SECRET: z
    .string()
    .min(32, "PULSE_BUG_INTAKE_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "PULSE_BUG_INTAKE_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/**
 * One secret per pair, spread by BOTH products; each declares the other's origin and resolves it through
 * `pairedPeer`. Off while the secret is unset: an apex alone never sends a call's data anywhere. On Cape the link
 * is also a per-client switch.
 */
export const capeFennecShape = {
  CAPE_FENNEC_SECRET: z
    .string()
    .min(32, "CAPE_FENNEC_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "CAPE_FENNEC_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/** One secret, spread by BOTH products. Off while it is unset: an apex alone never sends anybody's email anywhere. */
export const culpeoFennecShape = {
  CULPEO_FENNEC_SECRET: z
    .string()
    .min(32, "CULPEO_FENNEC_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "CULPEO_FENNEC_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/**
 * One secret, spread by BOTH products. Off while it is unset: an apex alone never sends a client's documents or a
 * room's visits anywhere.
 */
export const libraryFennecShape = {
  LIBRARY_FENNEC_SECRET: z
    .string()
    .min(32, "LIBRARY_FENNEC_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "LIBRARY_FENNEC_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/**
 * One secret, spread by BOTH products. Off while it is unset: an apex alone never hands a signed document to
 * anyone.
 */
export const libraryCorsacShape = {
  LIBRARY_CORSAC_SECRET: z
    .string()
    .min(32, "LIBRARY_CORSAC_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "LIBRARY_CORSAC_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/**
 * One secret, the same key on both boxes. Library only receives, so it needs no Arctic origin; Arctic reads the
 * key from `process.env` itself. Off while it is unset: an apex alone never sends a call to Library.
 */
export const libraryArcticShape = {
  LIBRARY_ARCTIC_SECRET: z
    .string()
    .min(32, "LIBRARY_ARCTIC_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "LIBRARY_ARCTIC_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/**
 * One secret, spread by BOTH products. Cape only answers, so it needs no Library origin. Off while it is unset: an
 * apex alone never hands a call's notes to anyone.
 */
export const libraryCapeShape = {
  LIBRARY_CAPE_SECRET: z
    .string()
    .min(32, "LIBRARY_CAPE_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "LIBRARY_CAPE_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/**
 * One secret, spread by BOTH products. Fennec only answers, so it needs no Growth origin. Off while it is unset:
 * an apex alone never mirrors a contact.
 */
/** One secret, spread by BOTH products. Nothing is sent or asked while it is unset: a call step then waits. */
export const growthCapeShape = {
  GROWTH_CAPE_SECRET: z
    .string()
    .min(32, "GROWTH_CAPE_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "GROWTH_CAPE_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/** One secret, spread by BOTH products. Nothing is sent or told while it is unset. */
export const growthCulpeoShape = {
  GROWTH_CULPEO_SECRET: z
    .string()
    .min(32, "GROWTH_CULPEO_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "GROWTH_CULPEO_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

export const growthFennecShape = {
  GROWTH_FENNEC_SECRET: z
    .string()
    .min(32, "GROWTH_FENNEC_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "GROWTH_FENNEC_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/** One secret, spread by BOTH products. Nothing is sent or taken while it is unset. */
export const pampasGrowthShape = {
  GROWTH_PAMPAS_SECRET: z
    .string()
    .min(32, "GROWTH_PAMPAS_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "GROWTH_PAMPAS_SECRET is a placeholder, not a secret")
    .optional(),
} as const;
/**
 * One secret, spread by BOTH products. Off while it is unset: an apex alone never sends a company or a record
 * anywhere.
 */
export const sechuraFennecShape = {
  SECHURA_FENNEC_SECRET: z
    .string()
    .min(32, "SECHURA_FENNEC_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "SECHURA_FENNEC_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/** One secret, spread by BOTH products. Off while it is unset: an apex alone never sends a response anywhere. */
export const pampasSechuraShape = {
  PAMPAS_SECHURA_SECRET: z
    .string()
    .min(32, "PAMPAS_SECHURA_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "PAMPAS_SECHURA_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/** One secret, spread by BOTH products. Nothing is asked, made or told while it is unset. */
export const culpeoSechuraShape = {
  CULPEO_SECHURA_SECRET: z
    .string()
    .min(32, "CULPEO_SECHURA_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "CULPEO_SECHURA_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/** One secret per pair; Arctic reads its half where it uses it. Nothing is asked, made or told while it is unset. */
export const arcticSechuraShape = {
  ARCTIC_SECHURA_SECRET: z
    .string()
    .min(32, "ARCTIC_SECHURA_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "ARCTIC_SECHURA_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/**
 * A peer this product talks to, or null. The origin may come from `CODEFOX_APEX`, but only the secret enables the
 * link.
 */
export function pairedPeer(
  app: AppId,
  secretKey: string,
  env: Record<string, string | undefined>,
): { origin: string; secret: string } | null {
  const origin = originFor(app, env);
  const secret = (env[secretKey] ?? "").trim();
  return origin && secret ? { origin, secret } : null;
}

/** Where bug reports go, or null when unwired — the sidebar then draws no button. */
export function bugIntakeDestination(
  env: Record<string, string | undefined>,
): { origin: string; secret: string } | null {
  return pairedPeer("pulse", "PULSE_BUG_INTAKE_SECRET", env);
}

/** The explicit value, else `local@<apex>` (with a display name when given), else undefined: no apex, no guess. */
export function senderAddress(
  localPart: string,
  env: Record<string, string | undefined>,
  explicit?: string,
  displayName?: string,
): string | undefined {
  if (explicit?.trim()) return explicit.trim();
  const apex = env.CODEFOX_APEX?.trim();
  if (!apex) return undefined;
  return formatSender(displayName, `${localPart}@${apex}`);
}

