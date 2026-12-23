import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { listeningSources, mentions, posts } from "@/lib/db/schema";
import type { ReadMaterial } from "@/lib/studio/material/types";
import { sourceOf } from "./sources";
import { sourceLabelOf, whoOf } from "./inbox";
import { webHref } from "./inbox-words";
import { mayGoToAi } from "./to-ai";

/**
 * Growth's own data: read from its own table, never gated by the studio's switches. It has no speaker, and its words
 * are from outside the company, so the studio's guard takes out any six of them in a row. Nothing of it is stored on
 * a draft but its id, a title that names no one, its time and the inbox's address.
 */

const MENTION_MATERIAL = /^growth:mention\/(mnt_[A-Za-z0-9_]{1,64})$/;

/** Null when it names none. */
export function mentionIdOf(materialId: unknown): string | null {
  return typeof materialId === "string" ? (MENTION_MATERIAL.exec(materialId)?.[1] ?? null) : null;
}

export const mentionMaterialId = (mentionId: string) => `growth:mention/${mentionId}`;

function onSource(source: string, label: string): string {
  return sourceOf(source)?.materialLocation ?? `on ${label}`;
}

/** Null when nothing of it is left to read (past the keeping period with no headline). */
export async function readMentionMaterial(dbx: DbOrTx, _viewer: { id: string }, mentionId: string, now: Date = new Date()): Promise<ReadMaterial | null | "not_to_ai"> {
  const [row] = await dbx
    .select({ m: mentions, postName: posts.name, sourceLabel: listeningSources.label })
    .from(mentions)
    .leftJoin(posts, eq(posts.id, mentions.postId))
    .leftJoin(listeningSources, eq(listeningSources.id, mentions.source))
    .where(eq(mentions.id, mentionId))
    .limit(1);
  if (!row) return null;
  const m = row.m;
  // Words a source keeps from AI (Reddit's, a provider's not ticked) never become a model's material.
  if (m.kind === "message" || !(await mayGoToAi(dbx, m.source))) return "not_to_ai";
  // Past words_until the words and a person's title are gone, past name_until the name.
  const gone = m.wordsUntil <= now;
  const nameGone = gone || (!!m.nameUntil && m.nameUntil <= now);
  const words = gone ? null : m.words;
  const headline = sourceOf(m.source)?.headlineStays && m.title ? m.title : null;
  if (!words?.trim() && !headline) return null;
  const label = sourceLabelOf(m.source, m.network, row.sourceLabel);
  const where = onSource(m.source, label);
  const title =
    m.kind === "comment"
      ? `A comment on your post${row.postName ? ` ${row.postName}` : ""}`
      : m.kind === "addressed"
        ? `A mention of your account ${where}`
        : (headline ?? (sourceOf(m.source)?.coverage === "story" ? `A comment on ${label}` : `A post ${where}`));
  const lines = (words ?? "")
    .split(/\n+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((text, i) => ({ n: i + 1, text }));
  const author = nameGone ? null : m.authorName || m.authorHandle ? whoOf({ authorName: m.authorName, authorHandle: m.authorHandle, network: m.network, source: m.source }) : m.outlet;
  return {
    id: mentionMaterialId(m.id),
    ref: `mention/${m.id}`,
    kind: "mention",
    title: title.slice(0, 200),
    at: (m.publishedAt ?? m.heardAt).toISOString(),
    url: `/inbox?open=${m.id}`,
    summary: [],
    speakers: [],
    lines,
    outside_words: true,
    cut: false,
    // For the studio's screen only, which cuts a sentence naming them. Never sent to a model.
    heard: { source: label, author, names: nameGone ? [] : [m.authorName, m.authorHandle].filter((x): x is string => !!x?.trim()) },
    // A draft may quote its words, with who wrote it and the link.
    quote: m.quoteAt && words?.trim() && webHref(m.url) ? { url: webHref(m.url)!, who: author ?? "Someone", source: label } : null,
  };
}
