/**
 * What lets a browser open one page on the collab service; nothing else on the socket is trusted. A JWT
 * signed with a key derived from APP_SECRET for this one purpose, so it can never pass as anything else
 * the secret signs. `edit`: may they send content; `epoch`: the page's purge epoch when it was minted.
 * Checked only when a connection opens. The browser reads the claims unverified.
 */
import { deriveSubkey } from "@codefox/shared/env/derive.ts";
import { jwtVerify, SignJWT } from "jose";
import { env } from "@/lib/config/env";

export const COLLAB_TOKEN_TYP = "library-collab+jwt";
const COLLAB_TOKEN_TTL_SECONDS = 120;

export interface CollabClaims {
  userId: string;
  organisationId: string;
  pageId: string;
  canEdit: boolean;
  epoch: number;
}

function key(secret: string): Uint8Array {
  return new TextEncoder().encode(deriveSubkey(secret, "library-collab-token"));
}

export async function mintCollabToken(claims: CollabClaims, secret: string = env().APP_SECRET): Promise<string> {
  return new SignJWT({ org: claims.organisationId, page: claims.pageId, edit: claims.canEdit, epoch: claims.epoch })
    .setProtectedHeader({ alg: "HS256", typ: COLLAB_TOKEN_TYP })
    .setSubject(claims.userId)
    .setIssuedAt()
    .setExpirationTime(`${COLLAB_TOKEN_TTL_SECONDS}s`)
    .sign(key(secret));
}

/** The claims, or null for anything that is not a live collab token signed with this secret. */
export async function verifyCollabToken(token: string, secret: string = env().APP_SECRET): Promise<CollabClaims | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), { algorithms: ["HS256"], typ: COLLAB_TOKEN_TYP, requiredClaims: ["sub", "exp"] });
    const { sub, org, page, edit, epoch } = payload;
    if (typeof sub !== "string" || typeof org !== "string" || typeof page !== "string" || typeof edit !== "boolean") return null;
    if (typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch < 0) return null;
    return { userId: sub, organisationId: org, pageId: page, canEdit: edit, epoch };
  } catch {
    return null;
  }
}
