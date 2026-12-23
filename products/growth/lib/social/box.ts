import { openBox, sealBox } from "@/lib/links/secrets";

/**
 * The shared secretbox over `APP_SECRET` (opened with `APP_SECRET_PREVIOUS` too), with the row's id bound in, so a
 * box copied onto another row does not open. A box that no longer opens is never "not connected": the account is
 * `unreadable`.
 */
const CREDENTIALS = "growth/social-credentials/v1";
const CLIENTS = "growth/social-clients/v1";

export function sealCredentials(accountId: string, credentials: object): string {
  return sealBox(JSON.stringify(credentials), { salt: CREDENTIALS, aad: accountId });
}

/** Null when it no longer opens. */
export function openCredentials<T extends object>(accountId: string, box: string): T | null {
  const opened = openBox(box, { salt: CREDENTIALS, aad: accountId });
  if (opened === null) return null;
  try {
    return JSON.parse(opened) as T;
  } catch {
    return null;
  }
}

export function sealClientSecret(clientRowId: string, secret: string): string {
  return sealBox(secret, { salt: CLIENTS, aad: clientRowId });
}

export function openClientSecret(clientRowId: string, box: string): string | null {
  return openBox(box, { salt: CLIENTS, aad: clientRowId });
}
