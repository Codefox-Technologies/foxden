import "@/components/listening/inbox.css";
import { headlineStays } from "@/lib/listening/keeping";
import { Icon } from "@/packages/brand/react/icons";
import { ReadOnlyNote } from "@/packages/brand/react/Notice";
import { releaseReplyAction, sendBackReplyAction } from "@/app/(app)/inbox/reply-actions";
import { HEAD } from "@/lib/brand/head";
import { getListeningSettings } from "@/lib/listening/settings";
import { answerData } from "@/lib/listening/replies";
import { REPLY_SEND_BACK_MAX } from "@/lib/listening/reply-limits";
import { REPLY_COPY } from "@/lib/listening/reply-words";
import { ReviewBody } from "../ReviewBody";
import type { Call } from "../types";
import type { AreaReviews } from "./index";

/** A person who may answer as the company releases it or sends it back. */

const input = (act: (input: never) => Promise<unknown>, value: Record<string, unknown>): Call => ({ shape: "input", act: act as Extract<Call, { shape: "input" }>["act"], input: value });

export const listeningReviews: AreaReviews = {
  reply: async (db, user, item) => {
    const { getReply } = await import("@/lib/listening/replies");
    const reply = await getReply(db, item.id);
    if (!reply || reply.state !== "waiting") return null;
    const answer = await answerData(db, user, reply.mentionId);
    const waiting = answer?.waiting;
    if (!waiting) return null;
    const { mentions } = await import("@/lib/db/schema");
    const { eq } = await import("drizzle-orm");
    const [row] = await db.select({ words: mentions.words, title: mentions.title, source: mentions.source, wordsUntil: mentions.wordsUntil }).from(mentions).where(eq(mentions.id, reply.mentionId)).limit(1);
    // As the inbox reads it: past its keeping time nothing (a story's headline stays), whatever the sweep
    // has done.
    const kept = !!row && row.wordsUntil.getTime() > Date.now();
    const m = row ? { words: kept ? row.words : null, title: kept || headlineStays(row.source) ? row.title : null } : null;
    const managers = (await getListeningSettings(db)).answerBy === "managers";
    return {
      body: (
        <ReviewBody item={item} asks="asks to send this answer" facts={<>
            <li>
              <Icon name="globe" size={14} />
              {waiting.where}
            </li></>} thing={<>{m?.words || m?.title ? (
              <blockquote className="growth-review-quote">
                <span className="growth-muted">What they wrote</span>
                <p>{m.words ?? m.title}</p>
              </blockquote>
            ) : null}
            <div className="growth-review-quote">
              <span className="growth-muted">The answer</span>
              <p>{reply.text}</p>
            </div></>} />
      ),
      decision: waiting.decide
        ? {
            confirm: REPLY_COPY.confirm(waiting.where),
            blocked: waiting.blocked,
            release: input(releaseReplyAction.bind(null, reply.id), { version: reply.version }),
            done: { words: REPLY_COPY.released },
            sendBack: input(sendBackReplyAction.bind(null, reply.id), { version: reply.version }),
            sendBackDone: REPLY_COPY.sentBack(item.askedBy?.name ?? "the asker"),
            reason: true,
            reasonMax: REPLY_SEND_BACK_MAX,
          }
        : null,
      readOnly: waiting.decide ? null : <ReadOnlyNote title={`Waiting for ${managers ? `a person who can manage ${HEAD.place}` : "a person"}`}>{`${REPLY_COPY.decider(managers)}.`}</ReadOnlyNote>,
    };
  },
};
