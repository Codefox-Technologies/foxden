import { asc, isNull } from "drizzle-orm";
import { titleFromFile } from "@codefox/shared/mcp/files.ts";
import { isRefused } from "@/lib/access/manage";
import { checkPostNow } from "@/lib/blog/facts";
import { newPostDocument, POST_BLOCK_KINDS, POST_LIMITS, POST_VERSION, postDocumentSchema } from "@/lib/blog/document";
import { createBlogPost, postsById, updateBlogPost, type PostRow } from "@/lib/blog/posts";
import { POST_REFUSE, POST_STATE_COPY, RESERVED_SLUGS } from "@/lib/blog/words";
import type { Db } from "@/lib/db/client";
import { blogPosts } from "@/lib/db/schema";
import { pageBlockSchemas } from "@/lib/pages/document";
import { documentFolder, IDS_HELP, kindLines, revisionOf, toDo, WORDS_HELP, type Item, type Kind } from "./document-file";

/**
 * The live post is a version of its own, so a write never changes it, nor one that is scheduled: `publish_blog_post`
 * does, and waits for a person while the hold is on.
 */

const README = `# Blog posts

One blog post's draft to a file, named after its address: \`choosing-a-forklift.yaml\` is the post at /choosing-a-forklift.

- **Change one**: edit the file. What is live or scheduled stays as it is until \`swift publish_blog_post\` (now, or at a
  time), which asks a person while the hold is on.
- **Write one**: write a new file. **Copy one**: \`cp choosing-a-forklift.yaml choosing-a-reach-truck.yaml\`.
- \`slug\` is its address, up to 80 lower-case letters, digits and hyphens, never ${RESERVED_SLUGS.join(", ")}. It stays once
  the post is live or scheduled. Changing it renames the file.
- A line left out at the top level stays as it was; under \`head\`, \`blocks\` and \`settings\` the file is the whole of it.
- Archive, bring back, publish, take down, compare, translate and measure are commands: \`swift --help | grep blog\`. The
  blog's look, language and address are \`swift get_blog\`'s, never a post's.

## One that saves as it stands

\`\`\`yaml
slug: choosing-a-forklift
head:
  headline: How to choose a forklift
  standfirst: Three questions to answer before you ask for a price.
  cover: { src: "", alt: "", caption: "" }
  byline: { name: Ana Costa, about: Runs our workshop, picture: "" }
  categoryIds: []
blocks:
  - type: text
    align: left
    content: |-
      Most people start with the price. Start with **the floor** instead.
  - type: heading
    level: 1
    align: left
    content: What it stands on
  - type: text
    align: left
    content: |-
      1. Measure the aisle.
      2. Check the slope.

      Then read [our guide](https://example.com/guide).
settings:
  title: ""
  description: ""
  image: ""
  index: true
\`\`\`

\`head\`: \`headline\` (up to ${POST_LIMITS.headline} characters; it cannot go live without one), \`standfirst\` (${POST_LIMITS.standfirst}), \`cover\` (a picture of yours, with \`alt\`
when there is one, and a \`caption\`), \`byline\` and up to ${POST_LIMITS.categories} \`categoryIds\` (\`swift list_blog_categories\`; the first is its section).
\`settings\`: the search result's \`title\` and \`description\`, the link card's \`image\` (each \`""\` for the head's own) and \`index\`.

## Words

${WORDS_HELP}

A post is read by anyone, so its words take no merge fields. A heading's words are plain: level 1 is a section, level 2 a
smaller one under it.

## Blocks

At most ${POST_LIMITS.blocks}. A link starts with https://, mailto: or tel:, and a button's or a picture's may name a block in the post, \`"#its-id"\`.

${kindLines(POST_BLOCK_KINDS, pageBlockSchemas)}

${IDS_HELP}
`;

const revision = (p: Pick<PostRow, "slug" | "draft">) => revisionOf([p.slug, p.draft]);

const items = async (db: Db, ids: readonly string[]): Promise<Item[]> =>
  (await postsById(db, ids)).map(({ post, address, state, live, scheduled }) => ({
    id: post.id,
    title: post.headline || titleFromFile(post.slug),
    state: POST_STATE_COPY[state].label,
    updatedAt: post.updatedAt,
    revision: revision(post),
    about: [
      `Post ${post.id}. ${POST_STATE_COPY[state].label}${live ? `, version ${live.number}` : ""}${scheduled ? `, version ${scheduled.number} at ${scheduled.at.toISOString()}` : ""}: ${address}`,
      "This is its draft: publish_blog_post puts it live.",
    ],
    lines: { slug: post.slug },
    document: post.draft,
    ...(post.archivedAt ? { closed: "This post is archived. restore_blog_post brings it back, or write it under a new name to copy it." } : {}),
  }));

const save: Kind["save"] = async (db, by, { item, file, lines, document }) => {
  if (item) {
    const done = await updateBlogPost(db, by, item.id, { slug: lines.slug, document, still: (p) => revision(p) === item.revision });
    return isRefused(done) ? done : { id: done.id, notes: [] };
  }
  const done = await createBlogPost(db, by, { slug: file, document });
  if (isRefused(done)) return done;
  return { id: done.id, notes: [`Made: post ${done.id}.`, ...(lines.slug !== undefined && lines.slug !== file ? [`Its address is ${file}, from the file's name, not the ${String(lines.slug)} its slug line says.`] : [])] };
};

export const blogFolder = documentFolder({
  path: "blog",
  title: "Blog posts",
  readme: README,
  lines: ["slug"],
  parts: ["head", "blocks", "settings"],
  schemas: pageBlockSchemas,
  schema: postDocumentSchema,
  blank: () => ({ ...newPostDocument(), version: POST_VERSION, blocks: [] }),
  id: /^bpo_[0-9A-Za-z]{16}$/,
  index: async (db) =>
    (await db.select({ id: blogPosts.id, headline: blogPosts.headline, slug: blogPosts.slug }).from(blogPosts).where(isNull(blogPosts.archivedAt)).orderBy(asc(blogPosts.createdAt), asc(blogPosts.id))).map((p) => ({ id: p.id, title: p.headline, file: p.slug })),
  items,
  check: async (db, _by, document) => {
    const { document: read, problems } = await checkPostNow(db, document);
    return { read, problems: read ? [] : problems };
  },
  save,
  stale: POST_REFUSE.stale,
  about: [[/address|word the blog uses/, "slug"]],
  after: async (db, item) => {
    const [view] = await postsById(db, [item.id]);
    const { problems } = await checkPostNow(db, view!.post.draft);
    const out = view!.live ? "The live post" : view!.scheduled ? "The version that is scheduled" : null;
    return [out ? `Saved as its draft. ${out} is as it was until publish_blog_post.` : `Saved as a draft, for ${view!.address}. publish_blog_post puts it live.`, ...toDo(problems, "go live")];
  },
});
