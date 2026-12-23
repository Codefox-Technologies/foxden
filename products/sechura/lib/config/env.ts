import { centralDirectory, peopleFromAdminIssues } from "@codefox/shared/access";
import { codefoxConfigFromEnv } from "@codefox/shared/auth/codefox-client.ts";
import type { GoogleOidcConfig } from "@codefox/shared/auth/oidc.ts";
import {
  accessFeedShape,
  bugIntakeDestination,
  bugIntakeShape,
  emailBackendIssues,
  emailShape,
  allowedEmailDomains as sharedAllowedEmailDomains,
  appSecretShape,
  firstOwnerShape,
  googleOAuthShape,
  mcpAuditShape,
  optionalSignInDomainsShape,
  peopleManagedByShape,
  arcticSechuraShape,
  culpeoSechuraShape,
  pampasSechuraShape,
  sechuraFennecShape,
  stripBlanks,
  withSuiteOrigins,
} from "@codefox/shared/env";
import { z } from "zod/v3";
import { loadVapidKeys } from "../push/vapid";

const schema = z
  .object({
    NODE_ENV: z.string().optional(),
    DATABASE_URL: z.string().url(),
    /**
     * The `wl_portal` role, which reads the portal projection and nothing else. Unset, the portal refuses to
     * serve; it never falls back to DATABASE_URL.
     */
    PORTAL_DATABASE_URL: z.string().url().optional(),
    ...appSecretShape,
    ...bugIntakeShape,
    BASE_URL: z.string().url(),
    ORG_NAME: z.string().min(1).default("Codefox"),
    ...emailShape,
    /**
     * `imap` (default): the worker holds an IMAP IDLE connection per mailbox; `mailgun`: the provider POSTs
     * each message, signed with the key stored in the app or else MAILGUN_WEBHOOK_SIGNING_KEY; `off`: neither.
     */
    EMAIL_INTAKE: z.enum(["imap", "mailgun", "off"]).default("imap"),
    MAILGUN_WEBHOOK_SIGNING_KEY: z.string().min(16).optional(),
    /**
     * Egress passes the SSRF guard: public addresses, https only. ALLOW: comma-separated hosts (or host:port)
     * that may be private and plain http. DENY: hosts never called, even public.
     */
    SECHURA_EGRESS_ALLOW: z.string().optional(),
    SECHURA_EGRESS_DENY: z.string().optional(),
    STORAGE_DIR: z.string().default("./data"),
    /** The maintenance fence's shared volume. Unset (the default), the app and worker never consult it. */
    SECHURA_FENCE_DIR: z.string().startsWith("/").optional(),
    /** The commit the image was built from (Dockerfile GIT_SHA build-arg). */
    GIT_SHA: z.string().optional(),
    /** Only the worker needs it; without it, rendering a document fails retryably. */
    RENDERER_URL: z.string().url().optional(),
    /**
     * The name a custom portal domain's CNAME must point at. Unset: BASE_URL's host name. TLS for a custom
     * domain is the reverse proxy's job.
     */
    PORTAL_CNAME_TARGET: z.string().regex(/^[a-z0-9.-]+$/i).optional(),
    ...googleOAuthShape,
    ...optionalSignInDomainsShape,
    /**
     * Set, Admin is the staff identity provider and the direct doors go dark; the break-glass password stays.
     * Unset, the install runs alone. Distinct from CODEFOX_AUTH_ORIGIN below: that is entitlements, this is
     * login.
     */
    CODEFOX_AUTH_ISSUER: z.string().url().optional(),
    /**
     * With both set, every AI call goes through Admin's gateway and never falls back to a vendor. Connecting
     * sends nothing by itself: AI stays off until an admin switches it on in the app.
     */
    ...accessFeedShape,
    ...peopleManagedByShape("sechura"),
    ...firstOwnerShape,
    /**
     * The audit rail posts to `ADMIN_ORIGIN`, else `CODEFOX_AUTH_ORIGIN`, signed with
     * `CODEFOX_AUTH_FEED_SECRET`. Unset, it still writes its outbox and posts nothing.
     */
    ...mcpAuditShape,
    /**
     * The pair secret with Fennec. Unset, the link is not offered and Fennec is refused.
     */
    ...sechuraFennecShape,
    /** The pair secret with Pampas. Unset, nothing is offered and Pampas is refused. */
    ...pampasSechuraShape,
    /**
     * The pair secret with Culpeo. With Culpeo's address too, it hears when a record is finished. Unset, the
     * door refuses Culpeo.
     */
    ...culpeoSechuraShape,
    /** Arctic, by the same door. */
    ...arcticSechuraShape,
    /**
     * Sechura's `csk_` key in Corsac, written with Corsac's SECHURA_SERVICE_KEY by the foxden CLI. Unset,
     * nothing of it is drawn.
     */
    CORSAC_API_KEY: z.string().min(1).optional(),
    /**
     * The VAPID key pair, base64url (`node scripts/vapid-keys.mjs` makes one). Both or neither: unset, push is
     * off. PUSH_VAPID_SUBJECT is the contact a push service may write to (mailto: or https:); unset, BASE_URL.
     */
    PUSH_VAPID_PUBLIC_KEY: z.string().optional(),
    PUSH_VAPID_PRIVATE_KEY: z.string().optional(),
    PUSH_VAPID_SUBJECT: z.string().optional(),
  })
  .superRefine((v, ctx) => {
    const issue = peopleFromAdminIssues(v);
    if (issue) ctx.addIssue({ code: "custom", path: ["PEOPLE_MANAGED_BY"], message: issue });
    for (const message of emailBackendIssues(v)) ctx.addIssue({ code: "custom", message });
    if (v.EMAIL_BACKEND === "resend")
      ctx.addIssue({ code: "custom", message: "Sechura requires SMTP for reply correlation." });
    const googleVars = [v.GOOGLE_CLIENT_ID, v.GOOGLE_CLIENT_SECRET].filter((x) => x !== undefined).length;
    if (googleVars === 1)
      ctx.addIssue({ code: "custom", message: "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together" });
    if (!!v.PUSH_VAPID_PUBLIC_KEY !== !!v.PUSH_VAPID_PRIVATE_KEY)
      ctx.addIssue({ code: "custom", message: "PUSH_VAPID_PUBLIC_KEY and PUSH_VAPID_PRIVATE_KEY must be set together" });
    else if (v.PUSH_VAPID_PUBLIC_KEY && v.PUSH_VAPID_PRIVATE_KEY) {
      try { loadVapidKeys({ publicKey: v.PUSH_VAPID_PUBLIC_KEY, privateKey: v.PUSH_VAPID_PRIVATE_KEY, subject: v.PUSH_VAPID_SUBJECT || v.BASE_URL }); }
      catch (e) { ctx.addIssue({ code: "custom", message: (e as Error).message }); }
    }
  })
  .transform((v) => ({ ...v, BASE_URL: v.BASE_URL.replace(/\/$/, "") }));

