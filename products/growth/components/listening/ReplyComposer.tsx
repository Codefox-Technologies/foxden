"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { answerOf } from "@/components/shell/answers";
import { Composer } from "@/packages/brand/react/Composer";
import { Button } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { MachineLine } from "@/packages/brand/react/MachineLine";
import { Picker } from "@/packages/brand/react/Picker";
import { toast } from "@/packages/brand/react/Toaster";
import { addInboxNoteAction } from "@/app/(app)/inbox/actions";
import { deleteReplyAction, replyToItemAction } from "@/app/(app)/inbox/reply-actions";
import { sendSuggestedReplyAction, suggestReplyAction } from "@/app/(app)/inbox/studio-actions";
import { SUGGEST_COPY } from "@/lib/listening/idea-words";
import { replyLimitsFor } from "@/lib/listening/reply-limits";
import { REPLY_COPY, REPLY_FINDINGS } from "@/lib/listening/reply-words";
import type { ScreenSuggestion } from "@/lib/listening/suggest";
import { NETWORKS } from "@/lib/social/networks";
import type { NetworkId } from "@/lib/social/networks/types";
import { placeholdersIn } from "@/lib/studio/placeholders";
import "./inbox.css";
import "./ideas.css";

/**
 * Counted the way the answer's network counts (Bluesky's graphemes, Mastodon's 23 for an address). Reply
 * sends now when this person may answer as the company; else it waits for a person who may. Suggest a
 * reply is drawn only while the studio's drafter would serve and the person is under its cap; nothing is
 * sent by asking.
 */

export interface ReplyAccount {
  id: string;
  network: NetworkId;
  handle: string;
  displayName: string;
  limits: Record<string, unknown>;
}

export function ReplyComposer({
  itemId,
  accounts,
  right,
  stranger,
  prefill,
  viewerId,
  suggest = { offer: false, suggested: null },
}: {
  itemId: string;
  accounts: readonly ReplyAccount[];
  right: "send" | "ask";
  stranger: boolean;
  prefill: Record<string, string>;
  viewerId: string;
  suggest?: { offer: boolean; suggested: ScreenSuggestion | null };
}) {
  const router = useRouter();
  const suggested = suggest.suggested;
  const [accountId, setAccountId] = useState(accounts.find((a) => a.id === suggested?.accountId)?.id ?? accounts[0]?.id ?? "");
  // What the box starts with, so a [placeholder] in a suggestion is said before anyone types.
  const [text, setText] = useState(suggested?.text ?? "");
  const [asking, setAsking] = useState(false);
  const account = accounts.find((a) => a.id === accountId) ?? accounts[0]!;
  const network = NETWORKS[account.network];
  const { max } = replyLimitsFor(account);
  const measure = useMemo(() => (t: string) => network.measure(t, account), [network, account]);
  const left = placeholdersIn(text);
  const as = REPLY_COPY.replyingAs(account.displayName || account.handle, network.label);
  const ask = async () => {
    setAsking(true);
    try {
      // One id per press: the same ask sent again (a double press) finds the first's suggestion.
      const done = await answerOf(suggestReplyAction(itemId, { accountId: account.id, requestId: crypto.randomUUID() }));
      toast(done.error ?? done.notice ?? SUGGEST_COPY.done, { tone: done.error ? "danger" : "success" });
      if (!done.error) router.refresh();
    } finally {
      setAsking(false);
    }
  };
  const clear = async (id: string) => {
    const done = await answerOf(deleteReplyAction(id));
    toast(done.error ?? SUGGEST_COPY.cleared, { tone: done.error ? "danger" : "success" });
    if (!done.error) router.refresh();
  };
  return (
    <section className="growth-inbox-answer" aria-label={REPLY_COPY.composerLabel}>
      {accounts.length > 1 || suggest.offer ? (
        <div className="growth-inbox-answer-from">
          {accounts.length > 1 ? null : <h4 className="growth-inbox-answer-title">Your answer</h4>}
          {accounts.length > 1 ? (
            <>
              <span className="growth-muted">{REPLY_COPY.from}</span>
              <Picker aria-label={REPLY_COPY.from} value={accountId} options={accounts.map((a) => ({ value: a.id, label: `${a.displayName || a.handle} (${a.handle})` }))} onValueChange={(v) => v && setAccountId(v)} />
            </>
          ) : null}
          {suggest.offer ? (
            <Button className="growth-inbox-suggest" variant="ghost" size="sm" loading={asking} onClick={() => void ask()}>
              <Icon name="sparkles" size={14} /> {asking ? SUGGEST_COPY.busy : SUGGEST_COPY.button}
            </Button>
          ) : null}
        </div>
      ) : null}
      {stranger ? <p className="growth-inbox-said">{REPLY_COPY.strangerLine}</p> : null}
      <Composer
        key={account.id}
        name="reply"
        label={REPLY_COPY.composerLabel}
        placeholder={REPLY_COPY.placeholder}
        replyingAs={as}
        allowNotes
        attachments={false}
        draftKey={`growth:inbox:${viewerId}:${itemId}:${account.id}${suggested ? `:${suggested.id}` : ""}`}
        defaultValue={suggested?.text ?? prefill[account.id] ?? ""}
        onValueChange={setText}
        measure={measure}
        max={max}
        audience={
          <>
            <Icon name={right === "send" ? "eye" : "clock"} size={14} />
            {right === "send" ? `Goes now, in public, as ${as}.` : "Waits for a person who may answer as the company."}
          </>
        }
        onSubmit={async ({ text: words, mode }) => {
          if (mode === "note") {
            const done = await answerOf(addInboxNoteAction(itemId, words));
            if (done.error) throw new Error(done.error);
            toast(done.notice ?? "Noted.", { tone: "success" });
            router.refresh();
            return;
          }
          if (left.length) throw new Error(REPLY_FINDINGS.placeholders(left));
          const done = suggested ? await answerOf(sendSuggestedReplyAction(suggested.id, { text: words, accountId: account.id })) : await answerOf(replyToItemAction(itemId, { text: words, accountId: account.id }));
          if (done.error) throw new Error(done.error);
          toast(done.notice ?? REPLY_COPY.sentToast, { tone: "success" });
          router.refresh();
        }}
      />
      {suggested ? (
        <div className="growth-inbox-suggested">
          <MachineLine by={SUGGEST_COPY.by} compact>
            {SUGGEST_COPY.line}
          </MachineLine>
          {suggested.notes.map((n) => (
            <p key={n} className="growth-inbox-said">
              {n}
            </p>
          ))}
          <Button variant="ghost" size="sm" onClick={() => void clear(suggested.id)}>
            {SUGGEST_COPY.clear}
          </Button>
        </div>
      ) : null}
      {left.length ? <p className="growth-inbox-said growth-inbox-stop">{REPLY_FINDINGS.placeholders(left)}</p> : null}
    </section>
  );
}
