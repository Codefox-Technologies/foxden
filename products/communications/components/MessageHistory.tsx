"use client";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, LockKeyhole } from "lucide-react";
import { dayLabel, formatDateTime } from "@codefox/shared/format";
import type { AiRunView, MessageView } from "@/lib/client/types";
import { api, errorMessage } from "@/lib/client/api";
import { Citations } from "./assistance/Citations";
import { Markdown, rendersMarkdown } from "./Markdown";
import { Loading, Skeleton, SkeletonText } from "@/packages/brand/react/Skeleton";
import { ProductMark } from "@/packages/brand/react/Lockup";
// The staff route is cookie-only, so a plain <img src> works. The visitor route
// also accepts a bearer token (the embedded, third-party-cookie-blocked
// carrier), which an <img> tag can never send — so the visitor side fetches
// with the same headers every other visitor API call already carries, and
// hands the <img> a local blob: URL instead.
function AttachmentThumb({ url, headers }: { url: string; headers?: Record<string, string> }) {
  const [src, setSrc] = useState<string | null>(headers ? null : url);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!headers) return;
    let cancelled = false;
    let objectUrl: string | undefined;
    fetch(url, { headers })
      .then((response) => (response.ok ? response.blob() : Promise.reject(new Error("attachment fetch failed"))))
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    // headers is a fresh object every render of the caller; the url alone
    // identifies which attachment this is, so that's the only real dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);
  // A shimmer that never resolves was the only sign this read had failed.
  if (failed) return <p className="error">This image could not be loaded.</p>;
  if (!src) return <div className="message-attachment-loading" aria-hidden="true" />;
  return <img src={src} alt="" className="message-attachment-image" loading="lazy" />;
}
// Staff only: the sources behind an unattended agent reply, read from its run
// when the disclosure is opened.
function Sources({ runId, userId }: { runId: string; userId: string }) {
  const [run, setRun] = useState<AiRunView>();
  const [error, setError] = useState("");
  return (
    <details
      className="message-sources"
      onToggle={async (event) => {
        if (!event.currentTarget.open || run) return;
        // Closing and reopening is the only retry this disclosure has, and
        // the error branch below is tested first: without this, a second
        // attempt that succeeded still showed the first one's failure.
        setError("");
        try {
          setRun(
            await api<AiRunView>(`/ai-runs/${runId}`, {
              headers: { "X-Communications-User": userId },
            }),
          );
        } catch (failure) {
          setError(errorMessage(failure));
        }
      }}
    >
      <summary>Sources</summary>
      {error ? (
        <p className="error">{error}</p>
      ) : !run ? (
        /* Shaped like one citation inside the frame Citations itself draws —
           the same `.ai-evidence` rule, its heading, and the link, note and
           quote under it — so opening the disclosure does not jump when the
           run lands. The last place in Culpeo that reported a wait as the
           word for it. */
        <Loading label="Loading sources">
          <div className="ai-evidence">
            <Skeleton width={112} height={13} />
            <div style={{ marginTop: 8 }}>
              <SkeletonText lines={3} />
            </div>
          </div>
        </Loading>
      ) : run.citations.length ? (
        <Citations citations={run.citations} />
      ) : (
        <p>No sources recorded.</p>
      )}
    </details>
  );
}
// A message continues the one before it when the same author wrote it within five minutes, so the thread reads
// as turns rather than a stack of repeated headers. Staff and visitor alike: on a phone the repeated
// "name · date · time" line was a third of every short message.
const GROUP_MS = 5 * 60 * 1000;
function continues(message: MessageView, before?: MessageView) {
  return (
    !!before &&
    before.kind === message.kind &&
    before.authorName === message.authorName &&
    new Date(message.createdAt).getTime() - new Date(before.createdAt).getTime() < GROUP_MS
  );
}
function dayOf(iso: string) {
  return new Date(iso).toDateString();
}
export function MessageHistory({
  messages,
  older,
  load,
  loading,
  error,
  visitor = false,
  olderLabel,
  olderLoadingLabel,
  aiLabel,
  userId,
  attachmentUrl = (id) => `/api/attachments/${id}`,
  attachmentHeaders,
  avatar,
  typing = false,
  empty,
  latestLabel = "Jump to latest",
}: {
  messages: MessageView[];
  older?: string | null;
  load: () => Promise<void>;
  loading: boolean;
  error: string;
  visitor?: boolean;
  olderLabel?: string; // the visitor's own words for the older-messages control; staff keep the defaults
  olderLoadingLabel?: string;
  aiLabel?: string; // the visitor's word for the mark on an agent reply
  userId?: string;
  attachmentUrl?: (id: string) => string; // staff default; the visitor page passes its own (inbox-scoped) route
  attachmentHeaders?: Record<string, string>; // visitor only — carries the embedded/bearer-token auth an <img> can't
  avatar?: ReactNode; // visitor only: the inbox's mark beside the team's replies and the typing row
  typing?: boolean; // visitor only: the agent is working on a reply
  empty?: ReactNode; // visitor only: drawn in place of an empty history
  latestLabel?: string;
}) {
  const [away, setAway] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const previous = useRef<{
    first?: string;
    last?: string;
    height: number;
    top: number;
    nearBottom: boolean;
  }>({ height: 0, top: 0, nearBottom: true });
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element) return;
    const old = previous.current;
    const first = messages[0]?.id;
    const last = messages.at(-1)?.id;
    if (!old.last || (old.nearBottom && old.last !== last))
      element.scrollTop = element.scrollHeight;
    else if (old.first && first !== old.first)
      element.scrollTop = old.top + element.scrollHeight - old.height;
    previous.current = {
      first,
      last,
      height: element.scrollHeight,
      top: element.scrollTop,
      nearBottom:
        element.scrollHeight - element.scrollTop - element.clientHeight < 60,
    };
  }, [messages]);
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (previous.current.nearBottom) element.scrollTop = element.scrollHeight;
      previous.current = {
        ...previous.current,
        height: element.scrollHeight,
        top: element.scrollTop,
      };
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // The typing row grows the content without changing the message list; keep a reader who was at the bottom there.
  useLayoutEffect(() => {
    const element = scroll.current;
    if (element && typing && previous.current.nearBottom) element.scrollTop = element.scrollHeight;
  }, [typing]);
  return (
    <div
      className="message-scroll"
      ref={scroll}
      onScroll={() => {
        const el = scroll.current!;
        previous.current = {
          ...previous.current,
          height: el.scrollHeight,
          top: el.scrollTop,
          nearBottom: el.scrollHeight - el.scrollTop - el.clientHeight < 60,
        };
        if (visitor) setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 240);
      }}
    >
      <div className="message-history" role="log" aria-live="polite" aria-relevant="additions">
        {older && (
          <button
            className="fx-btn older-messages"
            disabled={loading}
            onClick={load}
          >
            {loading ? (visitor && olderLoadingLabel) || "Loading older messages…" : (visitor && olderLabel) || "Load older messages"}
          </button>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {visitor && !messages.length && !older && empty}
        {messages.map((message, index) => {
          const before = messages[index - 1];
          const grouped = continues(message, before);
          const newDay = visitor && (!before || dayOf(before.createdAt) !== dayOf(message.createdAt));
          // Two different questions that used to share one answer: whether the inbox's mark sits
          // beside this bubble (visitor view, team reply) and whether the body is markdown (any
          // authored body, either view).
          const team = visitor && message.kind === "outgoing";
          const markdown = rendersMarkdown(message.kind);
          const article = (
          <article
            className={`message message-${message.kind} ${visitor && message.kind === "incoming" ? "message-own" : ""}${grouped ? " message-grouped" : ""}`}
            key={message.id}
          >
            <header>
              <strong>
                {message.kind === "note" && (
                  <LockKeyhole size={13} aria-hidden="true" />
                )}
                {message.authorName}
                {/* The visitor is always told a reply came from AI: the agent's name alone is whatever a manager typed. */}
                {visitor && message.agentAuthored && <span className="ai-label">{aiLabel || "AI"}</span>}
                {!visitor && message.agentAuthored && (
                  <span
                    className="agent-mark"
                    role="img"
                    aria-label="Written by the agent"
                  >
                    <ProductMark app="communications" size={14} className="brand-mark" />
                  </span>
                )}
              </strong>
              {message.kind === "note" && <span>Internal note</span>}
              {/* Where it was written, for staff only: a visitor never learns their answer was typed in Slack. */}
              {!visitor && message.source === "slack" && <span>from Slack</span>}
              <time
                dateTime={message.createdAt}
                title={formatDateTime(message.createdAt, { zone: true })}
              >
                {!visitor && (
                  <>
                    {new Date(message.createdAt).toLocaleDateString([], {
                      month: "short",
                      day: "numeric",
                    })}{" "}
                    ·{" "}
                  </>
                )}
                {new Date(message.createdAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </time>
            </header>
            {markdown ? (
              <Markdown body={message.body} className="message-body" />
            ) : (
              <p className="message-body">{message.body}</p>
            )}
            {message.attachments.length > 0 && (
              <div className="message-attachments">
                {message.attachments.map((attachment) => (
                  <AttachmentThumb
                    key={attachment.id}
                    url={attachmentUrl(attachment.id)}
                    headers={visitor ? attachmentHeaders : undefined}
                  />
                ))}
              </div>
            )}
            {!visitor && userId && message.agentAuthored && message.aiRunId && (
              <Sources runId={message.aiRunId} userId={userId} />
            )}
          </article>
          );
          if (!visitor) return article;
          return (
            <Fragment key={message.id}>
              {newDay && (
                <div className="message-day" role="separator">
                  <span>
                    {dayLabel(message.createdAt)}
                  </span>
                </div>
              )}
              {team ? (
                <div className={`message-row${grouped ? " message-row-grouped" : ""}`}>
                  <span className="message-avatar" aria-hidden="true">
                    {!grouped && avatar}
                  </span>
                  {article}
                </div>
              ) : (
                article
              )}
            </Fragment>
          );
        })}
        {visitor && typing && (
          <div className="message-row message-typing" aria-hidden="true">
            <span className="message-avatar">{avatar}</span>
            <span className="typing-dots">
              <i />
              <i />
              <i />
            </span>
          </div>
        )}
      </div>
      {visitor && away && (
        <button
          type="button"
          className="fx-btn jump-latest"
          aria-label={latestLabel}
          onClick={() => scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: "smooth" })}
        >
          <ArrowDown size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
