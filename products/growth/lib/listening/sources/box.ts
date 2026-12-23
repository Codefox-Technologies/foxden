import { openBox, sealBox } from "@/lib/links/secrets";

/**
 * A source's secrets, sealed over `APP_SECRET` (and opened with `APP_SECRET_PREVIOUS` too) with the row's id bound
 * in, so a box copied onto another row does not open. Never shown again once saved, and never in a tool's answer.
 */
const SALT = "growth/listening-sources/v1";

export function sealSourceSecrets(sourceId: string, secrets: object): string {
  return sealBox(JSON.stringify(secrets), { salt: SALT, aad: sourceId });
}

/** Null when it no longer opens (another secret, another row). */
export function openSourceSecrets<T extends object>(sourceId: string, box: string | null): T | null {
  if (!box) return null;
  const opened = openBox(box, { salt: SALT, aad: sourceId });
  if (opened === null) return null;
  try {
    return JSON.parse(opened) as T;
  } catch {
    return null;
  }
}
