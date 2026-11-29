import { createHmac } from "node:crypto";
import { createPurposeKeys, safeEqual } from "@codefox/shared/crypto/purpose-keys.ts";

/**
 * The address an agent sends a recording to (`upload_recording`), in chunks, from a computer. The token names one
 * import, its owner and an expiry, signed with a key derived for this purpose alone (`codefox-arctic:import-upload:v1`
 * from `AUTH_SECRET`). It only lets bytes into that one import while it waits for them: the chunk route still checks
 * the import is the owner's and in `uploading`, so once the last byte lands, or the import fails, the address is
 * dead. Nothing is stored for it.
 *
 * Pure (no server-only import) so it is unit-testable.
 */

/** Long enough for gigabytes over a slow line; a failed upload's bytes are kept as long. */
export const UPLOAD_TOKEN_TTL_MS = 24 * 60 * 60_000;

export interface UploadGrant {
  meetingId: string;
  userId: string;
  orgId: string;
}

interface Payload {
  m: string;
  u: string;
  o: string;
  /** Expiry, epoch milliseconds. */
  e: number;
}

function key(secret: string): Buffer {
  return createPurposeKeys<"import-upload">({ secret: () => secret, servicePrefix: "codefox-arctic", keyVersion: 1 }).purposeKey(
    "import-upload",
  );
}

const sign = (body: string, secret: string) => createHmac("sha256", key(secret)).update(body).digest("base64url");

export function mintUploadToken(grant: UploadGrant, secret: string, now = Date.now()): { token: string; expiresAt: string } {
  const e = now + UPLOAD_TOKEN_TTL_MS;
  const body = Buffer.from(JSON.stringify({ m: grant.meetingId, u: grant.userId, o: grant.orgId, e } satisfies Payload)).toString(
    "base64url",
  );
  return { token: `${body}.${sign(body, secret)}`, expiresAt: new Date(e).toISOString() };
}

/** The grant a token carries, or null for one that is malformed, signed with another key, or past its expiry. */
export function readUploadToken(token: string, secret: string, now = Date.now()): UploadGrant | null {
  if (!secret) return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;
  const body = token.slice(0, dot);
  if (!safeEqual(token.slice(dot + 1), sign(body, secret))) return null;
  let p: Partial<Payload>;
  try {
    p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof p.m !== "string" || !p.m || typeof p.u !== "string" || !p.u || typeof p.o !== "string" || typeof p.e !== "number") {
    return null;
  }
  if (now >= p.e) return null;
  return { meetingId: p.m, userId: p.u, orgId: p.o };
}

/** The secret tokens are signed with: the session secret every signed-in Arctic already has. */
export function uploadTokenSecretFromEnv(env: Record<string, string | undefined> = process.env): string {
  return env.AUTH_SECRET?.trim() ?? "";
}
