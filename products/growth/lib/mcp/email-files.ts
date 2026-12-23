import { and, asc, eq } from "drizzle-orm";
import { isRefused } from "@/lib/access/manage";
import { campaignsById, createCampaign, updateCampaign, type CampaignRow } from "@/lib/campaigns/campaigns";
import { onlyCampaigns } from "@/lib/campaigns/only";
import { getVersions, otherKeys, readTest } from "@/lib/campaigns/versions";
import { CAMPAIGN_REFUSE, stateChip } from "@/lib/campaigns/words";
import type { DbOrTx } from "@/lib/db/client";
import { campaigns, campaignTranslations } from "@/lib/db/schema";
import { blankDocument, DOCUMENT_VERSION, emailBlockSchemas, emailDocumentSchema, type EmailDocument } from "@/lib/design/document";
import { languageLabel } from "@/lib/languages/codes";
import { documentFolder, namedAfter, newName, revisionOf, wholly, type Indexed, type Item, type Kind } from "./document-file";
import { checkDesign, DESIGN_HELP } from "./template-files";

/**
 * A write never sends: it changes a draft, or takes one that waits for a person back to draft. In a test of the email
 * itself, versions B and C are files of their own beside it, `<name>.b.yaml` and `<name>.c.yaml`.
 */

const README = `# Emails

One email campaign to a file, named after it: its subject, who it is from and for, and the email itself.

- **Change one**: edit the file while it is a draft. One that waits for a person goes back to draft, and is asked for again.
  One that has started is read-only: \`cp\` it to a new name to send something like it. A copy has no
  translations and no A/B test: \`swift duplicate_campaign\` keeps them.
- **Make one**: write a new file, or \`swift create_campaign\` to start from a starter design, a template or a live blog post.
- Saving never sends. \`swift check_campaign\` says what would stop it, \`swift send_test_campaign\` sends it to you, and
  \`swift send_campaign\` or \`swift schedule_campaign\` sends it, or asks a person to.
- Renaming it (\`name\`) renames the file. Two with one name: the younger's file ends in its id.
- A line left out at the top level stays as it was; under \`blocks\` and \`settings\` the file is the whole of it.
- In a test of the email itself (\`swift set_campaign_test\`), versions B and C are \`<name>.b.yaml\` and \`<name>.c.yaml\`: \`blocks\` and
  \`settings\` only.
- A journey's emails are changed with the journey (\`swift update_journey\`).

## One that saves as it stands

\`\`\`yaml
name: October news
subject: Open on Saturdays from October
audience: everyone_on_the_topic
timing: at_once
blocks:
  - type: heading
    level: 1
    align: left
    content: Open on Saturdays
  - type: text
    align: left
    content: |-
      Hi {{first_name|there}},

      From October we are open **every Saturday**, nine to one.
  - type: button
    label: Plan your visit
    href: https://example.com/visit
    align: left
settings:
  preheader: Nine to one, every week
\`\`\`

- \`sender_id\`: who it is from (\`swift list_senders\`); the default sender on a new one.
- \`topic_id\`: what it is about, and so who agreed to get it (\`swift list_topics\`). \`audience\`: \`everyone_on_the_topic\`, or \`segment\` with a
  \`segment_id\` (\`swift list_segments\`).
- \`timing\`: \`at_once\`, or \`person_hour\` for each person at the hour they usually open, inside \`window_hours\` (6, 12 or 24).
- \`past_frequency_cap: true\` sends it even to people at the frequency cap.

${DESIGN_HELP}`;

type Key = "b" | "c";
const EVERYONE = "everyone_on_the_topic";
const LINES = ["name", "subject", "sender_id", "topic_id", "audience", "segment_id", "timing", "window_hours", "past_frequency_cap"] as const;

const revision = (c: CampaignRow) => revisionOf([c.name, c.subject, c.senderId, c.topicId, c.audience, c.segmentId, c.sendTiming, c.sendWindowHours, c.pastCap, c.document]);
const open = (c: Pick<CampaignRow, "state">) => c.state === "draft" || c.state === "waiting";

async function index(db: DbOrTx): Promise<Indexed[]> {
  const rows = await db.select({ id: campaigns.id, name: campaigns.name, state: campaigns.state, test: campaigns.subjectTest }).from(campaigns).where(onlyCampaigns()).orderBy(asc(campaigns.createdAt), asc(campaigns.id));
  return namedAfter(rows).flatMap((x, i) => {
    const test = open(rows[i]!) ? readTest(rows[i]!.test) : null;
    return [x, ...(test?.what === "body" ? otherKeys(test) : []).map((key) => ({ id: `${x.id}.${key}`, title: `${x.title}, version ${key.toUpperCase()}`, file: `${x.file}.${key}` }))];
  });
}

/** `cmp_...` is a campaign, `cmp_... .b` its version B. */
const parse = (id: string) => ({ campaign: id.split(".")[0]!, key: (id.split(".")[1] ?? null) as Key | null });

