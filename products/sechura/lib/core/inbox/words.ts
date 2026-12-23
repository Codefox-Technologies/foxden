import type { NotificationKindKey } from "../preferences/keys";
import type { InboxItem } from "./inbox";

const SAID: Record<Exclude<NotificationKindKey, "reminder">, string> = {
  mention: "mentioned you in an update.",
  assigned: "put you on this.",
  reply: "replied in a thread you're in.",
  comment_on_followed: "wrote an update.",
  stage_changed_on_followed: "changed the status.",
  approval: "asked for your decision.",
  automation: "sent you a notice.",
  request: "sent a request.",
  shared: "added you to this board.",
};

/** Its own words (an automation's notice, an approval's step, a reminder's note), else who did what. */
export const noticeWords = (i: InboxItem): string =>
  [i.message, i.reminder?.closed && "This record was already closed.", i.reminder?.note].filter(Boolean).join(" · ")
    || (i.kind === "reminder" ? "You asked to be reminded of this." : `${i.actorName} ${SAID[i.kind]}`);

export const changeWords = (proposer: string): string => `${proposer} asked for your approval. Nothing changes until you give it.`;

export const KIND_WORDS: Record<NotificationKindKey, { title: string; hint: string }> = {
  reminder: { title: "Reminders", hint: "Your own reminders always appear under the bell." },
  mention: { title: "Mentions", hint: "Someone names you in an update." },
  assigned: { title: "Assigned to you", hint: "You're put on a record." },
  reply: { title: "Replies", hint: "Someone replies in a thread you wrote or replied in." },
  comment_on_followed: { title: "Updates on what you follow", hint: "Someone writes an update on a record you follow." },
  stage_changed_on_followed: { title: "Status changes on what you follow", hint: "A record you follow moves to another status." },
  approval: { title: "Approvals", hint: "An approval asks for your decision, or yours is decided." },
  automation: { title: "Automation notices", hint: "An automation sends you a notice." },
  shared: { title: "Boards shared with you", hint: "Someone adds you to a board or a project." },
  request: { title: "Client requests", hint: "A client raises a request on a board you look after." },
};
