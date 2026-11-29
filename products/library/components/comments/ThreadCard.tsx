"use client";
/**
 * One thread (design §6.8): its passage (or where it was, when it is no longer in the page), its comments
 * with their faces, a reply, and Resolve or Reopen. A comment's author edits or deletes it from its menu,
 * and a delete is asked first (`useConfirm`). Each write goes through the page's comment actions, which
 * decide the right again; a refusal is said in a toast, and so is a mention that told nobody.
 */
import Link from "next/link";
import { useRef, useState } from "react";
import { formatDateTime, formatRelativeTime } from "@codefox/shared/format";
import { deleteCommentAction, editCommentAction, replyAction, setResolvedAction, type CommentState } from "@/app/(app)/p/[id]/comments/actions";
import type { LiveThread } from "@/lib/comments/live";
import { MoreIcon } from "@/components/icons";
import { Person } from "@/packages/brand/react/Avatar";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/packages/brand/react/Popover";
import { toast } from "@/packages/brand/react/Toaster";
import { orToast } from "@/components/settings/saved";
import { CommentBody } from "./CommentBody";
import { Composer } from "./Composer";
import { personHueMap } from "@/packages/brand/react/person-hues";
import { newKey } from "@/components/new-key";

/** Says how a write went: its refusal, or who a mention did not reach. True when it landed. */
export function said(result: CommentState): boolean {
  if (!result.ok) {
    toast(result.error ?? "That did not work. Try again.", { tone: "danger" });
    return false;
  }
  for (const words of result.notTold ?? []) toast(`${words}.`, { duration: 8000 });
  return true;
}

/** Focus moves to a thread just made, once its card is drawn (a live list arrives a moment after the write). */
export function focusThread(id: string, tries = 40): void {
  const card = document.getElementById(`thread-${id}`);
  if (card) card.focus();
  else if (tries > 0) setTimeout(() => focusThread(id, tries - 1), 50);
}

/** A key per attempt, kept until it lands, so a retry of the same reply is the same reply. */
export function useAttemptKey(): { key: () => string; done: () => void } {
  const current = useRef<string | null>(null);
  return {
    key: () => (current.current ??= newKey()),
    done: () => void (current.current = null),
  };
}

export interface ThreadCardProps {
  thread: LiveThread;
  pageId: string;
  me: { id: string } | null;
  canComment: boolean;
  /** The edit right: resolve or reopen anyone's thread. */
  canModerate: boolean;
  active?: boolean;
  /** A live page could not find its passage in the page as it is now. */
  unplaced?: boolean;
  onActivate?: () => void;
  /** A write landed: a page drawn on the server draws it again. */
  onChanged?: () => void;
  /** Say which page of which version a PDF's thread is on (not when it is drawn under that page). */
  showPlace?: boolean;
}

/** A comment's opening words, for a confirm that names what it discards (den canon v9, 10). */
const excerpt = (body: string) => {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length > 80 ? `${flat.slice(0, 79)}…` : flat;
};

