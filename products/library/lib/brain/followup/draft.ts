/**
 * Drafting a follow-up (B5): the brain's job for one reader of one room, as its agent identity, through
 * B1's one door to the model and its run log.
 *
 * 1. **Only where it may:** follow-up drafts on for the organisation and the room's space, AI on, an identity to act
 *    as, and that identity able to see the room (`roomFor`: the room's space is one whose pages it may edit, as
 *    `room_activity` asks of any agent). A revoked reader, a preview link and a deleted room never get one.
 * 2. **From the room's own items, as this reader was shown them** (lib/brain/context.ts `buildRoomPayload`): each
 *    item's published version through the room's boundary, never a newer one, never another room's or another
 *    reader's. What the reader read (Library's own counts) and their open questions go with it, marked as data.
 * 3. **Every point cited.** The model answers points, each quoting the words of a numbered item that support it; a
 *    quote not found word for word in that item is a point dropped (`locate`, as Ask checks its claims). Each citation
 *    keeps the room item, the page and the version the room showed, so it resolves to exactly what the reader saw.
 * 4. **A draft, never a send.** It is kept in `brain_followups`, readable only by the room's people, and the owner is
 *    told (`room.followup`). Library sends nothing: a person sends it (lib/brain/followup/outcome.ts) or discards it.
 *
 * Capped per run: the model call and the draft are a step each (lib/brain/runs.ts).
 */
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { formatDuration } from "@codefox/shared/format";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { locate } from "@/lib/ask/cite";
import { env, type Env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { brainFollowups, invitees, roomQuestions, visits, type FollowupPoint, type FollowupTrigger } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { notify } from "@/lib/notifications/notify";
import { roomById, roomFor, type RoomRow } from "@/lib/rooms/rooms";
import { isPreview } from "@/lib/rooms/visits/alerts";
import { HOME_KEY, REACHED_SECONDS } from "@/lib/rooms/visits/track";
import { itemTitles, where } from "@/lib/rooms/visits/words";
import { brainModel, type BrainSchema } from "../ai";
import { buildRoomPayload, type RoomPassage } from "../context";
import { brainIdentity, type IdentityDeps } from "../identity";
import { beginRun, finishRun, nextStep, recordItem, RunStopped } from "../runs";
import { followupOptions, orgSwitch, whyOff, type OffReason } from "../settings";
import { inQuietPeriod, finishedRoom, secondsRead, shownItems } from "./trigger";

/** The longest draft: what the room's answer takes (0045's `MAX_REPLY`). */
export const MAX_DRAFT = 4000;
const MAX_POINTS = 12;
const MAX_CITATIONS = 5;
const MAX_POINT_CHARS = 1500;

export interface FollowupDeps extends IdentityDeps {
  env?: Env;
  fetchImpl?: typeof fetch;
  now?: Date;
}

/** What to draft for: the job's cause, or a room person asking (for one question, or for the reader). */
export interface FollowupJob {
  organisationId: string;
  roomId: string;
  inviteeId: string;
  trigger: FollowupTrigger;
  questionId?: string;
  visitId?: string;
  /** A person's ask: its own slot, so each ask is its own run. */
  slot?: string;
}

export type SkipReason = OffReason | "no-room" | "revoked" | "preview" | "identity" | "narrowed" | "answered" | "not-finished" | "nothing-read" | "quiet" | "ran";

export type DraftOutcome =
  | { status: "drafted"; followupId: string; runId: string }
  | { status: "waiting"; followupId: string }
  | { status: "skipped"; why: SkipReason }
  | { status: "stopped"; runId: string; reason: string };

/** What each reason not to draft means, in words a screen or a tool can say. */
export const SKIP_WORDS: Record<Exclude<SkipReason, OffReason>, string> = {
  "no-room": "That room is not there any more.",
  revoked: "That reader's link was revoked.",
  preview: "A preview link is the room's own look, so nothing is drafted for it.",
  identity: "The brain has no agent to act as yet: a manager names one in Settings, Brain.",
  narrowed: "The brain cannot see this room: it needs to edit pages in the room's space, as any agent does to read a room's activity. A manager of the space can add it as a member.",
  answered: "That question is answered already.",
  "not-finished": "The reader has not read every item yet.",
  "nothing-read": "That reader has not read anything in the room yet.",
  quiet: "A draft for this reader was made recently.",
  ran: "That was drafted already.",
};

export const FOLLOWUP_SCHEMA: BrainSchema = {
  name: "followup",
  schema: {
    type: "object",
    properties: {
      opening: { type: "string" },
      points: {
        type: "array",
        items: {
          type: "object",
          properties: {
            text: { type: "string" },
            question: { type: "integer" },
            citations: {
              type: "array",
              items: { type: "object", properties: { page: { type: "integer" }, quote: { type: "string" } }, required: ["page", "quote"], additionalProperties: false },
            },
          },
          required: ["text", "question", "citations"],
          additionalProperties: false,
        },
      },
      closing: { type: "string" },
    },
    required: ["opening", "points", "closing"],
    additionalProperties: false,
  },
};

/** What the model is asked. Library's own words: nothing here comes from a page, a reader or a person's setting. */
export const INSTRUCTIONS =
  "You draft a short reply that a person at an organisation will check, change and send to someone outside it who has been reading a room: " +
  "documents the organisation shared with them. You are given what the reader read (<reading>), their questions to answer (<question>, numbered) " +
  "and the room's items as the room showed them to this reader (<page>, numbered). Use nothing else, and nothing you know from elsewhere.\n\n" +
  "Answer with an opening, points and a closing. The opening greets the reader by first name in a sentence or two and states no fact a page would have to support. " +
  "Each point is a short paragraph: it answers one question (question: its number) or, with question 0, recalls something worth their attention in what they read most. " +
  "Each point's citations quote the exact words that support it, copied character for character from the page they name by number: a sentence or a phrase, never a whole page. " +
  "Leave out any point no page supports. In the closing, say plainly which questions the pages do not answer and that the sender will come back on them, never guessing; " +
  "suggest one next step, such as an item they have not opened yet, by its title; end without signing a name. " +
  "Never mention any other client, reader or room. Write plainly, in the language of the reader's questions, or of the pages when there are none.";

interface RawReply {
  opening: string;
  points: Array<{ text: string; question: number; citations: Array<{ page: number; quote: string }> }>;
  closing: string;
}

/** The model's reply as asked for, or null when it is not that shape. */
export function readReply(raw: string): RawReply | null {
  try {
    const r = JSON.parse(raw) as Partial<RawReply>;
    if (typeof r.opening !== "string" || typeof r.closing !== "string" || !Array.isArray(r.points)) return null;
    const points = r.points.filter(
      (p): p is RawReply["points"][number] =>
        !!p && typeof p.text === "string" && typeof p.question === "number" && Array.isArray(p.citations) && p.citations.every((c) => !!c && typeof c.page === "number" && typeof c.quote === "string"),
    );
    return { opening: r.opening, points, closing: r.closing };
  } catch {
    return null;
  }
}

/** The points that hold up against the items sent: every quote found word for word, each citation the version shown. */
export function checkPoints(raw: RawReply["points"], passages: RoomPassage[], questions: Array<{ n: number; id: string }>): FollowupPoint[] {
  const byNumber = new Map(passages.map((p) => [p.n, p]));
  const kept: FollowupPoint[] = [];
  for (const point of raw.slice(0, MAX_POINTS)) {
    const text = point.text.trim().slice(0, MAX_POINT_CHARS);
    if (!text || !point.citations.length) continue;
    const citations: FollowupPoint["citations"] = [];
    for (const c of point.citations.slice(0, MAX_CITATIONS)) {
      const passage = byNumber.get(c.page);
      const quote = passage ? locate(passage.text, c.quote) : null;
      if (!passage || !quote) break;
      citations.push({ itemId: passage.itemId, item: passage.item, pageId: passage.page.id, title: passage.page.title, kind: passage.page.kind, versionId: passage.versionId, version: passage.version, quote });
    }
    if (citations.length !== Math.min(point.citations.length, MAX_CITATIONS)) continue;
    kept.push({ text, questionId: questions.find((q) => q.n === point.question)?.id ?? null, citations });
  }
  return kept;
}

/** The draft's text: the opening, the points that held up and the closing, within the room's answer's length. */
export function compose(opening: string, points: FollowupPoint[], closing: string): { body: string; points: FollowupPoint[] } {
  const head = opening.trim();
  const tail = closing.trim();
  let body = [head, tail].filter(Boolean).join("\n\n");
  const kept: FollowupPoint[] = [];
  for (const p of points) {
    const next = [head, ...kept.map((k) => k.text), p.text, tail].filter(Boolean).join("\n\n");
    if (next.length > MAX_DRAFT) break;
    kept.push(p);
    body = next;
  }
  return { body: body.slice(0, MAX_DRAFT), points: kept };
}

/** Library's own lines about what the reader read: their first name, time per item, and what they have not opened. */
async function readingLines(db: Db, room: RoomRow, invitee: { id: string; name: string; email: string }): Promise<string[]> {
  const read = await secondsRead(db, room, invitee.id);
  const shown = await shownItems(db, room, invitee);
  const titles = new Map(shown.map((i) => [i.id, i.title]));
  const lines = [`Reader's first name: ${invitee.name.trim().split(/\s+/)[0] ?? invitee.name}`];
  const most = [...read.entries()].filter(([key, s]) => s > 0 && titles.has(key)).sort((a, b) => b[1] - a[1]);
  for (const [key, s] of most) lines.push(`Read ${titles.get(key)} for ${formatDuration(s)}`);
  const unopened = shown.filter((i) => (read.get(i.id) ?? 0) < REACHED_SECONDS).map((i) => i.title);
  lines.push(unopened.length ? `Not opened yet: ${unopened.join("; ")}` : "Every item opened.");
  return lines;
}

const skipped = (why: SkipReason): DraftOutcome => ({ status: "skipped", why });

/** Drafts the follow-up a job or a person asks for, or says why not. */
export async function draftFollowup(db: Db, job: FollowupJob, deps: FollowupDeps = {}): Promise<DraftOutcome> {
  const e = deps.env ?? env();
  const now = deps.now ?? new Date();
  const asked = job.trigger === "asked";
  const room = await roomById(db, job.roomId);
  if (!room || room.organisationId !== job.organisationId || room.deletedAt) return skipped("no-room");
  const [invitee] = await db.select().from(invitees).where(and(eq(invitees.organisationId, room.organisationId), eq(invitees.roomId, room.id), eq(invitees.id, job.inviteeId)));
  if (!invitee || invitee.revokedAt) return skipped("revoked");
  if (isPreview(invitee)) return skipped("preview");
  const off = await whyOff(db, room.organisationId, "followup", room.spaceId, e);
  if (off) return skipped(off);
  const identity = await brainIdentity(db, room.organisationId, { env: e, decide: deps.decide });
  if (!identity.ok) return skipped("identity");
  if (!(await roomFor(db, identity.viewer, room.id))) return skipped("narrowed");
  const settings = await orgSwitch(db, room.organisationId, "followup");
  const options = followupOptions(settings.options);

  // What it answers and what it is drawn from.
  let questions: Array<typeof roomQuestions.$inferSelect>;
  let visitId: string | null = null;
  let questionId: string | null = null;
  if (job.questionId) {
    const [q] = await db.select().from(roomQuestions).where(and(eq(roomQuestions.id, job.questionId), eq(roomQuestions.roomId, room.id), eq(roomQuestions.inviteeId, invitee.id)));
    if (!q) return skipped("no-room");
    if (q.answeredAt) return skipped("answered");
    const [waiting] = await db.select({ id: brainFollowups.id }).from(brainFollowups).where(and(eq(brainFollowups.questionId, q.id), eq(brainFollowups.state, "draft")));
    if (waiting) return asked ? { status: "waiting", followupId: waiting.id } : skipped("ran");
    questions = [q];
    questionId = q.id;
    visitId = q.visitId;
  } else {
    if (job.trigger === "finished") {
      const [v] = await db.select().from(visits).where(and(eq(visits.id, job.visitId ?? ""), eq(visits.roomId, room.id), eq(visits.inviteeId, invitee.id)));
      if (!v?.endedAt || !v.openedAt || !(await finishedRoom(db, room, invitee))) return skipped("not-finished");
      visitId = v.id;
    } else {
      const [waiting] = await db
        .select({ id: brainFollowups.id })
        .from(brainFollowups)
        .where(and(eq(brainFollowups.roomId, room.id), eq(brainFollowups.inviteeId, invitee.id), isNull(brainFollowups.questionId), eq(brainFollowups.state, "draft")));
      if (waiting) return { status: "waiting", followupId: waiting.id };
      const [v] = await db.select({ id: visits.id }).from(visits).where(and(eq(visits.roomId, room.id), eq(visits.inviteeId, invitee.id), isNotNull(visits.openedAt))).orderBy(desc(visits.startedAt)).limit(1);
      if (!v) return skipped("nothing-read");
      visitId = v.id;
    }
    // The reader's open questions that no draft waits on already.
    const rows = await db
      .select({ q: roomQuestions })
      .from(roomQuestions)
      .leftJoin(brainFollowups, and(eq(brainFollowups.questionId, roomQuestions.id), eq(brainFollowups.state, "draft")))
      .where(and(eq(roomQuestions.organisationId, room.organisationId), eq(roomQuestions.roomId, room.id), eq(roomQuestions.inviteeId, invitee.id), isNull(roomQuestions.answeredAt), isNull(brainFollowups.id)))
      .orderBy(roomQuestions.createdAt);
    questions = rows.map((r) => r.q);
  }
  if (!asked && (await inQuietPeriod(db, invitee.id, options.quietHours, now))) return skipped("quiet");

  const slot = asked ? `asked:${job.slot ?? newId("bfu")}` : questionId ? `question:${questionId}` : `finished:${visitId}`;
  const run = await beginRun(db, { organisationId: room.organisationId, capability: "followup", slot: slot.slice(0, 300), actorId: identity.userId, spaceId: room.spaceId, cap: settings.cap });
  if (!run) return skipped("ran");
  try {
    const keys = [...new Set(questions.map((q) => q.itemKey))];
    const titles = await itemTitles(db, room.organisationId, keys);
    const numbered = questions.map((q, i) => ({ n: i + 1, id: q.id, body: q.body, on: where(titles.get(q.itemKey) ?? (q.itemKey === HOME_KEY ? "the room's home" : "an item"), q.part) }));
    const { payload, passages } = await buildRoomPayload(db, run, identity.viewer, {
      tier: "best",
      instructions: INSTRUCTIONS,
      room,
      reader: { id: invitee.id, email: invitee.email },
      questions: numbered,
      reading: await readingLines(db, room, invitee),
      // A draft of MAX_DRAFT characters with its quotes comes to about 2,500 tokens; the rest is room for thinking.
      maxTokens: 4000,
    });
    if (!passages.length) {
      await finishRun(db, run, "stopped", "nothing-shown");
      return { status: "stopped", runId: run.id, reason: "nothing-shown" };
    }
    const reply = readReply(await brainModel(db, run, { env: e, fetchImpl: deps.fetchImpl }).complete(payload, { schema: FOLLOWUP_SCHEMA }));
    if (!reply) {
      await finishRun(db, run, "stopped", "unreadable-reply");
      return { status: "stopped", runId: run.id, reason: "unreadable-reply" };
    }
    const { body, points } = compose(reply.opening, checkPoints(reply.points, passages, numbered), reply.closing);
    if (!body) {
      await finishRun(db, run, "stopped", "nothing-to-say");
      return { status: "stopped", runId: run.id, reason: "nothing-to-say" };
    }
    await nextStep(db, run);
    const id = newId("bfu");
    const answers = [...new Set(points.map((p) => p.questionId).filter((q): q is string => !!q))];
    await db.transaction(async (tx) => {
      await tx.insert(brainFollowups).values({ id, organisationId: room.organisationId, roomId: room.id, inviteeId: invitee.id, trigger: job.trigger, questionId, visitId, runId: run.id, draft: body, points, answers, createdAt: now });
      await recordItem(tx, run, { kind: "draft", spaceId: room.spaceId, content: body });
      await notify(tx, [
        {
          organisationId: room.organisationId,
          userId: room.ownerId,
          kind: "room.followup",
          title: questionId ? `An answer for ${invitee.name} is drafted in ${room.name}` : `A follow-up for ${invitee.name} is drafted in ${room.name}`,
          body: "Check it, change what you like and send it yourself: Vulpes never sends a draft.",
          href: `/rooms/${room.id}/activity#${questionId ? `q-${questionId}` : `fu-${id}`}`,
          actorName: invitee.name,
          context: room.name,
          roomId: room.id,
          questionId: questionId ?? undefined,
          dedupeKey: `followup:${id}`,
          at: now,
        },
      ]);
    });
    await finishRun(db, run, "done");
    return { status: "drafted", followupId: id, runId: run.id };
  } catch (err) {
    if (err instanceof RunStopped) {
      await finishRun(db, run, "stopped", err.reason);
      return { status: "stopped", runId: run.id, reason: err.reason };
    }
    // A draft for the same question made meanwhile by another run: that one stands.
    if (isUniqueViolation(err)) {
      await finishRun(db, run, "stopped", "already-drafted");
      return { status: "stopped", runId: run.id, reason: "already-drafted" };
    }
    await finishRun(db, run, "failed", "error");
    throw err;
  }
}

