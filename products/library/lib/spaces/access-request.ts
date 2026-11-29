import { and, eq, isNull, like, sql } from "drizzle-orm";
import { SPACE_RIGHTS, spaceRightIncludes } from "@codefox/shared/access";
import { formatRelativeTime } from "@codefox/shared/format";
import type { Db, DbOrTx } from "@/lib/db/client";
import { audit, notifications, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { notify } from "@/lib/notifications/notify";
import { canEditPages, getSpace, listSpaces, NotFoundError, requireSpaceRight, type Viewer } from "./access";
import { listMembers, setMemberRight } from "./write";

/**
 * Asking for edit access to a space the person can read but not edit: each active person managing it
 * is told in their inbox, with the way to the space's settings, where they give the right like any
 * other (`setMemberRight`). Nothing is granted here and no request is stored: the inbox entry is the
 * request, and the audit row says who asked. A person asks once a day per space (`dedupeKey`).
 *
 * A space the person cannot read is not found, as everywhere (§7.5): asking must not confirm that a
 * private space exists. A mirrored space is edited in git, so there is nothing to ask for here.
 */

export const ACCESS_REQUEST_KIND = "space.access-requested";

export const NO_MANAGER_TO_ASK = "Nobody is managing this space right now, so there is nobody to ask.";

export async function askForSpaceAccess(db: Db, viewer: Viewer & { name: string }, spaceId: string, now = new Date()): Promise<{ told: number }> {
  const space = await getSpace(db, viewer, { id: spaceId });
  if (!space) throw new NotFoundError("space");
  if (space.kind === "mirrored") throw new Error("This space mirrors docs from git and is edited there, not here.");
  if (canEditPages(space)) throw new Error("You can already edit this space.");
  const managers = ((await listMembers(db, viewer, space.id)) ?? []).filter((m) => m.right === "manage" && m.status === "active" && !m.agent && m.id !== viewer.id);
  if (!managers.length) throw new Error(NO_MANAGER_TO_ASK);
  const day = now.toISOString().slice(0, 10);
  const told = await db.transaction(async (tx) => {
    const written = await notify(
      tx,
      managers.map((m) => ({
        organisationId: viewer.organisationId,
        userId: m.id,
        kind: ACCESS_REQUEST_KIND,
        title: `${viewer.name} asked to edit ${space.name}`,
        body: "They can read it now. Give them edit or turn it down from Waiting for you, or from the space's People tab.",
        href: `/s/${space.slug}/settings/people`,
        actorId: viewer.id,
        actorName: viewer.name,
        context: space.name,
        dedupeKey: `${ACCESS_REQUEST_KIND}:${space.id}:${viewer.id}:${day}`,
        at: now,
      })),
    );
    await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: ACCESS_REQUEST_KIND, subjectKind: "space", subjectId: space.id, detail: { managers: managers.length } });
    return written.length;
  });
  return { told };
}

/** A manager's no to a request, kept beside the request's own audit row, so the request stops waiting on everyone. */
export const ACCESS_DECLINED_KIND = "space.access-declined";

/** How long a request waits on its managers: as long as the inbox keeps the entry that carried it. */
export const ACCESS_REQUEST_DAYS = 30;

export interface AccessRequest {
  space: { id: string; slug: string; name: string };
  person: { id: string; name: string; email: string };
  /** When they last asked. */
  at: Date;
}

/**
 * The requests that wait on this person, for Waiting for you and a space's People tab (a request reached
 * its managers and linked to People, where nothing showed it): asked in the last `ACCESS_REQUEST_DAYS` days in a space
 * they manage, by someone active who still cannot edit there, and not turned down since. No request is stored, so it is
 * read from the audit rows `askForSpaceAccess` writes; a right given since answers it, as a no does (`answerAccessRequest`).
 */
