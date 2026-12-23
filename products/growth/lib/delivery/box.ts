import { randomBytes } from "node:crypto";
import { openBox, sealBox } from "@/lib/links/secrets";

/**
 * The row's id is bound in as additional data, so a box copied onto another row does not open. A box that no longer
 * opens makes the service `unreadable`, never "not connected".
 */
const SERVICES = "growth/mail-services/v1";
const REPORTS = "growth/mail-reports/v1";
const MAILBOX = "growth/bounce-mailbox/v1";

export interface ServiceSecrets {
  access_key_id?: string;
  secret_access_key?: string;
  server_token?: string;
  password?: string;
}

export function sealServiceSecrets(serviceId: string, secrets: ServiceSecrets): string {
  return sealBox(JSON.stringify(secrets), { salt: SERVICES, aad: serviceId });
}

/** The secrets a service's box holds, or null when it no longer opens (another secret, another row). */
export function openServiceSecrets(serviceId: string, box: string): ServiceSecrets | null {
  const opened = openBox(box, { salt: SERVICES, aad: serviceId });
  if (opened === null) return null;
  try {
    return JSON.parse(opened) as ServiceSecrets;
  } catch {
    return null;
  }
}

export function sealReportsPassword(serviceId: string, password: string): string {
  return sealBox(password, { salt: REPORTS, aad: serviceId });
}

export function openReportsPassword(serviceId: string, box: string): string | null {
  return openBox(box, { salt: REPORTS, aad: serviceId });
}

export const newReportsPassword = (): string => randomBytes(32).toString("base64url");

export function sealMailboxPassword(mailboxId: string, password: string): string {
  return sealBox(password, { salt: MAILBOX, aad: mailboxId });
}

/** The bounce mailbox's password, or null when the box no longer opens (the mailbox is `unreadable`). */
export function openMailboxPassword(mailboxId: string, box: string): string | null {
  return openBox(box, { salt: MAILBOX, aad: mailboxId });
}
