/**
 * The active people who can read the page (`readableSpace`). Agents are never offered: they have no inbox.
 * Someone named who cannot read the page is not told, and the writer is told so.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Role } from "@codefox/shared/access";
import type { DbOrTx } from "@/lib/db/client";
import { spaces, users, type MentionOutcome } from "@/lib/db/schema";
import { getPage } from "@/lib/pages/queries";
import { readableSpace, type Viewer } from "@/lib/spaces/access";

export interface Mentionable {
  id: string;
  name: string;
  email: string;
}

/** The space's reading rule is asked once per role, with each candidate standing in as the viewer. */
export async function mentionCandidates(db: DbOrTx, viewer: Viewer, page: { spaceId: string }): Promise<Mentionable[]> {
  const out: Mentionable[] = [];
  for (const role of ["admin", "member"] as const satisfies readonly Role[]) {
    const candidate: Viewer = { id: sql`${users.id}` as unknown as string, organisationId: viewer.organisationId, role };
    out.push(
      ...(await db
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .innerJoin(spaces, and(eq(spaces.id, page.spaceId), eq(spaces.organisationId, users.organisationId)))
        .where(and(eq(users.organisationId, viewer.organisationId), eq(users.role, role), eq(users.kind, "person"), isNull(users.deactivatedAt), readableSpace(candidate)))),
    );
  }
  return out.filter((p) => p.id !== viewer.id).sort((a, b) => a.name.localeCompare(b.name, "en-GB") || a.email.localeCompare(b.email));
}

export interface ResolvedMention {
  name: string;
  email: string;
  userId: string | null;
  outcome: MentionOutcome | "unknown";
}

export async function resolveMentions(
  dbx: DbOrTx,
  at: { organisationId: string; pageId: string; authorId: string },
  named: Array<{ name: string; email: string }>,
): Promise<ResolvedMention[]> {
  if (named.length === 0) return [];
  const rows = await dbx
    .select({ id: users.id, name: users.name, email: users.email, kind: users.kind, role: users.role, deactivatedAt: users.deactivatedAt })
    .from(users)
    .where(and(eq(users.organisationId, at.organisationId), inArray(users.email, named.map((n) => n.email.toLowerCase()))))
    .orderBy(asc(users.email));
  const byEmail = new Map(rows.map((r) => [r.email.toLowerCase(), r]));
  const out: ResolvedMention[] = [];
  for (const n of named) {
    const user = byEmail.get(n.email.toLowerCase());
    if (!user) {
      out.push({ name: n.name, email: n.email, userId: null, outcome: "unknown" });
      continue;
    }
    const outcome: MentionOutcome =
      user.id === at.authorId
        ? "self"
        : user.kind !== "person"
          ? "agent"
          : user.deactivatedAt
            ? "switched-off"
            : (await getPage(dbx, { id: user.id, organisationId: at.organisationId, role: user.role }, at.pageId))
              ? "told"
              : "cannot-read";
    out.push({ name: user.name, email: user.email, userId: user.id, outcome });
  }
  return out;
}

export const NOT_TOLD_WORDS: Record<Exclude<ResolvedMention["outcome"], "told">, string> = {
  "cannot-read": "cannot open this page, so they were not told",
  "switched-off": "is switched off, so they were not told",
  agent: "is an agent, which has no inbox, so it was not told",
  self: "is you",
  unknown: "is not anyone in your organisation",
};
