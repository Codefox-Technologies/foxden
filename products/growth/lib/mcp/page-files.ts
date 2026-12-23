import { asc, eq, isNull } from "drizzle-orm";
import { titleFromFile } from "@codefox/shared/mcp/files.ts";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import type { Db } from "@/lib/db/client";
import { pageDomains, pages } from "@/lib/db/schema";
import { PAGE_BLOCK_KINDS, PAGE_COLUMN_KINDS, PAGE_LIMITS, PAGE_SLOT_KINDS, PAGE_VERSION, pageBlockSchemas, pageDocumentSchema, versionFor, type PageDocument } from "@/lib/pages/document";
import { listPageDomains } from "@/lib/pages/domains";
import { checkPageNow } from "@/lib/pages/findings";
import { createPage, pagesById, updatePage, type PageRow } from "@/lib/pages/pages";
import { PAGE_REFUSE, PAGE_STATE_COPY } from "@/lib/pages/words";
import { documentFolder, IDS_HELP, kindLines, revisionOf, toDo, WORDS_HELP, wholly, type Item, type Kind } from "./document-file";

/**
 * The live page is a version of its own, so a write never changes it: `publish_page` does, and waits for a person
 * while the hold is on.
 */

const README = `# Pages

One landing page's draft to a file, named after its address: \`open-day.yaml\` is /l/open-day on ${HEAD.name}'s own address, and
\`open-day.go.example.com.yaml\` is /open-day on go.example.com, one of your own (\`swift list_page_domains\`).

- **Change one**: edit the file. The live page stays as it is until \`swift publish_page\` puts the draft live, or asks a
  person to while the hold is on.
- **Make one**: write a new file. **Copy one**: \`cp open-day.yaml autumn-day.yaml\`.
- The address (\`slug\`, \`domain\`, \`home\`) stays while the page is live. Changing it renames the file.
- A line left out at the top level stays as it was; under \`blocks\` and \`settings\` the file is the whole of it.
- Archive, bring back, publish, take down, compare and measure are commands: \`swift --help | grep page\`.

## One that saves as it stands

\`\`\`yaml
name: Open day
slug: open-day
blocks:
  - type: hero
    heading: Come and see us on 14 May
    text: Tea, a tour of the warehouse, and the new forklifts to try.
    image: { src: "", alt: "" }
    layout: below
    band: accent
    button: { label: How to find us, href: https://example.com/visit }
  - type: heading
    level: 2
    align: left
    content: What happens
  - type: text
    align: left
    content: |-
      Doors open at **ten**. Bring boots.

      - A tour at eleven
      - Lunch at one, with [our suppliers](https://example.com/suppliers)
  - type: columns
    columns:
      - blocks:
          - { type: text, align: left, content: Parking is free. }
      - blocks:
          - { type: button, label: Ask us, href: mailto:hello@example.com, align: left }
settings:
  description: Our open day, 14 May. Everyone is welcome.
  background: white
  accent: brand
\`\`\`

\`name\` is what the team calls it. \`domain\` is one of your own addresses, or \`""\` for ${HEAD.name}'s own; \`home: true\` makes it the page at
that address's root. \`settings\` (title, description, image, icon, index, language, width, background, accent, type, header,
footer) take their usual values where they are left out.

## Words

${WORDS_HELP}

A page is read by anyone, so its words take no merge fields. A heading's words are plain.

## Blocks

At most ${PAGE_LIMITS.blocks}. A column holds ${PAGE_COLUMN_KINDS.join(", ")}; a personalised block's \`yes\` and \`no\` hold ${PAGE_SLOT_KINDS.join(", ")}. A link starts with
https://, mailto: or tel:, and a button's or a picture's may name a block on the page, \`"#its-id"\`.

${kindLines(PAGE_BLOCK_KINDS, pageBlockSchemas)}

${IDS_HELP}
\`swift list_page_blocks\` has more on each field and setting.
`;

const revision = (p: Pick<PageRow, "name" | "slug" | "domainId" | "isHome" | "draft">) => revisionOf([p.name, p.slug, p.domainId, p.isHome, p.draft]);
const fileOf = (slug: string, host: string | null) => (host ? `${slug}.${host}` : slug);

