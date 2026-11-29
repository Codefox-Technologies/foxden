"use client";
/**
 * A change's review threads (design §6.7: an editor "comments on it"): comments' own
 * threads (components/comments/ThreadCard.tsx), each with its replies, resolve and mentions as anywhere else,
 * and "Comment" to start one on this change. Every write decides its right again on the server; the review
 * is drawn on the server, so it is read again after each one.
 */
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toastError } from "@/packages/brand/react/Toaster";
import { startReviewThreadAction } from "@/app/(app)/p/[id]/proposals/actions";
import { Composer } from "@/components/comments/Composer";
import { focusThread, said, ThreadCard, useAttemptKey } from "@/components/comments/ThreadCard";
import { useCommentViewer } from "@/components/comments/viewer";
import type { LiveThread } from "@/lib/comments/live";
import styles from "./proposals.module.css";

export function ReviewThreads({
  pageId,
  proposalId,
  change,
  label,
  threads,
  canComment,
  canModerate,
}: {
  pageId: string;
  proposalId: string;
  /** The change's number, or null for the suggestion as a whole. */
  change: number | null;
  /** What a new thread is on, for the field's name: "change 3". */
  label: string;
  threads: LiveThread[];
  canComment: boolean;
  canModerate: boolean;
}) {
  const router = useRouter();
  const me = useCommentViewer();
  const attempt = useAttemptKey();
  const [writing, setWriting] = useState(false);
  if (threads.length === 0 && !canComment) return null;
  return (
    <div className={styles.threads}>
      {threads.map((t) => (
        <ThreadCard key={t.id} thread={t} pageId={pageId} me={me} canComment={canComment} canModerate={canModerate} onChanged={() => router.refresh()} />
      ))}
      {canComment &&
        (writing ? (
          <Composer
            pageId={pageId}
            label={`Comment on ${label}`}
            placeholder="Comment, or @ to mention someone"
            submitLabel="Comment"
            autoFocus
            onCancel={() => setWriting(false)}
            onSubmit={async (body) => {
              let r;
              try {
                r = await startReviewThreadAction({ pageId, proposalId, change, body, idempotencyKey: attempt.key() });
              } catch (error) {
                toastError("Your comment was not posted", error);
                return false;
              }
              const ok = said(r);
              if (ok) {
                attempt.done();
                setWriting(false);
                router.refresh();
                if (r.threadId) focusThread(r.threadId);
              }
              return ok;
            }}
          />
        ) : (
          <div className={styles.actions}>
            <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => setWriting(true)} aria-label={`Comment on ${label}`}>
              Comment
            </button>
          </div>
        ))}
    </div>
  );
}
