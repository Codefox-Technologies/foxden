/**
 * What a page is marked (0059; build phase release 2, item 2): internal or for clients (`audience`, or not marked),
 * and confidential. Its editors mark it in page info and over MCP (`classify_page`). A room refuses a page marked
 * internal or confidential, and stops showing one that is marked so after it was added (lib/rooms/items.ts,
 * lib/rooms/deliver.ts), so a review sheet or a source file never reaches a client's room by mistake.
 *
 * **An agent may only make a page more restricted**, never less: from for clients to not marked to internal, and to
 * confidential, never back (rule 1 of the build phase: the door out is a person's). A person's own Claude is the
 * person. The refusal names the people who can, the space's managers.
 *
 * Imports and Fennec still say what they know in `client_meta`; what they say about audience and confidentiality is
 * written to the page's own columns too (`classificationOf`), as 0059 did for every page that existed. An import run
 * again over a page only ever makes it more restricted (`moreRestricted`), so a person's marks are never loosened.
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

export const AUDIENCES = ["internal", "client"] as const satisfies readonly PageAudience[];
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
export const noLessRestricted = (now: Classification, next: Classification): boolean =>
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

/** The words a person reads for a classification (page info, the room's refusal). */
export function classificationWords(c: Classification): string | null {
  const who = c.audience === "internal" ? "Internal" : c.audience === "client" ? "For clients" : null;
  if (c.confidential) return who ? `${who}, confidential` : "Confidential";
  return who;
}

/**
 * Marks a page, as one of its editors (`edit` in its space; a page in the trash is restored first). Only what
 * `change` names changes. An agent is refused anything less restricted than the page is now. Audited
 * (`page.classified`, with how: on screen or over MCP) when it changes anything; answers the page's marks now.
 */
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
