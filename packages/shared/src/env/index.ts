/**
 * The shared half of the suite's environment, as zod shapes each product spreads into its own schema.
 * Zod-only, no `node:*`: Next, Bun and Vite all import it.
 */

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
} as const;


/**
 * A Microsoft Entra ID app registration: the client pair, as for Google, and an
 * optional list of tenants whose members join outright (see `entraCredentials`).
 */
export const entraOAuthShape = {
  ENTRA_CLIENT_ID: z.string().min(1).optional(),
  ENTRA_CLIENT_SECRET: z.string().min(1).optional(),
  ENTRA_ALLOWED_TENANTS: z.string().min(1).optional(),
} as const;

/**
 * What a product that connects Microsoft 365 (Graph calendar or mail) reads: the
 * sign-in registration above, plus an optional tenant to pin the authority to
 * for a product with no allowed-tenant list (Arctic's calendar). Unset, the
 * authority is a lone allowed tenant, else `organizations`
 * (`microsoftConnectConfig`, `integrations/config.ts`).
 */
export const microsoftOAuthShape = {
  ...entraOAuthShape,
  MICROSOFT_TENANT: z.string().min(1).optional(),
} as const;


const SIGN_IN_DOMAINS_UNSET =
  "ALLOWED_EMAIL_DOMAINS is unset: set it to your organisation's sign-in domain(s), comma-separated (for example example.com)";

/**
 * The domains whose verified Google accounts become members. Required, with no default: it used to
 * default to codefox.ai, so a self-hosted box that never set it admitted every @codefox.ai account. A box that
 * relied on that default now refuses to boot and names this variable; set it in the box's `.env`. A free-mail domain
 * (gmail.com and the like) is refused the same way, since listing one admits every account at the provider.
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

/**
 * The same key for a product where unset is an ordinary state, an empty list admitting nobody by domain: Fennec
 * (FNC-95, which reads the variable itself), Arctic, and Cloud (which needs a domain only in organisation-only mode,
 * and checks that in its own refine). Never a default.
 */
export const optionalSignInDomainsShape = {
  ALLOWED_EMAIL_DOMAINS: z.string().min(1).optional(),
} as const;

/**
 * The first admin of a fresh install: the first sign-in through a door that
 * proves the address (Codefox Admin, Google) as this address becomes the admin
 * — `auth/first-owner.ts`. Fennec's key since FNC-95; Cape, Corsac and Pampas
 * read it the same way. Once the install is set up it is an ordinary address.
 *
 * A blank or whitespace-only line is unset (nobody is named). A value that is
 * not an address is ignored with a warning rather than refused: a box's `.env`
 * may carry this line long after first boot, and a typo in it must not stop a
 * running instance from starting.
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
 * Access feed. `shadow` by default: `enforce` from day one denies users the console has no fact about.
 * Secret floor 32 must agree with Admin's `FEED_SECRET_*`.
 */
export const accessFeedShape = {
  CODEFOX_AUTH_ORIGIN: z.string().url().optional(),
  CODEFOX_AUTH_FEED_SECRET: z.string().min(32).optional(),
  ACCESS_ENFORCEMENT: z.enum(["off", "shadow", "enforce"]).default("shadow"),
} as const;

/**
 * Who manages this product's people (`../access/people-master.ts`): `admin` makes Codefox Admin the master for
 * roles and reactivation, the product's own word (`fennec`, `corsac`…) keeps its People page in charge. Check the
 * prerequisites with `peopleFromAdminIssues` in the product's `superRefine`.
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
 * Admin's agent-event delivery: the private hosts and ranges an operator lets the router reach (an agent on the same
 * box). Off while unset. Comma or space separated IPs, CIDRs and host names; read by `parsePrivateTargets`
 * (`net/outbound.ts`, which this zod-only module cannot import), and link-local and cloud metadata are refused
 * whatever it says.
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
 * Outbound mail through the shared transport (Pampas, Cape): the backend, defaulting to `none`, and the keys
 * each backend needs. The default stays `none` rather than `inferEmailBackend`'s guess, so a box that has a
 * key but never named a backend does not start sending on upgrade. Check with `emailBackendIssues`.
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
 * Bug-report sending half: only a secret, since Pulse's origin comes from `originFor`.
 * An apex must never silently enable it: the button stays hidden until the secret is set.
 * Floor 32 must agree with Pulse's `BUG_INTAKE_SECRET`.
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
 * The Cape ↔ Fennec link (stage 9): one secret per pair, spread by BOTH products. Each side declares the
 * other's origin itself (Cape `FENNEC_ORIGIN`, Fennec `CAPE_ORIGIN`, so zod keeps what `withSuiteOrigins`
 * fills in) and resolves it through `pairedPeer`. Nothing is on while the secret is unset — an apex alone
 * never sends a call's data anywhere. On Cape the link is also a per-client switch.
 */
