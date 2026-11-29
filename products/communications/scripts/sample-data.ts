import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { config } from "@/lib/config";
import { createDatabase, type Database } from "@/lib/db/client";

/**
 * Fill an inbox with sample conversations that look like real ones.
 *
 * `dev-seed.ts` is the other seeder and deliberately stays as it is: it makes three demonstration
 * inboxes whose message bodies say "This is synthetic demonstration data", which is right for a
 * local walk-through and wrong for a screen anybody is shown. This one writes into an inbox that
 * already exists and reads, at a glance, like a working inbox: a spread of statuses, threads with
 * more than one message, a staff reply, an internal note, timestamps across the last few days.
 *
 * **Every contact is suffixed `(sample)`, and that is not decoration.** An install's own inbox can
 * be reachable from the internet, so a real visitor's conversation can land beside these. The
 * suffix is what lets a person — or a later cleanup — tell the two apart for good. The same marker
 * is already used by the Acme University demonstration data for the same reason.
 *
 * The staff replies are attributed to a named, existing account, because `messages_check` refuses an
 * outgoing message with no author unless the agent wrote it. Marking them agent-authored instead
 * would have satisfied the constraint by claiming the product answered automatically when it did
 * not, so the caller names whose account appears and the script refuses an address it cannot find.
 *
 * No visitor session is written. Nothing needs one to render — the inbox reads conversations and
 * their messages — and a seeded session whose token could be derived from a fixed string would let
 * anybody resume a sample conversation on a reachable instance. So the messages carry no
 * `visitor_session_id`, which is nullable for exactly this kind of row.
 *
 * Reversible on purpose: every row has a derived, fixed id, so `--remove` deletes exactly what
 * this script inserted and nothing else. Writing sample rows into a live database is only a
 * reasonable thing to do if taking them back out is one command.
 */

const PREFIX = "00000000-0000-4000-9000-0000";
/** Fixed ids, by row kind and position, so a second run updates nothing and `--remove` is exact. */
const id = (kind: 1 | 2 | 4 | 5, n: number, m = 0) =>
  `${PREFIX}${String(kind)}${String(n).padStart(3, "0")}${String(m).padStart(4, "0")}`;

type Turn = { from: "visitor" | "staff" | "note"; body: string; hoursAgo: number };
type Thread = {
  name: string;
  email: string | null;
  subject: string;
  status: "open" | "waiting" | "resolved";
  turns: Turn[];
};

/* Written to read like the questions this product actually gets: short, specific, and about the
   thing the visitor was in the middle of. Nothing here names a real customer. */
