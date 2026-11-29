/**
 * An artifact shared (design §8.4, §10): drawn in the same sandboxed frame a member's
 * is, through WS3's frame and media routes, for an audience of its own, `share`, whose subject is the
 * share. A colleague's frame is served on the app's origin (`/_f/`), an outsider's on the rooms' (`/r/_f/`).
 *
 * The frame and media routes read no session, so the audience is decided again at every use
 * (`shareMayRead`, which lib/artifacts/frame-token.ts asks): the share still live, its colleague still
 * active, and the version the token opens still the one the share serves through the delivery boundary.
 * A version flagged after the token was made, a share revoked, a page trashed: the next request is a 404.
 */
import { and, eq, isNull } from "drizzle-orm";
import { artifactOrigins, artifactSettings } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { shares, users, type FrameBase, type FrameMode } from "@/lib/db/schema";
import { frameSrc } from "@/lib/artifacts/csp";
import { mintFrameToken, type FrameGrant } from "@/lib/artifacts/frame-token";
import { artifactVersion } from "@/lib/artifacts/read";
import { deliverable } from "@/lib/outsiders/deliver";
import { pinOf, shareState, type ShareRow } from "./share";

export type ShareFrame = { src: string; token: string; mode: FrameMode } | { error: string };

const NOT_HERE = { error: "There is no interactive page there that you can open." };

/** A frame for the artifact this share serves; the caller has checked who is asking (a visit, or the colleague). */
export async function shareFrame(db: DbOrTx, share: ShareRow, base: FrameBase): Promise<ShareFrame> {
  if (shareState(share) !== "live") return NOT_HERE;
  const delivery = await deliverable(db, { organisationId: share.organisationId, pageId: share.pageId }, pinOf(share));
  if (!delivery.ok || delivery.page.kind !== "artifact") return NOT_HERE;
  const v = await artifactVersion(db, { organisationId: share.organisationId, pageId: share.pageId }, { id: delivery.version.id });
  if (!v) return NOT_HERE;
  const mode: FrameMode = v.sandboxFlag ? "static" : "scripts";
  const { token } = await mintFrameToken(
    db,
    { organisationId: share.organisationId, pageId: share.pageId, versionId: v.id, audience: { kind: "share", subjectId: share.id }, base, mode },
    artifactSettings().frameTtlMs,
  );
  return { src: frameSrc(artifactOrigins(), base, token), token, mode };
}

/** The `share` audience (lib/artifacts/frame-token.ts's `AUDIENCES`): may this grant's share still see what it opens? */
export async function shareMayRead(db: DbOrTx, grant: FrameGrant): Promise<boolean> {
  if (grant.audience.kind !== "share" || !grant.versionId || grant.draftHtml) return false;
  const [share] = await db.select().from(shares).where(and(eq(shares.id, grant.audience.subjectId), eq(shares.organisationId, grant.organisationId), eq(shares.pageId, grant.pageId)));
  if (!share || shareState(share) !== "live") return false;
  // A colleague's share is drawn on the app's origin only, an outsider's on the rooms' only.
  if ((share.kind === "member") !== (grant.base === "app")) return false;
  if (share.kind === "member") {
    const [active] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, share.userId!), eq(users.organisationId, share.organisationId), isNull(users.deactivatedAt)));
    if (!active) return false;
  }
  const delivery = await deliverable(db, { organisationId: share.organisationId, pageId: share.pageId }, pinOf(share));
  return delivery.ok && delivery.page.kind === "artifact" && delivery.version.id === grant.versionId;
}
