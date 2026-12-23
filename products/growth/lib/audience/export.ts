import { asc, inArray, isNull, sql } from "drizzle-orm";
import { csvLine } from "@codefox/shared/files/csv.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { subscriptions, topics, type SubscriptionState } from "@/lib/db/schema";
import { liveModel } from "@/lib/scoring/live";
import { filterWhere, resolveFilter, type ContactFilter, type ResolvedFilter } from "./contacts";
import { REFUSE } from "./words";

/**
 * A page at a time (keyset, never the whole list in memory). The file imports straight back: its headings are the
 * ones the importer guesses (`guessField`). Only a person who can manage Growth may export.
 */

const PAGE = 1000;

/** As the importer reads it back (`readTopicCell`). */
function stateCell(state: SubscriptionState | undefined, basis: string | undefined): string {
  if (!state) return "";
  if (state === "subscribed") return basis === "customer" ? "subscribed as a customer" : "subscribed";
  return state;
}

/** Why an export is refused to this person, or null. */
export const exportRefusal = (by: Pick<User, "role">): string | null => (canManage(by) ? null : REFUSE.export);

/** `onDone` is told how many contacts it held, once the last line is out, for the activity log. */
export async function* exportLines(dbx: DbOrTx, filter: ResolvedFilter, onDone?: (count: number) => Promise<void>): AsyncGenerator<string> {
  const live = await dbx.select({ id: topics.id, name: topics.name }).from(topics).where(isNull(topics.archivedAt)).orderBy(asc(topics.name));
  const keys = (
    (await dbx.execute(sql`SELECT DISTINCT k FROM contacts c, jsonb_object_keys(c.attributes) k WHERE ${filterWhere(filter)} ORDER BY k`)) as unknown as Array<{
      k: string;
    }>
  ).map((r) => r.k);
  const scoring = await liveModel(dbx);
  const scored = scoring !== null;
  const scoreGroups = scoring?.model.groups ?? [];
  const thresholdName = new Map((scoring?.model.thresholds ?? []).map((t) => [t.id, t.name]));
  yield `${csvLine([
    "Email",
    "First name",
    "Last name",
    "Company",
    "Tags",
    "Do not mail",
    ...live.map((t) => `Topic: ${t.name}`),
    ...keys,
    // A person's request to see what is held gets their score too.
    ...(scored ? ["Score", "Score threshold", ...scoreGroups.map((g) => `Score: ${g.name}`)] : []),
    "Source",
    "Added",
    "Updated",
  ])}\r\n`;

  let after: { at: string; id: string } | null = null;
  let count = 0;
  for (;;) {
    const cursor: ReturnType<typeof sql> | null = after ? sql`AND (c.created_at, c.id) > (${after.at}::timestamptz, ${after.id})` : null;
    const rows = (await dbx.execute(sql`
      SELECT c.id, c.email, c.first_name, c.last_name, c.company, c.tags, c.attributes, c.source, c.created_at, c.updated_at,
        to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS k, sup.reason AS suppression
      FROM contacts c
      LEFT JOIN suppressions sup ON sup.normalized_email = c.normalized_email AND sup.removed_at IS NULL
      WHERE ${filterWhere(filter)} ${cursor ?? sql``}
      ORDER BY c.created_at, c.id
      LIMIT ${PAGE}`)) as unknown as Array<Record<string, unknown>>;
    if (rows.length === 0) break;
    const ids = rows.map((r) => r.id as string);
    const subs = await dbx.select().from(subscriptions).where(inArray(subscriptions.contactId, ids));
    const state = new Map(subs.map((s) => [`${s.contactId}|${s.topicId}`, s]));
    const scores = new Map(
      ((await dbx.execute(sql`SELECT contact_id, score_key, round(value)::int AS value, band FROM contact_scores WHERE contact_id IN ${ids}`)) as unknown as Array<{ contact_id: string; score_key: string; value: number; band: string | null }>).map((s) => [
        `${s.contact_id}|${s.score_key}`,
        s,
      ]),
    );
    let chunk = "";
    for (const r of rows) {
      const attributes = (r.attributes as Record<string, string>) ?? {};
      chunk += `${csvLine([
        r.email,
        r.first_name,
        r.last_name,
        r.company,
        ((r.tags as string[]) ?? []).join(", "),
        r.suppression ?? "",
        ...live.map((t) => {
          const s = state.get(`${r.id as string}|${t.id}`);
          return stateCell(s?.state, s?.basis);
        }),
        ...keys.map((k) => attributes[k] ?? ""),
        ...(scored
          ? [
              scores.get(`${r.id as string}|main`)?.value ?? "",
              thresholdName.get(scores.get(`${r.id as string}|main`)?.band ?? "") ?? "",
              ...scoreGroups.map((g) => scores.get(`${r.id as string}|${g.id}`)?.value ?? ""),
            ]
          : []),
        r.source,
        new Date(r.created_at as string).toISOString(),
        new Date(r.updated_at as string).toISOString(),
      ])}\r\n`;
    }
    count += rows.length;
    yield chunk;
    const last = rows.at(-1)!;
    after = { at: last.k as string, id: last.id as string };
    if (rows.length < PAGE) break;
  }
  if (onDone) await onDone(count);
}

export async function recordExport(db: Db, by: User, count: number): Promise<void> {
  await writeAudit(db, { actor: { type: "user", id: by.id }, action: "contact.exported", meta: { count } });
}

export async function exportCsv(db: Db, by: User, filter: ContactFilter): Promise<Refused | { csv: string; count: number }> {
  const no = exportRefusal(by);
  if (no) return { error: no };
  const resolved = await resolveFilter(db, filter);
  if ("error" in resolved) return resolved;
  let count = 0;
  let csv = "";
  for await (const line of exportLines(db, resolved, async (n) => {
    count = n;
    await recordExport(db, by, n);
  })) {
    csv += line;
  }
  return { csv, count };
}
