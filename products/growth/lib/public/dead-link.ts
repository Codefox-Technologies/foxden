/**
 * The one answer every public page gives for a link that does not work. Only what the reader can do next changes, by
 * where the link came from.
 */
export const DEAD_LINK_NEXT = {
  email: "open it from the email again",
  unsubscribe: "open it from the email again, or reply to the email and ask to be taken off the list",
  shared: "ask whoever shared it with you for the whole link",
  invite: "ask the person who invited you for a new one",
} as const;
export type DeadLinkNext = keyof typeof DEAD_LINK_NEXT;

export const DEAD_LINK = {
  title: "This link does not work",
  body: (next: DeadLinkNext) => `It may have ended, or been cut short when it was copied: ${DEAD_LINK_NEXT[next]}.`,
} as const;
