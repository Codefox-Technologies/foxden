import { canViewWithGrants, type Role } from "@codefox/shared/access";
import { and, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { documents, users } from "@/lib/db/schema";
import { ladderVisibility } from "@/lib/documents/visibility";

/**
 * What leaves Corsac about a document never tells a person more than Corsac
 * itself would show them.
 *
 * Before this, the suite rail told Fennec of every completed document, the
 * file door handed Fennec any completed document's signed PDF, and every
 * webhook heard every document: a private one included, its title and its
 * signers' names and addresses with it. Each of those now asks one question
 * first, of the same predicate the dashboard asks (`canViewWithGrants`, as
 * `canAccessDocument`): may the reader at the other end open this document
 * here?
 *
 * - **Fennec's reader is every member.** Fennec has no sharing ladder: what it
 *   is told becomes a line on a contact or a deal that everyone there reads.
 *   So Fennec may be told of a document shared with the whole organisation
 *   (`org`), and of one its own agent owns: the paper Fennec drew for a deal
 *   with the link's key (`lib/api/fennec-link.ts`), which is Fennec's own
 *   record. Anything else stays here.
 * - **A webhook's reader is whoever registered it**, and that check is the
 *   emitter's own (`lib/webhooks/emit.ts`, `mayHear`).
 *
 * A document that is deleted, or is not a document, leaves for nobody. On the
 * playground every row reads as private (`ladderVisibility`).
 */

/**
 * The address the box's link gives Fennec's agent (`lib/api/fennec-link.ts`, which makes it).
 * `.invalid` (RFC 2606): no mailbox, and no sign-in domain, can ever own it.
 */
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

/** May Fennec be told of this document, or handed its signed copy? */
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
