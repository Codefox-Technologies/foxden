/** Returned by both the mock and the real provider. */

export interface GooglePerson {
  name?: string | null;
  email?: string | null;
  /** Only the calendar fills it. */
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
  /** RFC Message-ID, stable across mailboxes. */
  messageIdHeader?: string | null;
  /** `isAutoReply`: not the person writing back. Read from the headers, only on a full fetch. */
  autoReply?: boolean;
  /**
   * An invitation or a response, not an email somebody wrote. Outlook says so on the message; Gmail's carry
   * a `<calendar-…>` Message-ID, which `outboundEmail` reads instead.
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
  /** "cancelled" only when the caller asked for showDeleted; such payloads are often just an id and a status. */
  status?: string | null;
  /** ISO: the day the meeting was agreed, for the milestone log. */
  created?: string | null;
}

export interface RelationshipSignals {
  inbound90d: number;
  outbound90d: number;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  /** 0 to 100, recency-weighted. */
  score: number;
  /** The team's `engagement_bands`: warm from `warm`, hot from `hot`. */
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
  daysBack?: number;
  daysAhead?: number;
  limit?: number;
  /** Include cancelled events (`status: "cancelled"`), so a caller can remove them. Off by default. */
  showDeleted?: boolean;
}
