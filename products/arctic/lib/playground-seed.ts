import { createHash, randomBytes } from "node:crypto";
import { withBasePath } from "@codefox/shared/http/base-path";
import { actionItemId } from "@/lib/action-items";
import { createBookingType, defaultBookingTypeInput } from "@/lib/booking";
import { appendTranscriptSegment, deleteMeeting, getDb, listMeetings, upsertMeeting } from "@/lib/db";
import { notify } from "@/lib/notifications";
import type { InvitedAttendee, Meeting, TranscriptSegment } from "@/lib/types";

// What a playground visitor finds in their own workspace: a week that looks lived in. A team of
// twelve with faces, a history of finished calls to read, search and ask about, a couple of calls
// already done today, and a schedule with more to come, so nothing needs connecting first.
//
// Two parts. The history is written once per workspace. The day is written on the first sign-in
// of each (UTC) day, relative to that moment: the previous day's calls that never happened go, its
// finished calls stay as history. Every sign-in asks (lib/admission.ts) and each part answers once.
//
// Nothing here can reach a real call. The upcoming rows are calendar rows with no connection
// behind them, so their owner's rule is "none": the due sweep never sends a notetaker (lib/sync.ts)
// and settles each one as `not_recorded` once its time passes. Their links are placeholders.
// The people use example.com addresses (reserved, never delivered); the faces are DiceBear's
// Notionists (CC0), in public/playground/people. All of it is deleted with the rest after the
// retention window.

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

interface Person {
  name: string;
  slug: string;
}

const P = {
  maya: { name: "Maya Chen", slug: "maya-chen" },
  daniel: { name: "Daniel Okafor", slug: "daniel-okafor" },
  priya: { name: "Priya Nair", slug: "priya-nair" },
  sam: { name: "Sam Rivera", slug: "sam-rivera" },
  alex: { name: "Alex Morgan", slug: "alex-morgan" },
  lena: { name: "Lena Fischer", slug: "lena-fischer" },
  tomas: { name: "Tomás Silva", slug: "tomas-silva" },
  aisha: { name: "Aisha Bello", slug: "aisha-bello" },
  jonas: { name: "Jonas Berg", slug: "jonas-berg" },
  noor: { name: "Noor Haddad", slug: "noor-haddad" },
  ruby: { name: "Ruby Park", slug: "ruby-park" },
  kofi: { name: "Kofi Mensah", slug: "kofi-mensah" },
} satisfies Record<string, Person>;

type Line = [who: Person, text: string];

interface Finished {
  key: string;
  title: string;
  /** Start, relative to the moment the part is written. Negative: in the past. */
  at: number;
  minutes: number;
  platform: keyof typeof URLS;
  people: Person[];
  tldr: string;
  topics: string[];
  decisions: string[];
  actions: Array<{ text: string; owner: Person; done?: boolean }>;
  notes: string;
  lines: Line[];
  /** Filed in the archive the day after the call, so the Archive view has something in it. */
  archived?: boolean;
}

interface Upcoming {
  key: string;
  title: string;
  at: number;
  minutes: number;
  platform: keyof typeof URLS;
  people: Person[];
  /** One invitee who has not answered yet, so the schedule shows a mix. */
  pending?: Person;
}

