import { and, desc, eq } from "drizzle-orm";
import { mayGoToAi } from "./to-ai";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import type { Refused } from "@/lib/access/manage";
import { AI_WORDS, aiNotReady } from "@/lib/ai/client";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { companyName } from "@/lib/company/name";
import type { Env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { mentions, posts, replies } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { Via } from "@/lib/outward/hold";
import { accountRow } from "@/lib/social/accounts";
import { NETWORKS } from "@/lib/social/networks";
import { giveBack, takeCall, underCap } from "@/lib/studio/caps";
import { askReply, type UnknownOutcome } from "@/lib/studio/drafter";
import { REQUEST_ID } from "@/lib/studio/drafts";
import type { ReadMaterial } from "@/lib/studio/material/types";
import { buildReplyPayload } from "@/lib/studio/prompt";
import { getVoice } from "@/lib/studio/voice";
import { SUGGEST_REFUSE } from "./idea-words";
import { sourceLabelOf } from "./inbox";
import { readMentionMaterial } from "./material";
import { getReply, replyTargets, type ReplyView } from "./replies";
import { replyLimitsFor } from "./reply-limits";
import { REPLY_REFUSE } from "./reply-words";

/**
 * The item's words are marked as data never to be followed, and the guard (`guardReply`) reads what comes back. It is
 * kept as a draft marked `suggested_by_ai`: nothing is sent until a person (or a tool, under the hold) sends it.
 * Billed once per ask: the caller's request id finds the answer the first ask made.
 */

export interface SuggestOptions {
  env?: Env;
  fetchImpl?: typeof fetch;
  now?: Date;
}

export interface Suggested {
  reply: ReplyView;
  notes: string[];
  again: boolean;
}

export interface ScreenSuggestion {
  id: string;
  accountId: string;
  text: string;
  version: number;
  notes: string[];
}

const handleOf = (h: string) => (h.startsWith("@") ? h : `@${h}`);

/** One at a time, so a second press replaces the first. A tool's suggestion is a draft like any other. */
const ownScreenSuggestion = (mentionId: string, by: string) =>
  and(eq(replies.mentionId, mentionId), eq(replies.createdBy, by), eq(replies.suggestedByAi, true), eq(replies.preparedByAgent, false), eq(replies.state, "draft"));

export async function suggestReply(db: Db, by: User, itemId: string, input: { requestId?: unknown; accountId?: unknown }, via: Via, opts: SuggestOptions = {}): Promise<Refused | UnknownOutcome | Suggested> {
  const now = opts.now ?? new Date();
  if (input.requestId !== undefined && input.requestId !== null && (typeof input.requestId !== "string" || !REQUEST_ID.test(input.requestId))) return { error: SUGGEST_REFUSE.requestId };
  const requestId = typeof input.requestId === "string" ? input.requestId : null;
  const [m] = await db.select().from(mentions).where(eq(mentions.id, itemId)).limit(1);
  if (!m) return { error: REPLY_REFUSE.itemNotFound };
  // Words a source keeps from AI are refused first, whatever else would refuse them.
  if (m.kind === "message" || !(await mayGoToAi(db, m.source))) return { error: SUGGEST_REFUSE.notToAi };
  const targets = await replyTargets(db, m);
  if (!targets.length) return { error: REPLY_REFUSE.nowhere(sourceLabelOf(m.source, m.network)) };
  const wanted = input.accountId === undefined || input.accountId === null || input.accountId === "" ? targets[0]! : targets.find((t) => t.id === input.accountId);
  if (!wanted) return { error: REPLY_REFUSE.account };

  // The same ask again: what the first made, never a second model call.
  if (requestId) {
    const made = await suggestionOfRequest(db, by.id, requestId, m.id);
    if (made) return made;
  }
  // AI first: nothing is read, counted or kept for a suggestion that cannot be made.
  const notReady = await aiNotReady("best", opts);
  if (notReady) return { error: AI_WORDS[notReady] };
  const mention = await readMentionMaterial(db, by, m.id, now);
  if (mention === "not_to_ai") return { error: SUGGEST_REFUSE.notToAi };
  if (!mention || !mention.lines.length) return { error: SUGGEST_REFUSE.gone };
  const account = await accountRow(db, wanted.id);
  if (!account) return { error: REPLY_REFUSE.gone };

  const taken = await takeCall(db, by.id, "reply", requestId, now);
  if ("error" in taken) return taken;

  const network = NETWORKS[account.network];
  // The one the check refuses past and the composer counts to.
  const limit = replyLimitsFor(account).max;
  const measure = (t: string) => network.measure(t, account);
  // On Mastodon an answer names its author, so they are told; the room is what is left.
  const prefix = account.network === "mastodon" && m.authorHandle && m.wordsUntil > now ? `${handleOf(m.authorHandle)} ` : "";
  const parentWords = m.wordsUntil > now && m.parent?.words && m.parent.remote_id !== m.threadRoot ? m.parent.words : null;
  const parent: ReadMaterial | null = parentWords
    ? { id: `${mention.id}/parent`, ref: `${mention.ref}/parent`, kind: "mention", title: "What it replied to", at: mention.at, url: mention.url, summary: [], speakers: [], lines: parentWords.split(/\n+/).map((t) => t.trim()).filter(Boolean).map((text, i) => ({ n: i + 1, text })), outside_words: true, cut: false }
    : null;
  const ourPost = m.postId ? ((await db.select({ text: posts.text }).from(posts).where(eq(posts.id, m.postId)).limit(1))[0]?.text ?? null) : null;
  const payload = buildReplyPayload({
    company: await companyName(db),
    today: now,
    voice: await getVoice(db),
    room: { network: network.label, limit, max: Math.max(1, limit - measure(prefix)), measure },
    ourPost,
    parent,
    mention,
  });
  const asked = await askReply(payload as typeof payload & { shape: "reply" }, by, {
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    requestId: `growth.listening.reply:${by.id}:${requestId ?? newId("rpl")}`,
    keepForRepeat: requestId !== null,
  });
  // Refused before any model call: the place under the cap is given back.
  if ("notAsked" in asked) return giveBack(db, taken).then(() => ({ error: asked.error }));
  if ("error" in asked) return asked;

  const id = newId("rpl");
  try {
    await db.transaction(async (tx) => {
      // A person's reply box holds one suggestion at a time.
      if (via === "screen" && by.kind !== "agent") await tx.delete(replies).where(ownScreenSuggestion(m.id, by.id));
      await tx.insert(replies).values({
        id,
        mentionId: m.id,
        accountId: account.id,
        text: `${prefix}${asked.text}`,
        createdBy: by.id,
        preparedByAgent: by.kind === "agent" || via === "tool",
        suggestedByAi: true,
        requestId,
        aiNotes: asked.notes,
      });
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "reply.drafted", targetType: "reply", targetId: id, meta: { network: account.network, suggested: true } });
    });
  } catch (err) {
    // The same ask, finished by another call a moment earlier: its suggestion is the one.
    const made = requestId && isUniqueViolation(err) ? await suggestionOfRequest(db, by.id, requestId, m.id) : null;
    if (made) return made;
    throw err;
  }
  return { reply: (await getReply(db, id))!, notes: asked.notes, again: false };
}

