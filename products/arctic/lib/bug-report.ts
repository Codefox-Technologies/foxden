import { bugIntakeDestination, withSuiteOrigins } from "@codefox/shared/env";

/**
 * Where this install's bug reports go, or `null` when it is not wired.
 *
 * Arctic has no `config/env.ts` — ~95 files read `process.env` directly, which
 * is why it is the one product outside the shared env contract — so this reads
 * the process here rather than spreading `bugIntakeShape` into a schema that
 * does not exist. `withSuiteOrigins` is still applied, because it is what makes
 * `CODEFOX_APEX` resolve `PULSE_ORIGIN` the same way it does in the four
 * products that do have a schema; without it a suite install on one apex would
 * need Arctic, and only Arctic, to name Pulse's host by hand.
 *
 * Both halves or nothing. An apex resolving the origin for free must never be
 * enough to start posting this install's reports at a box nobody told to expect
 * them — every origin variable in this suite gates something that is off while
 * it is unset.
 */
export function bugReportDestination(): { origin: string; secret: string } | null {
  return bugIntakeDestination(withSuiteOrigins(process.env));
}

/** Whether the sidebar should draw the button at all. */
export function bugReportConfigured(): boolean {
  return bugReportDestination() !== null;
}