const HISTORY: Finished[] = [
  {
    key: "kickoff",
    archived: true,
    title: "Quarterly kickoff: three big bets and one snack budget",
    at: -6 * DAY - 2 * HOUR,
    minutes: 42,
    platform: "google_meet",
    people: [P.jonas, P.maya, P.daniel, P.aisha, P.lena],
    tldr: "The quarter's three bets are self-serve onboarding, a partner programme and halving support response time. Aisha found budget for all three, and for the snacks.",
    topics: ["Quarter goals", "Budget", "Hiring", "Snacks"],
    decisions: [
      "Three bets this quarter: self-serve onboarding, partners, faster support.",
      "Hire one senior product designer before the end of the month.",
      "The snack budget survives, with a fruit quota.",
    ],
    actions: [
      { text: "Write the one-page brief for each bet", owner: P.maya, done: true },
      { text: "Open the senior product designer role", owner: P.jonas, done: true },
      { text: "Share the quarter budget sheet with leads", owner: P.aisha },
    ],
    notes: "## The three bets\n1. Self-serve onboarding (Maya)\n2. Partner programme (Lena with Kofi)\n3. Support response under two hours (Priya)\n\n## Budget\nAisha confirmed all three fit, with a small reserve.\n\n## Hiring\nOne senior product designer. Jonas opens the role this week.\n\n## Snacks\nKept. A fruit quota was negotiated.",
    lines: [
      [P.jonas, "Welcome back, everyone. Three bets for the quarter, and we leave with owners for each."],
      [P.maya, "Onboarding first. Half our trial users stall before they invite anyone. Self-serve setup fixes most of that."],
      [P.lena, "I would like partners as the second bet. Kofi's agency alone could bring twenty customers."],
      [P.daniel, "And support. We are at six hours to first reply. Two hours is doable with better routing."],
      [P.aisha, "I ran the numbers. All three fit, with a reserve. The snack line is under review, though."],
      [P.lena, "The snack line is not under review."],
      [P.aisha, "Fine. It stays, but with a fruit quota."],
      [P.jonas, "Deal. Maya writes the briefs, I open the designer role, Aisha shares the budget sheet."],
    ],
  },
  {
    key: "renewal",
    title: "Northwind Labs: renewal and the wish list",
    at: -4 * DAY + 1 * HOUR,
    minutes: 31,
    platform: "zoom",
    people: [P.tomas, P.alex, P.priya],
    tldr: "Northwind renews for two years at 40 seats if SSO ships this quarter. Alex wants faster exports and a named support contact.",
    topics: ["Renewal", "SSO", "Exports", "Support"],
    decisions: ["Offer a two-year renewal at 40 seats.", "Priya becomes Northwind's named support contact."],
    actions: [
      { text: "Send the two-year renewal quote", owner: P.tomas, done: true },
      { text: "Confirm the SSO ship date with Daniel", owner: P.tomas },
      { text: "Introduce herself as Northwind's support contact", owner: P.priya, done: true },
    ],
    notes: "## Where they are\nHappy overall, growing from 25 to 40 seats.\n\n## The ask\nSSO this quarter (blocking for their IT team), faster CSV exports, one named support person.\n\n## Next\nTwo-year quote, SSO date confirmed in writing.",
    lines: [
      [P.tomas, "Alex, thanks for the time. You are coming up on renewal, so I wanted to hear how the year went."],
      [P.alex, "Good year. We are growing to about forty seats. The one thing IT keeps asking about is single sign-on."],
      [P.tomas, "SSO is scheduled for this quarter. If we confirm a date, would a two-year term work?"],
      [P.alex, "If SSO lands, yes. And exports. A big CSV takes minutes right now."],
      [P.priya, "I can take exports to engineering today. I would also like to be your named support contact."],
      [P.alex, "That would help a lot. A name beats a queue."],
      [P.tomas, "Great. Two-year quote at forty seats, SSO date in writing, Priya as your contact."],
    ],
  },
  {
    key: "crit",
    title: "Design crit: the new onboarding (bring opinions)",
    at: -3 * DAY - 1 * HOUR,
    minutes: 36,
    platform: "google_meet",
    people: [P.sam, P.maya, P.ruby, P.daniel],
    tldr: "The checklist layout won over the wizard. Ruby's empty-state illustrations stay, the progress bar goes, and step three gets cut entirely.",
    topics: ["Checklist vs wizard", "Empty states", "Progress", "Copy"],
    decisions: [
      "Ship the checklist layout, not the wizard.",
      "Remove step three (team settings); it moves to after setup.",
      "Keep Ruby's empty-state illustrations.",
    ],
    actions: [
      { text: "Update the prototype with the checklist and two steps fewer", owner: P.sam, done: true },
      { text: "Rewrite the checklist copy in plain words", owner: P.maya },
      { text: "Estimate the checklist build", owner: P.daniel },
    ],
    notes: "## Checklist or wizard\nChecklist: people can skip around and come back.\n\n## Cut\nStep three (team settings) is not needed to get value.\n\n## Delight\nRuby's empty states tested well. Keep them.",
    lines: [
      [P.sam, "Two options today: a five-step wizard, or a checklist on the home screen. Be honest."],
      [P.daniel, "The checklist. Wizards trap people when they do not have an answer yet."],
      [P.maya, "Agreed. And does anyone need team settings before they have seen a single meeting?"],
      [P.sam, "Good point. Cutting step three. It can come after setup."],
      [P.ruby, "Can the empty states keep the little illustrations? People smiled at them in testing."],
      [P.maya, "They stay. The progress bar can go, though; the checklist already shows progress."],
      [P.sam, "Updating the prototype today. Daniel, can you estimate the build by Thursday?"],
      [P.daniel, "Thursday works."],
    ],
  },
  {
    key: "launch",
    title: "Launch planning: picking the date",
    at: -2 * DAY - 3 * HOUR,
    minutes: 24,
    platform: "google_meet",
    people: [P.maya, P.daniel, P.priya],
    tldr: "Launch is set for the 18th, after a two-week beta. Daniel load-tests signup first, Priya extends support hours, and the free tier stays for a quarter.",
    topics: ["Launch date", "Beta", "Support readiness", "Pricing page"],
    decisions: ["Launch on the 18th, after a two-week beta.", "Keep the free tier for the first quarter.", "Support hours extend to 8pm for launch week."],
    actions: [
      { text: "Send the beta invitation list to Daniel", owner: P.maya },
      { text: "Finish the pricing page copy", owner: P.priya },
      { text: "Load-test signup at ten times expected traffic", owner: P.daniel },
      { text: "Draft the launch day support rota", owner: P.priya, done: true },
    ],
    notes: "## Launch date\nThe 18th is realistic if the beta starts on the 4th.\n\n## Beta\nTwenty invited teams, feedback form after day three.\n\n## Support\nExtended hours for launch week, rota drafted.\n\n## Risk\nSignup under load is untested; Daniel runs the test before the beta.",
    lines: [
      [P.maya, "Thanks for joining. Today we lock the launch date so everyone can plan around it."],
      [P.daniel, "Engineering is ready for the 18th if the beta starts on the 4th. I want to prove signup under load first."],
      [P.priya, "Support can cover that. I would like to extend our hours to eight in the evening for launch week."],
      [P.maya, "Agreed. Two-week beta, about twenty teams. I will send Daniel the list this week."],
      [P.daniel, "I will load-test at ten times expected traffic and report back before the beta opens."],
      [P.maya, "Last question: the free tier stays for the first quarter, then we review. Objections?"],
      [P.priya, "None. Decision made."],
    ],
  },
  {
    key: "interview",
    title: "Customer interview: where onboarding hurts",
    at: -1 * DAY - 5 * HOUR,
    minutes: 18,
    platform: "teams",
    people: [P.sam, P.alex],
    tldr: "Alex got lost at the integrations step and wants a checklist. They love the summaries, which save about thirty minutes a call, and would pay for team sharing.",
    topics: ["Onboarding", "Integrations", "Summaries", "Team sharing"],
    decisions: ["Add a setup checklist to the first screen.", "Prioritise team sharing in the next release."],
    actions: [
      { text: "Mock up the onboarding checklist", owner: P.sam, done: true },
      { text: "Follow up with Alex after the next release", owner: P.sam },
    ],
    notes: "## What went well\nSummaries save Alex about thirty minutes after every call.\n\n## What did not\nThe integrations step gave no sense of what was required.\n\n## Ask\nA setup checklist, and sharing meetings with teammates.",
    lines: [
      [P.sam, "Thanks for making time, Alex. How did your first week go?"],
      [P.alex, "Great once I was set up. The summaries after each call save me around half an hour."],
      [P.sam, "And the setup itself?"],
      [P.alex, "The integrations step lost me. I could not tell what was required and what was optional."],
      [P.sam, "Anything you wish we had?"],
      [P.alex, "Sharing a meeting with my team. Right now I copy the notes by hand. I would pay for that."],
      [P.sam, "Noted. A checklist mock-up is coming, and sharing goes to the top of the list."],
    ],
  },
  {
    key: "staging",
    title: "Weekly sync: who broke staging?",
    at: -1 * DAY + 2 * HOUR,
    minutes: 27,
    platform: "google_meet",
    people: [P.daniel, P.noor, P.ruby, P.jonas],
    tldr: "Nobody broke staging: a certificate expired at 3am. Noor adds expiry alerts, Ruby gets the first-responder badge, and deploys move to Tuesday and Thursday.",
    topics: ["Staging outage", "Alerts", "Deploy days", "On-call"],
    decisions: ["Deploys move to Tuesdays and Thursdays.", "Certificate expiry alerts at 14 and 3 days."],
    actions: [
      { text: "Add certificate expiry alerts", owner: P.noor, done: true },
      { text: "Write up the staging incident in one page", owner: P.ruby },
      { text: "Publish the new deploy calendar", owner: P.daniel },
    ],
    notes: "## What happened\nThe staging certificate expired overnight. Ruby spotted it first.\n\n## Fixes\nExpiry alerts at 14 and 3 days.\n\n## Process\nDeploy days are Tuesday and Thursday from now on.",
    lines: [
      [P.jonas, "First item, and I am smiling: who broke staging?"],
      [P.noor, "Nobody, as it turns out. The certificate expired at three in the morning."],
      [P.ruby, "I noticed it when the login page went red. I thought I had done it."],
      [P.daniel, "You get the first-responder badge, Ruby. Noor, can we alert before it happens next time?"],
      [P.noor, "Alerts at fourteen days and three days. Already half done."],
      [P.jonas, "And let's stop deploying on Fridays. Tuesdays and Thursdays only."],
      [P.daniel, "I will publish the calendar today."],
    ],
  },
];

