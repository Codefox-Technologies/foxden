import "server-only";
import { activeProvider } from "./bot";
import { botServiceUrls } from "./bot/fleet";
import { dbConfigured } from "./db";
import { admissionIssue, deploymentMode, passwordSignInSetting, signInConfigured, stackValue } from "./deployment";
import { externalDirectoryIssue, MEMBERSHIP_ADMIN_URL_KEY } from "./directory";
import { PEOPLE_MANAGED_BY_KEY, peopleFromAdminIssue } from "./people-from-admin";
import { applyRetiredKeys } from "@codefox/shared/env/retired";
import { freeMailDomainIssue } from "@codefox/shared/tenancy";
import { sharedEnvIssues } from "./env-shared";
import { PLAYGROUND_MODE_KEY, playgroundIssues } from "./playground";

/** Names missing or wrong settings at startup. A warning by default; CONFIG_STRICT=error refuses to boot. */

interface ConfigIssue {
  key: string;
  message: string;
  /**
   * Never fatal, even under CONFIG_STRICT=error: a box that booted strict before the shared rules arrived must
   * still boot.
   */
  advisory?: true;
}

function collectConfigIssues(env: NodeJS.ProcessEnv = process.env): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  const provider = activeProvider();

  if (!env.AUTH_SECRET) {
    issues.push({
      key: "AUTH_SECRET",
      message: "unset: needed for sessions, calendar-token and transcript encryption (transcripts are stored in plaintext without it). Generate with `openssl rand -hex 32`.",
    });
  }
  // The suite's rules for shared keys: named, never fatal.
  for (const issue of sharedEnvIssues(env)) issues.push({ ...issue, advisory: true });
  // `isDomainAllowed` refuses a free-mail domain, which would admit every account at the provider; this says
  // why.
  const freeMail = freeMailDomainIssue("ALLOWED_EMAIL_DOMAINS", env.ALLOWED_EMAIL_DOMAINS);
  if (freeMail) issues.push({ key: "ALLOWED_EMAIL_DOMAINS", message: freeMail });
  // A managed deployment has no Basic-Auth, so auth.config.ts fails closed without SSO; this says why at boot.
  if (deploymentMode(env) === "managed" && !signInConfigured(env)) {
    issues.push({
      key: "ARCTIC_DEPLOYMENT",
      message:
        "is `managed` but no sign-in is configured: set AUTH_GOOGLE_ID, AUTH_MICROSOFT_ID and AUTH_MICROSOFT_SECRET, or AUTH_OIDC_ID, or ARCTIC_PASSWORD_SIGNIN=on (needs DATABASE_URL and AUTH_SECRET), or ARCTIC_DEPLOYMENT=selfhost if an external gate (nginx Basic-Auth) fronts this box.",
    });
  }
  // The switch is on, but the door needs both prerequisites (`passwordConfigured`).
  if (passwordSignInSetting(env) === "on" && (!(env.AUTH_SECRET || env.NEXTAUTH_SECRET) || !env.DATABASE_URL)) {
    issues.push({
      key: "ARCTIC_PASSWORD_SIGNIN",
      message: "is `on` but password sign-in needs both DATABASE_URL and AUTH_SECRET; it stays off until both are set.",
    });
  }

  // The button is drawn (the client id is the switch) but sign-in would fail.
  if (env.AUTH_OIDC_ID?.trim()) {
    const missing = ["AUTH_OIDC_ISSUER", "AUTH_OIDC_SECRET"].filter((k) => !env[k]?.trim());
    if (missing.length) {
      issues.push({
        key: "AUTH_OIDC_ID",
        message: `is set but ${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} not: the single sign-on button will fail. Set both, from the client at your OIDC provider.`,
      });
    }
  }

  // Named so an old .env line is noticed. A box with only a retired sign-in key has no way in.
  for (const warning of applyRetiredKeys(env, "recall").warnings) {
    issues.push({ key: warning.split(" ")[0], message: warning.slice(warning.indexOf(" ") + 1) });
  }

  // A value that is no URL would draw a People page whose only link goes nowhere.
  const directoryIssue = externalDirectoryIssue(env);
  if (directoryIssue) {
    issues.push({ key: MEMBERSHIP_ADMIN_URL_KEY, message: directoryIssue });
  }

  // Each case already fails closed; this says why nobody new can get in.
  const admission = admissionIssue(env);
  if (admission) {
    issues.push({ key: "ARCTIC_ADMISSION", message: admission });
  }

  // Refused, and Arctic keeps managing its own people.
  const people = peopleFromAdminIssue(env);
  if (people) {
    issues.push({ key: PEOPLE_MANAGED_BY_KEY, message: people });
  }

  if (!dbConfigured() && env.ALLOW_MEMORY_DB !== "1") {
    issues.push({
      key: "DATABASE_URL",
      message: "unset: data lives in memory and is lost on restart. Set it, or ALLOW_MEMORY_DB=1 to acknowledge.",
    });
  }

  // Not fatal: without it only the meeting header's "Email" button is off.
  if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) {
    const missing = [
      !env.RESEND_API_KEY && "RESEND_API_KEY",
      !env.RESEND_FROM_EMAIL && "RESEND_FROM_EMAIL",
    ]
      .filter(Boolean)
      .join(" + ");
    issues.push({
      key: "RESEND",
      message: `${missing} unset: meeting-share email is disabled until both are set.`,
    });
  }

  if (provider === "selfhosted") {
    if (!env.BOT_SERVICE_SECRET)
      issues.push({ key: "BOT_SERVICE_SECRET", message: "unset: dispatch + webhook callbacks would be unsigned." });
    if (botServiceUrls().length === 0)
      issues.push({ key: "BOT_SERVICE_URL(S)", message: "unset: nowhere to dispatch the bot." });
    if (!stackValue("PUBLIC_BASE_URL", env))
      issues.push({ key: "PUBLIC_BASE_URL", message: "unset: the bot can't call back, so meetings hang forever." });
  }
  // simulated: nothing required.

  return issues;
}

function configStrict(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CONFIG_STRICT === "error";
}

/**
 * Throws only in strict mode, except on the playground: a half-configured one refuses to boot whatever
 * CONFIG_STRICT says, because it is a public box without its guardrails.
 */
export function validateConfigOrWarn(env: NodeJS.ProcessEnv = process.env): void {
  const playground = playgroundIssues(env);
  if (playground.length > 0) {
    console.error(`[config] ${playground.length} FATAL playground config error(s):`);
    for (const message of playground) console.error(`  - ${message}`);
    throw new Error(`Refusing to start: ${PLAYGROUND_MODE_KEY} is set but the playground is misconfigured. ${playground.join(" ")}`);
  }
  const issues = collectConfigIssues(env);
  if (issues.length === 0) return;
  const strict = configStrict(env);
  const fatal = issues.filter((i) => !i.advisory);
  console.error(
    `[config] ${issues.length} ${strict && fatal.length > 0 ? "FATAL config error(s)" : "config warning(s): set CONFIG_STRICT=error to enforce"}:`
  );
  for (const i of issues) console.error(`  - ${i.key}: ${i.message}${i.advisory ? " (advisory)" : ""}`);
  if (strict && fatal.length > 0) {
    throw new Error(`Refusing to start: unmet config: ${fatal.map((i) => i.key).join(", ")}`);
  }
}
