/**
 * A sign-in that expires: an AWS SSO profile, an `aws login` one, checked before Terraform spends a minute finding
 * out, and renewed on the spot when a person is there to finish it in a browser.
 *
 * The cache file alone cannot answer it: `~/.aws/sso/cache` keeps a refresh token beside the access token, and whether
 * that refresh still works is the SSO service's to say. So the cloud's own CLI is asked (`aws sts get-caller-identity`,
 * which needs no permission and refreshes the cache when it can), through the runner like every other command.
 */
import { isMissingExecutable, RunnerError, type CommandRunner } from "../ports/runner.ts";
import type { FoundAccount } from "./providers/types.ts";

export type SessionState = "fresh" | "expired" | "unknown";

/** What the aws CLI (and botocore's SSO token provider) says when the sign-in needs renewing. */
const EXPIRED =
  /token (has |is )?expired|refresh failed|UnauthorizedSSOToken|InvalidGrantException|Error loading SSO Token|SSO session associated with this profile has expired|aws sso login|aws login/i;

const CHECK_TIMEOUT_MS = 30_000;
/** Long enough to find the browser tab, sign in and approve; the device code AWS shows lasts ten minutes. */
const RENEW_TIMEOUT_MS = 10 * 60_000;

/** `fresh` on a clean answer, `expired` on the CLI saying so, `unknown` otherwise: no CLI here, no network, an error
 * of another kind. Only `expired` stops a run: Terraform's plugin reads the same files without the CLI, and a check
 * that cannot be made is no reason to refuse. */
export async function checkSession(runner: CommandRunner, session: NonNullable<FoundAccount["session"]>): Promise<SessionState> {
  try {
    const res = await runner.run(session.check, { timeoutMs: CHECK_TIMEOUT_MS });
    if (res.code === 0) return "fresh";
    return EXPIRED.test(`${res.stderr}\n${res.stdout}`) ? "expired" : "unknown";
  } catch (err) {
    if (err instanceof RunnerError && (isMissingExecutable(err) || err.kind === "timeout")) return "unknown";
    throw err;
  }
}

/** Runs the renewal with its output passed through as it comes (the URL and the code a person types), then checks
 * again. True only when the sign-in is fresh afterwards. */
export async function renewSession(
  runner: CommandRunner,
  session: NonNullable<FoundAccount["session"]>,
  write: (text: string) => void,
): Promise<boolean> {
  try {
    const res = await runner.run(session.renew, { timeoutMs: RENEW_TIMEOUT_MS, onOutput: (chunk) => write(chunk) });
    if (res.code !== 0) return false;
  } catch (err) {
    if (err instanceof RunnerError) return false;
    throw err;
  }
  return (await checkSession(runner, session)) === "fresh";
}