/** The day's finished calls, earlier today. */
const TODAY_DONE: Finished[] = [
  {
    key: "standup",
    title: "Morning standup",
    at: -4 * HOUR,
    minutes: 12,
    platform: "google_meet",
    people: [P.daniel, P.sam, P.noor, P.ruby, P.priya],
    tldr: "Checklist build is halfway, exports are twice as fast, and Ruby is blocked on design tokens until Sam shares them after lunch.",
    topics: ["Progress", "Blockers"],
    decisions: ["Ruby pairs with Sam after lunch on the tokens."],
    actions: [
      { text: "Share the design tokens with Ruby", owner: P.sam },
      { text: "Post the export benchmark in the channel", owner: P.daniel, done: true },
    ],
    notes: "## Yesterday\nChecklist build halfway. Exports twice as fast.\n\n## Today\nSSO review, tokens for Ruby.\n\n## Blockers\nRuby needs the tokens.",
    lines: [
      [P.daniel, "Quick one. Checklist build is about halfway, and exports are twice as fast as last week."],
      [P.priya, "Support queue is down to eleven. Northwind's export ticket can close."],
      [P.noor, "SSO review this afternoon. Nothing blocking."],
      [P.ruby, "I am stuck on the design tokens for the empty states."],
      [P.sam, "My fault. Let's pair right after lunch and I will share them."],
      [P.daniel, "Great. That is everyone. Have a good one."],
    ],
  },
  {
    key: "pricing",
    title: "Pricing workshop: is 29 the magic number?",
    at: -2 * HOUR,
    minutes: 45,
    platform: "zoom",
    people: [P.aisha, P.tomas, P.maya, P.lena],
    tldr: "The team picked 29 a seat for Team and 49 for Business, with annual billing at two months free. Tomás tests it on five live deals before it goes on the site.",
    topics: ["Plans", "Price points", "Annual discount", "Rollout"],
    decisions: ["Team at 29 a seat, Business at 49.", "Annual billing gets two months free.", "Test on five live deals before publishing."],
    actions: [
      { text: "Quote the new prices on five live deals", owner: P.tomas },
      { text: "Model revenue at three adoption rates", owner: P.aisha },
      { text: "Draft the pricing page", owner: P.lena },
    ],
    notes: "## Plans\nTeam and Business; the free tier stays for now.\n\n## Prices\n29 and 49 per seat per month.\n\n## Annual\nTwo months free.\n\n## Rollout\nFive live deals first, then the site.",
    lines: [
      [P.aisha, "Three candidates for Team: 24, 29 and 35. The data likes 29."],
      [P.tomas, "Prospects flinch at 35. At 29 nobody has blinked in the last ten calls."],
      [P.maya, "And Business at 49 leaves room for SSO and the audit log to justify the jump."],
      [P.lena, "Annual billing at two months free reads well on a pricing page."],
      [P.aisha, "Agreed. Before we publish, can we test it on real deals?"],
      [P.tomas, "Five live deals this week. I will report back on Friday."],
      [P.maya, "Then 29 and 49 it is, pending Tomás's five."],
    ],
  },
];

