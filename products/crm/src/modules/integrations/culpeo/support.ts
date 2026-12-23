import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { originFor } from "@codefox/shared/apps/registry.ts";
import {
  CULPEO_SUPPORT_MAX_EMAILS,
  type CulpeoSupportConversation,
} from "@codefox/shared/contracts/culpeo-fennec.ts";
import type { Peer } from "@codefox/shared/contracts/peer.ts";
import { conversationsOfPeople } from "@codefox/shared/suite/app-messages.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { contacts, users } from "@/db/schema";

/**
 * Asked of Culpeo as the page is read, for the person looking: Culpeo answers only what they may open
 * there. Ids, subjects, statuses, names and times come back, never a message, and nothing is kept. `off`:
 * not linked, or its address is unknown. `silent`: linked, but no answer in time. `answered`: open ones
 * first; empty for people with no address.
 */
export type SupportLine = Omit<CulpeoSupportConversation, "url"> & {
  /** Null when the link does not lead to the Culpeo this Fennec is linked to. */
  url: string | null;
  person: { contactId: string; name: string } | null;
};

export type SupportView =
  | { state: "off" }
  | { state: "silent" }
  | { state: "answered"; conversations: SupportLine[]; open: number; more: number; /** Started since the day asked about; left out when none was, or by an older Culpeo. */ started?: number };

/** Longer than this and the card is left out. */
const READ_TIMEOUT_MS = 4_000;

type Options = { fetchImpl?: typeof fetch; since?: Date };

function peer(): Peer | null {
  const secret = env().CULPEO_FENNEC_SECRET;
  const origin = originFor("communications", process.env);
  return secret && origin ? { origin, secret } : null;
}

type Person = { id: string; firstName: string; lastName: string; email: string };

/** A link is drawn only when it leads to the Culpeo this Fennec is linked to. */
function onCulpeo(url: string): string | null {
  const origin = originFor("communications", process.env);
  try {
    return origin && new URL(url).origin === new URL(origin).origin ? url : null;
  } catch {
    return null;
  }
}

async function supportOf(db: DbOrTx, people: Person[], readerId: string, opts: Options): Promise<SupportView> {
  const to = peer();
  if (!to) return { state: "off" };
  const byEmail = new Map(people.map((p) => [p.email, p]));
  if (byEmail.size === 0) return { state: "answered", conversations: [], open: 0, more: 0 };
  const [reader] = await db.select({ email: users.email }).from(users).where(and(eq(users.id, readerId), isNull(users.disabledAt))).limit(1);
  if (!reader?.email) return { state: "silent" };
  const result = await askPeer(conversationsOfPeople, { reader: reader.email, emails: [...byEmail.keys()].sort(), ...(opts.since ? { since: opts.since.toISOString() } : {}) }, {
    from: "fennec",
    to: "communications",
    peer: to,
    timeoutMs: READ_TIMEOUT_MS,
    fetchImpl: opts.fetchImpl,
  });
  if (!result.ok) return { state: "silent" };
  const answer = result.data;
  return {
    state: "answered",
    conversations: answer.conversations.map((c) => {
      const person = byEmail.get(c.email);
      return { ...c, url: onCulpeo(c.url), person: person ? { contactId: person.id, name: `${person.firstName} ${person.lastName}`.trim() || person.email } : null };
    }),
    open: answer.open,
    more: answer.more,
    ...(answer.started === undefined ? {} : { started: answer.started }),
  };
}

const person = { id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.normalizedEmail };
const withEmail = (rows: Array<Omit<Person, "email"> & { email: string | null }>) => rows.filter((r): r is Person => Boolean(r.email));

/** As `readerId` may see them in Culpeo. */
export async function contactSupport(db: DbOrTx, contactId: string, readerId: string, opts: Options = {}): Promise<SupportView> {
  if (!peer()) return { state: "off" };
  const rows = await db.select(person).from(contacts).where(and(eq(contacts.id, contactId), isNull(contacts.archivedAt))).limit(1);
  return supportOf(db, withEmail(rows), readerId, opts);
}

/** Its live contacts that have an address, the most recently changed `CULPEO_SUPPORT_MAX_EMAILS` of them. */
export async function companySupport(db: DbOrTx, companyId: string, readerId: string, opts: Options = {}): Promise<SupportView> {
  if (!peer()) return { state: "off" };
  const rows = await db
    .select(person)
    .from(contacts)
    .where(and(eq(contacts.companyId, companyId), isNull(contacts.archivedAt), isNotNull(contacts.normalizedEmail)))
    .orderBy(desc(contacts.updatedAt), contacts.id)
    .limit(CULPEO_SUPPORT_MAX_EMAILS);
  return supportOf(db, withEmail(rows), readerId, opts);
}
