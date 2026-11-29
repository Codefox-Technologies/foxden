import { createHash } from "node:crypto";
import type {
  CalendarEvent,
  GmailMessage,
  GooglePerson,
  MessagePage,
  SearchEventsOpts,
  SearchMessagesOpts,
} from "./types";

/**
 * Deterministic sample mailbox/calendar built around the deal's actual
 * contacts, so the Gmail/Calendar features work end-to-end with zero
 * Google Cloud setup (GOOGLE_PROVIDER=mock). Same idea as AcmeCRM's
 * MockOutlookProvider. Everything is seeded from the contact's email,
 * so refreshes are stable.
 */

// Nobody's real mailbox and nobody's real offer: this lands on the timelines of
// any instance that runs the mock, whatever it sells.
export const MOCK_SELF_EMAIL = "sales@example.com";
const SELF: GooglePerson = { name: "Sample Sales", email: MOCK_SELF_EMAIL };

const TOPICS: Array<{ subject: string; body: string; inbound: boolean }> = [
  { subject: "Scoping call follow-up", body: "Thanks for the call: sending over the notes we discussed. Keen to see the plan.", inbound: true },
  { subject: "Proposal", body: "Attached is the proposal covering the scope we discussed, with pricing.", inbound: false },
  { subject: "Questions from our team", body: "Our team went through the proposal and has a few questions. Could we set up a call?", inbound: true },
  { subject: "Plan draft", body: "First draft of the rollout plan; the quick wins are in section 2. Call this week to walk through it?", inbound: false },
  { subject: "Timeline question", body: "Our ops lead asked whether we could start before the end of the month. Is that feasible?", inbound: true },
  { subject: "Kickoff logistics", body: "Confirming the kickoff: we'll need one workshop with your team and a named point of contact.", inbound: false },
  { subject: "Demo follow-up", body: "The demo looked great. Could you share pricing for the support plan as well?", inbound: true },
  { subject: "Contract & next steps", body: "Sending the agreement for signature. Once signed we can lock the start date.", inbound: false },
];

function seedInt(seed: string, mod: number): number {
  return parseInt(createHash("sha1").update(seed).digest("hex").slice(0, 8), 16) % mod;
}

function mkId(kind: string, seed: string, i: number): string {
  return `${kind}_${createHash("sha1").update(`${kind}|${seed}|${i}`).digest("hex").slice(0, 16)}`;
}

function personFor(p: GooglePerson): GooglePerson {
  return { name: p.name ?? p.email ?? "Contact", email: p.email ?? "contact@example.com" };
}

export function mockSearchMessages(opts: SearchMessagesOpts, now = new Date()): MessagePage {
  const people = opts.people.filter((p) => p.email);
  if (people.length === 0) return { items: [], hasMore: false };
  const items: GmailMessage[] = [];
  for (const person of people) {
    const email = person.email!.toLowerCase();
    const count = 4 + seedInt(email, 5); // 4–8 messages per contact
    const phase = seedInt(`phase:${email}`, TOPICS.length);
    for (let i = 0; i < count; i++) {
      const topic = TOPICS[(phase + i) % TOPICS.length]!;
      const daysAgo = 2 + i * (3 + seedInt(`${email}:${i}`, 4));
      const receivedAt = new Date(now.getTime() - daysAgo * 86_400_000);
      const from = topic.inbound ? personFor(person) : SELF;
      const to = topic.inbound ? [SELF] : [personFor(person)];
      items.push({
        id: mkId("msg", email, i),
        threadId: mkId("thr", email, Math.floor(i / 2)),
        subject: topic.subject,
        from,
        to,
        cc: [],
        receivedAt: receivedAt.toISOString(),
        snippet: topic.body.slice(0, 120),
        body: topic.body,
        webLink: null,
        // Left as it was: the Message-ID is the key an imported mail is
        // de-duplicated on, so a new one would import every mock mail again.
        messageIdHeader: `<${mkId("mid", email, i)}@mock.codefox.ai>`,
      });
    }
  }
  items.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
  const q = opts.query?.trim().toLowerCase();
  const filtered = q
    ? items.filter((m) => `${m.subject} ${m.body} ${m.from.email}`.toLowerCase().includes(q))
    : items;
  const skip = opts.skip ?? 0;
  const limit = opts.limit ?? 25;
  return { items: filtered.slice(skip, skip + limit), hasMore: filtered.length > skip + limit };
}

export function mockSearchEvents(opts: SearchEventsOpts, now = new Date()): CalendarEvent[] {
  const people = opts.people.filter((p) => p.email);
  if (people.length === 0) return [];
  const events: CalendarEvent[] = [];
  for (const person of people) {
    const email = person.email!.toLowerCase();
    const titles = ["Working session", "Plan review", "Weekly check-in"];
    for (let i = 0; i < 2; i++) {
      const inDays = 1 + i * 3 + seedInt(`evt:${email}:${i}`, 3);
      const startHour = 10 + seedInt(`hr:${email}:${i}`, 6);
      const start = new Date(now.getTime() + inDays * 86_400_000);
      start.setUTCHours(startHour, 0, 0, 0);
      const end = new Date(start.getTime() + 45 * 60_000);
      events.push({
        id: mkId("evt", email, i),
        subject: titles[(i + seedInt(email, titles.length)) % titles.length]!,
        organizer: SELF,
        // Parity with the real provider, which now carries the invite answer.
        // The second of each person's two meetings is declined, so a developer
        // running on mock data sees the rebook path at all.
        attendees: [
          { ...SELF, responseStatus: "accepted" as const },
          { ...personFor(person), responseStatus: i === 1 ? ("declined" as const) : ("accepted" as const) },
        ],
        start: start.toISOString(),
        end: end.toISOString(),
        location: "Google Meet",
        meetingUrl: `https://meet.google.com/${mkId("meet", email, i).slice(4, 14)}`,
        webLink: null,
      });
    }
  }
  events.sort((a, b) => a.start.localeCompare(b.start));
  return events.slice(0, opts.limit ?? 10);
}

export function mockSelfAddresses(): Set<string> {
  return new Set([MOCK_SELF_EMAIL]);
}