const TODAY_AHEAD: Upcoming[] = [
  { key: "one-on-one", title: "1:1 with Jonas", at: 1 * HOUR, minutes: 30, platform: "google_meet", people: [P.jonas] },
  {
    key: "demo",
    title: "Demo dry run (please don't crash)",
    at: 3 * HOUR,
    minutes: 45,
    platform: "zoom",
    people: [P.tomas, P.daniel, P.lena],
    pending: P.lena,
  },
  { key: "tomorrow-investors", title: "Investor update rehearsal", at: 1 * DAY - 2 * HOUR, minutes: 60, platform: "google_meet", people: [P.jonas, P.aisha, P.maya] },
  {
    key: "tomorrow-panel",
    title: "Hiring panel: Senior Product Designer",
    at: 1 * DAY + 3 * HOUR,
    minutes: 60,
    platform: "teams",
    people: [P.sam, P.maya, P.ruby],
    pending: P.ruby,
  },
  { key: "partner", title: "Partner call: Kofi from Lumen Studio", at: 2 * DAY + 1 * HOUR, minutes: 30, platform: "zoom", people: [P.lena, P.kofi] },
  {
    key: "retro",
    title: "Retro and pizza",
    at: 3 * DAY + 4 * HOUR,
    minutes: 50,
    platform: "google_meet",
    people: [P.daniel, P.noor, P.ruby, P.sam, P.priya, P.jonas],
    pending: P.jonas,
  },
];