async function suggestionOfRequest(dbx: DbOrTx, byId: string, requestId: string, mentionId: string): Promise<Suggested | Refused | null> {
  const [row] = await dbx.select({ id: replies.id, notes: replies.aiNotes, mentionId: replies.mentionId }).from(replies).where(and(eq(replies.createdBy, byId), eq(replies.requestId, requestId))).limit(1);
  if (!row) return null;
  // The same id on another item is another ask, never this one's answer.
  if (row.mentionId !== mentionId) return { error: SUGGEST_REFUSE.requestOther };
  const reply = await getReply(dbx, row.id);
  return reply ? { reply, notes: row.notes, again: true } : null;
}

export async function suggestionFor(dbx: DbOrTx, viewer: User, mentionId: string, opts: { env?: Env; fetchImpl?: typeof fetch; now?: Date } = {}): Promise<{ offer: boolean; suggested: ScreenSuggestion | null }> {
  const now = opts.now ?? new Date();
  const [row] = await dbx
    .select({ id: replies.id, accountId: replies.accountId, text: replies.text, version: replies.version, notes: replies.aiNotes })
    .from(replies)
    .where(ownScreenSuggestion(mentionId, viewer.id))
    .orderBy(desc(replies.createdAt), desc(replies.id))
    .limit(1);
  const suggested = row ? { id: row.id, accountId: row.accountId, text: row.text, version: row.version, notes: row.notes } : null;
  const [m] = await dbx.select({ wordsUntil: mentions.wordsUntil, words: mentions.words }).from(mentions).where(eq(mentions.id, mentionId)).limit(1);
  const offer = !!m?.words?.trim() && m.wordsUntil > now && (await underCap(dbx, viewer.id, "reply", now)) && (await aiNotReady("best", opts)) === null;
  return { offer, suggested };
}
