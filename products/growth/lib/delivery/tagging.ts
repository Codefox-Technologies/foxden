import type { MailServiceReports, MailReportsSettings } from "@/lib/db/schema";
import { messageIdFor, mintRef, refFor } from "./ref";

/**
 * Each message carries what its report must find again, in the field its service's reports echo. SES strips its own
 * headers; SendGrid takes one `X-SMTPAPI` header on one line under 1,000 characters.
 */

/** Growth's own, by name: never the From, the address or anything a person wrote. */
const TRAVELS = ["app", "email_type", "campaign_id", "contact_id", "test_send_id", "form_signup_id"] as const;

export const tagsByName = (tags: { name: string; value: string }[]): Record<string, string> =>
  Object.fromEntries(tags.filter((t) => (TRAVELS as readonly string[]).includes(t.name)).map((t) => [t.name, t.value]));

export function growthRef(tags: Record<string, string>): string | null {
  return tags.campaign_id && tags.contact_id ? `${tags.campaign_id}:${tags.contact_id}` : null;
}

export function postmarkTags(tags: { name: string; value: string }[]): Record<string, string> {
  const byName = tagsByName(tags);
  const ref = growthRef(byName);
  return { ...byName, ...(ref ? { growth_ref: ref } : {}) };
}

/** Longer values are left out. */
export function smtpApiHeader(tags: Record<string, string>): string {
  const args: Record<string, string> = {};
  for (const [k, v] of Object.entries(tags)) {
    const next = JSON.stringify({ unique_args: { ...args, [k]: v } });
    if (next.length < 1000) args[k] = v;
  }
  return JSON.stringify({ unique_args: args });
}

export interface SmtpTagging {
  headers: Record<string, string>;
  messageId: string | null;
}

export function smtpTagging(input: { tags: { name: string; value: string }[]; from: string; reports: MailServiceReports; reportsSettings: MailReportsSettings }): SmtpTagging {
  const byName = tagsByName(input.tags);
  const headers: Record<string, string> = {};
  const ref = refFor(byName);
  const signed = ref ? mintRef(ref) : null;
  if (signed) headers["X-Foxden-Ref"] = signed;
  if (input.reports === "ses") {
    if (input.reportsSettings.configuration_set) headers["X-SES-CONFIGURATION-SET"] = input.reportsSettings.configuration_set;
    headers["X-SES-MESSAGE-TAGS"] = Object.entries(byName)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
  } else if (input.reports === "postmark") {
    if (input.reportsSettings.stream) headers["X-PM-Message-Stream"] = input.reportsSettings.stream;
    if (byName.email_type) headers["X-PM-Tag"] = byName.email_type;
    for (const [k, v] of Object.entries(postmarkTags(input.tags)).slice(0, 10)) headers[`X-PM-Metadata-${k}`] = v;
  } else if (input.reports === "sendgrid") {
    headers["X-SMTPAPI"] = smtpApiHeader(byName);
  }
  return { headers, messageId: signed ? messageIdFor(signed, input.from) : null };
}

/** Its transport sets its own Message-ID, so `X-Foxden-Ref` carries the reference. */
export function suiteTagged<M extends { tags: { name: string; value: string }[]; from: string; headers?: Record<string, string> }>(
  msg: M,
  service: { reports: MailServiceReports; reportsSettings: MailReportsSettings },
  provider: string,
): M {
  if (provider !== "smtp" || !["ses", "postmark", "sendgrid"].includes(service.reports)) return msg;
  const { headers } = smtpTagging({ tags: msg.tags, from: msg.from, reports: service.reports, reportsSettings: service.reportsSettings });
  return { ...msg, headers: { ...(msg.headers ?? {}), ...headers } };
}
