/**
 * The collab token: what lets a browser open one page on the collab service. The app mints it (the
 * page view, once it has decided who may open and who may edit the page) and the collab service
 * verifies it on every connection; nothing else on the socket is trusted.
 *
 * A JWT (HS256), `typ: library-collab+jwt`, signed with a key derived from APP_SECRET for this one
 * purpose (`deriveSubkey(APP_SECRET, "library-collab-token")`), so a collab token can never pass as
 * anything else the secret signs. Claims: `sub` the user, `org`, `page`, `edit` (may they send
 * content), `epoch` (the page's purge epoch when it was minted: §5.3), `iat`, `exp`. It lives
 * `COLLAB_TOKEN_TTL_SECONDS` and is checked only when a connection opens; a reconnect asks for a new
 * one. Server only: the browser reads the claims it needs with `decodeJwt`, unverified.
 */
import { deriveSubkey } from "@codefox/shared/env/derive.ts";
import { jwtVerify, SignJWT } from "jose";
import { env } from "@/lib/config/env";

export const COLLAB_TOKEN_TYP = "library-collab+jwt";
export const COLLAB_TOKEN_TTL_SECONDS = 120;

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
