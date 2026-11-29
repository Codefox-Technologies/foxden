/**
 * What people read about shares (design §8.4): a page's shares as its editors see them in the share
 * dialog (who, which version, until when, who opened it), and the pages shared with a colleague, under
 * "Shared with me". A share is read only through a page the reader edits, or as the colleague it names.
 */
import { and, desc, eq, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { email as mailConfig, shareSettings } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { pages, shares, users, versions } from "@/lib/db/schema";
import { namedFirst } from "@/lib/history/names";
import { getPage } from "@/lib/pages/queries";
import type { Viewer } from "@/lib/spaces/access";
import { liveShare, type ShareRow } from "./share";
import { viewsOf, type ViewRow } from "./views";
import { cannotShare, outsideSharingAllowed } from "./write";

export interface ShareListItem {
  id: string;
  kind: ShareRow["kind"];
  /** Who it reaches: a colleague's name, an address, or the link's own label. */
  who: string;
  /** A colleague's address, for their face. */
  detail: string | null;
  version: number | null;
  followsLatest: boolean;
  password: boolean;
  verify: boolean;
  expiresAt: Date | null;
  createdAt: Date;
  by: string;
  views: { count: number; recent: ViewRow[] };
  /** When a stopped share stopped (by a person, or at its expiry); null while it is live. */
  stoppedAt: Date | null;
}

export interface ShareDialogView {
  title: string;
  /** Every version for the choice of what to share: the named ones first (§6.4), each group newest first. */
  versions: Array<{ number: number; name: string | null; createdAt: Date }>;
  /** The version the choice starts on: the latest named one, else the latest. */
  preselect: number | null;
  /** The page's newest version. */
  latest: number | null;
  shares: ShareListItem[];
  /** The shares stopped by hand or ended at their expiry, newest first, with who opened them: what the stop's confirm promises stays on record (readiness L32). */
  stopped: ShareListItem[];
  /** Whether an address or a link may be made here, and why not. */
  outside: { allowed: true } | { allowed: false; why: string };
  /** Whether a code can be sent (email is set up). */
  mail: boolean;
  /** A new link's expiry unless the sharer changes it, in days; null for none. */
  defaultExpiryDays: number | null;
}

/** The share dialog's view of a page the viewer may share, or a refusal. */
export async function shareDialog(db: DbOrTx, viewer: Viewer, pageId: string): Promise<ShareDialogView | { error: string }> {
  const page = await getPage(db, viewer, pageId);
  const denied = cannotShare(page);
  if (denied) return { error: denied };
  const listed = () => db.select({ share: shares, userName: users.name, userEmail: users.email }).from(shares).leftJoin(users, and(eq(users.organisationId, shares.organisationId), eq(users.id, shares.userId)));
  const [rows, ended, history, allowed] = await Promise.all([
    listed()
      .where(and(eq(shares.organisationId, viewer.organisationId), eq(shares.pageId, pageId), liveShare()))
      .orderBy(desc(shares.createdAt)),
    // Stopped by a person or past its expiry; never one a newer share to the same person replaced, nor one a purge withdrew.
    listed()
      .where(and(eq(shares.organisationId, viewer.organisationId), eq(shares.pageId, pageId), isNull(shares.withdrawnAt), or(and(isNotNull(shares.revokedAt), or(isNull(shares.revokedWhy), ne(shares.revokedWhy, "replaced"))), and(isNull(shares.revokedAt), lte(shares.expiresAt, sql`now()`)))))
      .orderBy(desc(sql`coalesce(${shares.revokedAt}, ${shares.expiresAt})`))
      .limit(STOPPED_SHOWN),
    db.select({ id: versions.id, number: versions.number, name: versions.name, createdAt: versions.createdAt }).from(versions).where(and(eq(versions.organisationId, viewer.organisationId), eq(versions.pageId, pageId))).orderBy(desc(versions.number)),
    outsideSharingAllowed(db, page!.spaceId),
  ]);
  const all = [...rows, ...ended];
  const ids = [...new Set(all.map((r) => r.share.createdBy))];
  const sharers = ids.length ? await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.organisationId, viewer.organisationId), inArray(users.id, ids))) : [];
  const nameOf = new Map(sharers.map((s) => [s.id, s.name]));
  const numberOf = new Map(history.map((v) => [v.id, v.number]));
  const views = await viewsOf(db, viewer.organisationId, all.map((r) => r.share.id));
  const picked = namedFirst(history.map(({ number, name, createdAt }) => ({ number, name, createdAt })));
  const now = new Date();
  const item = ({ share, userName, userEmail }: (typeof all)[number]): ShareListItem => ({
    id: share.id,
    kind: share.kind,
    who: share.kind === "member" ? (userName ?? "A colleague") : share.kind === "email" ? share.email! : (share.label ?? "Anyone with the link"),
    detail: share.kind === "member" ? userEmail : null,
    version: share.versionId ? (numberOf.get(share.versionId) ?? null) : null,
    followsLatest: share.followsLatest,
    password: share.passwordHash !== null,
    verify: share.verify,
    expiresAt: share.expiresAt,
    createdAt: share.createdAt,
    by: nameOf.get(share.createdBy) ?? "Someone",
    views: views.get(share.id) ?? { count: 0, recent: [] },
    stoppedAt: share.revokedAt ?? (share.expiresAt && share.expiresAt <= now ? share.expiresAt : null),
  });
  return {
    title: page!.title,
    versions: picked.versions,
    preselect: picked.preselect,
    latest: picked.latest,
    shares: rows.map(item),
    stopped: ended.map(item),
    outside: allowed ? { allowed: true } : { allowed: false, why: "This space does not allow sharing outside the organisation. The people managing it can switch that on in its settings." },
    mail: mailConfig() !== null,
    defaultExpiryDays: shareSettings().defaultExpiryDays,
  };
}

