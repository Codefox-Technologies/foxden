/**
 * A room refuses a page marked internal or confidential, and stops showing one marked so after it was
 * added. An agent may only make a page more restricted, never less. An import run again only ever
 * restricts (`moreRestricted`), so a person's marks are never loosened.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { audit, pages, type ClientMeta, type PageAudience } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { NotFoundError, requireSpaceRight, type Viewer } from "@/lib/spaces/access";
import { personManagersOf } from "@/lib/spaces/outside-sharing";
import type { ActorKind } from "@/lib/write/access";

export interface Classification {
  audience: PageAudience | null;
  confidential: boolean;
}

export const isAudience = (v: unknown): v is PageAudience => v === "internal" || v === "client";

/** What an import's `client_meta` says of audience and confidentiality, as the page's own columns hold it. */
export const classificationOf = (meta: ClientMeta | null | undefined): Classification => ({
  audience: isAudience(meta?.audience) ? meta!.audience! : null,
  confidential: meta?.confidential === true,
});

export const NOT_MARKED: Classification = { audience: null, confidential: false };

/** How each of these pages is marked, by id; one not found is not marked. The caller passes only pages its reader reads. */
export async function classificationsOf(db: DbOrTx, organisationId: string, ids: string[]): Promise<Map<string, Classification>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: pages.id, audience: pages.audience, confidential: pages.confidential })
    .from(pages)
    .where(and(eq(pages.organisationId, organisationId), inArray(pages.id, [...new Set(ids)])));
  return new Map(rows.map((r) => [r.id, { audience: r.audience, confidential: r.confidential === true }]));
}

/** Whether a room refuses the page: marked internal, or confidential. */
export const keptFromRooms = (c: { audience: PageAudience | null; confidential: boolean | null }): boolean => c.audience === "internal" || c.confidential === true;

/** For clients, then not marked, then internal: an agent may move a page only rightwards. */
const rank = (a: PageAudience | null) => (a === "client" ? 0 : a === null ? 1 : 2);

/** The more restricted of two, on each count: what an import run again over a page a person may have marked writes. */
export const moreRestricted = (a: Classification, b: Classification): Classification => ({
  audience: rank(b.audience) > rank(a.audience) ? b.audience : a.audience,
  confidential: a.confidential || b.confidential,
});

/** Whether `next` is at least as restricted as `now` on both counts. */
const noLessRestricted = (now: Classification, next: Classification): boolean =>
  rank(next.audience) >= rank(now.audience) && (next.confidential || !now.confidential);

const listed = (names: string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`);

/** An agent asked to make a page less restricted. `people` are the space's managers, who can. */
export class LessRestrictedIsAPersonsError extends Error {
  constructor(readonly people: string[]) {
    super(
      "An agent may only make a page more restricted: marking it for clients, unmarking it or taking off confidential is a person's choice. " +
        (people.length ? `Ask ${listed(people)}, who ${people.length === 1 ? "manages" : "manage"} this space, to change it in the page's info.` : "Nobody can manage this space just now; a manager can add someone to manage it."),
    );
  }
}

export function classificationWords(c: Classification): string | null {
  const who = c.audience === "internal" ? "Internal" : c.audience === "client" ? "For clients" : null;
  if (c.confidential) return who ? `${who}, confidential` : "Confidential";
  return who;
}

/** An agent is refused anything less restricted than the page is now. */
export async function classifyPage(
  db: DbOrTx,
  actor: { viewer: Viewer; kind: ActorKind },
  pageId: string,
  change: Partial<Classification>,
  how: "screen" | "mcp",
): Promise<{ classification: Classification; changed: boolean }> {
  const { viewer } = actor;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ spaceId: pages.spaceId, trashedAt: pages.trashedAt, audience: pages.audience, confidential: pages.confidential })
      .from(pages)
      .where(and(eq(pages.organisationId, viewer.organisationId), eq(pages.id, pageId)))
      .for("update");
    if (!row) throw new NotFoundError();
    // A page in a space they cannot read is not found; one they read but may not edit says so.
    await requireSpaceRight(tx, viewer, row.spaceId, "edit");
    if (row.trashedAt) throw new Error("Restore the page before changing how it is marked.");
    const now: Classification = { audience: row.audience, confidential: row.confidential === true };
    const next: Classification = { audience: change.audience === undefined ? now.audience : change.audience, confidential: change.confidential ?? now.confidential };
    if (now.audience === next.audience && now.confidential === next.confidential) return { classification: now, changed: false };
    if (actor.kind === "agent" && !noLessRestricted(now, next)) throw new LessRestrictedIsAPersonsError(await personManagersOf(tx, row.spaceId));
    await tx.update(pages).set(next).where(and(eq(pages.id, pageId), isNull(pages.trashedAt)));
    await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: "page.classified", subjectKind: "page", subjectId: pageId, detail: { from: now, to: next, how } });
    return { classification: next, changed: true };
  });
}
