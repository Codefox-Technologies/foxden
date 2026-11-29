"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LockKeyhole } from "lucide-react";
import type {
  AiKind,
  AiPolicy,
  AiRunView,
  ConversationDetail,
  MessageView,
} from "@/lib/client/types";
import { errorMessage, write } from "@/lib/client/api";
import { usePoll } from "@/lib/client/poll";
import { draftRequestId } from "../MessageComposer";
import { MachineLine } from "@/packages/brand/react/MachineLine";
import { ProductMark } from "@/packages/brand/react/Lockup";
import { Citations } from "./Citations";
import { ErrorNotice } from "../ErrorNotice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { Markdown } from "../Markdown";
import { ADMIN_USAGE_REASONS, AI_BLOCKED_WORDS, reasonLabel, reasons } from "@/lib/ai/reasons";
// One kind of assistance per instance. The reply kind lives with the composer: its trigger is portalled into the
// composer's footer beside Send, and it draws above the textarea only once there is something to read. The summary
// kind lives in the context panel, because a summary is reading material, not something you send.
export function AssistancePanel({
  kind,
  conversation,
  userId,
  policy,
  useDraft,
  messages,
  updated,
  trigger,
}: {
  kind: AiKind;
  conversation: ConversationDetail;
  userId: string;
  policy?: AiPolicy;
  useDraft?: (run: AiRunView) => Promise<void>;
  messages: MessageView[];
  updated: () => void;
  trigger?: HTMLElement | null;
}) {
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Agent-held: the agent owns the reply, so no reply suggestion is offered.
  const hidden = kind === "reply" && conversation.handledBy === "agent";
  const headers = { "X-Communications-User": userId };
  const path = `/conversations/${conversation.id}/ai-runs`;
  const result = usePoll<{ items: AiRunView[] }>(
    hidden ? null : path,
    refresh + conversation.version,
    headers,
  );
  const run = result.data?.items.find((r) => r.kind === kind);
  const pending = !!run && ["queued", "running"].includes(run.state);
  const stale =
    !!run && (run.state === "stale" || (run.state === "ready" && !run.usable));
  const enabled = !!policy && policy.mode !== "off";
  // Draft and auto: people-held conversations in auto inboxes draft as usual.
  const canRun =
    enabled && !policy.aiBlocked && !pending && !busy;
  const ownedElsewhere =
    kind === "reply" &&
    !!conversation.assigneeId &&
    conversation.assigneeId !== userId;
  const shown = !!run && !["dismissed", "sent"].includes(run.state);
  async function dismiss() {
    if (!run) return;
    setBusy(true);
    try {
      await write(`/ai-runs/${run.id}`, undefined, "DELETE", headers);
      toast(kind === "reply" ? "Draft dismissed." : "Summary dismissed.");
      if (mounted.current) setRefresh((n) => n + 1);
    } catch (error) {
      toastError(kind === "reply" ? "The draft was not dismissed." : "The summary was not dismissed.", error);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  async function request() {
    if (!canRun || ownedElsewhere) return;
    setBusy(true);
    try {
      await write(
        path,
        {
          kind,
          expectedVersion: conversation.version,
          requestId: draftRequestId(),
        },
        "POST",
        headers,
      );
      if (mounted.current) {
        setRefresh((n) => n + 1);
        updated();
      }
    } catch (error) {
      toastError(kind === "reply" ? "The draft was not started." : "The summary was not started.", error);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  if (hidden || !enabled) return null;
  const action = canRun && !ownedElsewhere && (
    <button
      type="button"
      className={`fx-btn ${kind === "reply" ? "fx-btn-ghost ai-trigger" : ""}`}
      onClick={request}
    >
      {kind === "reply" && <ProductMark app="communications" size={16} className="brand-mark" />}
      {shown
        ? "Regenerate"
        : kind === "reply"
          ? "Draft reply"
          : "Summarize conversation"}
    </button>
  );
  const notices = (
    <>
      {policy.aiBlocked && <p className="ai-notice">{AI_BLOCKED_WORDS[policy.aiBlocked]}</p>}
      {/* The run list would not load, but the conversation beside it still
          reads, so this is the banner rather than inline text — and it was the
          last place in the product writing one by hand, as a `role="alert"`
          paragraph with the retry button inside the paragraph, which is the
          drift ErrorNotice.tsx's header names. Only before the first answer:
          a refresh that fails after it is the poll's toast (usePoll). */}
      {!!result.error && !result.data && (
        <ErrorNotice
          retryLabel="Refresh assistance"
          onRetry={() => setRefresh((n) => n + 1)}
        >
          {errorMessage(result.error)}
        </ErrorNotice>
      )}
      {pending && (
        <div className="ai-pending">
          <ProductMark app="communications" size={16} className="brand-mark" />
          <span className="ai-dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <p role="status" className="ai-notice">
            {run.state === "queued"
              ? "Waiting for the assistance worker…"
              : kind === "reply"
                ? "Preparing your suggestion…"
                : "Preparing the summary…"}{" "}
            {kind === "reply" && (
              <span className="ai-pending-aside">You can keep writing.</span>
            )}
          </p>
          {run.requesterId === userId && (
            <button
              type="button"
              className="fx-btn fx-btn-xs fx-btn-ghost"
              disabled={busy}
              onClick={dismiss}
            >
              Dismiss
            </button>
          )}
        </div>
      )}
    </>
  );
  // A run with nothing to read (review, failure, staleness) is one quiet line under the mark; a run with a body
  // earns the body, and the chrome around it stays just as small.
  // The three states in which the agent produced something it would not send,
  // so the machine line says so and names where the work went instead.
  const withheld = ["needs_review", "failed", "stale"].includes(run?.state ?? "");
  const card = shown && !pending && (
    <div className={`ai-result${run.body ? "" : " ai-result-note"}`}>
      <div className="ai-head">
        <ProductMark app="communications" size={16} className="brand-mark" />
        {!(kind === "summary" && run.state === "ready" && !stale) && (
          <h4>
            {stale
              ? "Stale suggestion"
              : run.state === "ready"
                ? "Suggested reply"
                : run.state === "needs_review"
                  ? "Human review needed"
                  : run.state === "failed"
                    ? "Assistance interrupted"
                    : run.state === "social"
                      ? run.origin === "agent"
                        ? "The agent replied with the inbox's greeting line."
                        : "No reply needed: the visitor only said hello or thanks."
                      : run.state === "clarify"
                        ? run.origin === "agent"
                          ? "The agent asked a clarifying question:"
                          : "A clarifying question would help:"
                        : run.state === "converse"
                          ? run.origin === "agent"
                            ? "The agent replied conversationally:"
                            : "A conversational reply would fit:"
                          : "Request in progress"}
          </h4>
        )}
        {/* The suite's machine line (canon §7.6): the one voice for anything a
            machine produced — who wrote it, then what and when, in the shared
            mono register with its mark, and no colour of its own. This was a
            hand-rolled muted paragraph at 12.5px, a size no type register has.
            The separator between the attribution and the time is drawn by the
            component's own CSS, so it is not written here. */}
        <MachineLine
          className="ai-attribution"
          by={
            run.origin === "agent"
              ? withheld
                ? `Withheld: ${reasonLabel(run.reason)}`
                : "Written by the agent"
              : `Requested by ${run.requesterName}`
          }
          icon={<ProductMark app="communications" size={14} className="brand-mark" />}
          when={new Date(run.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
          dateTime={run.createdAt}
        >
          {withheld ? "handed to people" : undefined}
        </MachineLine>
      </div>
      {run.reason && reasons[run.reason] && (
        <p className="ai-reason">
          {reasons[run.reason]}
          {ADMIN_USAGE_REASONS.has(run.reason) && policy.adminUsageUrl && (
            <>
              {" "}
              <a href={policy.adminUsageUrl} target="_blank" rel="noreferrer">
                Open Admin → AI
              </a>
            </>
          )}
        </p>
      )}
      {stale && !run.reason && (
        <p className="ai-reason">
          This suggestion belongs to another requester or is no longer current.
          Request your own suggestion.
        </p>
      )}
      {run.body && <Markdown body={run.body} className="ai-body" />}
      {kind === "summary" && run.reason === "history_truncated" && (
        <p className="ai-notice">
          Earlier history or message text was omitted. This summary covers only
          part of the conversation.
        </p>
      )}
      {!!run.citations.length && <Citations citations={run.citations} />}
      {!!run.messageIds.length && (
        <details className="ai-references">
          <summary>Conversation references ({run.messageIds.length})</summary>
          <ol>
            {run.messageIds.map((id) => {
              const message = messages.find((m) => m.id === id);
              return (
                <li key={id}>
                  {message ? (
                    <>
                      <strong>
                        {message.kind === "note"
                          ? "Internal note"
                          : message.authorName}
                      </strong>
                      <p>{message.body}</p>
                    </>
                  ) : (
                    <p>
                      Earlier message · load older messages to read its text.
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
        </details>
      )}
      <div className="ai-actions">
        {kind === "reply" && useDraft && run.usable && run.body && (
          <button
            type="button"
            className="fx-btn fx-btn-sm fx-btn-primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await useDraft(run);
              } catch (error) {
                toastError("The draft was not used.", error);
              } finally {
                if (mounted.current) {
                  setBusy(false);
                  setRefresh((n) => n + 1);
                }
              }
            }}
          >
            Use draft
          </button>
        )}
        {run.requesterId === userId && (
          <button
            type="button"
            className="fx-btn fx-btn-sm fx-btn-ghost"
            disabled={busy}
            onClick={dismiss}
          >
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
  if (kind === "summary")
    return (
      <section className="assistance assistance-summary">
        <h3>
          <LockKeyhole size={14} aria-hidden="true" /> Internal summary
        </h3>
        {!shown && !pending && (
          <p>Only your team sees it; it never goes into a reply.</p>
        )}
        {notices}
        {card}
        {action}
      </section>
    );
  return (
    <>
      {trigger && action && createPortal(action, trigger)}
      {(card ||
        pending ||
        (!!result.error && !result.data) ||
        !!policy.aiBlocked) && (
        <section className="assistance" aria-label="Reply suggestion">
          {notices}
          {card}
        </section>
      )}
    </>
  );
}
