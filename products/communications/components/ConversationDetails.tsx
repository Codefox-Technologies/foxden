"use client";
import type { ReactNode } from "react";
import { Dialog, DialogContent, DrawerHeader } from "@/packages/brand/react/Dialog";
import { initialsOf } from "@codefox/shared/format";
import type { AiPolicy, ConversationDetail } from "@/lib/client/types";
import { FennecPerson } from "./FennecPerson";
// What the thread header does not already say: who the visitor is, and what the agent can do here. Owner, status
// and inbox live in the header alone; the workspace and your own account live in the rail.
type ContextProps = {
  conversation: ConversationDetail;
  policy?: AiPolicy;
  summary: ReactNode;
  settings?: () => void;
  chatHref?: string;
  /** The signed-in operator, whom "Add as a lead" is pressed as. */
  userId: string;
  /** Someone who can manage Culpeo: delete everything held about this visitor (asks first). */
  erase?: () => void;
};
function Contents({
  conversation,
  policy,
  summary,
  settings,
  chatHref,
  userId,
  erase,
  open,
}: ContextProps & { open: boolean }) {
  return (
    <>
      <section>
        <h3>Contact</h3>
        <div className="contact-avatar" aria-hidden="true">
          {initialsOf(conversation.contactName)}
        </div>
        <strong className="detail-name">{conversation.contactName}</strong>
        {conversation.contactEmail && (
          <>
            <p className="detail-email">{conversation.contactEmail}</p>
            <p className="detail-hint">Given by the visitor, not verified</p>
          </>
        )}
        {chatHref && (
          <a
            className="detail-link"
            href={`/chat/${chatHref}`}
            target="_blank"
            rel="noreferrer"
          >
            Open the visitor chat
          </a>
        )}
        {erase && (
          <button type="button" className="fx-btn fx-btn-sm fx-btn-danger detail-erase" onClick={erase}>
            Delete this visitor&apos;s data
          </button>
        )}
      </section>
      <FennecPerson conversationId={conversation.id} userId={userId} open={open} />
      {policy && (
        <section>
          <h3>
            {policy.mode !== "off" && policy.aiBlocked
              ? `Agent: ${policy.mode === "auto" ? "auto" : "drafts"}, unavailable`
              : policy.mode === "auto"
                ? `Agent: auto, ${policy.autoStatus}`
                : policy.mode === "draft"
                  ? "Agent: drafts for review"
                  : "Agent: off"}
          </h3>
          {policy.mode === "auto" && (
            <p className="detail-hint">
              {policy.autoUsedToday} of {policy.autoDailyLimit} agent replies today
            </p>
          )}
          {settings && (
            <button type="button" className="fx-btn fx-btn-sm" onClick={settings}>
              AI settings
            </button>
          )}
        </section>
      )}
      {conversation.slack && <SlackLine slack={conversation.slack} />}
      {summary}
    </>
  );
}
// "Slack thread · #culpeo-website · up to date": where the thread is, and whether Slack has caught up.
function SlackLine({ slack }: { slack: NonNullable<ConversationDetail["slack"]> }) {
  const label = slack.channelLabel ? `#${slack.channelLabel}` : "its channel";
  const state = slack.state === "up_to_date" ? "up to date" : slack.state === "held" ? `${slack.waiting} ${slack.waiting === 1 ? "update" : "updates"} held` : `${slack.waiting} ${slack.waiting === 1 ? "update" : "updates"} waiting`;
  return (
    <section>
      <h3>Slack</h3>
      <p className="detail-hint">
        Slack thread ·{" "}
        {slack.channelUrl ? (
          <a className="detail-link" href={slack.channelUrl} target="_blank" rel="noreferrer">
            {label}
          </a>
        ) : (
          label
        )}{" "}
        · {state}
      </p>
    </section>
  );
}
export function ConversationDetails({
  open,
  close,
  ...props
}: ContextProps & {
  open: boolean;
  close: () => void;
}) {
  return (
    <Dialog open={open} onClose={close}>
      <DialogContent variant="drawer" size="sm">
        <DrawerHeader title="Context" closeLabel="Close context" />
        <div className="context-panel">
          <Contents {...props} open={open} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
