/** The words of Conversation, the thread, the composer and mentions:
 * LocaleProvider's messages.conversation. A function receives what it must
 * place in the sentence, so a translation can reorder or pluralise it. */
export interface ConversationMessages {
  /** An author group's accessible name, given the author's name. */
  messagesFrom: (name: string) => string;
  /** The delivery line under the viewer's own message, by its status. */
  delivery: Record<'sending' | 'failed' | 'sent' | 'read' | 'streaming', string>;
  /** A private note's accessible name, given its author's name. */
  noteLabel: (name: string) => string;
  /** Beside an agent's name. */
  agent: string;
  edited: string;
  /** After the author's name in a private note's header. */
  internalNote: string;
  /** A failed message's explanation when the caller gives none. */
  sendFailed: string;
  retry: string;
  /** The unread divider's label. */
  newMessages: string;
  /** The typing indicator, given who is typing. */
  typing: (name: string) => string;
  /** Day dividers for today and yesterday; older days are dates. */
  today: string;
  yesterday: string;
  /** A message time that cannot be read. */
  unknownTime: string;
  /** The composer's empty-field prompt. */
  placeholder: string;
  /** The composer's field and form name. */
  messageLabel: string;
  /** The composer's error when a send fails without a message of its own. */
  sendError: string;
  /** The name of the reply and note switch. */
  audience: string;
  reply: string;
  /** The private-note choice in the audience switch. */
  note: string;
  /** The composer's sender line, given the sender's name. */
  replyingAs: (name: string) => string;
  attachFiles: string;
  /** Who reads a note. */
  noteAudience: string;
  /** Who reads a reply. */
  replyAudience: string;
  /** The send button while writing a note. */
  addNote: string;
  send: string;
  /** The button that scrolls a thread back to its newest message. */
  jumpToLatest: string;
  /** The mention suggestions' accessible name. */
  mentionList: string;
  /** The mention suggestions when nobody matches. */
  noMentionMatch: string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const CONVERSATION_MESSAGES: ConversationMessages = {
  messagesFrom: name => `Messages from ${name}`,
  delivery: { sent: 'Sent to visitor', read: 'Read', sending: 'Sending', streaming: 'Writing', failed: 'Failed' },
  noteLabel: name => `${name}, internal note`,
  agent: 'Agent',
  edited: 'Edited',
  internalNote: 'Internal note, only your team sees this',
  sendFailed: 'This message could not be sent.',
  retry: 'Retry',
  newMessages: 'New messages',
  typing: name => `${name} is typing`,
  today: 'Today',
  yesterday: 'Yesterday',
  unknownTime: 'Unknown time',
  placeholder: 'Write a reply…',
  messageLabel: 'Message',
  sendError: 'Your message could not be sent. Try again.',
  audience: 'Message audience',
  reply: 'Reply',
  note: 'Internal note',
  replyingAs: name => `Replying as ${name}`,
  attachFiles: 'Attach files',
  noteAudience: 'Only your team sees this',
  replyAudience: 'Visible to the visitor',
  addNote: 'Add note',
  send: 'Send',
  jumpToLatest: 'Jump to latest',
  mentionList: 'People to mention',
  noMentionMatch: 'No people match this name.',
};
