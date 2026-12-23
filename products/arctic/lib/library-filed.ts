import "server-only";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { libraryCallReceiptSchema, libraryPagePath, type LibraryFiledPage } from "@codefox/shared/contracts/library-arctic.ts";
import { libraryClientSpacePath } from "@codefox/shared/contracts/library-fennec.ts";
import type { SessionCtx } from "./auth";
import { libraryDestination } from "./crm-notify";
import { getDb, visibleTo } from "./db";

/**
 * Library's outbox lane (lib/crm-outbox.ts) is the only writer: it keeps what each answer said, and clears it
 * when Library lets the call go. Ids only; the addresses are built here, for someone who can see the meeting.
 */

/** `undefined` when the answer says nothing either way (an older Library). */
export function filedInAnswer(answer: unknown): { outcome: string; filed: LibraryFiledPage[] } | undefined {
  const receipt = libraryCallReceiptSchema.safeParse(answer);
  if (!receipt.success || !receipt.data.filed) return undefined;
  return { outcome: receipt.data.outcome, filed: receipt.data.filed };
}

export async function keepLibraryFiled(meetingId: string, filed: LibraryFiledPage[]): Promise<void> {
  const db = getDb();
  if (!db) return;
  const next = filed.length > 0 ? db.json(filed) : null;
  await db`update meetings set library_filed = ${next} where id = ${meetingId} and library_filed is distinct from ${next}`;
}

/** The page, and the client space it is in, if any. */
export interface LibraryFiledLink {
  pageUrl: string;
  spaceUrl: string | null;
}

/**
 * `null` for anyone who cannot see the meeting, while Library is not paired, and while nothing is filed. The
 * first of several.
 */
export async function libraryFiledLink(ctx: Pick<SessionCtx, "orgId" | "userId" | "email" | "role">, meetingId: string): Promise<LibraryFiledLink | null> {
  const db = getDb();
  if (!db || !libraryDestination()) return null;
  const origin = originFor("library", process.env);
  if (!origin) return null;
  const [row] = await db<{ library_filed: LibraryFiledPage[] | null }[]>`
    select library_filed from meetings
     where id = ${meetingId} and ${visibleTo(db, ctx.orgId, ctx.userId, ctx.email, ctx.role)}
     limit 1`;
  const first = row?.library_filed?.[0];
  if (!first) return null;
  return {
    pageUrl: `${origin}${libraryPagePath(first.pageId)}`,
    spaceUrl: first.companyId ? `${origin}${libraryClientSpacePath(first.companyId)}` : null,
  };
}
