import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { StaffUser } from "@/lib/auth/types";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { notFound, requireLiveAdmin, requireLiveActor } from "./access";
import { inboxAddress } from "@/lib/mailbox/config";
import type { InboxView } from "./types";

/**
 * The address comes from the server, because only the server knows `BASE_URL`: one assembled in the browser could
 * work for staff and nobody else.
 */
/** The shape of the address, shared with `scripts/create-inbox.ts` so the CLI and the UI cannot disagree. */
export const INBOX_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function chatUrl(slug: string): string {
  return `${config().BASE_URL.replace(/\/+$/, "")}/chat/${slug}`;
}

/** The sentence a visitor is given at a retired address, in the one place that decides what retired means. */
export const INBOX_RETIRED_MESSAGE = "This channel is closed and is not taking new conversations.";

const CHANNEL_FIELDS = sql`
  i.id, i.name, i.slug, i.retired_at,
  (select count(*) from conversations c where c.inbox_id = i.id)::int as conversations
`;

type ChannelRow = { id: unknown; name: unknown; slug: unknown; retired_at: Date | string | null; conversations: unknown };

function channelView(row: ChannelRow): InboxView {
  const retiredAt = row.retired_at;
  return {
    id: String(row.id),
    name: String(row.name),
    slug: String(row.slug),
    chatUrl: chatUrl(String(row.slug)),
    emailAddress: inboxAddress(String(row.slug)),
    retiredAt: retiredAt === null ? null : new Date(retiredAt).toISOString(),
    conversations: Number(row.conversations),
  };
}

/** The inboxes this operator may see — every one for an administrator, the granted ones for a member. */
export async function listInboxChannels(db: Database, actor: StaffUser): Promise<InboxView[]> {
  const live = await requireLiveActor(db, actor);
  const rows = await db.execute(
    live.role === "admin"
      ? sql`select ${CHANNEL_FIELDS} from inboxes i order by i.name, i.id`
      : sql`
          select ${CHANNEL_FIELDS} from inboxes i
          join inbox_grants g on g.inbox_id = i.id
          where g.user_id = ${live.id}
          order by i.name, i.id
        `,
  );
  return rows.map((row) => channelView(row as ChannelRow));
}

export async function inboxChannelState(db: Database, slug: string): Promise<{ retiredAt: string | null } | undefined> {
  const rows = await db.execute(sql`select retired_at from inboxes where slug = ${slug.trim().toLowerCase()} limit 1`);
  const row = rows[0] as { retired_at: Date | string | null } | undefined;
  if (!row) return undefined;
  return { retiredAt: row.retired_at === null ? null : new Date(row.retired_at).toISOString() };
}

/** The name staff read. Same rule for a channel being created and one being renamed, so they cannot drift. */
function cleanName(value: string): string {
  const name = value.trim();
  if (!name) throw new AppError("invalid_request", 400, "Give the channel a name.");
  if (name.length > 120) throw new AppError("invalid_request", 400, "A channel's name is at most 120 characters.");
  return name;
}

export async function createInboxChannel(
  db: Database,
  actor: StaffUser,
  input: { name: string; slug: string },
): Promise<InboxView> {
  const admin = await requireLiveAdmin(db, actor);
  const name = cleanName(input.name);
  // Taken as typed apart from case: the address is lowercase, and refusing "Support" for a capital would be a
  // rule the operator has to learn from an error.
  const slug = input.slug.trim().toLowerCase();
  if (!INBOX_SLUG.test(slug) || slug.length > 60) {
    throw new AppError(
      "invalid_request",
      400,
      "The address may use lowercase letters, digits and single hyphens between them, such as support or sales-eu.",
    );
  }
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const taken = await tx.execute(sql`select name from inboxes where slug = ${slug} limit 1`);
    if (taken[0]) {
      throw new AppError(
        "inbox_slug_taken",
        409,
        `${String(taken[0].name)} already answers at /chat/${slug}. Choose another address.`,
      );
    }
    const id = randomUUID();
    await tx.execute(sql`insert into inboxes (id, name, slug) values (${id}::uuid, ${name}, ${slug})`);
    await tx.execute(sql`
      insert into audit_events (id, inbox_id, actor_user_id, action, details)
      values (${randomUUID()}, ${id}, ${admin.id}, 'inbox_created', ${JSON.stringify({ name, slug })}::jsonb)`);
    return { id, name, slug, chatUrl: chatUrl(slug), emailAddress: inboxAddress(slug), retiredAt: null, conversations: 0 };
  });
}

/**
 * The address never changes: people have already been given it. There is no delete, because conversations, messages,
 * channel_identities and audit_events all cascade from the row.
 * Retiring does not close the inbox's email address or a WhatsApp number pointed at it: dropping a message a customer
 * has already sent is worse than answering it.
 */
export async function updateInboxChannel(
  db: Database,
  actor: StaffUser,
  input: { id: string; name?: string; retired?: boolean },
): Promise<InboxView> {
  const admin = await requireLiveAdmin(db, actor);
  if (input.name === undefined && input.retired === undefined) {
    throw new AppError("invalid_request", 400, "Say what to change: a new name, or whether the channel is retired.");
  }
  const name = input.name === undefined ? undefined : cleanName(input.name);
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const current = await tx.execute(sql`select name, retired_at from inboxes where id = ${input.id} for update`);
    const row = current[0] as { name: string; retired_at: Date | string | null } | undefined;
    if (!row) throw notFound();
    const retiredAt = input.retired === undefined
      ? row.retired_at
      : input.retired
        // Already closed stays closed at the time it was closed: re-retiring must not restart the clock an
        // operator reads to answer "since when".
        ? (row.retired_at ?? new Date())
        : null;
    await tx.execute(sql`
      update inboxes set name = ${name ?? row.name}, retired_at = ${retiredAt === null ? null : new Date(retiredAt).toISOString()}::timestamptz
      where id = ${input.id}`);
    const changed = {
      ...(name !== undefined && name !== row.name ? { name } : {}),
      ...(input.retired !== undefined && !!row.retired_at !== input.retired ? { retired: input.retired } : {}),
    };
    // A call that changed nothing is answered, not audited: an operator reading the log wants the closures and
    // the renames, not every time a form was saved unedited.
    if (Object.keys(changed).length > 0) {
      await tx.execute(sql`
        insert into audit_events (id, inbox_id, actor_user_id, action, details)
        values (${randomUUID()}, ${input.id}, ${admin.id}, 'inbox_updated', ${JSON.stringify(changed)}::jsonb)`);
    }
    const updated = await tx.execute(sql`select ${CHANNEL_FIELDS} from inboxes i where i.id = ${input.id}`);
    return channelView(updated[0] as ChannelRow);
  });
}
