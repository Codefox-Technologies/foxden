"use client";

import { useTransition } from "react";
import type { FollowupPoint } from "@/lib/db/schema";
import { Person } from "@/packages/brand/react/Avatar";
import { Field } from "@/packages/brand/react/Form";
import { Textarea } from "@/packages/brand/react/inputs";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { discardFollowupAction, requestFollowupAction, sendDraftAnswerAction } from "@/app/(app)/rooms/[id]/followup-actions";
import { markAnsweredAction, replyAction } from "@/app/(app)/rooms/[id]/question-actions";
import { FollowupSources } from "@/components/brain/FollowupSources";
import { caught } from "./failed";
import styles from "./rooms.module.css";

/**
 * The box names who the reply goes to, and that nobody else in the room sees it. A question answered some
 * other way is marked answered with nothing sent. A drafted answer is only ever sent by the person.
 */
export function QuestionReply({
  roomId,
  question,
  manage,
  draft,
  canDraft = false,
  mail = false,
}: {
  roomId: string;
  question: { id: string; body: string; on: string; part: string | null; from: { name: string; email: string } };
  manage: boolean;
  draft?: { id: string; text: string; points: FollowupPoint[] };
  canDraft?: boolean;
  mail?: boolean;
}) {
  const [busy, start] = useTransition();
  const where = question.part ? `${question.on} › ${/^\d+$/.test(question.part) ? `page ${question.part}` : question.part}` : question.on;
  const say = (done: { error?: string; notice?: string } | null, failed: string, fallback: string): void => {
    if (!done) return;
    if (done.error) toastError(failed, new Error(done.error));
    else toast(done.notice ?? fallback, { tone: "success" });
  };
  return (
    <li className={styles.question} id={`q-${question.id}`}>
      <Person name={question.from.name} detail={`${question.from.email} · on ${where}`} />
      <p className={styles.questionBody}>{question.body}</p>
      {manage && (
        <form
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            start(async () => {
              const done = await caught("The answer was not sent", draft ? sendDraftAnswerAction(roomId, draft.id, question.from.name, {}, form) : replyAction(roomId, question.id, question.from.name, {}, form));
              say(done, "The answer was not sent", "Sent.");
            });
          }}
        >
          <Field
            label={`Answer ${question.from.name}`}
            hint={`${draft ? "Drafted by the brain from the room's items, as they were shown to them: check every line and change what you like. " : ""}Only ${question.from.name} sees your answer.${mail ? " It is emailed to them too." : " It shows to them in the room."}`}
          >
            <Textarea key={draft?.id ?? "none"} name="reply" required rows={draft ? 6 : 2} autoGrow maxRows={16} maxLength={4000} defaultValue={draft?.text} />
          </Field>
          {draft && <FollowupSources points={draft.points} />}
          <div className={styles.formActions}>
            <button type="submit" className="fx-btn fx-btn-primary fx-btn-sm" disabled={busy}>
              Send the answer
            </button>
            {draft ? (
              <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" disabled={busy} onClick={() => start(async () => say(await caught("The draft was not discarded", discardFollowupAction(roomId, draft.id)), "The draft was not discarded", "Draft discarded."))}>
                Discard the draft
              </button>
            ) : (
              canDraft && (
                <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" disabled={busy} onClick={() => start(async () => say(await caught("No draft was made", requestFollowupAction(roomId, { questionId: question.id })), "No draft was made", "Drafted."))}>
                  Draft an answer
                </button>
              )
            )}
            <button
              type="button"
              className="fx-btn fx-btn-ghost fx-btn-sm"
              disabled={busy}
              onClick={() =>
                start(async () => {
                  const done = await caught("That did not change", markAnsweredAction(roomId, question.id, true));
                  if (!done) return;
                  if (done.error) toastError("That did not change", new Error(done.error));
                  else toast(done.notice ?? "Marked answered.", { tone: "success" });
                })
              }
            >
              Mark answered
            </button>
          </div>
        </form>
      )}
    </li>
  );
}