async function items(db: Db, ids: readonly string[]): Promise<Item[]> {
  return (await pagesById(db, ids)).map(({ page, domain, address, state, live }) => ({
    id: page.id,
    title: page.name,
    state: PAGE_STATE_COPY[state].label,
    updatedAt: page.updatedAt,
    revision: revision(page),
    about: [`Page ${page.id}. ${PAGE_STATE_COPY[state].label}${live ? `, version ${live.number}` : ""}: ${address}`, "This is its draft: publish_page puts it live."],
    lines: { name: page.name, slug: page.slug, ...(domain ? { domain: domain.host, home: page.isHome } : {}) },
    document: page.draft,
    ...(page.archivedAt ? { closed: "This page is archived. restore_page brings it back, or write it under a new name to copy it." } : {}),
  }));
}

const save: Kind["save"] = async (db, by, { item, file, lines, document }) => {
  const doc = document && versionFor(document as unknown as PageDocument);
  // The slug, then the host after its first dot.
  const dot = item ? -1 : file.indexOf(".");
  const host = !item && dot > 0 ? file.slice(dot + 1) : lines.domain;
  let domainId: string | null | undefined;
  if (host === "") domainId = null;
  else if (host !== undefined) {
    const domains = await listPageDomains(db);
    domainId = domains.find((d) => d.host === String(host).toLowerCase())?.id;
    if (!domainId) return { error: `${String(host)} is not one of your addresses. ${domains.length ? `They are ${domains.map((d) => d.host).join(", ")}.` : "A manager adds one on Settings, Websites."}` };
  }
  if (item) {
    const done = await updatePage(db, by, item.id, { name: lines.name, document: doc, slug: lines.slug, domainId, isHome: lines.home, still: (p) => revision(p) === item.revision });
    return isRefused(done) ? done : { id: done.id, notes: [] };
  }
  const slug = dot > 0 ? file.slice(0, dot) : file;
  const done = await wholly(db, async (tx) => {
    const made = await createPage(tx, by, { name: lines.name ?? titleFromFile(slug), slug, domainId, document: doc });
    return isRefused(made) || !(lines.home ?? false) ? made : updatePage(tx, by, made.id, { isHome: lines.home });
  });
  if (isRefused(done)) return done;
  return { id: done.id, notes: [`Made: page ${done.id}.`, ...(lines.slug !== undefined && lines.slug !== slug ? [`Its address is ${slug}, from the file's name, not the ${String(lines.slug)} its slug line says.`] : [])] };
};

export const pagesFolder = documentFolder({
  path: "pages",
  title: "Landing pages",
  readme: README,
  lines: ["name", "slug", "domain", "home"],
  parts: ["blocks", "settings"],
  schemas: pageBlockSchemas,
  schema: pageDocumentSchema,
  blank: () => ({ version: PAGE_VERSION, blocks: [], settings: {} }),
  id: /^pag_[0-9A-Za-z]{16}$/,
  index: async (db) =>
    (await db.select({ id: pages.id, name: pages.name, slug: pages.slug, host: pageDomains.host }).from(pages).leftJoin(pageDomains, eq(pageDomains.id, pages.domainId)).where(isNull(pages.archivedAt)).orderBy(asc(pages.createdAt), asc(pages.id))).map((p) => ({ id: p.id, title: p.name, file: fileOf(p.slug, p.host) })),
  items,
  check: async (db, _by, document, item) => {
    const { document: read, problems } = await checkPageNow(db, versionFor(document as unknown as PageDocument), item ? ((await pagesById(db, [item.id]))[0]?.page.domainId ?? null) : null);
    return { read, problems: read ? [] : problems };
  },
  save,
  stale: PAGE_REFUSE.stale,
  about: [
    [/home/i, "home"],
    [/^A page's address|^The address|before you change its address/, "slug"],
    [/address/i, "domain"],
    [/name/i, "name"],
  ],
  after: async (db, item) => {
    const [view] = await pagesById(db, [item.id]);
    const { problems } = await checkPageNow(db, view!.page.draft, view!.page.domainId);
    return [view!.live ? "Saved as its draft. The live page is as it was until publish_page." : `Saved as a draft, for ${view!.address}. publish_page puts it live.`, ...toDo(problems, "go live")];
  },
});
