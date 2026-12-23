import { z } from "zod/v3";
import { accessFeedShape, appSecretShape, optionalSignInDomainsShape, stripBlanks } from "@codefox/shared/env";

/**
 * The suite's rules for the keys Arctic shares with it, checked at boot. Nothing reads its values from here.
 * `AUTH_SECRET` is Arctic's name for the suite's `APP_SECRET`. Never redeclare a shared key here.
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

/** Empty when all is well. A blank line counts as unset. */
export function sharedEnvIssues(env: NodeJS.ProcessEnv): SharedEnvIssue[] {
  const parsed = schema.safeParse(stripBlanks(env));
  if (parsed.success) return [];
  return parsed.error.issues.map((issue) => {
    const key = String(issue.path[0] ?? "env");
    // The shared message names APP_SECRET; Arctic calls it AUTH_SECRET.
    const message = key === "AUTH_SECRET" ? issue.message.replace("APP_SECRET", "AUTH_SECRET (the suite's APP_SECRET)") : issue.message;
    return { key, message: `${message} (the suite's rule, @codefox/shared/env)` };
  });
}