const THREADS: Thread[] = [
  {
    name: "Lerato Mokoena (sample)", email: "lerato.mokoena@example.com",
    subject: "Which plan covers three sites?", status: "resolved",
    turns: [
      { from: "visitor", body: "Hi, we run three branches and want one account that covers all of them. Is that one subscription or three?", hoursAgo: 139 },
      { from: "staff", body: "One subscription covers every site on the same account. You add each branch under Settings and they share the same billing.", hoursAgo: 137 },
      { from: "visitor", body: "That is what I hoped. Thank you.", hoursAgo: 136 },
    ],
  },
  {
    name: "Daniel Okonkwo (sample)", email: "d.okonkwo@example.com",
    subject: "Export before we migrate", status: "resolved",
    turns: [
      { from: "visitor", body: "Before we commit, can we get our data out again later? We have been burned by that before.", hoursAgo: 121 },
      { from: "staff", body: "Yes, someone who can manage Culpeo can download everything as one JSON file from Settings, including conversations and knowledge. Nothing is held back.", hoursAgo: 119 },
    ],
  },
  {
    name: "Priya Raghunathan (sample)", email: "priya.r@example.com",
    subject: "Widget not appearing on the pricing page", status: "resolved",
    turns: [
      { from: "visitor", body: "The chat shows on our home page but not on /pricing. Same script tag.", hoursAgo: 96 },
      { from: "note", body: "Their allowed origins list only had the apex, not www. Asked them to add both.", hoursAgo: 95 },
      { from: "staff", body: "Your allowed origins only listed the apex domain, and /pricing is served from www. Add the www origin in Settings and the launcher will appear there too.", hoursAgo: 95 },
      { from: "visitor", body: "Added it, works now. Thanks for the quick look.", hoursAgo: 94 },
    ],
  },
  {
    name: "Thabo Nkosi (sample)", email: null,
    subject: "Do you support WhatsApp?", status: "resolved",
    turns: [
      { from: "visitor", body: "Most of our customers message on WhatsApp rather than web chat. Can they reach us the same way?", hoursAgo: 72 },
      { from: "staff", body: "Yes. You connect your own WhatsApp business number and those messages arrive in this same inbox, with the same history and the same drafting.", hoursAgo: 70 },
    ],
  },
  {
    name: "Mariam El-Amin (sample)", email: "mariam.elamin@example.com",
    subject: "Can the AI answer out of hours?", status: "resolved",
    turns: [
      { from: "visitor", body: "We get a lot of questions at night. Can something answer before we are back at our desks?", hoursAgo: 68 },
      { from: "staff", body: "It can. An inbox set to automatic answers on its own from the knowledge you approved, hands over when it is unsure, and stops the moment one of your team replies.", hoursAgo: 66 },
      { from: "visitor", body: "And it only uses what we published? That was our worry.", hoursAgo: 65 },
      { from: "staff", body: "Only what you published, with citations on each draft so you can check where an answer came from.", hoursAgo: 65 },
    ],
  },
  {
    name: "Johan Pretorius (sample)", email: "johan@example.com",
    subject: "Invoice address is wrong", status: "resolved",
    turns: [
      { from: "visitor", body: "Our last invoice has the old office address. Where do I change it?", hoursAgo: 54 },
      { from: "staff", body: "Under Settings, in the billing details. Changing it there applies to the next invoice; tell me if you need the last one reissued.", hoursAgo: 53 },
    ],
  },
  {
    name: "Ana Beatriz Costa (sample)", email: "ana.costa@example.com",
    subject: "Two people answering at once", status: "resolved",
    turns: [
      { from: "visitor", body: "Twice now two of us have replied to the same person with different answers. Is there a way to avoid that?", hoursAgo: 45 },
      { from: "staff", body: "Assign the conversation to yourself and it shows as yours in the list, so a colleague can see it is being handled before they start typing.", hoursAgo: 44 },
    ],
  },
  {
    name: "Kwame Mensah (sample)", email: "k.mensah@example.com",
    subject: "Slack instead of the inbox", status: "open",
    turns: [
      { from: "visitor", body: "My team lives in Slack. Would they have to come here to answer, or can they do it from a Slack thread?", hoursAgo: 21 },
      { from: "staff", body: "From the thread. Each conversation opens its own thread in a channel you name, and a reply typed there reaches the visitor.", hoursAgo: 20 },
      { from: "visitor", body: "Good. One more thing: can we still take a conversation back over here if it gets complicated?", hoursAgo: 19 },
    ],
  },
  {
    name: "Siphokazi Dlamini (sample)", email: "s.dlamini@example.com",
    subject: "Self-hosting on our own server", status: "open",
    turns: [
      { from: "visitor", body: "Our policy is that customer data stays on infrastructure we control. Is that possible with this?", hoursAgo: 11 },
      { from: "note", body: "Procurement-led, likely to ask about the licence next. Worth a proper written answer.", hoursAgo: 10 },
      { from: "staff", body: "It is the normal way to run it: the application and its database on a box you own, installed from the repository. Nothing has to leave your infrastructure.", hoursAgo: 10 },
    ],
  },
  {
    name: "Noor Haddad (sample)", email: "noor.haddad@example.com",
    subject: "Knowledge import from our help centre", status: "waiting",
    turns: [
      { from: "visitor", body: "We have about two hundred help articles already. Can those be loaded in rather than retyped?", hoursAgo: 7 },
      { from: "staff", body: "They can be imported and then published once you have read them through. Could you send a link to the help centre so I can check the format?", hoursAgo: 6 },
    ],
  },
  {
    name: "Chen Wei (sample)", email: null,
    subject: "Pricing for a small team", status: "waiting",
    turns: [
      { from: "visitor", body: "There are four of us. What would this cost per month?", hoursAgo: 4 },
      { from: "staff", body: "Let me get you the right number for a team that size rather than guess; I will come back to you today.", hoursAgo: 3 },
    ],
  },
  {
    name: "Fatima Zahra Idrissi (sample)", email: "f.idrissi@example.com",
    subject: "Attachment did not upload", status: "open",
    turns: [
      { from: "visitor", body: "I tried to send a screenshot of the error and it would not attach. The file is a 4MB PNG.", hoursAgo: 2 },
    ],
  },
];