const URLS: Record<Exclude<Meeting["platform"], "unknown">, string> = {
  google_meet: "https://meet.google.com/sample-playground",
  zoom: "https://zoom.us/j/0000000000",
  teams: "https://teams.microsoft.com/l/meetup-join/sample-playground",
};

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const emailOf = (p: Person) => `${p.slug.replace(/-/g, ".")}@example.com`;
const imageOf = (p: Person) => withBasePath(`/playground/people/${p.slug}.svg`);
/** To the quarter hour, so a seeded call never starts at 10:07. */
const quarter = (ms: number) => Math.round(ms / (15 * MIN)) * 15 * MIN;

function attendees(people: Person[], pending?: Person): InvitedAttendee[] {
  return people.map((p) => ({
    email: emailOf(p),
    displayName: p.name,
    image: imageOf(p),
    responseStatus: p === pending ? "needsAction" : "accepted",
    isOrgMember: true,
  }));
}

function finished(orgId: string, userId: string, id: string, s: Finished, start: number): { meeting: Meeting; segments: TranscriptSegment[] } {
  const botId = `seed-bot-${id.slice(5)}`;
  const segments: TranscriptSegment[] = s.lines.map(([who, text], i) => ({
    id: `${id}-s${i}`,
    t: Math.round((i * s.minutes * 60) / s.lines.length),
    speaker: who.name,
    speakerId: `p_${hash(who.name)}`,
    text,
  }));
  const meeting: Meeting = {
    id,
    orgId,
    createdBy: userId,
    visibility: "private",
    source: "calendar",
    calendarEventId: `${id}:${new Date(start).toISOString()}`,
    title: s.title,
    platform: s.platform,
    meetingUrl: URLS[s.platform],
    botId,
    startedAt: new Date(start).toISOString(),
    durationSec: s.minutes * 60,
    status: "done",
    participants: s.people.map((p) => p.name),
    invitedAttendees: attendees(s.people),
    organizerSelf: true,
    selfResponseStatus: "accepted",
    rawNotes: "",
    enhancedNotes: s.notes,
    summary: {
      tldr: s.tldr,
      decisions: s.decisions,
      topics: s.topics,
      actionItems: s.actions.map((a) => ({ id: actionItemId(a.text), text: a.text, owner: a.owner.name, done: a.done ?? false })),
    },
    transcript: [],
  };
  return { meeting, segments };
}

function upcoming(orgId: string, userId: string, id: string, s: Upcoming, start: number): Meeting {
  return {
    id,
    orgId,
    createdBy: userId,
    visibility: "private",
    source: "calendar",
    calendarEventId: `${id}:${new Date(start).toISOString()}`,
    title: s.title,
    platform: s.platform,
    meetingUrl: URLS[s.platform],
    botId: null,
    startedAt: new Date(start).toISOString(),
    durationSec: s.minutes * 60,
    status: "upcoming",
    participants: [],
    invitedAttendees: attendees(s.people, s.pending),
    organizerSelf: true,
    selfResponseStatus: "accepted",
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
  };
}

async function writeFinished(orgId: string, userId: string, id: string, s: Finished, start: number): Promise<void> {
  const { meeting, segments } = finished(orgId, userId, id, s, start);
  await upsertMeeting(s.archived ? { ...meeting, archivedAt: new Date(start + DAY).toISOString() } : meeting);
  for (const seg of segments) await appendTranscriptSegment(meeting.botId!, seg);
}