export async function pendingAccessRequests(db: DbOrTx, viewer: Viewer, opts: { spaceId?: string } = {}): Promise<AccessRequest[]> {
  const managed = (await listSpaces(db, viewer)).filter((s) => s.right === "manage" && s.kind === "shared" && (!opts.spaceId || s.id === opts.spaceId));
  if (!managed.length) return [];
  const editors = SPACE_RIGHTS.filter((r) => spaceRightIncludes(r, "edit"));
  const rows = (await db.execute(sql`
    select a.subject_id as space_id, a.actor_id as user_id, max(a.created_at) as at, u.name, u.email
    from audit a
    join users u on u.organisation_id = a.organisation_id and u.id = a.actor_id and u.deactivated_at is null
    where a.organisation_id = ${viewer.organisationId} and a.action = ${ACCESS_REQUEST_KIND} and a.subject_kind = 'space'
      and a.subject_id = any(${sql.param(managed.map((s) => s.id))}::text[])
      and a.created_at > now() - make_interval(days => ${ACCESS_REQUEST_DAYS})
      and a.actor_id <> ${viewer.id}
      and not exists (select 1 from space_members m where m.space_id = a.subject_id and m.user_id = a.actor_id and m.space_right = any(${sql.param(editors)}::text[]))
    group by a.subject_id, a.actor_id, u.name, u.email
    having not exists (
      select 1 from audit d
      where d.organisation_id = ${viewer.organisationId} and d.action = ${ACCESS_DECLINED_KIND} and d.subject_kind = 'space'
        and d.subject_id = a.subject_id and d.detail->>'userId' = a.actor_id and d.created_at >= max(a.created_at)
    )
    order by at asc`)) as unknown as Array<{ space_id: string; user_id: string; at: string | Date; name: string; email: string }>;
  const byId = new Map(managed.map((s) => [s.id, s]));
  return rows.map((r) => {
    const s = byId.get(r.space_id)!;
    return { space: { id: s.id, slug: s.slug, name: s.name }, person: { id: r.user_id, name: r.name, email: r.email }, at: new Date(r.at) };
  });
}

/** One request as `AccessRequests` (components/spaces) draws it: who asked, where, and how long ago, in words made here. */
export interface AccessRequestRow {
  spaceId: string;
  spaceName: string;
  userId: string;
  name: string;
  email: string;
  ago: string;
}

export const accessRequestRows = (requests: readonly AccessRequest[]): AccessRequestRow[] =>
  requests.map((r) => ({ spaceId: r.space.id, spaceName: r.space.name, userId: r.person.id, name: r.person.name, email: r.person.email, ago: formatRelativeTime(r.at, { dateAfterDays: 7 }) }));

/**
 * A manager's answer to a request: the edit right (`setMemberRight`, which tells the person as any change does), or a
 * no, kept in the audit. Either way the request's inbox entries are read for every manager it reached, since it no
 * longer waits on any of them.
 */
export async function answerAccessRequest(db: Db, viewer: Viewer, spaceId: string, userId: string, answer: "give" | "decline"): Promise<{ name: string; space: string }> {
  const space = await requireSpaceRight(db, viewer, spaceId, "manage");
  const [person] = await db.select({ name: users.name }).from(users).where(and(eq(users.organisationId, viewer.organisationId), eq(users.id, userId)));
  if (!person) throw new Error("Nobody in your organisation matches that.");
  if (answer === "give") await setMemberRight(db, viewer, spaceId, userId, "edit");
  else await db.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: ACCESS_DECLINED_KIND, subjectKind: "space", subjectId: spaceId, detail: { userId } });
  await db
    .update(notifications)
    .set({ readAt: sql`now()` })
    .where(and(eq(notifications.organisationId, viewer.organisationId), eq(notifications.kind, ACCESS_REQUEST_KIND), like(notifications.dedupeKey, `${ACCESS_REQUEST_KIND}:${spaceId}:${userId}:%`), isNull(notifications.readAt)));
  return { name: person.name, space: space.name };
}