export async function seedSampleConversations(
  db: Database,
  inboxSlug: string,
  staffEmail: string,
): Promise<{ conversations: number; messages: number; contacts: number }> {
  return db.transaction(async (tx) => {
    const found = await tx.execute(sql`select id from inboxes where slug = ${inboxSlug} limit 1`);
    const inbox = found[0] as { id: string } | undefined;
    // Named rather than created: this script populates an inbox somebody already decided to have,
    // so a typo in the slug must stop rather than quietly invent a channel.
    if (!inbox) throw new Error(`No inbox with slug "${inboxSlug}". Create it first, or check the spelling.`);

    // `messages_check` requires every outgoing message and every note to name a real staff account:
    // a human reply is attributable or it is not written. So the staff member whose name appears on
    // these replies is an argument rather than a literal — nobody is put in the transcript by default.
    const staffRows = await tx.execute(sql`
      select id, name from users where lower(email) = ${staffEmail.trim().toLowerCase()} and status = 'active' limit 1`);
    const staff = staffRows[0] as { id: string; name: string } | undefined;
    if (!staff) throw new Error(`No active staff account for "${staffEmail}". The replies in this sample data are attributed to a real account, so it has to exist.`);

    for (const [n, thread] of THREADS.entries()) {
      const contactId = id(1, n), identityId = id(2, n), conversationId = id(4, n);
      const last = thread.turns[thread.turns.length - 1]!;
      const first = thread.turns[0]!;
      await tx.execute(sql`
        insert into contacts (id, name, email, email_verified, created_at)
        values (${contactId}::uuid, ${thread.name}, ${thread.email}, ${thread.email !== null},
                now() - make_interval(hours => ${first.hoursAgo}))
        on conflict (id) do nothing`);
      await tx.execute(sql`
        insert into channel_identities (id, inbox_id, contact_id, channel, external_id)
        values (${identityId}::uuid, ${inbox.id}::uuid, ${contactId}::uuid, 'web', ${`sample-${n}`})
        on conflict (id) do nothing`);
      await tx.execute(sql`
        insert into conversations (id, inbox_id, contact_id, subject, preview, status, waiting_since, created_at, updated_at)
        values (${conversationId}::uuid, ${inbox.id}::uuid, ${contactId}::uuid, ${thread.subject},
                ${last.body.slice(0, 160)}, ${thread.status},
                ${thread.status === "waiting" ? sql`now() - make_interval(hours => ${last.hoursAgo})` : sql`null`},
                now() - make_interval(hours => ${first.hoursAgo}),
                now() - make_interval(hours => ${last.hoursAgo}))
        on conflict (id) do nothing`);
      for (const [m, turn] of thread.turns.entries()) {
        const kind = turn.from === "visitor" ? "incoming" : turn.from === "staff" ? "outgoing" : "note";
        await tx.execute(sql`
          insert into messages (id, conversation_id, kind, body, author_name, author_user_id, request_id, created_at)
          values (${id(5, n, m)}::uuid, ${conversationId}::uuid, ${kind}, ${turn.body},
                  ${turn.from === "visitor" ? thread.name : staff.name},
                  ${turn.from === "visitor" ? sql`null` : sql`${staff.id}::uuid`},
                  ${id(5, n, m)}::uuid, now() - make_interval(hours => ${turn.hoursAgo}))
          on conflict (id) do nothing`);
      }
    }
    return count(tx);
  });
}

/** Takes back exactly what the seeder put in: the fixed ids, nothing matched by name or shape. */
export async function removeSampleConversations(db: Database): Promise<{ removed: number }> {
  return db.transaction(async (tx) => {
    const ids = THREADS.map((_, n) => id(4, n));
    // Messages and visitor sessions cascade from the conversation; the identity and contact do not.
    await tx.execute(sql`delete from conversations where id in (${sql.join(ids.map((v) => sql`${v}::uuid`), sql`, `)})`);
    await tx.execute(sql`delete from channel_identities where id in (${sql.join(THREADS.map((_, n) => sql`${id(2, n)}::uuid`), sql`, `)})`);
    const gone = await tx.execute(sql`
      delete from contacts where id in (${sql.join(THREADS.map((_, n) => sql`${id(1, n)}::uuid`), sql`, `)})
      returning id`);
    return { removed: gone.length };
  });
}

async function count(tx: Database): Promise<{ conversations: number; messages: number; contacts: number }> {
  const ids = sql.join(THREADS.map((_, n) => sql`${id(4, n)}::uuid`), sql`, `);
  const conversations = await tx.execute(sql`select count(*)::int as c from conversations where id in (${ids})`);
  const messages = await tx.execute(sql`select count(*)::int as c from messages where conversation_id in (${ids})`);
  const contacts = await tx.execute(sql`select count(*)::int as c from contacts where id in (${sql.join(THREADS.map((_, n) => sql`${id(1, n)}::uuid`), sql`, `)})`);
  return {
    conversations: Number(conversations[0]!.c),
    messages: Number(messages[0]!.c),
    contacts: Number(contacts[0]!.c),
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const remove = args.includes("--remove");
  const [slug = "", staffEmail = ""] = args.filter((a) => !a.startsWith("--"));
  if (!remove && (!slug || !staffEmail)) {
    throw new Error("Usage: npm run sample-data -- <inbox-slug> <staff-email>   |   npm run sample-data -- --remove");
  }
  const connection = createDatabase(config().DATABASE_URL);
  try {
    if (remove) {
      const { removed } = await removeSampleConversations(connection.db);
      console.log(`Sample conversations removed: ${removed} contacts and everything that hung from them.`);
      return;
    }
    const result = await seedSampleConversations(connection.db, slug, staffEmail);
    console.log(`Sample data in "${slug}": ${result.conversations} conversations, ${result.messages} messages, ${result.contacts} contacts.`);
    console.log("Every contact is suffixed (sample). Take them out again with: npm run sample-data -- --remove");
  } finally {
    await connection.close();
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) await main();
