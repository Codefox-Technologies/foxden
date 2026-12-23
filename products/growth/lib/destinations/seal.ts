import { randomBytes } from "node:crypto";
import { openBox, sealBox } from "@/lib/links/secrets";

/**
 * A destination's address and signing secret at rest: sealed with Growth's own key, the row's id as associated data
 * (and `:secret` for the secret), so a sealed value moved to another row or column does not open. Opened only by the
 * sender, for the one request it makes.
 */
const SALT = "growth.destination";

export const sealAddress = (id: string, address: string): string => sealBox(address, { salt: SALT, aad: id });
export const openAddress = (row: { id: string; addressSealed: string }): string | null => openBox(row.addressSealed, { salt: SALT, aad: row.id });

export const sealSecret = (id: string, secret: string): string => sealBox(secret, { salt: SALT, aad: `${id}:secret` });
export const openSecret = (row: { id: string; secretSealed: string | null }): string | null => (row.secretSealed ? openBox(row.secretSealed, { salt: SALT, aad: `${row.id}:secret` }) : null);

export const newSigningSecret = (): string => `whsec_${randomBytes(32).toString("base64url")}`;
