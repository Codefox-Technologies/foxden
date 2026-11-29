/** Shared shapes returned by BOTH the mock and the real Google provider. */

export interface GooglePerson {
  name?: string | null;
  email?: string | null;
  /**
   * Whether this person accepted the invite. Google has always sent it and
   * Fennec always dropped it, which is why "the buyer said no" was invisible:
   * a declined discovery looked exactly like a booked one right up until
   * nobody turned up. Only the calendar fills it — Gmail people have none.
   */
  responseStatus?: "accepted" | "declined" | "tentative" | "needsAction" | null;
}

export interface GmailMessage {
  id: string;
  threadId?: string | null;
  subject: string;
  from: GooglePerson;
  to: GooglePerson[];
  cc: GooglePerson[];
  receivedAt: string; // ISO
  snippet: string;
  body: string;
  webLink?: string | null;
  /** RFC Message-ID — stable across mailboxes; used for engagement dedup. */
  messageIdHeader?: string | null;
  /**
   * An out-of-office or other automatic reply (`isAutoReply`), which is not the
   * person writing back. Read from the headers only on a full fetch.
   */
  autoReply?: boolean;
  /**
   * A calendar's own mail (an invitation, a response), which is the meeting and
   * not an email written. Outlook says so on the message; Gmail's carry a
   * `<calendar-…>` Message-ID, which `outboundEmail` reads instead.
   */
  calendarMail?: boolean;
}

export interface MessagePage {
  items: GmailMessage[];
  hasMore: boolean;
}

export interface CalendarEvent {
  id: string;
  subject: string;
  organizer: GooglePerson;
  attendees: GooglePerson[];
  start: string; // ISO
  end: string; // ISO
  location?: string | null;
  meetingUrl?: string | null;
  webLink?: string | null;
  /** "cancelled" for deleted/cancelled events (only present when the caller
   * asked for showDeleted). Cancelled payloads are often sparse — id + status. */
  status?: string | null;
  /** When the invite was created (ISO): the day the meeting was agreed, for the milestone log. */
  created?: string | null;
}

export interface RelationshipSignals {
  inbound90d: number;
  outbound90d: number;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  /** 0–100: recency-weighted mailbox warmth. */
  score: number;
  /** The team's `engagement_bands`: warm from `warm`, hot from `hot`. Set where the settings are read. */
  bands?: { warm: number; hot: number };
}

export class GoogleNotConnected extends Error {
  constructor(message = "Google account not connected") {
    super(message);
    this.name = "GoogleNotConnected";
  }
}

export interface SearchMessagesOpts {
  people: GooglePerson[];
  query?: string | null;
  skip?: number;
  limit?: number;
}

export interface SearchEventsOpts {
  people: GooglePerson[];
  /** Look back/ahead this many days around now. */
  daysBack?: number;
  daysAhead?: number;
  limit?: number;
  /** Include cancelled/deleted events (with `status: "cancelled"`) so a caller
   * can reconcile removals. Off by default — the panel only wants live events. */
  showDeleted?: boolean;
}