/** Two links, and three guests booked on them over the coming days. */
async function writeBooking(orgId: string, userId: string, now: number): Promise<void> {
  const db = getDb();
  if (!db) return;
  const [has] = await db<{ n: number }[]>`select count(*)::int as n from booking_types where user_id = ${userId}`;
  if (has.n > 0) return;
  const tag = hash(orgId).slice(0, 6);
  const base = defaultBookingTypeInput("Europe/London");
  const intro = await createBookingType({ userId, orgId }, {
    ...base, slug: `intro-${tag}`, title: "30-minute intro", description: "A first conversation about what you need.",
  });
  const demo = await createBookingType({ userId, orgId }, {
    ...base, slug: `demo-${tag}`, title: "Product demo", durationMin: 45, description: "A walkthrough of the product, with time for questions.",
  });
  const guests: Array<[typeof intro, number, number, string, string, string]> = [
    [intro, 28, 30, "Riley Adams", "riley.adams@example.com", "Interested in the team plan."],
    [demo, 2 * 24 + 6, 45, "Morgan Ellis", "morgan@example.com", "We run about 30 client meetings a week."],
    [intro, 4 * 24 + 2, 30, "Casey Ng", "casey.ng@example.com", ""],
  ];
  for (const [type, inHours, minutes, name, email, note] of guests) {
    if (type === "slug_taken") continue;
    const start = quarter(now + inHours * HOUR);
    await db`
      insert into bookings (id, type_id, user_id, org_id, title, starts_at, ends_at, guest_name, guest_email, guest_note,
                            guest_time_zone, status, cancel_token_hash)
      values (${`bk_${randomBytes(12).toString("base64url")}`}, ${type.id}, ${userId}, ${orgId}, ${`${type.title} with ${name}`},
              ${new Date(start).toISOString()}, ${new Date(start + minutes * 60_000).toISOString()}, ${name}, ${email}, ${note},
              ${"Europe/London"}, ${"confirmed"}, ${hash(randomBytes(16).toString("hex"))})
      on conflict do nothing`;
  }
}

/** The id prefixes: `seed_h` for the history, `seed_d<day>_` for a day's calls. */
const historyId = (orgId: string, key: string) => `seed_h${hash(`${orgId}:${key}`)}`;
const dayTag = (now: number) => new Date(now).toISOString().slice(0, 10).replace(/-/g, "");
const dayId = (orgId: string, day: string, key: string) => `seed_d${day}_${hash(`${orgId}:${day}:${key}`)}`;

export async function seedPlaygroundWorkspace(orgId: string, userId: string, now = Date.now()): Promise<void> {
  const existing = await listMeetings(orgId, userId);
  const ids = new Set(existing.map((m) => m.id));

  if (!ids.has(historyId(orgId, HISTORY[0]!.key))) {
    // The first samples (`seed_<hash>`, "Sample: ..."), which this history replaces.
    for (const m of existing) if (/^seed_[0-9a-f]{16}$/.test(m.id)) await deleteMeeting(m.id, orgId);
    for (const s of HISTORY) await writeFinished(orgId, userId, historyId(orgId, s.key), s, quarter(now + s.at));
    // The bell: what happened on these calls while the visitor was away, and one a teammate shared.
    await notify([
      { userId, kind: "notes_ready", meetingId: historyId(orgId, "staging"), meetingTitle: "Weekly sync: who broke staging?" },
      { userId, kind: "meeting_shared", meetingId: historyId(orgId, "crit"), meetingTitle: "Design crit: the new onboarding (bring opinions)", actorName: "Sam Rivera" },
    ]);
  }
  await writeBooking(orgId, userId, now);

  const day = dayTag(now);
  if (ids.has(dayId(orgId, day, TODAY_DONE[0]!.key))) return;
  // An earlier day's calls that never happened would double today's schedule: they go, its finished calls stay.
  for (const m of existing) {
    if (m.id.startsWith("seed_d") && !m.id.startsWith(`seed_d${day}_`) && m.status !== "done") await deleteMeeting(m.id, orgId);
  }
  for (const s of TODAY_DONE) await writeFinished(orgId, userId, dayId(orgId, day, s.key), s, quarter(now + s.at));
  for (const s of TODAY_AHEAD) await upsertMeeting(upcoming(orgId, userId, dayId(orgId, day, s.key), s, quarter(now + s.at)));
}
