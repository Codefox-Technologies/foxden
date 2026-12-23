import { asc, inArray, isNull } from "drizzle-orm";
import { isRefused } from "@/lib/access/manage";
import type { DbOrTx } from "@/lib/db/client";
import { templates } from "@/lib/db/schema";
import { BLOCK_KINDS, blankDocument, checkDocument, COLUMN_KINDS, DOCUMENT_VERSION, emailBlockSchemas, emailDocumentSchema, htmlWidthOf, LIMITS } from "@/lib/design/document";
import { cleanHtml, everythingRemoved } from "@/lib/design/html";
import { createTemplate, readForSave, TEMPLATE_STALE, updateTemplate, type TemplateRow } from "@/lib/design/templates";
import { documentFolder, IDS_HELP, kindLines, namedAfter, newName, revisionOf, toDo, WORDS_HELP, type Kind } from "./document-file";

export const DESIGN_HELP = `## Words

${WORDS_HELP}

A merge field is written \`{{first_name|there}}\`, with what to say when it is not known after the bar: \`first_name\`,
\`last_name\`, \`company\` and the others \`swift list_email_blocks\` names, or \`{{attribute:Role|colleague}}\`. A heading's words take
merge fields and no bold, italic or links.

## Settings

\`preheader\` is the preview line an inbox shows after the subject (up to ${LIMITS.preheader} characters). \`width\`, \`background\`, \`accent\`, \`logo\`,
\`webCopy\` and \`footer\` (\`why\`, \`unsubscribe\`) take their usual values where they are left out; the unsubscribe link is always there.
\`conditions\` say who sees what, and a block's \`show\` names one: \`swift list_email_blocks\` describes both.

## Blocks

At most ${LIMITS.blocks}. A column holds ${COLUMN_KINDS.join(", ")}. A link starts with https://, mailto: or tel:.

${kindLines(BLOCK_KINDS, emailBlockSchemas)}

${IDS_HELP}
\`swift list_surveys\` and \`swift list_review_sites\` give the ids of those blocks. \`swift list_email_blocks\`
has more on each field.
`;

const README = `# Email templates

One template to a file, named after it: an email's design the team starts campaigns from. Nothing here is ever sent.

- **Change one**: edit the file. Campaigns already made from it keep their own copy.
- **Make one**: write a new file. **Copy one**: \`cp newsletter.yaml newsletter-short.yaml\`. From one of the starter designs:
  \`swift create_campaign --starter newsletter\`, then \`swift save_campaign_as_template\`.
- Renaming it (\`name\`) renames the file. Two with one name: the younger's file ends in its id.
- A line left out at the top level stays as it was; under \`blocks\` and \`settings\` the file is the whole of it.
- \`swift create_campaign --template_id\` starts an email from it, \`swift send_test_template\` sends it to you, \`swift render_email\` draws it,
  \`swift archive_template\` takes it off the list.

## One that saves as it stands

\`\`\`yaml
name: Monthly newsletter
description: What is new, one story and one thing to do.
blocks:
  - type: heading
    level: 1
    align: left
    content: What is new this month
  - type: text
    align: left
    content: |-
      Hi {{first_name|there}},

      Two things from the workshop:

      - The new range is **here**
      - We are [open on Saturdays](https://example.com/hours)
  - type: button
    label: See the range
    href: https://example.com/range
    align: left
settings:
  preheader: The new range, and Saturday hours
  accent: brand
\`\`\`

${DESIGN_HELP}`;

const revision = (t: Pick<TemplateRow, "name" | "description" | "document">) => revisionOf([t.name, t.description, t.document]);

const index = async (db: DbOrTx) => namedAfter(await db.select({ id: templates.id, name: templates.name }).from(templates).where(isNull(templates.archivedAt)).orderBy(asc(templates.createdAt), asc(templates.id)));

/** The check a save runs, and what cleaning takes out of its HTML as it was written. */
export const checkDesign: Kind["check"] = async (db, by, document, item) => {
  const { document: read } = checkDocument(document);
  const done = await readForSave(db, by, document, (item?.document ?? null) as Parameters<typeof readForSave>[3]);
  const notes = (document.blocks as Array<{ type?: unknown; html?: unknown }>).flatMap((b, i) => {
    const gone = read && b.type === "html" ? everythingRemoved(cleanHtml(String(b.html), { contentWidth: htmlWidthOf(read.settings.width) }).removed) : "";
    return gone ? [`The HTML block (block ${i + 1}) was cleaned. Taken out: ${gone}.`] : [];
  });
  return { read, problems: isRefused(done) ? done.problems : [], notes };
};

export const templatesFolder = documentFolder({
  path: "templates",
  title: "Email templates",
  readme: README,
  lines: ["name", "description"],
  parts: ["blocks", "settings"],
  schemas: emailBlockSchemas,
  schema: emailDocumentSchema,
  blank: () => ({ ...blankDocument(), version: DOCUMENT_VERSION, blocks: [] }),
  id: /^tpl_[0-9A-Za-z]{16}$/,
  index,
  items: async (db, ids) =>
    (await db.select().from(templates).where(inArray(templates.id, [...ids]))).map((t) => ({
      id: t.id,
      title: t.name,
      state: t.archivedAt ? "Archived" : null,
      updatedAt: t.updatedAt,
      revision: revision(t),
      about: [`Template ${t.id}${t.archivedAt ? ", archived" : ""}.`],
      lines: { name: t.name, description: t.description },
      document: t.document,
      ...(t.archivedAt ? { closed: "This template is archived. Write it under a new name to work from it again." } : {}),
    })),
  check: checkDesign,
  save: async (db, by, { item, file, lines, document }) => {
    if (typeof (lines.description ?? "") !== "string") return { error: "The description is words: put it in quotes." };
    if (item) {
      const done = await updateTemplate(db, by, item.id, { name: lines.name, description: lines.description, document, still: (t) => revision(t) === item.revision });
      return isRefused(done) ? done : { id: done.id, notes: [] };
    }
    const { name, notes } = newName(file, lines.name, await index(db));
    const done = await createTemplate(db, by, { name, description: lines.description, document });
    return isRefused(done) ? done : { id: done.id, notes: [`Made: template ${done.id}.`, ...notes] };
  },
  stale: TEMPLATE_STALE,
  about: [[/name/i, "name"], [/description/i, "description"]],
  after: async (db, item) => {
    const { problems } = checkDocument(item.document);
    return toDo(problems, "be sent");
  },
});
