import { z } from "zod/v3";
import { accessFeedShape, appSecretShape, optionalSignInDomainsShape, stripBlanks } from "@codefox/shared/env";

/**
 * The slice of Arctic's environment the suite describes once, in `@codefox/shared/env`.
 *
 * Arctic has no env module: its ~77 files read `process.env` where they need it, and that stays (AGENTS.md
 * "Environment variables"). What this adds is the suite's own rules for the keys Arctic shares with it, checked at
 * boot by `collectConfigIssues` beside Arctic's own, so a feed secret Admin would never mint or a placeholder
 * session secret is named instead of silently accepted. Nothing reads its values from here; the readers are
 * unchanged, so no box behaves differently, it is only told more.
 *
 * - `AUTH_SECRET` is Arctic's name for the suite's `APP_SECRET` (Auth.js reads it under that name, and every
 *   deployed box has it), so the floor is borrowed rather than the key renamed.
 * - `ALLOWED_EMAIL_DOMAINS` is the optional fragment (unset is an empty list in `lib/tenancy.ts`), and the access
 *   feed is the shared fragment as it is.
 * - Not here: `googleOAuthShape` (Arctic's Google client is Auth.js's `AUTH_GOOGLE_ID`/`AUTH_GOOGLE_SECRET`, not
 *   `GOOGLE_CLIENT_*`) and `resendShape` (Arctic sends with `RESEND_API_KEY` and `RESEND_FROM_EMAIL`, and has no
 *   webhook route to read `RESEND_WEBHOOK_SECRET`; the RESEND check in `collectConfigIssues` covers what it uses).
 *
 * A shared key is never redeclared here.
 */
const schema = z.object({
  AUTH_SECRET: appSecretShape.APP_SECRET.optional(),
  ...optionalSignInDomainsShape,
  ...accessFeedShape,
});

export interface SharedEnvIssue {
  key: string;
  message: string;
}

/** What the shared fragments refuse in this environment (empty when all is well). A blank line counts as unset. */
export function sharedEnvIssues(env: NodeJS.ProcessEnv): SharedEnvIssue[] {
  const parsed = schema.safeParse(stripBlanks(env));
  if (parsed.success) return [];
  return parsed.error.issues.map((issue) => {
    const key = String(issue.path[0] ?? "env");
    // The shared floor's own words name APP_SECRET; say it in Arctic's.
    const message = key === "AUTH_SECRET" ? issue.message.replace("APP_SECRET", "AUTH_SECRET (the suite's APP_SECRET)") : issue.message;
    return { key, message: `${message} (the suite's rule, @codefox/shared/env)` };
  });
}
