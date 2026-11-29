/**
 * A mirror's settings (§5.7): set up by an admin who manages the mirrored space, in its settings.
 *
 * - **What it follows:** a repository, a branch and path globs (`paths.ts` checks each).
 * - **Its credential** is a secret the admin sets here: a token for an https repository, a deploy
 *   key for an ssh one, none for a public or local one. It is sealed with the app's secret (the shared
 *   secretbox), never shown again, never in a page or an export, and reaches git only as the child's
 *   environment (`remote.ts`).
 * - **Its webhook secret** is made here, sealed the same way, and shown to the admins who manage the
 *   space, with the webhook's address, to paste into GitHub.
 * - **The explicit choice.** Library cannot know who reads the repository, so whenever anyone but the
 *   admin setting it up can read the space, the admin must say they mean those people to read these
 *   files; who chose, and when, is kept and audited. A space only they read needs no choice.
 * - **And again, whenever its readers widen** (`requireReadersChoice`): a manager who widens who can
 *   open the space, or adds someone who could not read it, makes the same choice for the people that
 *   lets in, or nothing changes. A person joining the organisation, or made an admin, is in the class
 *   the space's rung already named (everyone, or its admins) and asks nothing.
 * - **Its webhook secret can be rotated** (`rotateWebhookSecret`): the old one stops working at once.
 * - Changing what it follows starts the mirror again from the repository's whole history on its next
 *   run: files newly covered arrive, files no longer covered go to the trash.
 */
import { randomBytes } from "node:crypto";
import { createSecretbox } from "@codefox/shared/crypto/secretbox.ts";
import { spaceRightFor } from "@codefox/shared/access";
import { and, eq, isNull } from "drizzle-orm";
import type { SpaceRight, Visibility } from "@codefox/shared/access";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { audit, mirrors, spaceMembers, spaces, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { requireSpaceRight, type SpaceView, type Viewer } from "@/lib/spaces/access";
import { enqueueMirrorRun } from "./jobs";
import { branchError, globError, isLocal, overSsh, repositoryError } from "./paths";
import { repoLabel } from "./source";

export const mirrorBox = createSecretbox({ secret: () => env().APP_SECRET, salt: "library-mirror" });

export const MAX_PATHS = 100;

/** Where GitHub sends a mirror's pushes. */
export const webhookUrl = (spaceId: string) => `${env().BASE_URL.replace(/\/+$/, "")}/api/mirrors/${spaceId}/github`;

/** A change to who reads a space: its rung, or one person's right in it (null: removed). */
export interface ReadersChange {
  visibility?: Visibility;
  member?: { userId: string; right: SpaceRight | null };
}

/** Every active person who can read the space (the suite's rule, `spaceRightFor`), or who could after `change`. */
export async function spaceReaders(db: DbOrTx, organisationId: string, spaceId: string, change: ReadersChange = {}): Promise<Set<string>> {
  const [space] = await db.select({ visibility: spaces.visibility }).from(spaces).where(and(eq(spaces.id, spaceId), eq(spaces.organisationId, organisationId)));
  if (!space) return new Set();
  const visibility = change.visibility ?? space.visibility;
  const people = await db
    .select({ id: users.id, role: users.role, memberRight: spaceMembers.spaceRight })
    .from(users)
    .leftJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, users.id)))
    // People only: an agent of the organisation (the brain's among them) has no standing in git to compare.
    .where(and(eq(users.organisationId, organisationId), eq(users.kind, "person"), isNull(users.deactivatedAt)));
  const right = (p: (typeof people)[number]) => (change.member?.userId === p.id ? change.member.right : p.memberRight);
  return new Set(people.filter((p) => spaceRightFor({ visibility, memberRight: right(p) }, p) !== null).map((p) => p.id));
}

