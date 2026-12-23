import { emailAvailable } from "@/lib/email/transport";

type Env = Record<string, string | undefined>;

export function mailbox(env: Env = process.env): { domain: string; signingKey: string } | null {
  const domain = env.COMMUNICATIONS_INBOUND_EMAIL_DOMAIN?.trim().toLowerCase().replace(/^@/, "");
  const signingKey = env.COMMUNICATIONS_MAILGUN_SIGNING_KEY?.trim();
  return domain && signingKey ? { domain, signingKey } : null;
}

/** Where mail for this inbox is sent, or null while email is off. */
export function inboxAddress(slug: string, env: Env = process.env): string | null {
  const on = mailbox(env);
  return on ? `${slug}@${on.domain}` : null;
}

/** The inbox slug an address names (`support+anything@` is support), or null for one that is not on the receiving domain. */
export function slugOf(address: string, domain: string): string | null {
  const at = address.trim().toLowerCase().lastIndexOf("@");
  if (at < 1 || address.trim().toLowerCase().slice(at + 1) !== domain) return null;
  return address.trim().toLowerCase().slice(0, at).split("+")[0] || null;
}

/** An address this server sends from or receives at. */
export function isOwnAddress(address: string, env: Env = process.env): boolean {
  const from = env.COMMUNICATIONS_EMAIL_FROM?.match(/<([^>]+)>/)?.[1] ?? env.COMMUNICATIONS_EMAIL_FROM;
  const on = mailbox(env);
  return address === from?.trim().toLowerCase() || (on !== null && address.endsWith(`@${on.domain}`));
}

/** The Message-ID a reply of ours leaves with. */
export const replyMailId = (deliveryId: string, domain: string) => `reply.${deliveryId}@${domain}`;

/** One of our own replies come back, as through a forward that goes in a circle. */
export function isOwnReply(mailId: string, env: Env = process.env): boolean {
  const on = mailbox(env);
  return on !== null && mailId.startsWith("reply.") && mailId.endsWith(`@${on.domain}`);
}

/** Whether a reply can leave as an email at all. */
export const canReplyByEmail = (env: Env = process.env): boolean => emailAvailable(env);
