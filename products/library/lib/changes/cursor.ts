/**
 * The changes feed's cursor: a place in an organisation's `page_changes` (its `pos`, 0056), sealed with a key derived
 * from the app's secret (AES-256-GCM, the suite's purpose keys) so that it is opaque in fact, not only by name.
 *
 * Sealed for two reasons. A cursor moves past changes the caller cannot read (or it would scan them again on every
 * call), so a readable number would count what happens in spaces they cannot open; and a cursor nobody can forge
 * cannot ask for the whole history from the start. It holds nothing but the place and the organisation, so it
 * outlives restarts and deploys; a new app secret makes old cursors unreadable, and the caller starts again from now.
 */
import { createPurposeKeys } from "@codefox/shared/crypto/purpose-keys.ts";
import { env } from "@/lib/config/env";

const keys = createPurposeKeys<"changes-cursor">({ secret: () => env().APP_SECRET, servicePrefix: "codefox-library" });

const FORMAT = /^c1:(\d{1,18}):([A-Za-z0-9_.:-]{1,200})$/;

export function sealCursor(organisationId: string, pos: number): string {
  return keys.encryptSecret(`c1:${pos}:${organisationId}`, "changes-cursor");
}

/** The place a cursor names in this organisation, or null for one this app did not seal for it. */
export function openCursor(organisationId: string, cursor: string): number | null {
  if (!cursor || cursor.length > 400) return null;
  let plain: string;
  try {
    plain = keys.decryptSecret(cursor, "changes-cursor");
  } catch {
    return null;
  }
  const m = FORMAT.exec(plain);
  if (!m || m[2] !== organisationId) return null;
  return Number(m[1]);
}
