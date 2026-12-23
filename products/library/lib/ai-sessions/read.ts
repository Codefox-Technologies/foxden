/**
 * A page the reader cannot read is never listed, named or counted, and a session none of whose pages they
 * can read is not theirs to see unless it is their own.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { spaceRightFor, spaceRightIncludes, type SpaceRight } from "@codefox/shared/access";
import type { DbOrTx } from "@/lib/db/client";
import { aiSessions, pages, spaces, spaceTypes, users, versions, type PageKind } from "@/lib/db/schema";
import { memberRightOf, readableSpace, type Viewer } from "@/lib/spaces/access";
import { rightWithType } from "@/lib/spaces/types";
import { clientName, GATEWAY_CLIENT } from "./register";
import { legacySessions, parseSessionId, sessionVersions, type VersionInSession } from "./segment";

export interface SessionFacts {
  id: string;
  /** `named` and `idle` are recorded (0034); `legacy` is a credential's run from before it; `other` is an id a writer passed. */
  kind: "named" | "idle" | "legacy" | "other";
  person: { id: string; name: string } | null;
  /** The client that was recorded for it (the gateway's); null when nothing recorded it. */
  client: string | null;
  firstAt: Date;
  lastAt: Date;
  /** Every version in it, organisation-wide, oldest first. Not for showing: filter by what the reader reads. */
  versions: VersionInSession[];
}

/** A session's facts, or null when no version names it. */
export async function sessionFacts(db: DbOrTx, organisationId: string, id: string, idleMs: number): Promise<SessionFacts | null> {
  const parsed = parseSessionId(id);
  if (!parsed) return null;
  const vs = await sessionVersions(db, organisationId, parsed, idleMs);
  if (!vs.length) return null;
  let kind: SessionFacts["kind"] = "other";
  let personId: string | null = null;
  let client: string | null = null;
  if (parsed.kind === "stored") {
    const [row] = await db.select().from(aiSessions).where(and(eq(aiSessions.organisationId, organisationId), eq(aiSessions.id, parsed.id)));
    if (row) {
      kind = row.kind;
      personId = row.userId;
      client = clientName(row.client);
    } else {
      const [first] = await db.select({ authorIds: versions.authorIds }).from(versions).where(eq(versions.id, vs[0]!.id));
      personId = first?.authorIds[0] ?? null;
    }
  } else {
    kind = "legacy";
    if (parsed.ref.startsWith("codefox:")) {
      personId = parsed.ref.slice("codefox:".length);
      client = GATEWAY_CLIENT;
    }
  }
  const [person] = personId ? await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.organisationId, organisationId), eq(users.id, personId))) : [];
  return { id, kind, person: person ?? null, client, firstAt: vs[0]!.createdAt, lastAt: vs[vs.length - 1]!.createdAt, versions: vs };
}

export interface SessionPageRow {
  id: string;
  title: string;
  kind: PageKind;
  space: { name: string; slug: string };
  trashed: boolean;
  canEdit: boolean;
  versions: number[];
}

