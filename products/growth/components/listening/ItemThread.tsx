"use client";

import { Thread, type ThreadMessage } from "@/packages/brand/react/Conversation";
import { ThreadViewport } from "@/packages/brand/react/Composer";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { REPLY_COPY } from "@/lib/listening/reply-words";

/** Words are drawn as text, never as markup. */

export interface ItemMessage {
  id: string;
  author: string;
  /** The company's own words (its post, its answers): drawn on the viewer's side. */
  own: boolean;
  /** A note for the team, never sent. */
  note?: boolean;
  at: string;
  heading?: string | null;
  words: string;
  picture?: string | null;
  /** Sent, sending (released, waiting its turn or going), or failed with the network's words. */
  status?: "sent" | "sending" | "failed";
  error?: string;
  sent?: { at: string; href: string | null; network: string };
}

/** Not the chat's "Sent to visitor": these are public posts and answers. */
const WORDS = { delivery: { sent: "Sent", read: "Read", sending: "Sending", streaming: "Writing", failed: "Did not go" } };

export function ItemThread({ messages, label, companyLogo = null }: { messages: readonly ItemMessage[]; label: string; companyLogo?: string | null }) {
  const thread: ThreadMessage[] = messages.map((m) => ({
    id: m.id,
    author: { id: m.own ? "company" : m.note ? `note:${m.author}` : `author:${m.author}`, name: m.author, kind: m.note || m.own ? "person" : "visitor", avatar: m.own && !m.note ? companyLogo : null },
    own: m.own,
    note: m.note,
    time: m.at,
    status: m.status ?? "sent",
    error: m.error,
    children: (
      <>
        {m.picture ? (
          // eslint-disable-next-line @next/next/no-img-element -- the post's own picture, served as it is
          <img className="growth-inbox-msg-picture" src={m.picture} alt="" loading="lazy" />
        ) : null}
        {m.heading ? <b className="growth-inbox-msg-heading">{m.heading}</b> : null}
        {m.words ? <span className="growth-inbox-msg-words">{m.words}</span> : null}
        {m.sent ? (
          <span className="growth-inbox-msg-sent">
            {REPLY_COPY.sentAt} <LocalTime at={m.sent.at} format="time" />
            {m.sent.href ? (
              <>
                {", "}
                <Link href={m.sent.href} rel="nofollow" external>
                  {REPLY_COPY.openOn(m.sent.network)}
                </Link>
              </>
            ) : null}
          </span>
        ) : null}
      </>
    ),
  }));
  return (
    <ThreadViewport label={label} className="growth-inbox-thread">
      <Thread label={label} messages={thread} words={WORDS} />
    </ThreadViewport>
  );
}
