"use client";
/** Each write goes through the page's comment actions, which decide the right again. */
import Link from "next/link";
import { useRef } from "react";
import { formatDateTime, formatRelativeTime } from "@codefox/shared/format";
import { deleteCommentAction, editCommentAction, replyAction, setResolvedAction, type CommentState } from "@/app/(app)/p/[id]/comments/actions";
import type { LiveThread } from "@/lib/comments/live";
import { MoreIcon } from "@/components/icons";
import { Icon } from "@/packages/brand/react/icons";
import { Person } from "@/packages/brand/react/Avatar";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/packages/brand/react/Popover";
import { toast } from "@/packages/brand/react/Toaster";
import { orToast } from "@/components/settings/saved";
import { CommentBody } from "./CommentBody";
import { toDraft } from "./compose";
import { Composer, useCommentDraft } from "./Composer";
import { personHueMap } from "@/packages/brand/react/person-hues";
import { newKey } from "@/components/new-key";

export function said(result: CommentState): boolean {
  if (!result.ok) {
    toast(result.error ?? "That did not work. Try again.", { tone: "danger" });
    return false;
  }
  for (const words of result.notTold ?? []) toast(`${words}.`, { duration: 8000 });
  return true;
}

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
  canModerate: boolean;
  active?: boolean;
  /** A live page could not find its passage in the page as it is now. */
  unplaced?: boolean;
  onActivate?: () => void;
  onJump?: () => void;
  onChanged?: () => void;
  showPlace?: boolean;
}

const excerpt = (body: string) => {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length > 80 ? `${flat.slice(0, 79)}…` : flat;
};

export function ThreadCard({ thread, pageId, me, canComment, canModerate, active, unplaced, onActivate, onJump, onChanged, showPlace = true }: ThreadCardProps) {
  const edit = useCommentDraft(`edit:${thread.id}`);
  const editing = edit.value?.commentId;
  const reply = useCommentDraft(`reply:${thread.id}`);
  const replying = reply.value;
  const confirm = useConfirm();
  const starter = thread.comments.find((c) => !c.deleted) ?? thread.comments[0];
  const mayResolve = !!me && (thread.createdBy.id === me.id || canModerate);
  const version = thread.anchoredVersion ?? thread.version;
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
      data-jump={onJump ? "" : undefined}
      onClick={(event) => {
        onActivate?.();
        // Replies, edits, links and menu items (including those in a portal) have their own actions.
        if (!onJump || !(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return;
        if (event.target.closest("button, a, form")) return;
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)) return;
        onJump();
      }}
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
                    <MenuItem disabled={!!editing} onSelect={() => edit.set({ ...toDraft(c.body), key: c.id, commentId: c.id, busy: false })}>Edit</MenuItem>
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
                autoFocus={active || !onActivate}
                draft={edit}
                onCancel={() => edit.set()}
                onSubmit={async (body) => landed(await editCommentAction(c.id, body))}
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
          autoFocus={active || !onActivate}
          draft={reply}
          onCancel={() => reply.set()}
          onSubmit={async (body) => landed(await replyAction({ threadId: thread.id, body, idempotencyKey: replying.key }))}
        />
      ) : null}

      <div className="lib-thread-actions">
        {onJump && (
          <button type="button" className="fx-btn fx-btn-ghost fx-btn-icon fx-btn-sm" aria-label="Go to passage" title="Go to passage" onClick={onJump}>
            <Icon name="map-pin" />
          </button>
        )}
        {canComment && !thread.resolved && !replying && (
          <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => reply.set({ text: "", mentioned: [], key: newKey(), busy: false })}>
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
