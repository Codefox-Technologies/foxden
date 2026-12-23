import "server-only";
import { getDb, reclaimDeleted } from "../db";
import type { SecretMeetingRow } from "./contract";
import type { VaultRecord } from "./vault";

/** Every call is scoped to one person: there is no read across people, not for a manager and not for an Owner. */

interface MemMeeting extends Required<SecretMeetingRow> {
  userId: string;
  orgId: string;
}

const g = globalThis as unknown as {
  __arcticSecretVaults?: Map<string, VaultRecord>;
  __arcticSecretMeetings?: Map<string, MemMeeting>;
};
const vaultMem = g.__arcticSecretVaults ?? (g.__arcticSecretVaults = new Map());
const meetingMem = g.__arcticSecretMeetings ?? (g.__arcticSecretMeetings = new Map());

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));

export async function getSecretVault(userId: string): Promise<VaultRecord | null> {
  const db = getDb();
  if (!db) return vaultMem.get(userId) ?? null;
  const [row] = await db<{ record: VaultRecord }[]>`select record from secret_vaults where user_id = ${userId}`;
  return row?.record ?? null;
}

export async function putSecretVault(userId: string, orgId: string, record: VaultRecord): Promise<void> {
  const db = getDb();
  if (!db) {
    vaultMem.set(userId, record);
    return;
  }
  await db`
    insert into secret_vaults (user_id, org_id, record) values (${userId}, ${orgId}, ${db.json(record as never)})
    on conflict (user_id) do update set record = excluded.record, org_id = excluded.org_id, updated_at = now()`;
}

export async function countSecretMeetings(userId: string): Promise<number> {
  const db = getDb();
  if (!db) return [...meetingMem.values()].filter((m) => m.userId === userId).length;
  const [row] = await db<{ n: number }[]>`select count(*)::int as n from secret_meetings where user_id = ${userId}`;
  return row?.n ?? 0;
}

export async function listSecretMeetings(userId: string): Promise<SecretMeetingRow[]> {
  const db = getDb();
  if (!db) {
    return [...meetingMem.values()]
      .filter((m) => m.userId === userId)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .map(({ id, head, createdAt, updatedAt }) => ({ id, head, createdAt, updatedAt }));
  }
  const rows = await db<{ id: string; head: string; created_at: Date; updated_at: Date }[]>`
    select id, head, created_at, updated_at from secret_meetings where user_id = ${userId} order by created_at desc`;
  return rows.map((r) => ({ id: r.id, head: r.head, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at) }));
}

export async function getSecretMeeting(userId: string, id: string): Promise<SecretMeetingRow | null> {
  const db = getDb();
  if (!db) {
    const m = meetingMem.get(id);
    return m && m.userId === userId ? { id: m.id, head: m.head, body: m.body, createdAt: m.createdAt, updatedAt: m.updatedAt } : null;
  }
  const [r] = await db<{ id: string; head: string; body: string; created_at: Date; updated_at: Date }[]>`
    select id, head, body, created_at, updated_at from secret_meetings where id = ${id} and user_id = ${userId}`;
  return r ? { id: r.id, head: r.head, body: r.body, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at) } : null;
}

/**
 * `taken` when the id is another person's: ids are random, so that is a forged request and must learn no more
 * than "no".
 */
export async function putSecretMeeting(
  userId: string,
  orgId: string,
  id: string,
  head: string,
  body: string,
): Promise<{ updatedAt: string } | "taken"> {
  const db = getDb();
  if (!db) {
    const old = meetingMem.get(id);
    if (old && old.userId !== userId) return "taken";
    const now = new Date().toISOString();
    meetingMem.set(id, { id, userId, orgId, head, body, createdAt: old?.createdAt ?? now, updatedAt: now });
    return { updatedAt: now };
  }
  const [row] = await db<{ updated_at: Date }[]>`
    insert into secret_meetings (id, user_id, org_id, head, body) values (${id}, ${userId}, ${orgId}, ${head}, ${body})
    on conflict (id) do update set head = excluded.head, body = excluded.body, updated_at = now()
      where secret_meetings.user_id = excluded.user_id
    returning updated_at`;
  return row ? { updatedAt: iso(row.updated_at) } : "taken";
}

/** The row, then the space it took (a vacuum, as a meeting delete does). */
export async function deleteSecretMeeting(userId: string, id: string): Promise<boolean> {
  const db = getDb();
  if (!db) {
    const m = meetingMem.get(id);
    if (!m || m.userId !== userId) return false;
    meetingMem.delete(id);
    return true;
  }
  const gone = await db`delete from secret_meetings where id = ${id} and user_id = ${userId} returning id`;
  if (gone.length > 0) reclaimDeleted(db);
  return gone.length > 0;
}
