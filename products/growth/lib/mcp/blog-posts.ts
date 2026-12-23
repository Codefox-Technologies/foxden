import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { blogView, ensureBlog, updateBlog, type BlogView } from "@/lib/blog/blog";
import { archiveCategory, createCategory, listCategories, restoreCategory, updateCategory, type CategoryRow, type CategoryView } from "@/lib/blog/categories";
import { checkPostNow } from "@/lib/blog/facts";
import { postFingerprint } from "@/lib/blog/fingerprint";
import { changeFields, waitingBlogChange } from "@/lib/blog/held-changes";
import { archivePost, listBlogPosts, listPostVersions, POST_LIST_STATES, postView, restorePost, type PostListState } from "@/lib/blog/posts";
import { POST_REFUSE } from "@/lib/blog/words";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { ACCENTS, BACKGROUNDS } from "@/lib/design/palette";
import { diffDocuments, type DiffDocument } from "@/lib/design/block-diff";
import { ADD, answer, CHANGE, READ, readSide, refuse, type Tool } from "./kit";
import { blogPublishTools } from "./blog-publish";
import { blogResultTools } from "./blog-results";
import { CATEGORY_ID, NOTE, POST_ID, postOut } from "./blog-post-out";

/**
 * The blog's settings and the categories its live posts name are public, so while the hold is on a tool's change to
 * them waits for a person. A draft is private.
 */

async function waitingOut(dbx: DbOrTx) {
  const held = await waitingBlogChange(dbx);
  if (!held) return null;
  const c = held.change.change;
  return {
    change_id: held.change.id,
    about: "category" in c ? { category_id: c.category } : "blog",
    fields: changeFields(c),
    asked_at: held.change.askedAt.toISOString(),
    asked_by: held.askedByName ? { name: held.askedByName, agent: held.askedByAgent } : null,
    note: held.change.askNote,
    where: "Blog settings, where a person releases it or sends it back",
  };
}

const blogOut = (v: BlogView) => ({
  name: v.blog.name,
  description: v.blog.description,
  address: v.address,
  domain: v.domain ? { domain_id: v.domain.id, host: v.domain.host, state: v.domain.state } : null,
  feed: v.feed,
  sitemap: v.sitemap,
  look: v.blog.look,
  end_of_every_post: v.blog.endFormId ? { form_id: v.blog.endFormId } : v.blog.endGuideId ? { guide_id: v.blog.endGuideId } : null,
  live_posts: v.livePosts,
  updated_at: v.blog.updatedAt.toISOString(),
});

const categoryOut = (c: CategoryRow | CategoryView) => ({
  category_id: c.id,
  name: c.name,
  slug: c.slug,
  description: c.description,
  in_menu: c.inMenu,
  position: c.position,
  ...("livePosts" in c ? { live_posts: c.livePosts } : {}),
  archived: c.archivedAt !== null,
});