/** How many stopped shares the dialog lists, newest first. */
const STOPPED_SHOWN = 20;

export interface SharedWithMe {
  id: string;
  title: string;
  kind: ShareRow["kind"];
  pageKind: (typeof pages.$inferSelect)["kind"];
  by: string;
  byEmail: string;
  version: number | null;
  sharedAt: Date;
}

/** The pages shared with this colleague, live shares only, newest first. */
export async function sharedWithMe(db: DbOrTx, viewer: Viewer): Promise<SharedWithMe[]> {
  const rows = await db
    .select({ id: shares.id, kind: shares.kind, title: pages.title, pageKind: pages.kind, by: users.name, byEmail: users.email, version: versions.number, sharedAt: shares.createdAt })
    .from(shares)
    .innerJoin(pages, and(eq(pages.organisationId, shares.organisationId), eq(pages.id, shares.pageId)))
    .innerJoin(users, and(eq(users.organisationId, shares.organisationId), eq(users.id, shares.createdBy)))
    .leftJoin(versions, eq(versions.id, shares.versionId))
    .where(and(eq(shares.organisationId, viewer.organisationId), eq(shares.kind, "member"), eq(shares.userId, viewer.id), liveShare(), isNull(pages.trashedAt)))
    .orderBy(desc(shares.createdAt));
  return rows;
}

/** A live share to this colleague, by its id; null for any other share or one that has stopped. */
export async function memberShare(db: DbOrTx, viewer: Viewer, shareId: string): Promise<ShareRow | null> {
  const [row] = await db
    .select()
    .from(shares)
    .where(and(eq(shares.id, shareId), eq(shares.organisationId, viewer.organisationId), eq(shares.kind, "member"), eq(shares.userId, viewer.id), liveShare()));
  return row ?? null;
}

/** How many live shares reach this colleague: the rail shows "Shared with me" only when there is one. */
export async function sharedWithMeCount(db: DbOrTx, viewer: Viewer): Promise<number> {
  return (await sharedWithMe(db, viewer)).length;
}
