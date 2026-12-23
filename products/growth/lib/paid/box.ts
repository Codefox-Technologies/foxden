import { openBox, sealBox } from "@/lib/links/secrets";

/**
 * The row's id is bound in as additional data, so a box copied onto another row does not open. A box that no longer
 * opens is never "not connected": the connection needs reconnecting.
 */
export const CREDENTIALS_SALT = "growth/ads-credentials/v1";
const APPS = "growth/ads-apps/v1";

export function sealCredentials(connectionId: string, credentials: object): string {
  return sealBox(JSON.stringify(credentials), { salt: CREDENTIALS_SALT, aad: connectionId });
}

/** The credentials a connection's box holds, or null when it no longer opens (another secret, another row). */
export function openCredentials<T extends object = Record<string, unknown>>(connectionId: string, box: string): T | null {
  const opened = openBox(box, { salt: CREDENTIALS_SALT, aad: connectionId });
  if (opened === null) return null;
  try {
    return JSON.parse(opened) as T;
  } catch {
    return null;
  }
}

export function sealAppSecret(appRowId: string, secret: string): string {
  return sealBox(secret, { salt: APPS, aad: appRowId });
}

export function openAppSecret(appRowId: string, box: string): string | null {
  return openBox(box, { salt: APPS, aad: appRowId });
}
