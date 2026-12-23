"use server";

import { and, ilike, isNull, or, sql } from "drizzle-orm";
import { builderChoices, segmentChoices } from "@/lib/audience/segments";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { contacts, segments, topics } from "@/lib/db/schema";
import { checkDocument } from "@/lib/design/document";
import { matchingNow } from "@/lib/design/conditions-server";
import type { MergeValues } from "@/lib/design/render";

export interface ConditionLists {
  topics: Array<{ id: string; name: string }>;
  segments: Array<{ id: string; name: string }>;
  tags: string[];
  /** Every topic and segment by id, so a rule names them in words. */
  refs: Record<string, string>;
}

export async function conditionListsAction(): Promise<ConditionLists> {
  const user = await requireActionUser();
  const db = getDb();
  const [choices, segs, allTopics, allSegments] = await Promise.all([
    builderChoices(db, user),
    segmentChoices(db),
    db.select({ id: topics.id, name: topics.name }).from(topics),
    db.select({ id: segments.id, name: segments.name }).from(segments),
  ]);
  return {
    topics: choices.topics,
    segments: segs.map((s) => ({ id: s.id, name: s.name })),
    tags: choices.tags,
    refs: Object.fromEntries([...allTopics, ...allSegments].map((r) => [r.id, r.name])),
  };
}

/** Twenty at most. */
export async function findContactsAction(query: string): Promise<Array<{ id: string; name: string; email: string }>> {
  await requireActionUser();
  const q = String(query ?? "").trim().slice(0, 100);
  const like = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  const rows = await getDb()
    .select({ id: contacts.id, first: contacts.firstName, last: contacts.lastName, email: contacts.email })
    .from(contacts)
    .where(and(isNull(contacts.archivedAt), q ? or(ilike(contacts.email, like), ilike(sql`concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})`, like)) : undefined))
    .orderBy(contacts.email)
    .limit(20);
  return rows.map((r) => ({ id: r.id, name: [r.first, r.last].filter(Boolean).join(" ") || r.email, email: r.email }));
}

export async function previewPersonAction(contactId: string, document: unknown): Promise<{ name: string; values: MergeValues; met: string[] } | { error: string }> {
  await requireActionUser();
  const db = getDb();
  const [c] = await db
    .select()
    .from(contacts)
    .where(sql`${contacts.id} = ${String(contactId ?? "")}`)
    .limit(1);
  if (!c) return { error: "That contact is no longer here." };
  const { document: doc } = checkDocument(document);
  const met = doc ? await matchingNow(db, doc, c.id) : new Set<string>();
  return {
    name: [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email,
    values: { first_name: c.firstName, last_name: c.lastName, company: c.company, email: c.email, attributes: c.attributes },
    met: [...met],
  };
}