/** The session's pages this reader can read, in ascending page id (the order a revert works through them). */
export async function readablePagesOf(db: DbOrTx, viewer: Viewer, vs: VersionInSession[]): Promise<SessionPageRow[]> {
  const ids = [...new Set(vs.map((v) => v.pageId))];
  if (!ids.length) return [];
  const rows = await db
    .select({
      id: pages.id,
      title: pages.title,
      kind: pages.kind,
      trashedAt: pages.trashedAt,
      spaceName: spaces.name,
      spaceSlug: spaces.slug,
      spaceKind: spaces.kind,
      visibility: spaces.visibility,
      memberRight: memberRightOf(viewer),
      agents: spaceTypes.agents,
    })
    .from(pages)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .leftJoin(spaceTypes, eq(spaceTypes.id, spaces.typeId))
    .where(and(eq(pages.organisationId, viewer.organisationId), inArray(pages.id, ids), readableSpace(viewer)));
  return rows
    .map((r) => {
      const ladder = spaceRightFor({ visibility: r.visibility, memberRight: r.memberRight as SpaceRight | null }, viewer);
      // An agent reverting its own session edits where its space's type lets the organisation's agents write (0049).
      const right = rightWithType(ladder, { kind: r.spaceKind, type: r.agents ? { agents: r.agents } : null, memberRight: r.memberRight }, viewer);
      return {
        id: r.id,
        title: r.title,
        kind: r.kind,
        space: { name: r.spaceName, slug: r.spaceSlug },
        trashed: r.trashedAt !== null,
        canEdit: !!right && spaceRightIncludes(right, "edit") && r.spaceKind !== "mirrored" && r.trashedAt === null,
        versions: vs.filter((v) => v.pageId === r.id).map((v) => v.number).sort((a, b) => a - b),
      };
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export interface SessionView {
  facts: SessionFacts;
  pages: SessionPageRow[];
}

/** One session as its page shows it to this reader, or null (missing, or nothing in it they may see). */
export async function sessionView(db: DbOrTx, viewer: Viewer, id: string, idleMs: number): Promise<SessionView | null> {
  const facts = await sessionFacts(db, viewer.organisationId, id, idleMs);
  if (!facts) return null;
  const rows = await readablePagesOf(db, viewer, facts.versions);
  if (!rows.length && facts.person?.id !== viewer.id) return null;
  return { facts, pages: rows };
}

export interface RecentSession {
  id: string;
  client: string | null;
  firstAt: Date;
  lastAt: Date;
  pages: number;
}

async function readablePageCount(db: DbOrTx, viewer: Viewer, where: ReturnType<typeof sql>): Promise<number> {
  const [row] = (await db.execute(sql`
    SELECT count(DISTINCT ${versions.pageId})::int AS n FROM ${versions}
      JOIN ${pages} ON ${pages.organisationId} = ${versions.organisationId} AND ${pages.id} = ${versions.pageId}
      JOIN ${spaces} ON ${spaces.id} = ${pages.spaceId}
     WHERE ${versions.organisationId} = ${viewer.organisationId} AND ${where} AND ${readableSpace(viewer)}`)) as unknown as Array<{ n: number }>;
  return Number(row?.n ?? 0);
}

export async function recentSessions(db: DbOrTx, viewer: Viewer, idleMs: number, limit = 10): Promise<RecentSession[]> {
  const recorded = await db
    .select({
      id: aiSessions.id,
      client: aiSessions.client,
      firstAt: sql<string>`min(${versions.createdAt})`,
      lastAt: sql<string>`max(${versions.createdAt})`,
    })
    .from(aiSessions)
    .innerJoin(versions, and(eq(versions.organisationId, aiSessions.organisationId), eq(versions.mcpSessionId, aiSessions.id)))
    .where(and(eq(aiSessions.organisationId, viewer.organisationId), eq(aiSessions.userId, viewer.id)))
    .groupBy(aiSessions.id, aiSessions.client)
    .orderBy(desc(sql`max(${versions.createdAt})`))
    .limit(limit);
  const legacy = (await legacySessions(db, viewer.organisationId, [`codefox:${viewer.id}`], idleMs))
    .sort((a, b) => b.end.getTime() - a.end.getTime())
    .slice(0, limit);
  const all: Array<RecentSession & { where: ReturnType<typeof sql> }> = [
    ...recorded.map((r) => ({ id: r.id, client: clientName(r.client), firstAt: new Date(r.firstAt), lastAt: new Date(r.lastAt), pages: 0, where: sql`${versions.mcpSessionId} = ${r.id}` })),
    ...legacy.map((s) => ({
      id: s.id,
      client: GATEWAY_CLIENT,
      firstAt: s.start,
      lastAt: s.end,
      pages: 0,
      where: sql`${versions.mcpSessionId} = ${s.ref} AND ${versions.createdAt} BETWEEN ${s.start.toISOString()}::timestamptz AND ${s.end.toISOString()}::timestamptz + interval '1 millisecond'`,
    })),
  ]
    .sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime())
    .slice(0, limit);
  const out: RecentSession[] = [];
  for (const { where, ...s } of all) out.push({ ...s, pages: await readablePageCount(db, viewer, where) });
  return out;
}