async function items(db: DbOrTx, ids: readonly string[]): Promise<Item[]> {
  const wanted = ids.map((id) => ({ id, ...parse(id) }));
  const found = new Map((await campaignsById(db, [...new Set(wanted.map((w) => w.campaign))])).map((c) => [c.id, c]));
  const out: Item[] = [];
  for (const { id, campaign, key } of wanted) {
    const c = found.get(campaign);
    if (!c) continue;
    const state = stateChip(c).label;
    const own = { id, state, updatedAt: c.updatedAt, ...(open(c) ? {} : { closed: `${CAMPAIGN_REFUSE.notDraft} Write it under a new name to copy it.` }) };
    if (key) {
      const document: EmailDocument = (await getVersions(db, c.id))[key] ?? c.document;
      out.push({ ...own, title: `${c.name}, version ${key.toUpperCase()}`, revision: revisionOf(document), about: [`Campaign ${c.id}, version ${key.toUpperCase()} of its test. ${state}.`], lines: {}, document });
      continue;
    }
    const to = c.audience === "segment" ? (c.segmentName ?? "a segment") : c.audience === "topic" ? "everyone on the topic" : "nobody chosen yet";
    out.push({
      ...own,
      title: c.name,
      revision: revision(c),
      about: [`Campaign ${c.id}. ${state}.`, `From ${c.senderName ? `${c.senderName} <${c.senderEmail}>` : "nobody yet"}, on ${c.topicName ?? "no topic yet"}, to ${to}.`],
      lines: {
        name: c.name,
        subject: c.frozen?.subject ?? c.subject,
        sender_id: c.senderId ?? "",
        topic_id: c.topicId ?? "",
        // A save takes no empty audience, so none chosen yet has no line.
        ...(c.audience ? { audience: c.audience === "topic" ? EVERYONE : c.audience } : {}),
        ...(c.segmentId ? { segment_id: c.segmentId } : {}),
        timing: c.sendTiming,
        ...(c.sendTiming === "person_hour" ? { window_hours: c.sendWindowHours } : {}),
        past_frequency_cap: c.pastCap,
      },
      document: c.frozen?.document ?? c.document,
    });
  }
  return out;
}

/**
 * A copy made as a file (`cp`) holds one email: not the translations and the A/B test of the campaign it still has
 * the name and the blocks of.
 */
async function leftBehind(db: DbOrTx, name: unknown, document: unknown): Promise<string[]> {
  if (typeof name !== "string") return [];
  const ids = new Set((document as EmailDocument | undefined)?.blocks.map((b) => b.id));
  const from = (await db.select().from(campaigns).where(and(onlyCampaigns(), eq(campaigns.name, name)))).find((c) => (c.frozen?.document ?? c.document).blocks.some((b) => ids.has(b.id)));
  if (!from) return [];
  const languages = await db.select({ code: campaignTranslations.language }).from(campaignTranslations).where(eq(campaignTranslations.campaignId, from.id)).orderBy(asc(campaignTranslations.language));
  const left = [
    ...(languages.length ? [`translations (${languages.map((l) => languageLabel(l.code)).join(", ")})`] : []),
    ...((from.frozen ? from.frozen.subjectTest : from.subjectTest) ? ["A/B test"] : []),
  ];
  return left.length ? [`Not copied from ${name}: its ${left.join(" and its ")}. swift duplicate_campaign --campaign_id ${from.id} makes a copy with all of it.`] : [];
}

const save: Kind["save"] = async (db, by, { item, file, lines, document }) => {
  if (typeof (lines.subject ?? "") !== "string") return { error: "The subject is words: put it in quotes." };
  if (item) {
    const { campaign, key } = parse(item.id);
    const [before] = await campaignsById(db, [campaign]);
    const done = await updateCampaign(db, by, campaign, {
      ...(key ? { version: key } : changeOf(lines)),
      document,
      still: (c, version) => (key ? revisionOf(version ?? c.document) : revision(c)) === item.revision,
    });
    if (isRefused(done)) return done;
    return { id: item.id, notes: before?.state === "waiting" && done.state === "draft" ? ["It was waiting for a person to send it. It is a draft again: send_campaign or schedule_campaign asks again."] : [] };
  }
  if (file.includes(".")) return { error: "A new email's file name has no dot in it. set_campaign_test makes a version B or C." };
  const { name, notes } = newName(file, lines.name, await index(db));
  const left = await leftBehind(db, lines.name, document);
  const done = await wholly(db, async (tx) => {
    const made = await createCampaign(tx, by, { from: { kind: "blank" }, name });
    return isRefused(made) ? made : updateCampaign(tx, by, made.id, { ...changeOf({ ...lines, name: undefined }), document });
  });
  return isRefused(done) ? done : { id: done.id, notes: [`Made: campaign ${done.id}.`, ...notes, ...left] };
};

const changeOf = (l: Partial<Record<(typeof LINES)[number], unknown>>) => ({
  name: l.name,
  subject: l.subject,
  senderId: l.sender_id,
  topicId: l.topic_id,
  audience: l.audience === EVERYONE ? "topic" : l.audience === "topic" ? "everyone" : l.audience,
  segmentId: l.segment_id,
  sendTiming: l.timing,
  sendWindowHours: l.window_hours,
  pastCap: l.past_frequency_cap,
});

export const emailsFolder = documentFolder({
  path: "emails",
  title: "Emails",
  readme: README,
  lines: LINES,
  parts: ["blocks", "settings"],
  schemas: emailBlockSchemas,
  schema: emailDocumentSchema,
  blank: () => ({ ...blankDocument(), version: DOCUMENT_VERSION, blocks: [] }),
  id: /^cmp_[0-9A-Za-z]{16}$/,
  index,
  items,
  check: checkDesign,
  save,
  stale: CAMPAIGN_REFUSE.stale,
  about: [
    [/sender|archived\. Choose a live sender/i, "sender_id"],
    [/segment has that id|live segment/i, "segment_id"],
    [/audience/i, "audience"],
    [/topic/i, "topic_id"],
    [/subject/i, "subject"],
    [/cap/, "past_frequency_cap"],
    [/hours/i, "window_hours"],
    [/timing|at_once/i, "timing"],
    [/name/i, "name"],
  ],
  after: async () => ["Saved. Nothing is sent: check_campaign says what would stop it."],
});