/** Everyone active, other than `viewer`, who can read the space (the suite's rule, `spaceRightFor`). */
export async function otherReaders(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<number> {
  const readers = await spaceReaders(db, viewer.organisationId, spaceId);
  readers.delete(viewer.id);
  return readers.size;
}

/** The people a change would let read the space who cannot now (never counting the viewer), when the space mirrors a repository; 0 for any other space. */
export async function mirrorNewcomers(db: DbOrTx, viewer: Viewer, spaceId: string, change: ReadersChange): Promise<{ count: number; repository: string | null }> {
  const [m] = await db.select({ repository: mirrors.repository }).from(mirrors).where(and(eq(mirrors.spaceId, spaceId), eq(mirrors.organisationId, viewer.organisationId)));
  if (!m) return { count: 0, repository: null };
  const before = await spaceReaders(db, viewer.organisationId, spaceId);
  const after = await spaceReaders(db, viewer.organisationId, spaceId, change);
  let count = 0;
  for (const id of after) if (!before.has(id) && id !== viewer.id) count++;
  return { count, repository: m.repository };
}

/** The words of the choice asked again when a mirrored space's readers widen. */
export const widenChoiceWords = (count: number, repository: string) =>
  `This space mirrors ${repoLabel(repository)}. ${count} more ${count === 1 ? "person" : "people"} would read its files, whether or not they can read it in git.`;

/**
 * §5.7's explicit choice, asked again when a change would let more people read a mirrored space
 * (its rung widened, or someone added who could not read it): refused unless `chosen`, and recorded
 * (who chose, when, for how many) when it is. Run in the change's own transaction, under the space's
 * row lock, before the change is written. Nothing for any other space, or a change that lets nobody in.
 */
export async function requireReadersChoice(tx: DbOrTx, viewer: Viewer, spaceId: string, change: ReadersChange, chosen: boolean): Promise<void> {
  const { count, repository } = await mirrorNewcomers(tx, viewer, spaceId, change);
  if (!count) return;
  if (!chosen) throw new Error(`${widenChoiceWords(count, repository!)} Say you mean them to, then save again.`);
  await tx.update(mirrors).set({ readersChosenBy: viewer.id, readersChosenAt: new Date() }).where(eq(mirrors.spaceId, spaceId));
  await tx.insert(audit).values({
    id: newId("aud"),
    organisationId: viewer.organisationId,
    actorId: viewer.id,
    action: "mirror.readers_chosen",
    subjectKind: "space",
    subjectId: spaceId,
    detail: { newReaders: count, ...change },
  });
}

export interface MirrorInput {
  repository: string;
  branch: string;
  /** One glob per line, or a list. */
  paths: string | string[];
  /** A new credential; empty or left out keeps the one set. */
  credential?: string | null;
  removeCredential?: boolean;
  /** The admin's explicit choice that the space's readers read these files, whoever reads the repository. */
  readersChosen: boolean;
}

function credentialError(repository: string, credential: string): string | null {
  if (isLocal(repository)) return "A repository on this server needs no credential.";
  if (overSsh(repository)) {
    return /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(credential) && credential.length < 20_000
      ? null
      : "An ssh repository is read with a deploy key: paste its private half, from -----BEGIN OPENSSH PRIVATE KEY----- to the END line.";
  }
  return /^\S{8,500}$/.test(credential) ? null : "An https repository is read with a token: paste it alone, with no spaces.";
}

/** The words of the explicit choice §5.7 asks for. */
export const readersChoiceWords = (others: number, repository?: string) =>
  `${others} ${others === 1 ? "person" : "people"} besides you can read this space. Each of them will read these files from ${repository ? repoLabel(repository) : "the repository"}, whether or not they can read it in git.`;

/** Sets up, or changes, the mirror of a mirrored space the admin manages, and asks for a run. */
export async function setMirror(db: DbOrTx, viewer: Viewer, spaceId: string, input: MirrorInput): Promise<void> {
  if (viewer.role !== "admin") throw new Error("Only a manager sets up a mirror.");
  const repository = input.repository.trim();
  const branch = input.branch.trim() || "main";
  const paths = [...new Set((Array.isArray(input.paths) ? input.paths : input.paths.split("\n")).map((p) => p.trim()).filter(Boolean))];
  const credential = input.credential?.trim() || null;
  const refused = repositoryError(repository) ?? branchError(branch) ?? (paths.length ? null : "Say which paths to follow, one per line, such as docs/**.") ?? paths.map(globError).find(Boolean) ?? null;
  if (refused) throw new Error(refused);
  if (paths.length > MAX_PATHS) throw new Error(`A mirror follows at most ${MAX_PATHS} paths.`);
  if (credential) {
    const bad = credentialError(repository, credential);
    if (bad) throw new Error(bad);
  }

  await db.transaction(async (tx) => {
    // The space's row, as every settings change takes it: a change to who reads it waits for this one.
    await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for("update");
    const space = await requireSpaceRight(tx, viewer, spaceId, "manage");
    if (space.kind !== "mirrored") throw new Error("Only a mirrored space mirrors a repository.");
    const others = await otherReaders(tx, viewer, spaceId);
    if (others > 0 && !input.readersChosen) throw new Error(`${readersChoiceWords(others, repository)} Tick the box to say you mean them to.`);

    const [was] = await tx.select().from(mirrors).where(eq(mirrors.spaceId, spaceId));
    let sealed = was?.credential ?? null;
    if (input.removeCredential || isLocal(repository)) sealed = null;
    if (credential) sealed = mirrorBox.encryptSecret(credential);
    const followed = (m: { repository: string; branch: string; paths: string[] }) => JSON.stringify([m.repository, m.branch, [...m.paths].sort()]);
    const same = was && followed(was) === followed({ repository, branch, paths });
    const chosen = others > 0 ? { readersChosenBy: viewer.id, readersChosenAt: new Date() } : { readersChosenBy: null, readersChosenAt: null };
    const values = { repository, branch, paths, credential: sealed, ...chosen, ...(same ? {} : { lastCommit: null }) };
    if (was) await tx.update(mirrors).set(values).where(eq(mirrors.spaceId, spaceId));
    else await tx.insert(mirrors).values({ spaceId, organisationId: viewer.organisationId, webhookSecret: mirrorBox.encryptSecret(randomBytes(32).toString("base64url")), createdBy: viewer.id, ...values });

    const auditId = newId("aud");
    await tx.insert(audit).values({
      id: auditId,
      organisationId: viewer.organisationId,
      actorId: viewer.id,
      action: "mirror.set",
      subjectKind: "space",
      subjectId: spaceId,
      // Never the credential: only whether there is one.
      detail: { repository, branch, paths, credential: credential ? "set" : sealed ? "kept" : "none", readers: others, readersChosen: others > 0, restarted: !same },
    });
    await enqueueMirrorRun(tx, { spaceId, why: `set:${auditId}` });
  });
}

/** A new webhook secret for the mirror, sealed like the first: GitHub's deliveries signed with the old one are refused from now on. */
export async function rotateWebhookSecret(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<void> {
  if (viewer.role !== "admin") throw new Error("Only a manager changes a mirror's webhook secret.");
  await db.transaction(async (tx) => {
    await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for("update");
    const space = await requireSpaceRight(tx, viewer, spaceId, "manage");
    if (space.kind !== "mirrored") throw new Error("Only a mirrored space mirrors a repository.");
    const done = await tx
      .update(mirrors)
      .set({ webhookSecret: mirrorBox.encryptSecret(randomBytes(32).toString("base64url")) })
      .where(and(eq(mirrors.spaceId, spaceId), eq(mirrors.organisationId, viewer.organisationId)))
      .returning({ spaceId: mirrors.spaceId });
    if (!done.length) throw new Error("This space mirrors nothing yet, so it has no webhook.");
    // Never the secret, old or new.
    await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: "mirror.webhook_rotated", subjectKind: "space", subjectId: spaceId });
  });
}

