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

/**
 * Boot-time configuration validation. The app's biggest failure mode is silent
 * misconfiguration — a missing env var that degrades the system while everything
 * still looks green. This surfaces those at startup.
 *
 * Rollout: WARN by default (a first deploy logs exactly what's missing without an
 * outage). Set CONFIG_STRICT=error to fail-closed once the logs are clean.
 */

export interface ConfigIssue {
  key: string;
  message: string;
  /**
   * Named at boot but never fatal, even under CONFIG_STRICT=error: the suite's
   * shared rules (lib/env-shared.ts) arrived after boxes were deployed, and a
   * box that booted strict yesterday must boot strict today.
   */
  advisory?: true;
}

/** Problems with the CURRENTLY ACTIVE configuration (empty ⇒ all good). */
export function collectConfigIssues(env: NodeJS.ProcessEnv = process.env): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  const provider = activeProvider();

  if (!env.AUTH_SECRET) {
    issues.push({
      key: "AUTH_SECRET",
      message: "unset: needed for sessions, calendar-token and transcript encryption (transcripts are stored in plaintext without it). Generate with `openssl rand -hex 32`.",
    });
  }
  // The suite's rules for the keys Arctic shares with it (the secret floor,
  // the sign-in domains, the access feed): named, never fatal.
  for (const issue of sharedEnvIssues(env)) issues.push({ ...issue, advisory: true });
  // A free-mail domain in the allowlist admitted every account at the provider as a member of one org. The sign-in
  // check (`isDomainAllowed`) now refuses it; this says why, naming the variable. Fatal under CONFIG_STRICT=error.
  const freeMail = freeMailDomainIssue("ALLOWED_EMAIL_DOMAINS", env.ALLOWED_EMAIL_DOMAINS);
  if (freeMail) issues.push({ key: "ALLOWED_EMAIL_DOMAINS", message: freeMail });
  // A managed deployment has no nginx Basic-Auth in front of it, so SSO is the
  // only thing between the internet and every meeting recording. auth.config.ts
  // already fails such a request closed; this makes the box say WHY at boot
  // rather than serve a sign-in wall nobody can get past.
  if (deploymentMode(env) === "managed" && !signInConfigured(env)) {
    issues.push({
      key: "ARCTIC_DEPLOYMENT",
      message:
        "is `managed` but no sign-in is configured: set AUTH_GOOGLE_ID, AUTH_MICROSOFT_ID and AUTH_MICROSOFT_SECRET, or AUTH_OIDC_ID, or ARCTIC_PASSWORD_SIGNIN=on (needs DATABASE_URL and AUTH_SECRET), or ARCTIC_DEPLOYMENT=selfhost if an external gate (nginx Basic-Auth) fronts this box.",
    });
  }
  // The switch says on, but the door cannot open without its two
  // prerequisites (`passwordConfigured`) — say so rather than draw nothing.
  if (passwordSignInSetting(env) === "on" && (!(env.AUTH_SECRET || env.NEXTAUTH_SECRET) || !env.DATABASE_URL)) {
    issues.push({
      key: "ARCTIC_PASSWORD_SIGNIN",
      message: "is `on` but password sign-in needs both DATABASE_URL and AUTH_SECRET; it stays off until both are set.",
    });
  }

  // The OIDC door half-configured: the button is drawn (the client id is the
  // switch) but sign-in fails at the provider's discovery or token step.
  if (env.AUTH_OIDC_ID?.trim()) {
    const missing = ["AUTH_OIDC_ISSUER", "AUTH_OIDC_SECRET"].filter((k) => !env[k]?.trim());
    if (missing.length) {
      issues.push({
        key: "AUTH_OIDC_ID",
        message: `is set but ${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} not: the single sign-on button will fail. Set both, from the client at your OIDC provider.`,
      });
    }
  }

  // Keys the suite retired (packages/shared/src/env/retired.ts), named so an
  // old .env line is noticed rather than silently ignored. A box that still
  // carries a retired sign-in key and nothing else has no way in at all.
  for (const warning of applyRetiredKeys(env, "recall").warnings) {
    issues.push({ key: warning.split(" ")[0], message: warning.slice(warning.indexOf(" ") + 1) });
  }

  // External-directory mode is one URL; a value that is not one would draw a
  // People page whose only remaining lever is a link nobody can follow.
  const directoryIssue = externalDirectoryIssue(env);
  if (directoryIssue) {
    issues.push({ key: MEMBERSHIP_ADMIN_URL_KEY, message: directoryIssue });
  }

  // Invite-only admission that cannot work as configured. Each case already
  // fails closed; this says why nobody new can get in.
  const admission = admissionIssue(env);
  if (admission) {
    issues.push({ key: "ARCTIC_ADMISSION", message: admission });
  }

  // PEOPLE_MANAGED_BY=admin that cannot mean what it says (Admin not
  // connected, Foxden Cloud's issuer, invite-only admission, another
  // directory): refused, and Arctic keeps managing its own people.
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

  // Meeting-share email — non-fatal. Absence just disables the "Email" button
  // in the meeting header (the route returns 501 with needsSetup:true so the UI
  // shows a clear "ask your admin to set …" prompt rather than a broken send).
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
    // No EXPECTED_BOT_INSTANCES check any more: the expected fleet IS the URL
    // list (compose's four-instance default, or what the operator set), so the
    // count cannot disagree with itself.
  }
  // simulated: self-contained, nothing required.

  return issues;
}

/** True when CONFIG_STRICT=error — refuse to boot on any issue. */
export function configStrict(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CONFIG_STRICT === "error";
}

/**
 * Log config issues; throw (fail-closed) only in strict mode.
 *
 * The playground (lib/playground.ts) is the exception: a `PLAYGROUND_MODE`
 * that is not `on`, or `on` without what it needs, refuses boot whatever
 * CONFIG_STRICT says, because a half playground is a public box without its
 * guardrails. Unset, `playgroundIssues` is empty and nothing here changes.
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
