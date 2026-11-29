import { rateLimitInfo, rateLimitRefund } from "@codefox/shared/http/rate-limit";
import { renderAutoReplyEmail, sendRespondentEmail } from "@/lib/email/respondent";
import { deriveRightsToken, rightsUrlFor } from "@/lib/responses/tokens";
import type { DestinationConfig } from "@/lib/db/schema";
import type { DeliveryContext } from "./deliver";
import { orgName } from "@/lib/config/org";

/**
 * §8's auto-reply destination. RESPONDENT email: it rides
 * sendRespondentEmail (daily ceiling + audit substrate), and the §8
 * availability gate (captcha or OTP-verified) already ran at enqueue —
 * a delivery reaching here has passed it.
 */

/**
 * One bare RFC-5321-ish addr-spec — no display name, no angle brackets,
 * no quoted local part, no address list (§8: Reply-To and the auto-reply
 * recipient are validated bare addresses, never display names).
 */
export function isBareAddrSpec(s: string): boolean {
  return /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(s) && s.length <= 320;
}

export type AutoReplyOutcome =
  | { outcome: "delivered"; statusCode: 250 }
  | { outcome: "skipped"; reason: "auto_reply_no_address" | "auto_reply_limited" }
  | { outcome: "mail_off" };

/**
 * `skipped` reasons are TERMINAL (ruling 16 — the caller records them
 * without rethrow), and so is `mail_off`: no mail service is set up, so
 * nothing went out and no retry could send it. A daily-ceiling refusal THROWS `email_limited` so the
 * job retries on backoff, and the consumed hourly token is REFUNDED first —
 * the limiter counts sends, not attempts, so the retry that finally clears
 * the ceiling (or a transport blip) still sends.
 */
export async function deliverAutoReply(
  ctx: DeliveryContext,
  config: Extract<DestinationConfig, { type: "auto_reply" }>,
  now = new Date(),
): Promise<AutoReplyOutcome> {
  const { form, definition, response, answers } = ctx;
  // §8: an OTP-verified response replies to the PROVEN inbox only — the
  // answer address (whatever the respondent typed) is never used then.
  const address = response.verifiedEmail ?? answers.find((a) => a.fieldId === config.emailFieldId)?.text ?? null;
  if (address === null || !isBareAddrSpec(address)) return { outcome: "skipped", reason: "auto_reply_no_address" };
  // Ruling 16: at most one auto-reply per address per form per hour — and
  // that hour counts SENDS, not attempts: every non-send exit below refunds
  // the token this check consumed, so a refused or crashed send never
  // permanently suppresses the reply (the backoff retry gets a fresh try).
  const rlKey = `${form.id}:${address.toLowerCase()}`;
  const rl = rateLimitInfo("auto_reply", rlKey, { max: 1, windowMs: 3_600_000 });
  if (!rl.ok) return { outcome: "skipped", reason: "auto_reply_limited" };

  const textById = new Map(answers.map((a) => [a.fieldId, a.text]));
  const answerLines = config.includeAnswers
    ? definition.fields
        .filter((f) => f.type !== "statement" && f.type !== "section")
        .flatMap((f) => {
          const text = textById.get(f.id);
          return typeof text === "string" ? [{ label: f.label, text }] : [];
        })
    : undefined;
  const rightsUrl = config.includeRightsLink
    ? rightsUrlFor(deriveRightsToken(response.id, response.rightsRotation)) // the CURRENT rotation — an edit's rotation killed older links
    : undefined;

  const mail = renderAutoReplyEmail({ formName: form.name, orgName: orgName(), answers: answerLines, rightsUrl, testMode: response.testMode });
  let sent: Awaited<ReturnType<typeof sendRespondentEmail>>;
  try {
    sent = await sendRespondentEmail({ to: address, emailType: "auto_reply", subject: mail.subject, html: mail.html, text: mail.text }, now);
  } catch (err) {
    rateLimitRefund("auto_reply", rlKey); // transport blip — no send happened
    throw err;
  }
  if (!sent.ok) {
    rateLimitRefund("auto_reply", rlKey); // ceiling refusal or no mail service: no send happened
    if (sent.code === "mail_off") return { outcome: "mail_off" };
    throw new Error("email_limited");
  }
  return { outcome: "delivered", statusCode: 250 };
}
