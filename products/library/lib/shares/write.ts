/**
 * Making and revoking shares (design §8.4).
 *
 * - **Only editors share,** on a page that is not in the trash: the edit right in its space
 *   (`canEditPages`, which a mirrored space's pages never have).
 * - **With a colleague:** view only, at `/shared/<id>`, through the delivery boundary. It does not widen
 *   who reads the space (`readableSpace` is untouched): the colleague reaches that one pinned version and
 *   nothing else. Someone who already reads the space needs no share, and is told so.
 * - **Outside the organisation** (an address, or a link) needs the space's "allow outside sharing",
 *   which only its managers switch on (lib/spaces/write.ts). An address of the organisation's own is
 *   shared as a colleague, not as an outsider.
 * - **Verification** (always for an address, a choice for a link) needs email (`email()`): without it a
 *   share that would need it is refused, never made unusable.
 * - **What may leave:** the chosen version must pass the delivery boundary now (not flagged, scanned).
 * - Sharing again with the same colleague or address replaces the share before (`replaced`), so each has
 *   one live share per page. Every share and every revocation is audited.
 *
 * A link's token is made here and shown to its sharer once; only its digest is kept. An address's link
 * is sealed into its mail's delivery (`share-mail`) in the same transaction, and never shown.
 */
import { assertPasswordPolicy, hashPassword } from "@codefox/shared/auth/password.ts";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { generateToken } from "@codefox/shared/crypto/purpose-keys.ts";
import { violatedConstraint } from "@codefox/shared/http/action.ts";
import { and, eq, isNull } from "drizzle-orm";
import { artifactOrigins, email as mailConfig } from "@/lib/config/env";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { audit, shares, spaces, spaceTypes, users, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { deliverable, REFUSED_SHARE_WORDS } from "@/lib/outsiders/deliver";
import { sharePath } from "@/lib/outsiders/session";
import { sealForMail } from "@/lib/outsiders/secrets";
import { normaliseAddress } from "@/lib/outsiders/verify";
import { getPage, type PageView } from "@/lib/pages/queries";
import { canEditPages, type Viewer } from "@/lib/spaces/access";
import { emitSignedOff } from "@/lib/suite-events/signed-off";
import { PUBLIC_LINKS_OFF_WORDS, publicLinksOff } from "./public-links";

export type NewShare =
  | { kind: "member"; email: string; version: number }
  | { kind: "email"; email: string; version: number; expiresInDays: number | null }
  | { kind: "link"; version: number | "latest"; expiresInDays: number | null; password: string | null; verify: boolean; label: string | null };

export type ShareMade = { ok: true; shareId: string; link: string | null } | { ok: false; message: string };

const refuse = (message: string): ShareMade => ({ ok: false, message });
const NOT_FOUND = "That page does not exist, or you cannot open it.";

/** A share link's address: on the rooms' origin when there is one, BASE_URL's otherwise. */
export const shareLink = (token: string) => `${artifactOrigins().rooms}${sharePath(token)}`;

/** Whether the space lets its editors share outside the organisation (§8.4): its managers' switch, and its type's capability (0043). */
export async function outsideSharingAllowed(db: DbOrTx, spaceId: string): Promise<boolean> {
  const [row] = await db
    .select({ on: spaces.allowOutsideSharing, typeAllows: spaceTypes.outsideSharing })
    .from(spaces)
    .leftJoin(spaceTypes, eq(spaceTypes.id, spaces.typeId))
    .where(eq(spaces.id, spaceId));
  return (row?.on ?? false) && (row?.typeAllows ?? true);
}

/** Why this person may not share this page at all, or null. */
export function cannotShare(page: PageView | null): string | null {
  if (!page) return NOT_FOUND;
  if (page.trashedAt) return "A page in the trash is not shared. Restore it first.";
  if (!canEditPages(page.space)) return "Only someone who can edit this page shares it.";
  return null;
}

const colleagueWords = (name: string) => `That address is ${name}'s, in your organisation: share it with them as a colleague instead.`;

/**
 * Why an address is not someone outside, or null: it is a colleague's, shared with as one. The Share dialog asks this
 * before it names the address as outside the organisation, so a colleague's is refused at the first press, not after.
 */
export async function colleagueAddress(db: Db, organisationId: string, email: string): Promise<string | null> {
  const address = normaliseAddress(email);
  if (!address) return "Enter an email address.";
  const [person] = await db.select({ name: users.name }).from(users).where(and(eq(users.organisationId, organisationId), eq(users.email, address)));
  return person ? colleagueWords(person.name) : null;
}

export async function createShare(db: Db, sharer: Viewer, pageId: string, input: NewShare, now = new Date()): Promise<ShareMade> {
  const page = await getPage(db, sharer, pageId);
  const denied = cannotShare(page);
  if (denied) return refuse(denied);
  const outside = input.kind !== "member";
  if (outside && publicLinksOff()) return refuse(PUBLIC_LINKS_OFF_WORDS);
  if (outside && !(await outsideSharingAllowed(db, page!.spaceId)))
    return refuse("This space does not allow sharing outside the organisation. The people managing it can switch that on in its settings.");
  if ((input.kind === "email" || (input.kind === "link" && input.verify)) && !mailConfig())
    return refuse("Checking an address needs email, which this Vulpes is not set up to send. A manager sets it up in Settings, under Email.");

  let versionId: string | null = null;
  if (input.version !== "latest") {
    const [v] = await db.select({ id: versions.id }).from(versions).where(and(eq(versions.organisationId, sharer.organisationId), eq(versions.pageId, pageId), eq(versions.number, input.version)));
    if (!v) return refuse("This page has no such version.");
    versionId = v.id;
  }
  const delivery = await deliverable(db, { organisationId: sharer.organisationId, pageId }, versionId ? { versionId } : "latest");
  if (!delivery.ok) return refuse(REFUSED_SHARE_WORDS[delivery.why]);
  const expiresAt = input.kind !== "member" && input.expiresInDays ? new Date(now.getTime() + input.expiresInDays * 86_400_000) : null;

  let userId: string | null = null;
  let address: string | null = null;
  if (input.kind === "member" || input.kind === "email") {
    address = normaliseAddress(input.email);
    if (!address) return refuse("Enter an email address.");
    const [person] = await db
      .select({ id: users.id, name: users.name, role: users.role, kind: users.kind, deactivatedAt: users.deactivatedAt })
      .from(users)
      .where(and(eq(users.organisationId, sharer.organisationId), eq(users.email, address)));
    if (input.kind === "member") {
      if (!person || person.deactivatedAt || person.kind !== "person") return refuse("Nobody active in your organisation has that address.");
      if (person.id === sharer.id) return refuse("That is you.");
      if (await getPage(db, { id: person.id, organisationId: sharer.organisationId, role: person.role }, pageId))
        return refuse(`${person.name} can already open this page in its space.`);
      userId = person.id;
      address = null;
    } else if (person) {
      return refuse(colleagueWords(person.name));
    }
  }

  let password: string | null = null;
  if (input.kind === "link" && input.password) {
    try {
      assertPasswordPolicy(input.password);
    } catch (e) {
      return refuse((e as Error).message);
    }
    password = await hashPassword(input.password);
  }
  const token = input.kind === "member" ? null : generateToken();
  const id = newId("shr");
  try {
    await db.transaction(async (tx) => {
      // One live share per colleague and per address: the new one replaces the old.
      if (userId || address) {
        await tx
          .update(shares)
          .set({ revokedAt: now, revokedBy: sharer.id, revokedWhy: "replaced" })
          .where(and(eq(shares.pageId, pageId), isNull(shares.revokedAt), userId ? eq(shares.userId, userId) : eq(shares.email, address!)));
      }
      await tx.insert(shares).values({
        id,
        organisationId: sharer.organisationId,
        pageId,
        kind: input.kind,
        versionId,
        followsLatest: versionId === null,
        userId,
        email: address,
        tokenHash: token ? sha256Hex(token) : null,
        passwordHash: password,
        verify: input.kind === "email" || (input.kind === "link" && input.verify),
        label: input.kind === "link" && input.label?.trim() ? input.label.trim().slice(0, 120) : null,
        expiresAt,
        createdBy: sharer.id,
        createdAt: now,
      });
      if (input.kind === "email") await enqueueDelivery(tx, "library.deliver.email.share", { organisationId: sharer.organisationId, shareId: id, sealed: sealForMail(token!) }, { idempotencyKey: `share:${id}` });
      // A colleague is told (§9, C5): their inbox and mail by their choices, through the notice lane
      // (lib/notifications/fanout/share.ts). An outsider's mail above is their notice; no member is told.
      if (input.kind === "member") await enqueueDelivery(tx, "library.deliver.notice.share", { organisationId: sharer.organisationId, shareId: id }, { idempotencyKey: `notice.share:${id}` });
      // A share pinned to the version, to someone outside, signs it off (lib/history/sent.ts); a colleague's, and a link that follows the latest, do not.
      if (input.kind !== "member" && versionId !== null) await emitSignedOff(tx, { organisationId: sharer.organisationId, pageId, version: delivery.version.number, how: "share" });
      await record(tx, sharer, "share.created", id, { pageId, kind: input.kind, version: delivery.version.number, followsLatest: versionId === null, expiresAt: expiresAt?.toISOString() ?? null, password: password !== null, verify: input.kind === "email" || (input.kind === "link" && input.verify) });
    });
  } catch (err) {
    const c = violatedConstraint(err);
    if (c === "shares_one_member_idx" || c === "shares_one_email_idx") return refuse("Someone shared this with them at the same moment. Look at the list and try again.");
    throw err;
  }
  return { ok: true, shareId: id, link: input.kind === "link" ? shareLink(token!) : null };
}

/** Revokes a share on a page the viewer edits. It stops at once; its view log stays. */
export async function revokeShare(db: Db, viewer: Viewer, shareId: string, now = new Date()): Promise<{ ok: true } | { ok: false; message: string }> {
  const [share] = await db.select({ id: shares.id, pageId: shares.pageId }).from(shares).where(and(eq(shares.id, shareId), eq(shares.organisationId, viewer.organisationId)));
  const page = share ? await getPage(db, viewer, share.pageId) : null;
  if (!page) return { ok: false, message: "That share does not exist, or you cannot change it." };
  // A page in the trash still has its shares, and they can still be stopped. So can an archived space's (0094), by its
  // managers: stopping is the one change an archived space takes, and no share is made there (`cannotShare`).
  const managesArchived = !!page.space.archivedAt && page.space.heldRight === "manage";
  if (!canEditPages(page.space) && !managesArchived) return { ok: false, message: page.space.archivedAt ? "Only the people managing an archived space stop a share of its pages." : "Only someone who can edit this page stops a share of it." };
  await db.transaction(async (tx) => {
    const done = await tx
      .update(shares)
      .set({ revokedAt: now, revokedBy: viewer.id, revokedWhy: "revoked" })
      .where(and(eq(shares.id, shareId), isNull(shares.revokedAt)))
      .returning({ id: shares.id });
    if (done.length) await record(tx, viewer, "share.revoked", shareId, { pageId: share!.pageId });
  });
  return { ok: true };
}

async function record(tx: Tx, viewer: Viewer, action: string, shareId: string, detail: Record<string, unknown>): Promise<void> {
  await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action, subjectKind: "share", subjectId: shareId, detail });
}