const getBlogTool: Tool = {
  def: {
    name: "get_blog",
    title: "Get the blog",
    description:
      "Read the company's one blog, as Blog settings shows it: its name and line, its address (its own domain, or " +
      `${HEAD.name}'s own /b/), the feed's and the sitemap's addresses, its look (colours, type, header, footer with the privacy ` +
      "link, link card picture, icon, whether search engines may list it, whole posts or summaries in the feed), the form or " +
      "guide at the end of every post, how many posts are live, and a change a tool asked for that waits for a person. " +
      "Changes nothing (the blog is made, named after the company, the first time anyone opens it).",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async (ctx) => {
    const db = getDb();
    const view = await blogView(db, await ensureBlog(db, ctx.user));
    return answer({ ...blogOut(view), waiting: await waitingOut(db) });
  },
};

const updateBlogTool: Tool = {
  def: {
    name: "update_blog",
    title: "Change the blog's settings",
    description:
      "Change the blog's name, line, look, web address (its own domain) or the sign-up form or guide at the end of " +
      "every post, as Blog settings saves them. Only what is given changes; look is laid over the look as it is. Its " +
      "address (domain_id: one of your own addresses that has no pages on it, from list_page_domains, or null for " +
      `${HEAD.name}'s own) is a manager's to choose. The end of every post ` +
      "is a sign-up form (end_form_id) or a guide (end_guide_id), choosing one leaves the other, and null leaves neither. " +
      "Everything here is what readers see: while the hold is on (get_agent_hold) the change waits for a person to " +
      "release it on Blog settings, the blog unchanged, and only one change waits at a time. Returns { changed, waiting, blog }.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: 80, description: "The blog's name: its front page's heading and the feed's title" },
        description: { type: "string", maxLength: 300, description: "The line under the name, and the feed's description" },
        domain_id: { type: ["string", "null"], description: `One of your own addresses (list_page_domains), or null for ${HEAD.name}'s own` },
        look: {
          type: "object",
          description:
            "Part of the look: { language: 'en', background, accent, type: 'sans' | 'serif', header: { show }, footer: { words, privacyUrl (https), address }, " +
            "image and icon ('/api/public/images/<name>' from list_images, or ''), index (search engines may list it), feed: 'full' | 'summary' }. " +
            `background: ${Object.keys(BACKGROUNDS).join(", ")}; accent: ${Object.keys(ACCENTS).join(", ")}`,
        },
        end_form_id: { type: ["string", "null"], description: "A sign-up form drawn at the end of every post (list_forms), or null" },
        end_guide_id: { type: ["string", "null"], description: "Or one of your guides drawn there instead, or null" },
        note: NOTE,
      },
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const done = await updateBlog(db, ctx.user, { name: args.name, description: args.description, domainId: args.domain_id, look: args.look, endFormId: args.end_form_id, endGuideId: args.end_guide_id }, { via: "tool", note: args.note });
    if (isRefused(done)) return refuse(done.error);
    return answer({ changed: done.changed, waiting: done.waiting ? { change_id: done.waiting.id, fields: done.waiting.fields, where: "Blog settings" } : null, blog: blogOut(await blogView(db, done.blog)) });
  },
};

const listCategoriesTool: Tool = {
  def: {
    name: "list_blog_categories",
    title: "List the blog's categories",
    description:
      "List the blog's categories in the menu's order, as Blog, Categories shows them: each category_id, name, slug (its " +
      "page's address), description, whether it is in the blog's menu, its place, and how many live posts are listed " +
      "under it. archived: true lists the archived ones instead. Changes nothing.",
    inputSchema: { type: "object", properties: { archived: { type: "boolean", description: "List the archived categories instead" } } },
    annotations: READ,
  },
  handler: async (_ctx, args) => answer({ categories: (await listCategories(getDb(), { archived: args.archived === true })).map(categoryOut) }),
};

const createCategoryTool: Tool = {
  def: {
    name: "create_blog_category",
    title: "Make a blog category",
    description:
      "Make a category, as Blog, Categories' New category does: its name, and optionally its slug (made from the name when " +
      "left out), a line for its page, and whether it shows in the blog's menu (at most 8 do). A blog holds at most 30. It " +
      "shows nowhere until a live post names it, so it is made at once, hold or not. Returns the category.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: 60, description: "Its name, such as Warehouse tips" },
        slug: { type: "string", maxLength: 60, description: "Its page's address: lower-case letters, digits and hyphens" },
        description: { type: "string", maxLength: 300, description: "The line on its page" },
        in_menu: { type: "boolean", description: "Show it in the blog's menu" },
      },
      required: ["name"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await createCategory(getDb(), ctx.user, { name: args.name, slug: args.slug, description: args.description, inMenu: args.in_menu });
    if (isRefused(done)) return refuse(done.error);
    return answer(categoryOut(done));
  },
};

