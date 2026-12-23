"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf, useHeld } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { ReleasePair } from "@/components/review/ReleasePair";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { MachineLine } from "@/packages/brand/react/MachineLine";
import { toast } from "@/packages/brand/react/Toaster";
import { StateMark } from "@/components/moments/StateMark";
import { deleteReplyAction, releaseReplyAction, resolveReplyAction, sendBackReplyAction, sendDraftReplyAction, takeBackReplyAction } from "@/app/(app)/inbox/reply-actions";
import { REPLY_COPY, REPLY_STATE_WORDS } from "@/lib/listening/reply-words";
import { waitingWords } from "@/lib/outward/words";
import "./inbox.css";

/**
 * In the drawer the panel's own buttons release and send back. An answer whose arrival is not known waits for a person
 * who looked to say whether it is there.
 */

export interface AnswerItem {
  id: string;
  state: "draft" | "waiting" | "queued" | "sending" | "unknown";
  text: string;
  version: number;
  network: string;
  from: string;
  askedBy: { name: string; agent: boolean } | null;
  askedAt: string | null;
  note: string | null;
  sentBack: { by: string | null; reason: string | null } | null;
  failureDetail: string | null;
  suggestedByAi: boolean;
}

const STATE_MARK = { draft: "draft", waiting: "waiting", queued: "scheduled", sending: "sending", unknown: "failed" } as const;

export function ItemAnswers({ answers, answeredByHand, decide, inDrawer, blocked, where, reasonMax }: { answers: readonly AnswerItem[]; answeredByHand: boolean; decide: boolean; inDrawer: boolean; blocked: string | null; where: string; reasonMax: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const held = useHeld(busy);
  if (!answers.length) return null;
  const run = async (call: () => Promise<ActionState>) => {
    setBusy(true);
    try {
      const done = await answerOf(call());
      toast(done.error ?? done.notice ?? "Done.", { tone: done.error ? "danger" : "success" });
      if (!done.error) router.refresh();
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="growth-inbox-answers" aria-label={REPLY_COPY.answersTitle}>
      <h4 className="growth-inbox-answers-title">{REPLY_COPY.answersTitle}</h4>
      {answers.map((a) => (
        <article key={a.id} className="growth-inbox-answer-row" data-state={a.state}>
          <header className="growth-inbox-answer-head">
            <StateMark state={STATE_MARK[a.state]} label={a.state === "waiting" ? waitingWords(decide) : REPLY_STATE_WORDS[a.state]} />
            <span className="growth-muted">{a.from}</span>
            {a.askedBy && a.askedAt ? (
              <span className="growth-muted">
                {REPLY_COPY.asks(a.askedBy.name)}, <LocalTime at={a.askedAt} format="relative" />
              </span>
            ) : null}
          </header>
          <p className="growth-inbox-answer-words">{a.text}</p>
          {a.suggestedByAi ? <MachineLine by="The studio" compact>Written by the AI from what they wrote; read it before you send it.</MachineLine> : null}
          {a.note ? <p className="growth-inbox-answer-note">{a.note}</p> : null}
          {a.sentBack?.reason ? <p className="growth-inbox-said">{`Sent back${a.sentBack.by ? ` by ${a.sentBack.by}` : ""}: ${a.sentBack.reason}`}</p> : null}
          {a.state === "unknown" ? <p className="growth-inbox-said">{a.failureDetail ?? REPLY_COPY.notKnownLine}</p> : null}
          {a.state === "waiting" && blocked && !(decide && !inDrawer) ? <p className="growth-inbox-said growth-inbox-stop">{blocked}</p> : null}
          <div className="growth-inbox-answer-acts">
            {a.state === "draft" ? (
              <>
                <Button size="sm" variant="primary" {...held(`send ${a.id}`, () => void run(() => sendDraftReplyAction(a.id, a.version)))} disabled={busy || answeredByHand}>
                  {REPLY_COPY.sendDraft}
                </Button>
                <Button size="sm" variant="ghost" {...held(`delete ${a.id}`, () => void run(() => deleteReplyAction(a.id)))}>
                  {REPLY_COPY.deleteDraft}
                </Button>
              </>
            ) : null}
            {a.state === "waiting" ? (
              <Button size="sm" variant="ghost" {...held(`back ${a.id}`, () => void run(() => takeBackReplyAction(a.id)))}>
                {REPLY_COPY.takeBack}
              </Button>
            ) : null}
            {a.state === "unknown" ? (
              <>
                <Button size="sm" variant="secondary" {...held(`there ${a.id}`, () => void run(() => resolveReplyAction(a.id, "sent")))}>
                  {REPLY_COPY.isThere}
                </Button>
                <Button size="sm" variant="ghost" {...held(`not there ${a.id}`, () => void run(() => resolveReplyAction(a.id, "not_sent")))}>
                  {REPLY_COPY.isNotThere}
                </Button>
              </>
            ) : null}
          </div>
          {a.state === "waiting" && decide && !inDrawer ? (
            <ReleasePair
              says={REPLY_COPY.confirm(where)}
              blocked={blocked}
              release={{ shape: "input", act: releaseReplyAction.bind(null, a.id) as (input: never) => Promise<ActionState>, input: { version: a.version } }}
              sendBack={{ shape: "input", act: sendBackReplyAction.bind(null, a.id) as (input: never) => Promise<ActionState>, input: { version: a.version } }}
              reasonMax={reasonMax}
              stays="The answer goes back to a draft, and nothing is posted."
            />
          ) : null}
        </article>
      ))}
    </section>
  );
}