export const capeFennecShape = {
  CAPE_FENNEC_SECRET: z
    .string()
    .min(32, "CAPE_FENNEC_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "CAPE_FENNEC_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/**
 * The Culpeo ↔ Fennec link (FNC-550): one secret per pair, spread by BOTH products, as `capeFennecShape` is. Culpeo
 * asks Fennec who a visitor is and opens a lead from a conversation; Fennec only answers, so it needs no Culpeo
 * origin. Culpeo declares `FENNEC_ORIGIN` itself and resolves it through `pairedPeer`. Nothing is asked while the
 * secret is unset: an apex alone never sends a visitor's email anywhere.
 */
export const culpeoFennecShape = {
  CULPEO_FENNEC_SECRET: z
    .string()
    .min(32, "CULPEO_FENNEC_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "CULPEO_FENNEC_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/**
 * The Library ↔ Fennec link (Library phase 2: client spaces, deal rooms): one secret per pair, spread by BOTH
 * products, as `capeFennecShape` is. Each side declares the other's origin itself (Library `FENNEC_ORIGIN`, Fennec
 * `LIBRARY_ORIGIN`) and resolves it through `pairedPeer`. Nothing is on while the secret is unset: an apex alone
 * never sends a client's documents or a room's visits anywhere.
 */
export const libraryFennecShape = {
  LIBRARY_FENNEC_SECRET: z
    .string()
    .min(32, "LIBRARY_FENNEC_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "LIBRARY_FENNEC_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/**
 * The Library ↔ Corsac door (Library phase 4: a Corsac signed document shown in a room by reference): one secret
 * per pair, spread by BOTH products, as `libraryFennecShape` is. Library declares Corsac's origin itself
 * (`CORSAC_ORIGIN`), Corsac Library's (`LIBRARY_ORIGIN`), and each resolves the other through `pairedPeer`. Nothing
 * is on while the secret is unset: an apex alone never hands a signed document to anyone.
 */
export const libraryCorsacShape = {
  LIBRARY_CORSAC_SECRET: z
    .string()
    .min(32, "LIBRARY_CORSAC_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "LIBRARY_CORSAC_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/**
 * The Arctic ↔ Library pair (Library's brain, B2: a call shared with the organisation becomes a page in the client's
 * space). One secret, the same key on both boxes. Library spreads this fragment and only receives, so it needs no
 * Arctic origin. Arctic reads the key from `process.env` itself, with Library's origin from `originFor("library")`,
 * as Arctic reads everything (it has no `config/env.ts`).
 * Nothing is sent while the secret is unset: an apex alone never sends a call to Library.
 */
export const libraryArcticShape = {
  LIBRARY_ARCTIC_SECRET: z
    .string()
    .min(32, "LIBRARY_ARCTIC_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "LIBRARY_ARCTIC_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/**
 * The Library ↔ Cape pair (Library's brain, H14: Library reads the notes of a phone call Cape said had ended,
 * `@codefox/shared/contracts/library-cape.ts`). One secret, the same key on both boxes, spread by BOTH products, as
 * `libraryCorsacShape` is. Library reaches Cape at `CAPE_ORIGIN` (or the apex) through `pairedPeer`; Cape only
 * answers, so it needs no Library origin. Nothing is read while the secret is unset: an apex alone never hands a
 * call's notes to anyone.
 */
export const libraryCapeShape = {
  LIBRARY_CAPE_SECRET: z
    .string()
    .min(32, "LIBRARY_CAPE_SECRET must be at least 32 characters")
    .refine((v) => !isPlaceholderSecret(v), "LIBRARY_CAPE_SECRET is a placeholder, not a secret")
    .optional(),
} as const;

/**
 * A peer this product talks to, or null. The origin may come from `CODEFOX_APEX`;
 * the secret is what enables the link. An apex alone never switches a feature on.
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

/**
 * A sender address: the explicit value when set, else `local@<apex>` (with a
 * display name when given), else undefined — no apex, no guess.
 */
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

/**
 * Hosts an MCP endpoint answers to (DNS-rebinding protection), from the app's own
 * origin. Production only: in development the browser's port differs from the
 * API's, so the check would refuse local requests.
 */
export function mcpAllowedHosts(appOrigin: string, nodeEnv: string | undefined): string[] | undefined {
  if (nodeEnv !== "production") return undefined;
  const url = new URL(appOrigin);
  const hosts = [url.host];
  if (!url.port) hosts.push(`${url.hostname}:${url.protocol === "https:" ? 443 : 80}`);
  return hosts;
}

