import { mailConfigured, sendMail } from "@/lib/email/transport";
import { renderNotifyEmail, type NotifyFile } from "@/lib/email/templates";
import { env } from "@/lib/config/env";
import { EXPORT_URL_TTL_MS, signedFileUrl } from "@/lib/files/signed-url";
import { filesForResponse } from "@/lib/responses/response-files";
import { getObject } from "@/lib/storage";
import type { DestinationConfig } from "@/lib/db/schema";
import { isBareAddrSpec } from "./auto-reply";
import type { DeliveryContext } from "./deliver";
import { orgName } from "@/lib/config/org";

/** §8: attach while the running total of attached files stays within 10 MB. */
const ATTACH_TOTAL_MAX_BYTES = 10 * 1024 * 1024;

export async function deliverEmailNotify(
  ctx: DeliveryContext,
  config: Extract<DestinationConfig, { type: "email_notify" }>,
): Promise<{ outcome: "delivered"; statusCode: number } | { outcome: "mail_off" }> {
  // No mail service is set up: nothing would leave, so say that rather than
  // record a 250 nobody returned (the caller records it, without retry).
  if (!mailConfigured()) return { outcome: "mail_off" };
  const { form, definition, response, answers } = ctx;
  const deepLink = `${env().BASE_URL}/forms/${form.id}/responses/${response.id}`;

  // §8 attachment rule: walk the response's files in definition order; a
  // servable file attaches while the running total stays ≤ 10 MB, anything
  // past the budget rides as a signed 7-day link, expired files as a
  // "name (expired)" line. storageKey stays server-side (attachment refs
  // only) — it never reaches a rendered body.
  const fileMap = await filesForResponse(response.id);
  const files: NotifyFile[] = [];
  const attachmentKeys: { filename: string; fileKey: string }[] = [];
  let attachedTotal = 0;
  for (const field of definition.fields) {
    for (const v of fileMap.get(field.id) ?? []) {
      const linkable = v.servable && !v.expired;
      const attach = linkable && attachedTotal + v.size <= ATTACH_TOTAL_MAX_BYTES;
      if (attach) {
        attachedTotal += v.size;
        attachmentKeys.push({ filename: v.name, fileKey: v.storageKey });
      }
      files.push({ fieldKey: field.key, name: v.name, size: v.size, url: !attach && linkable ? signedFileUrl(v.fileId, EXPORT_URL_TTL_MS) : null, attach });
    }
  }

  const mail = renderNotifyEmail({ form, definition, response, answers, subjectTemplate: config.subject, orgName: orgName(), deepLink, files });
  // sendMail is called in-process here (no email.send job in between), so the
  // keys are resolved to bytes the same way lib/jobs/register.ts does for
  // enqueued messages — the transport itself only ever reads `attachments`.
  const attachments = attachmentKeys.length
    ? await Promise.all(attachmentKeys.map(async (a) => ({ filename: a.filename, content: await getObject(a.fileKey) })))
    : undefined;
  // §8: Reply-To only when the configured field's answer is a bare
  // addr-spec — a display name (or anything else unvalidatable) sets no
  // header at all.
  const replyToText = config.replyToFieldId ? answers.find((a) => a.fieldId === config.replyToFieldId)?.text : undefined;
  const replyTo = typeof replyToText === "string" && isBareAddrSpec(replyToText) ? replyToText : undefined;
  // One message addressed to every recipient — never a per-recipient loop —
  // so a retry after a partial failure can never re-send to someone who
  // already got it (sendMail/failJob only knows attempt-level pass/fail).
  await sendMail({
    to: config.to.join(", "),
    ...(replyTo ? { replyTo } : {}),
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    emailType: "notify",
    responseId: response.id,
    deliveryId: ctx.delivery.id,
    ...(attachmentKeys.length ? { attachmentKeys, attachments } : {}),
  });
  return { outcome: "delivered", statusCode: 250 };
}
