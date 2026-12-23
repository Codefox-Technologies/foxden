import { and, eq, sql } from "drizzle-orm";
import { SPACE_RIGHTS, spaceRightIncludes } from "@codefox/shared/access";
import { formatRelativeTime } from "@codefox/shared/format";
import type { Db, DbOrTx } from "@/lib/db/client";
import { audit, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { readByGroupKey } from "@/lib/notifications/inbox";
import { notify } from "@/lib/notifications/notify";
import { canEditPages, getSpace, listSpaces, NotFoundError, requireSpaceRight, type Viewer } from "./access";
import { listMembers, setMemberRight } from "./write";

/**
 * Nothing is granted here and no request is stored: the inbox entry is the request, and the audit row says
 * who asked. A space the person cannot read is not found, since asking must not confirm that a private
 * space exists.
 */

const ACCESS_REQUEST_KIND = "space.access-requested";
const requestKey = (spaceId: string, userId: string) => `${ACCESS_REQUEST_KIND}:${spaceId}:${userId}`;

const NO_MANAGER_TO_ASK = "Nobody is managing this space right now, so there is nobody to ask.";

export async function askForSpaceAccess(db: Db, viewer: Viewer & { name: string }, spaceId: string): Promise<{ told: number }> {
  const space = await getSpace(db, viewer, { id: spaceId });
  if (!space) throw new NotFoundError("space");
  if (space.kind === "mirrored") throw new Error("This space mirrors docs from git and is edited there, not here.");
  if (canEditPages(space)) throw new Error("You can already edit this space.");
  const managers = ((await listMembers(db, viewer, space.id)) ?? []).filter((m) => m.right === "manage" && m.status === "active" && !m.agent && m.id !== viewer.id);
  if (!managers.length) throw new Error(NO_MANAGER_TO_ASK);
  const told = await db.transaction(async (tx) => {
    const written = await notify(
      tx,
      managers.map((m) => ({
        organisationId: viewer.organisationId,
        userId: m.id,
        kind: ACCESS_REQUEST_KIND,
        title: `${viewer.name} asked to edit ${space.name}`,
        body: "They can read it now. Give them edit or turn it down from Waiting for you, or from the space's settings.",
        href: `/s/${space.slug}/settings`,
        actorId: viewer.id,
        actorName: viewer.name,
        groupKey: requestKey(space.id, viewer.id),
      })),
    );
    await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: ACCESS_REQUEST_KIND, subjectKind: "space", subjectId: space.id, detail: { managers: managers.length } });
    return written.length;
  });
  return { told };
}

/** A manager's no to a request, kept beside the request's own audit row, so the request stops waiting on everyone. */
const ACCESS_DECLINED_KIND = "space.access-declined";

/** How long a request waits on its managers: as long as the inbox keeps the entry that carried it. */
const ACCESS_REQUEST_DAYS = 30;

export interface AccessRequest {
  space: { id: string; slug: string; name: string };
  person: { id: string; name: string; email: string };
  at: Date;
}

/**
 * Read from the audit rows `askForSpaceAccess` writes. A right given since answers a request, as a no
 * does.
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

/** The request's notices are read for every manager it reached, since it no longer waits on any of them. */
export async function answerAccessRequest(db: Db, viewer: Viewer, spaceId: string, userId: string, answer: "give" | "decline"): Promise<{ name: string; space: string }> {
  const space = await requireSpaceRight(db, viewer, spaceId, "manage");
  const [person] = await db.select({ name: users.name }).from(users).where(and(eq(users.organisationId, viewer.organisationId), eq(users.id, userId)));
  if (!person) throw new Error("Nobody in your organisation matches that.");
  if (answer === "give") await setMemberRight(db, viewer, spaceId, userId, "edit");
  else await db.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: ACCESS_DECLINED_KIND, subjectKind: "space", subjectId: spaceId, detail: { userId } });
  await readByGroupKey(db, [requestKey(spaceId, userId)]);
  return { name: person.name, space: space.name };
}