const updateCategoryTool: Tool = {
  def: {
    name: "update_blog_category",
    title: "Change a blog category",
    description:
      "Rename a blog category, change its slug or line, show it in the blog's menu or hide it from there, or move it " +
      "to another place in the menu (position, from 1), as Blog, Categories does. Its slug stays while live posts are " +
      "listed under it. A category " +
      "a live post names is what readers see: while the hold is on, a change to it waits for a person on Blog settings, " +
      "and the category stays as it is. Returns { category, changed, waiting }.",
    inputSchema: {
      type: "object",
      properties: {
        category_id: CATEGORY_ID,
        name: { type: "string", maxLength: 60, description: "A new name" },
        slug: { type: "string", maxLength: 60, description: "A new slug" },
        description: { type: "string", maxLength: 300, description: "A new line for its page" },
        in_menu: { type: "boolean", description: "Show it in the blog's menu (at most 8 do)" },
        position: { type: "integer", minimum: 1, description: "Its place in the menu's order, from 1" },
        note: NOTE,
      },
      required: ["category_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateCategory(getDb(), ctx.user, strArg(args.category_id), { name: args.name, slug: args.slug, description: args.description, inMenu: args.in_menu, position: args.position }, { via: "tool", note: args.note });
    if (isRefused(done)) return refuse(done.error);
    return answer({ category: categoryOut(done.category), changed: done.changed, waiting: done.waiting ? { change_id: done.waiting.id, where: "Blog settings" } : null });
  },
};

const archiveCategoryTool: Tool = {
  def: {
    name: "archive_blog_category",
    title: "Archive a blog category",
    description:
      "Archive a category, as Blog, Categories' Archive does: it leaves the menu and its page answers that nothing is " +
      "there; live posts that name it keep their version, without it. While the hold is on, archiving one a live post " +
      "names waits for a person on Blog settings. restore_blog_category brings it back. Returns { category, waiting }.",
    inputSchema: { type: "object", properties: { category_id: CATEGORY_ID, note: NOTE }, required: ["category_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await archiveCategory(getDb(), ctx.user, strArg(args.category_id), { via: "tool", note: args.note });
    if (isRefused(done)) return refuse(done.error);
    return answer({ category: categoryOut(done.category), waiting: done.waiting ? { change_id: done.waiting.id, where: "Blog settings" } : null });
  },
};

const restoreCategoryTool: Tool = {
  def: {
    name: "restore_blog_category",
    title: "Bring back an archived blog category",
    description:
      "Bring an archived category back, out of the menu and last in its order; if its slug was taken meanwhile it gets the first free -2. " +
      "While the hold is on, bringing back one a live post names waits for a person on Blog settings. Returns the category and waiting.",
    inputSchema: { type: "object", properties: { category_id: CATEGORY_ID, note: NOTE }, required: ["category_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await restoreCategory(getDb(), ctx.user, strArg(args.category_id), { via: "tool", note: args.note });
    if (isRefused(done)) return refuse(done.error);
    return answer({ ...categoryOut(done.category), waiting: done.waiting });
  },
};

const listPostsTool: Tool = {
  def: {
    name: "list_blog_posts",
    title: "List blog posts",
    description:
      "List the blog's posts (drafts, scheduled, live, waiting for a person to publish, archived), as the Blog page " +
      "shows them, most recently changed first. Each with its post_id, headline, address, state (draft; scheduled; " +
      "live; changed: live with changes in its draft; waiting: a tool asked to publish it; archived), its categories " +
      "(the first is its section), and when it first went live. state narrows the list (live " +
      "includes live with changes); category_id lists the posts whose draft names it. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        state: { type: "string", enum: [...POST_LIST_STATES], description: "Only these posts; every post that is not archived when left out" },
        category_id: CATEGORY_ID,
        limit: { type: "integer", minimum: 1, maximum: 200, description: "At most this many (default 50)" },
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const state = (POST_LIST_STATES as readonly string[]).includes(strArg(args.state)) ? (strArg(args.state) as PostListState) : undefined;
    const views = await listBlogPosts(getDb(), { state, categoryId: strArg(args.category_id) || undefined, limit: typeof args.limit === "number" ? args.limit : undefined });
    return answer({ posts: views.map(postOut) });
  },
};

const getPostTool: Tool = {
  def: {
    name: "get_blog_post",
    title: "Get a blog post",
    description:
      "Read where one blog post stands, with whether it is ready to go live: what would stop it and what is worth checking " +
      "(problems: `fix` and `advice`). Also its address, state, live and scheduled versions, when the draft last changed, an " +
      "ask waiting for a person, and its fingerprint (pass it to publish_blog_post to be refused if the post changed " +
      "since). What the draft says is its file, /swift/blog/<post_id>.yaml in foxden_shell. Changes nothing.",
    inputSchema: { type: "object", properties: { post_id: POST_ID }, required: ["post_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const id = strArg(args.post_id);
    const db = getDb();
    const view = id ? await postView(db, id) : null;
    if (!view) return refuse(POST_REFUSE.notFound(id));
    const { problems } = await checkPostNow(db, view.post.draft);
    return answer({
      ...postOut(view),
      draft_updated_at: view.post.draftUpdatedAt.toISOString(),
      fingerprint: postFingerprint(view.post),
      problems: problems.map((p) => ({ level: p.level, sentence: p.sentence, ...(p.blockId ? { block_id: p.blockId } : {}) })),
    });
  },
};

const diffPostVersionsTool: Tool = {
  def: {
    name: "diff_blog_post_versions",
    title: "Compare two versions of a blog post",
    description:
      "What changed between two versions of a post, by block id: the blocks added, removed and moved, the fields that " +
      "changed in each block that stayed (from and to), and the settings and head (headline, standfirst, cover, byline, " +
      "categories) that changed. from is a version number (list_blog_post_versions), live (the live version, the default) " +
      "or draft (what the draft holds now); to is the same, draft by default. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        post_id: POST_ID,
        from: { type: ["integer", "string"], description: 'The older side: a version number, "live" (the default) or "draft"' },
        to: { type: ["integer", "string"], description: 'The newer side: a version number, "live" or "draft" (the default)' },
      },
      required: ["post_id"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const id = strArg(args.post_id);
    const view = id ? await postView(db, id) : null;
    if (!view) return refuse(POST_REFUSE.notFound(id));
    const versions = await listPostVersions(db, id);
    const side = (raw: unknown, fallback: "live" | "draft") => {
      const s = readSide(raw, fallback);
      if (typeof s === "object") return s;
      if (s === "draft") return { name: "draft", doc: view.post.draft as unknown as DiffDocument };
      const v = s === "live" ? versions.find((x) => x.live) : versions.find((x) => x.number === s);
      if (!v) return { error: s === "live" ? "This post has no live version: name a version number (list_blog_post_versions) or draft." : `This post has no version ${s}: list_blog_post_versions names its versions.` };
      return { name: `version ${v.number}`, doc: v.document as unknown as DiffDocument };
    };
    const from = side(args.from, "live");
    if ("error" in from) return refuse(from.error);
    const to = side(args.to, "draft");
    if ("error" in to) return refuse(to.error);
    return answer({ post_id: id, from: from.name, to: to.name, ...diffDocuments(from.doc, to.doc) });
  },
};

const archivePostTool: Tool = {
  def: {
    name: "archive_blog_post",
    title: "Archive a blog post",
    description:
      "Archive a blog post, as its Archive does (a blog post is never deleted): it leaves the blog and the Blog page, " +
      "no longer live or scheduled, and an ask that waited for a person is closed. Taking something down is never " +
      "held. It stays readable (list_blog_posts with state archived) and restore_blog_post brings it back as a draft. " +
      "Returns the post as list_blog_posts gives it.",
    inputSchema: { type: "object", properties: { post_id: POST_ID }, required: ["post_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const done = await archivePost(db, ctx.user, strArg(args.post_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(postOut((await postView(db, done.id))!));
  },
};

const restorePostTool: Tool = {
  def: {
    name: "restore_blog_post",
    title: "Bring back an archived blog post",
    description: "Bring an archived post back as a draft, never live. If its address was taken meanwhile it gets the first free -2. Returns the post as list_blog_posts gives it.",
    inputSchema: { type: "object", properties: { post_id: POST_ID }, required: ["post_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const done = await restorePost(db, ctx.user, strArg(args.post_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(postOut((await postView(db, done.id))!));
  },
};

export const blogPostTools: readonly Tool[] = [
  getBlogTool,
  updateBlogTool,
  listCategoriesTool,
  createCategoryTool,
  updateCategoryTool,
  archiveCategoryTool,
  restoreCategoryTool,
  listPostsTool,
  getPostTool,
  diffPostVersionsTool,
  archivePostTool,
  restorePostTool,
  ...blogPublishTools,
  ...blogResultTools,
];
