"use client";
/**
 * A PDF's threads on its pages (design §6.8): the PDF drawn as ./../files/PdfPages.tsx draws it, each page's
 * threads under it, and "Comment on page n" in its page bar for the page you are on (on a phone, whose bar has
 * no room for it, a button above the pages does the same). A thread belongs to
 * one page of one file version, this one (`version`): a later version shows its own, and lists these under
 * "On another version" (./PageThreads.tsx), never carried over by page number.
 */
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { startThreadAction } from "@/app/(app)/p/[id]/comments/actions";
import type { LiveThread } from "@/lib/comments/live";
import { Composer } from "./Composer";
import { focusThread, said, ThreadCard, useAttemptKey } from "./ThreadCard";
import { useThreadInAddress } from "./PageThreadsList";
import { useCommentViewer } from "./viewer";

const PdfPages = dynamic(() => import("@/components/files/PdfPages").then((m) => m.PdfPages), { ssr: false });

export interface PdfThreadsProps {
  src: string;
  title: string;
  pageId: string;
  /** The file version on screen: its threads, and where a new one goes. */
  version: number;
  threads: LiveThread[];
  canComment: boolean;
  canModerate: boolean;
}

export function PdfThreads({ src, title, pageId, version, threads, canComment, canModerate }: PdfThreadsProps) {
  const router = useRouter();
  const me = useCommentViewer();
  const named = useThreadInAddress();
  const [active, setActive] = useState<string | null>(null);
  const [writing, setWriting] = useState<number | null>(null);
  const attempt = useAttemptKey();
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (named) setActive(named);
  }, [named]);
  // A thread named by the address is brought into view once its page is laid out.
  useEffect(() => {
    if (!active || seen.current === active) return;
    let tries = 0;
    const look = () => {
      const card = document.getElementById(`thread-${active}`);
      if (card) {
        seen.current = active;
        card.scrollIntoView({ block: "center" });
      } else if (tries++ < 40) setTimeout(look, 150);
    };
    look();
  }, [active]);

  const onPage = (n: number) => threads.filter((t) => t.pdfPage === n);
  // The page you are on, as the page bar last drew it: a phone's Comment, outside the bar, reads it when pressed.
  const current = useRef(1);

  return (
    <>
      {canComment && (
        // A phone's page bar has no room for one more control: Comment sits above the pages there.
        <div className="lib-pdf-comment-row">
          <button type="button" className="fx-btn fx-btn-sm" onClick={() => setWriting(current.current)}>
            Comment on the page you are on
          </button>
        </div>
      )}
      <PdfPages
        src={src}
        title={title}
        pageAside={(n) => {
          const here = onPage(n);
          if (here.length === 0 && writing !== n) return null;
          return (
            <div className="lib-pdf-threads" role="region" aria-label={`Comments on page ${n}`}>
              {here.map((t) => (
                <ThreadCard key={t.id} thread={t} pageId={pageId} me={me} canComment={canComment} canModerate={canModerate} showPlace={false} active={active === t.id} onActivate={() => setActive(t.id)} onChanged={() => router.refresh()} />
              ))}
              {writing === n && (
                <section className="lib-thread lib-thread-draft" aria-label={`New comment on page ${n}`} data-active="">
                  <Composer
                    pageId={pageId}
                    label={`Comment on page ${n}`}
                    placeholder="Comment, or @ to mention someone"
                    submitLabel="Comment"
                    autoFocus
                    onCancel={() => setWriting(null)}
                    onSubmit={async (body) => {
                      const result = await startThreadAction({ pageId, body, anchor: { kind: "pdf-page", version, pdfPage: n }, idempotencyKey: attempt.key() });
                      if (!said(result)) return false;
                      attempt.done();
                      setWriting(null);
                      if (result.threadId) {
                        setActive(result.threadId);
                        focusThread(result.threadId);
                      }
                      router.refresh();
                      return true;
                    }}
                  />
                </section>
              )}
            </div>
          );
        }}
        barItems={
          canComment
            ? (page) => {
                current.current = page;
                return (
                  <>
                    <span className="lib-pdf-rule lib-pdf-comment-rule" aria-hidden />
                    <button type="button" className="fx-btn fx-btn-ghost lib-pdf-comment" aria-label={`Comment on page ${page}`} onClick={() => setWriting(page)}>
                      Comment
                    </button>
                  </>
                );
              }
            : undefined
        }
      />
    </>
  );
}
