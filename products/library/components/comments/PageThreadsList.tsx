"use client";
/**
 * The threads of a page drawn on the server (./PageThreads.tsx): the list, "Comment on this page", and a
 * fresh read after each write (`router.refresh()`), since no collab service speaks for such a page. A PDF's
 * threads on the version on screen (`?v=`, else the latest) are drawn on its pages instead
 * (./PdfThreads.tsx); this lists the ones on any other version.
 */
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { startThreadAction } from "@/app/(app)/p/[id]/comments/actions";
import type { LiveThread } from "@/lib/comments/live";
import { Composer } from "./Composer";
import { focusThread, said, ThreadCard, useAttemptKey } from "./ThreadCard";
import { ThreadPanel } from "./ThreadPanel";
import { useCommentViewer } from "./viewer";

/** The thread an address names (`#thread-<id>`), now and as it changes. */
export function useThreadInAddress(): string | null {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setId(/^#thread-([\w-]+)$/.exec(window.location.hash)?.[1] ?? null);
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  return id;
}

export function PageThreadsList({ pageId, threads, canComment, canModerate, latestFileVersion }: { pageId: string; threads: LiveThread[]; canComment: boolean; canModerate: boolean; latestFileVersion: number | null }) {
  const router = useRouter();
  const shown = Number(useSearchParams().get("v")) || latestFileVersion;
  const me = useCommentViewer();
  const named = useThreadInAddress();
  const [active, setActive] = useState<string | null>(null);
  const attempt = useAttemptKey();
  const scrolled = useRef<string | null>(null);
  useEffect(() => {
    if (named) setActive(named);
  }, [named]);
  useEffect(() => {
    if (!active || scrolled.current === active) return;
    scrolled.current = active;
    document.getElementById(`thread-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const here = threads.filter((t) => t.kind !== "pdf-page");
  const elsewhere = threads.filter((t) => t.kind === "pdf-page" && t.version !== shown);
  const card = (t: LiveThread) => (
    <ThreadCard key={t.id} thread={t} pageId={pageId} me={me} canComment={canComment} canModerate={canModerate} active={active === t.id} onActivate={() => setActive(t.id)} onChanged={() => router.refresh()} />
  );

  return (
    <ThreadPanel
      pageId={pageId}
      threads={here}
      me={me}
      canComment={canComment}
      canModerate={canModerate}
      active={active}
      onActivate={setActive}
      onChanged={() => router.refresh()}
      // A PDF's threads are drawn on its pages, not in this list, and still count as the page's open comments.
      openCount={threads.length}
      after={
        elsewhere.length > 0 && (
          <section className="lib-thread-group" aria-label="On another version">
            <h3 className="lib-thread-group-title">On another version</h3>
            {elsewhere.map(card)}
          </section>
        )
      }
      empty={canComment ? "Say something about this page as a whole." : "Only the people who can edit this space can comment on its pages."}
    >
      {canComment && (
        <Composer
          pageId={pageId}
          label="Comment on this page"
          placeholder="Comment on this page, or @ to mention someone"
          submitLabel="Comment"
          onSubmit={async (body) => {
            const result = await startThreadAction({ pageId, body, anchor: { kind: "page" }, idempotencyKey: attempt.key() });
            if (!said(result)) return false;
            attempt.done();
            if (result.threadId) {
              setActive(result.threadId);
              focusThread(result.threadId);
            }
            router.refresh();
            return true;
          }}
        />
      )}
    </ThreadPanel>
  );
}
