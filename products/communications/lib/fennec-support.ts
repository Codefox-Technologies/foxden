import { sql } from "drizzle-orm";
import {
  CULPEO_SUPPORT_MAX_CONVERSATIONS,
  CULPEO_SUPPORT_RECENT_DAYS,
  type CulpeoSupportResponse,
} from "@codefox/shared/contracts/culpeo-fennec.ts";
import { decideAccess } from "@/lib/access/feed";
import type { StaffUser } from "@/lib/auth/types";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { visibleInbox } from "@/lib/domain/staff";
import type { ConversationStatus } from "@/lib/domain/types";
import { conversationLink } from "@/lib/slack/render";

/**
 * Support shows up on Fennec's records: Fennec asks which conversations the people it names by email have here, for
 * the Support card on a contact's or a company's page (`@codefox/shared/contracts/culpeo-fennec.ts`). The reverse of
 * the lookups in `./fennec.ts`, on the same pair and secret.
 *
 * Asked for `reader`, the person looking at the record in Fennec, and answered as this product would answer them:
 * nothing unless they are an active person here whom Admin's access decision lets in, and then only the inboxes they
 * may open (`visibleInbox`, the list's own rule), the two counts included.
 *
 * What leaves is a conversation's id, subject, status, inbox, last activity and who has it, with the link that opens
 * it here: never a message, a note or a draft. Every conversation still open comes first, then the resolved ones
 * active in the last `CULPEO_SUPPORT_RECENT_DAYS` days, newest first, capped; `open` and `more` count past the cap.
 * A visitor's address is their own word until it is verified, and each row says which it is.
 */
type Row = {
  id: string;
  email: string;
  email_verified: boolean;
  subject: string;
  status: ConversationStatus;
  inbox: string;
  updated_at: Date;
  assignee: string | null;
  handled_by: string;
  open: number;
  total: number;
};

const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);

const NOTHING: CulpeoSupportResponse = { conversations: [], open: 0, more: 0 };

/** The active person here with this address, or null: unknown, switched off, or not let in by Admin. */
async function readerOf(db: Database, email: string): Promise<StaffUser | null> {
  const [user] = (await db.execute(sql`
    select id, email, name, role, status from users where lower(email) = ${email.toLowerCase()} and status = 'active' limit 1
  `)) as unknown as StaffUser[];
  return user && (await decideAccess(user.id)).allow ? user : null;
}

export async function supportForFennec(db: Database, readerEmail: string, emails: readonly string[], baseUrl: string = config().BASE_URL, since?: string): Promise<CulpeoSupportResponse> {
  const reader = await readerOf(db, readerEmail);
  if (!reader) return NOTHING;
  const asked = [...new Set(emails.map((email) => email.trim().toLowerCase()))];
  // An email whose sender could not be checked is only somebody using that address (lib/mailbox/inbound.ts).
  const theirs = sql`ct.email in ${asked} and (ct.email_verified or not exists (select 1 from channel_identities ci where ci.contact_id = ct.id and ci.channel = 'email')) and ${visibleInbox(reader)}`;
  const rows = (await db.execute(sql`
    select c.id, ct.email, ct.email_verified, c.subject, c.status, i.name as inbox, c.updated_at,
      assignee.name as assignee, c.handled_by,
      (count(*) filter (where c.status <> 'resolved') over ())::int as open, (count(*) over ())::int as total
    from contacts ct
    join conversations c on c.contact_id = ct.id
    join inboxes i on i.id = c.inbox_id
    left join users assignee on assignee.id = c.assignee_id
    where ${theirs}
      and (c.status <> 'resolved' or c.updated_at >= now() - ${`${CULPEO_SUPPORT_RECENT_DAYS} days`}::interval)
    order by (c.status <> 'resolved') desc, c.updated_at desc, c.id desc
    limit ${CULPEO_SUPPORT_MAX_CONVERSATIONS}
  `)) as unknown as Row[];
  const [count] = since ? ((await db.execute(sql`
    select count(*)::int as n from contacts ct join conversations c on c.contact_id = ct.id where ${theirs} and c.created_at >= ${since}::timestamptz`)) as unknown as Array<{ n: number }>) : [];
  return {
    ...(count ? { started: count.n } : {}),
    conversations: rows.map((row) => ({
      id: row.id,
      email: row.email,
      emailVerified: row.email_verified,
      subject: clip(row.subject.replace(/\s+/g, " ").trim(), 200),
      status: row.status,
      inbox: clip(row.inbox, 200),
      lastActivityAt: new Date(row.updated_at).toISOString(),
      assignee: row.assignee ? clip(row.assignee, 200) : null,
      agent: row.handled_by === "agent" && !row.assignee,
      url: conversationLink(baseUrl, row.id),
    })),
    open: rows[0]?.open ?? 0,
    more: Math.max(0, (rows[0]?.total ?? 0) - rows.length),
  };
}