export interface MirrorView {
  repository: string;
  label: string;
  branch: string;
  paths: string[];
  hasCredential: boolean;
  lastCommit: string | null;
  lastRunAt: Date | null;
  lastError: string | null;
  readersChosen: { by: string; at: Date } | null;
  /** For the admins who manage the space: what GitHub is given. */
  webhook: { url: string; secret: string } | null;
}

/** A mirrored space's mirror as its settings show it, to someone who can read the space; null before it is set up. */
export async function mirrorView(db: DbOrTx, viewer: Viewer, space: SpaceView): Promise<MirrorView | null> {
  const [row] = await db
    .select({ m: mirrors, chooser: users.name })
    .from(mirrors)
    .leftJoin(users, eq(users.id, mirrors.readersChosenBy))
    .where(and(eq(mirrors.spaceId, space.id), eq(mirrors.organisationId, viewer.organisationId)));
  if (!row) return null;
  const { m } = row;
  const admin = viewer.role === "admin" && space.right === "manage";
  return {
    repository: m.repository,
    label: repoLabel(m.repository),
    branch: m.branch,
    paths: m.paths,
    hasCredential: m.credential !== null,
    lastCommit: m.lastCommit,
    lastRunAt: m.lastRunAt,
    lastError: m.lastError,
    readersChosen: m.readersChosenAt ? { by: row.chooser ?? "", at: m.readersChosenAt } : null,
    webhook: admin ? { url: webhookUrl(space.id), secret: mirrorBox.decryptSecret(m.webhookSecret) } : null,
  };
}
