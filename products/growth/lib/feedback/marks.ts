import { eq, sql } from "drizzle-orm";
import { isGroup, mentions, readRules, type RuleGroup } from "@/lib/audience/rules/tree";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { segments } from "@/lib/db/schema";

/**
 * Growth cannot see why a person gives a tag or a topic, but it remembers one given in bulk to people picked by their
 * survey answers (a segment whose rules use the answer field), and the gating check treats any audience that uses it
 * as chosen by answers. A tag given by hand is not recorded.
 */

export async function segmentUsesAnswers(dbx: DbOrTx, segmentId: string | null | undefined): Promise<boolean> {
  if (!segmentId) return false;
  const [row] = await dbx.select({ rules: segments.rules }).from(segments).where(eq(segments.id, segmentId)).limit(1);
  const read = row ? readRules(row.rules) : null;
  return Boolean(read && !("error" in read) && (mentions(read.rules, "survey") || mentions(read.rules, "pampas_answer")));
}

/** Called before any contact changes, so a refused or partial change still leaves the mark. The first time stands. */
export async function markFromSegment(
  dbx: DbOrTx,
  by: Pick<User, "id">,
  segmentId: string | null | undefined,
  change: { kind: string; tags?: readonly string[]; topicId?: string },
): Promise<void> {
  if (!(await segmentUsesAnswers(dbx, segmentId))) return;
  const marks: Array<{ kind: "tag" | "topic"; key: string }> = [];
  if (change.kind === "tag") for (const t of change.tags ?? []) marks.push({ kind: "tag", key: t });
  if (change.kind === "subscribe" && change.topicId) marks.push({ kind: "topic", key: change.topicId });
  for (const m of marks) {
    await dbx.execute(sql`
      INSERT INTO answer_marks (kind, key, segment_id, made_by) VALUES (${m.kind}, ${m.key}, ${segmentId!}, ${by.id})
      ON CONFLICT (kind, key) DO NOTHING`);
  }
}

export interface Marks {
  tags: ReadonlySet<string>;
  topics: ReadonlySet<string>;
}

export async function answerMarks(dbx: DbOrTx): Promise<Marks> {
  const rows = (await dbx.execute(sql`SELECT kind, key FROM answer_marks`)) as unknown as Array<{ kind: "tag" | "topic"; key: string }>;
  return { tags: new Set(rows.filter((r) => r.kind === "tag").map((r) => r.key)), topics: new Set(rows.filter((r) => r.kind === "topic").map((r) => r.key)) };
}

export type Mark = { kind: "tag" | "topic"; key: string };

/** At any depth. */
export function markUsed(tree: RuleGroup, marks: Marks): Mark | null {
  for (const node of tree.rules) {
    if (isGroup(node)) {
      const deeper = markUsed(node, marks);
      if (deeper) return deeper;
      continue;
    }
    if (node.field === "tag") {
      const values = Array.isArray(node.value) ? node.value : [node.value];
      const hit = values.find((v) => typeof v === "string" && marks.tags.has(v));
      if (typeof hit === "string") return { kind: "tag", key: hit };
    }
    if (node.field === "topic" && node.key && marks.topics.has(node.key)) return { kind: "topic", key: node.key };
  }
  return null;
}