export type Env = z.infer<typeof schema>;

/** The feed's origin and secret are both set. */
export function aiGatewayConnected(e: { CODEFOX_AUTH_ORIGIN?: string; CODEFOX_AUTH_FEED_SECRET?: string }): boolean {
  return !!e.CODEFOX_AUTH_ORIGIN && !!e.CODEFOX_AUTH_FEED_SECRET;
}

/**
 * `withSuiteOrigins` fills CODEFOX_AUTH_ORIGIN from CODEFOX_APEX; that alone switches nothing on (the feed
 * needs its secret too). An unset list admits nobody by domain.
 */
export function parseEnv(raw: Record<string, string | undefined>): Env {
  const given = withSuiteOrigins(stripBlanks(raw));
  return { ...schema.parse(given), ALLOWED_EMAIL_DOMAINS: given.ALLOWED_EMAIL_DOMAINS ?? "" };
}

export function bugReportDestination(e: Env = env()) {
  return bugIntakeDestination({ PULSE_ORIGIN: e.PULSE_ORIGIN, PULSE_BUG_INTAKE_SECRET: e.PULSE_BUG_INTAKE_SECRET });
}

let cached: Env | undefined;
export function env(): Env {
  return (cached ??= parseEnv(process.env));
}

/** Null when this instance has none. Redirect URI from BASE_URL, never Host. */
export function googleOidcConfig(e: Env = env()): GoogleOidcConfig | null {
  if (!e.GOOGLE_CLIENT_ID || !e.GOOGLE_CLIENT_SECRET) return null;
  return {
    clientId: e.GOOGLE_CLIENT_ID,
    clientSecret: e.GOOGLE_CLIENT_SECRET,
    redirectUri: `${e.BASE_URL}/api/auth/google/callback`,
  };
}

/** Unset is none. */
export function allowedEmailDomains(e: Env = env()): string[] {
  return sharedAllowedEmailDomains(e.ALLOWED_EMAIL_DOMAINS ?? "");
}

/** Null when this install runs alone. Redirect URI from BASE_URL, never Host. */
export function codefoxAuthConfig(e: Env = env()) {
  return codefoxConfigFromEnv("sechura", e);
}

export function peopleAdminUrl(e: Env = env()): string | null {
  if (e.PEOPLE_MANAGED_BY !== "admin") return null;
  return centralDirectory({ CODEFOX_AUTH_ISSUER: e.CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN: e.CODEFOX_AUTH_ORIGIN })!.adminUrl;
}
