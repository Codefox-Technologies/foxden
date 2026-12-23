import { canViewWithGrants, type Role } from "@codefox/shared/access";
import { and, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { documents, users } from "@/lib/db/schema";
import { ladderVisibility } from "@/lib/documents/visibility";

/**
 * What leaves Corsac about a document never tells a person more than Corsac itself would show them, by the
 * dashboard's own predicate (`canViewWithGrants`).
 * Fennec shows what it is told to every member, so it may be told only of a document shared with the whole
 * organisation (`org`), or one its own agent owns. A webhook's reader is whoever registered it (`mayHear` in
 * `lib/webhooks/emit.ts`). A deleted document leaves for nobody, and on the playground every row reads as
 * private.
 */

/** `.invalid` (RFC 2606): no mailbox and no sign-in domain can ever own it. */
export const FENNEC_AGENT_EMAIL = "fennec@agents.invalid";

interface Reader {
  id: string | null;
  role: Role;
  email: string | null;
}

/** A member with no account here: reads only what every member reads. */
const ANY_MEMBER: Reader = { id: null, role: "member", email: null };

type Row = { ownerId: string | null; visibility: string | null };

async function documentRow(dbx: DbOrTx, documentId: string): Promise<Row | null> {
  const [row] = await dbx
    .select({ ownerId: documents.ownerId, visibility: documents.visibility })
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.kind, "document"), isNull(documents.deletedAt)))
    .limit(1);
  return row ?? null;
}

function mayOpen(reader: Reader, doc: Row, sharedEmails: readonly string[] = []): boolean {
  return canViewWithGrants(
    { visibility: ladderVisibility(doc), ownerId: doc.ownerId },
    { id: reader.id ?? "", role: reader.role, email: reader.email },
    { sharedEmails, nowMs: Date.now() },
    "private",
  );
}

export async function fennecMayHave(dbx: DbOrTx, documentId: string): Promise<boolean> {
  const doc = await documentRow(dbx, documentId);
  if (!doc) return false;
  if (mayOpen(ANY_MEMBER, doc)) return true;
  if (!doc.ownerId) return false;
  const [agent] = await dbx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.email, FENNEC_AGENT_EMAIL), eq(users.kind, "agent")))
    .limit(1);
  return agent ? mayOpen({ ...ANY_MEMBER, id: agent.id }, doc) : false;
}
