import disposableDomains from "disposable-email-domains"; // MIT; plain string[] (the package's main is index.json)

const DISPOSABLE = new Set<string>(disposableDomains);

export const DEFAULT_MIN_FILL_SECONDS = 3;

/** Domain-part check against the disposable-email-domains list — shared by spamSignals and the resume-link endpoint. */
export function isDisposableEmail(addr: string): boolean {
  const i = addr.lastIndexOf("@");
  return i >= 0 && DISPOSABLE.has(addr.slice(i + 1).trim().toLowerCase());
}

export type SpamReason = "honeypot" | "fill_time" | "disposable_email";

/**
 * Spam signals (spec §9): these NEVER hard-reject. The caller marks the
 * response (`suspected_spam` + `spam_reasons`) and withholds deliveries;
 * the respondent-facing result stays byte-identical to a clean submit.
 */
export function spamSignals(input: {
  hp: string | undefined; // submitted honeypot value
  startedAt: Date;
  submittedAt: Date; // server-side clock (§9 b)
  minFillSeconds: number; // Form.settings.antiSpam?.minFillSeconds ?? DEFAULT_MIN_FILL_SECONDS
  emailAnswers: string[]; // visible answers of email-type fields
}): SpamReason[] {
  const reasons: SpamReason[] = [];
  if (typeof input.hp === "string" && input.hp !== "") reasons.push("honeypot");
  if (input.submittedAt.getTime() - input.startedAt.getTime() < input.minFillSeconds * 1000) reasons.push("fill_time");
  const disposable = input.emailAnswers.some((a) => isDisposableEmail(a));
  if (disposable) reasons.push("disposable_email");
  return reasons;
}
