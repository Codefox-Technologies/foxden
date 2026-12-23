import { readDefinition, type SequenceDefinition, type SequenceStep } from "./definition";

/** Every field a person may lack has a fallback, so each passes Before it starts once a mailbox exists. */
export const SEQUENCE_STARTERS = ["new_site_openings", "after_demo_request", "lost_deals", "after_event", "warm_follow_up", "blank"] as const;
export type SequenceStarter = (typeof SEQUENCE_STARTERS)[number];

export const isSequenceStarter = (v: unknown): v is SequenceStarter => typeof v === "string" && (SEQUENCE_STARTERS as readonly string[]).includes(v);

export const STARTER_WORDS: Readonly<Record<SequenceStarter, { name: string; line: string; kind: string }>> = {
  new_site_openings: { name: "New site openings", line: "Cold: an email with a second subject to try, a call, a LinkedIn note, and a last email.", kind: "Cold" },
  after_demo_request: { name: "After a demo request", line: "Warm: two emails and a call, for people who asked to see it.", kind: "Warm" },
  lost_deals: { name: "Lost deals, six months on", line: "Two emails to people whose deal was lost, asking how things stand now.", kind: "Warm" },
  after_event: { name: "After an event", line: "An email, a LinkedIn note and a follow-up, for people you met.", kind: "Warm" },
  warm_follow_up: { name: "Warm follow-up", line: "Two short emails, for a journey's step to add people to.", kind: "Warm" },
  blank: { name: "Untitled sequence", line: "One email to write yourself.", kind: "Start from nothing" },
};

const STEPS: Readonly<Record<SequenceStarter, unknown[]>> = {
  new_site_openings: [
    {
      kind: "email",
      after_days: 0,
      thread: "new",
      subject: "Your new site",
      body: "Hi {{first_name|there}},\n\n{{reason}}. {{line}}\n\nWe fit out sites like yours from the first rack to the last shelf. Would a short call next week help while you plan it?\n\n{{sender_first_name}}",
      variants: [{ key: "b", subject: "A question about the new site", body: "Hi {{first_name|there}},\n\n{{reason}}. {{line}}\n\nWe fit out sites like yours from the first rack to the last shelf. Would a short call next week help while you plan it?\n\n{{sender_first_name}}" }],
    },
    { kind: "call", after_days: 2, note: "Ask how plans for the new site are going, and whether they have chosen who fits it out." },
    { kind: "linkedin", after_days: 2, action: "connect", text: "Hi {{first_name|there}}, I wrote to you about the new site. Glad to connect.", due_within_days: 3 },
    { kind: "email", after_days: 3, thread: "same", subject: null, body: "Hi {{first_name|there}},\n\nOne last note from me: if the new site is still in the plans, I am glad to help. If not, no need to reply.\n\n{{sender_first_name}}" },
  ],
  after_demo_request: [
    { kind: "email", after_days: 0, thread: "new", subject: "Your demo", body: "Hi {{first_name|there}},\n\nThanks for asking to see it.\n\nHere is a time that suits me: {{booking_link|reply with a time that suits you}}\n\n{{sender_first_name}}" },
    { kind: "email", after_days: 2, thread: "same", subject: null, body: "Hi {{first_name|there}},\n\nDid you find a time? Reply here and I will fit around you.\n\n{{sender_first_name}}" },
    { kind: "call", after_days: 2, note: "They asked for a demo and have not booked one: offer a time." },
  ],
  lost_deals: [
    { kind: "email", after_days: 0, thread: "new", subject: "How things stand now", body: "Hi {{first_name|there}},\n\nIt has been a while since we last spoke.\n\nHas anything changed at {{company|your company}} since then? Glad to hear either way.\n\n{{sender_first_name}}" },
    { kind: "email", after_days: 4, thread: "same", subject: null, body: "Hi {{first_name|there}},\n\nNo need to reply if the timing is still wrong. I will not write again about this.\n\n{{sender_first_name}}" },
  ],
  after_event: [
    { kind: "email", after_days: 0, thread: "new", subject: "Good to meet you", body: "Hi {{first_name|there}},\n\nGood to meet you, and thanks for the time.\n\nIf it helps, I am glad to pick up where we left off: {{booking_link|reply with a time that suits you}}\n\n{{sender_first_name}}" },
    { kind: "linkedin", after_days: 1, action: "connect", text: "Hi {{first_name|there}}, good to meet you. Glad to connect.", due_within_days: 3 },
    { kind: "email", after_days: 4, thread: "same", subject: null, body: "Hi {{first_name|there}},\n\nA short follow-up in case my last note got buried.\n\n{{sender_first_name}}" },
  ],
  warm_follow_up: [
    { kind: "email", after_days: 0, thread: "new", subject: "A quick note", body: "Hi {{first_name|there}},\n\nA quick note to ask how things are with you. Is there anything I can help with?\n\n{{sender_first_name}}" },
    { kind: "email", after_days: 3, thread: "same", subject: null, body: "Hi {{first_name|there}},\n\nJust checking this reached you. Reply any time.\n\n{{sender_first_name}}" },
  ],
  blank: [{ kind: "email", after_days: 0, thread: "new", subject: "", body: "Hi {{first_name|there}},\n\n\n\n{{sender_first_name}}" }],
};

export function starterDefinition(starter: SequenceStarter, mailboxIds: string[]): SequenceDefinition {
  const read = readDefinition({ version: 1, mailbox_ids: mailboxIds, window: null, tracking: { opens: false, clicks: false }, steps: STEPS[starter] });
  if ("error" in read) throw new Error(`the ${starter} starter does not read: ${read.error}`);
  return read.definition;
}

export const starterKinds = (starter: SequenceStarter): SequenceStep["kind"][] => (STEPS[starter] as Array<{ kind: SequenceStep["kind"] }>).map((s) => s.kind);
