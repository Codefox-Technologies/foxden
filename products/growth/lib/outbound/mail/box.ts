import { openBox, sealBox } from "@/lib/links/secrets";

/**
 * The shared secretbox over `APP_SECRET`, with the mailbox's row id bound in, so a box copied onto another row does
 * not open. Never answered by any tool; the password never leaves this file unsealed except into a provider's
 * connection.
 */
const BOX = "growth/outreach-mailbox/v1";

export interface OutreachMailboxSecret {
  smtp_host: string;
  smtp_port: number;
  imap_host: string;
  imap_port: number;
  security: "tls" | "starttls";
  user: string;
  password: string;
}

export function sealOutreachSecret(mailboxId: string, secret: OutreachMailboxSecret): string {
  return sealBox(JSON.stringify(secret), { salt: BOX, aad: mailboxId });
}

/** Null when it no longer opens (another secret, another row). */
export function openOutreachSecret(mailboxId: string, box: string): OutreachMailboxSecret | null {
  const opened = openBox(box, { salt: BOX, aad: mailboxId });
  if (opened === null) return null;
  try {
    return JSON.parse(opened) as OutreachMailboxSecret;
  } catch {
    return null;
  }
}