export function ThreadCard({ thread, pageId, me, canComment, canModerate, active, unplaced, onActivate, onChanged, showPlace = true }: ThreadCardProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const [replying, setReplying] = useState(false);
  const confirm = useConfirm();
  const attempt = useAttemptKey();
  const starter = thread.comments.find((c) => !c.deleted) ?? thread.comments[0];
  const mayResolve = !!me && (thread.createdBy.id === me.id || canModerate);
  const version = thread.anchoredVersion ?? thread.version;
  // Each author in the thread one colour (den canon v9, 7.9), by their id, in the order they wrote.
  const hueOf = personHueMap(thread.comments.map((c) => ({ id: c.author.id })));
  const landed = (r: CommentState) => {
    const ok = said(r);
    if (ok) onChanged?.();
    return ok;
  };

  return (
    <article
      id={`thread-${thread.id}`}
      className="lib-thread"
      data-active={active ? "" : undefined}
      data-resolved={thread.resolved ? "" : undefined}
      aria-label={`Thread started by ${thread.createdBy.name}`}
      tabIndex={-1}
      onClick={onActivate}
      onFocus={onActivate}
    >
      {thread.quote !== null && thread.kind === "text" && <blockquote className="lib-thread-quote">{thread.quote}</blockquote>}
      {showPlace && thread.kind === "pdf-page" && thread.pdfPage !== null && (
        <p className="lib-thread-where">
          {thread.version !== null ? <a href={`/p/${pageId}?v=${thread.version}#thread-${thread.id}`}>Page {thread.pdfPage} of version {thread.version}</a> : `Page ${thread.pdfPage}`}
        </p>
      )}
      {thread.state === "detached" && (
        <p className="lib-thread-where">
          {thread.kind === "pdf-page" ? "On a version that did not move with the page." : "This passage is no longer in the page."}{" "}
          {thread.kind === "text" && version !== null && <Link href={`/p/${pageId}/history/compare?from=${version}&to=${version}`}>See version {version}</Link>}
        </p>
      )}
      {thread.state === "anchored" && unplaced && <p className="lib-thread-where">Not where it was: the passage is being edited.</p>}

      <ol className="lib-thread-comments">
        {thread.comments.map((c) => (
          <li key={c.id} className="lib-comment">
            <div className="lib-comment-head">
              <Person name={c.author.name} size="xs" hue={hueOf.get(c.author.id)} />
              <time className="lib-comment-time" dateTime={c.createdAt} title={formatDateTime(c.createdAt, { zone: true })}>
                {formatRelativeTime(new Date(c.createdAt))}
                {c.editedAt && !c.deleted ? ", edited" : ""}
              </time>
              {me?.id === c.author.id && !c.deleted && editing !== c.id && (
                <Menu>
                  <MenuTrigger className="fx-btn fx-btn-ghost fx-btn-icon fx-btn-sm lib-comment-more" aria-label="More for this comment">
                    <MoreIcon size={14} />
                  </MenuTrigger>
                  <MenuContent align="end">
                    <MenuItem onSelect={() => setEditing(c.id)}>Edit</MenuItem>
                    <MenuItem
                      tone="danger"
                      onSelect={async () => {
                        if (!(await confirm({ title: "Delete your comment?", message: `“${excerpt(c.body)}” is taken out of the thread for everyone, and its text is erased. This can't be undone.`, confirmLabel: "Delete comment" }))) return;
                        await orToast("Your comment was not deleted.", async () => landed(await deleteCommentAction(c.id)));
                      }}
                    >
                      Delete
                    </MenuItem>
                  </MenuContent>
                </Menu>
              )}
            </div>
            {c.deleted ? (
              <p className="lib-comment-gone">This comment was deleted.</p>
            ) : editing === c.id ? (
              <Composer
                pageId={pageId}
                label="Edit your comment"
                submitLabel="Save"
                initial={c.body}
                autoFocus
                onCancel={() => setEditing(null)}
                onSubmit={async (body) => {
                  const ok = landed(await editCommentAction(c.id, body));
                  if (ok) setEditing(null);
                  return ok;
                }}
              />
            ) : (
              <CommentBody body={c.body} />
            )}
          </li>
        ))}
      </ol>

      {thread.resolved && <p className="lib-thread-where">Resolved by {thread.resolved.by}, {formatRelativeTime(new Date(thread.resolved.at))}.</p>}

      {canComment && !thread.resolved && replying ? (
        <Composer
          pageId={pageId}
          label={`Reply to ${starter?.author.name ?? "this thread"}`}
          placeholder="Reply, or @ to mention someone"
          submitLabel="Reply"
          autoFocus
          onCancel={() => setReplying(false)}
          onSubmit={async (body) => {
            const ok = landed(await replyAction({ threadId: thread.id, body, idempotencyKey: attempt.key() }));
            if (ok) {
              attempt.done();
              setReplying(false);
            }
            return ok;
          }}
        />
      ) : null}

      <div className="lib-thread-actions">
        {canComment && !thread.resolved && !replying && (
          <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => setReplying(true)}>
            Reply
          </button>
        )}
        {mayResolve && (
          <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => void orToast(thread.resolved ? "Could not reopen it." : "Could not resolve it.", async () => landed(await setResolvedAction(thread.id, !thread.resolved)))}>
            {thread.resolved ? "Reopen" : "Resolve"}
          </button>
        )}
      </div>
    </article>
  );
}
