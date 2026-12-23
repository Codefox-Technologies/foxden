import { eq } from "drizzle-orm";
import { afterAll, beforeEach, expect, it } from "vitest";
import type { FileWrite } from "@codefox/shared/mcp/files.ts";
import { POST } from "@/app/api/suite/tools/route";
import { newPostBlock, newPostDocument, POST_BLOCK_KINDS } from "@/lib/blog/document";
import { createBlogPost } from "@/lib/blog/posts";
import { closeDb, getDb } from "@/lib/db/client";
import { blogPosts, campaigns, campaignTranslations, pages, templates, users } from "@/lib/db/schema";
import { BLOCK_KINDS, blankDocument, newBlock, type InlineNode, type RichText } from "@/lib/design/document";
import { blankPage, newPageBlock, PAGE_BLOCK_KINDS } from "@/lib/pages/document";
import { pageFingerprint } from "@/lib/pages/fingerprint";
import { createPage } from "@/lib/pages/pages";
import { publishPage } from "@/lib/pages/publish";
import { closeOwner, resetDb } from "@/lib/test/db";
import { growthFolders } from "./folders";
import { handleMcpMessage } from "./server";
import type { McpCtx } from "./suite-auth";

let ctx: McpCtx;

const files = async <T>(verb: string, args: Record<string, unknown>): Promise<T> => {
  const answer = await handleMcpMessage({ method: `files/${verb}`, params: args }, ctx, [], {}, { folders: growthFolders });
  return (answer.result as { structuredContent: T }).structuredContent;
};
const read = (folder: string, name: string) => files<{ text: string; revision: string }>("read", { folder, name });
const write = (folder: string, name: string, text: string, revision: string | null) => files<FileWrite>("write", { folder, name, text, revision });
const touch = async (folder: string, name: string, from: string, to: string) => {
  const file = await read(folder, name);
  expect(file.text).toContain(from);
  return write(folder, name, file.text.replace(from, to), file.revision);
};

beforeEach(async () => {
  await resetDb();
  const [manager] = await getDb().insert(users).values({ id: "usr_manager", email: "tamsin@growth.test", name: "Tamsin Reed", role: "admin" }).returning();
  ctx = { user: manager!, keyRef: "foxden_gateway" };
});
afterAll(async () => {
  await closeOwner();
  await closeDb();
});

const t = (text: string, ...marks: string[]) => ({ type: "text", text, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) }) as InlineNode;
const link = { type: "text", text: "a * link", marks: [{ type: "link", attrs: { href: "https://example.com/a_(b)?c=1&d=2" } }] } as InlineNode;
const WORDS: RichText[] = [
  { type: "doc", content: [{ type: "paragraph", content: [t("Plain, "), t("bold", "bold"), t(" and "), t("both", "bold", "italic"), t("."), { type: "hardBreak" }, link] }, { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [t("one")] }, { type: "orderedList", attrs: { start: 1 }, content: [{ type: "listItem", content: [{ type: "paragraph", content: [t("in it")] }] }] }] }] }] },
  { type: "doc", content: [{ type: "paragraph", content: [t("# not a heading, 2 * 3 * 4, snake_case, <b>, &amp; and [x](y)")] }, { type: "paragraph", content: [t("1. not a list")] }] },
  { type: "doc", content: [{ type: "paragraph", content: [t("under", "underline")] }, { type: "paragraph" }, { type: "paragraph", content: [t(" spaced ")] }] },
] as RichText[];

it("every kind of block comes back from its file as it was stored", async () => {
  const db = getDb();
  const text = (type: "text", content: RichText) => ({ ...newPageBlock(type), content });
  const page = { ...blankPage(), blocks: [...PAGE_BLOCK_KINDS.map((k) => newPageBlock(k.type)), ...WORDS.map((w) => text("text", w))] };
  expect(await createPage(db, ctx.user, { name: "All of it", slug: "all-of-it", document: page })).toMatchObject({ slug: "all-of-it" });
  const [stored] = await db.select().from(pages);
  expect(await touch("pages", "all-of-it", "background: white", "background: paper")).toMatchObject({ ok: true });
  expect((await db.select().from(pages))[0]!.draft).toEqual({ ...stored!.draft, settings: { ...stored!.draft.settings, background: "paper" } });

  const post = { ...newPostDocument({ headline: "All of it" }), blocks: [...POST_BLOCK_KINDS.map((k) => newPostBlock(k.type)), ...WORDS.map((w) => text("text", w))] };
  expect(await createBlogPost(db, ctx.user, { slug: "all-of-it", document: post })).toMatchObject({ slug: "all-of-it" });
  const [kept] = await db.select().from(blogPosts);
  expect(await touch("blog", "all-of-it", "index: true", "index: false")).toMatchObject({ ok: true });
  expect((await db.select().from(blogPosts))[0]!.draft).toEqual({ ...kept!.draft, settings: { ...kept!.draft.settings, index: false } });

  const merge = { type: "doc", content: [{ type: "paragraph", content: [t("Hi "), { type: "mergeField", attrs: { field: "first_name", fallback: "there" } }, t(", {{first_name}}")] }] } as RichText;
  for (const kind of BLOCK_KINDS) {
    const blocks = [newBlock(kind.type), ...[...WORDS, merge].map((content) => ({ ...newBlock("text"), content }))] as ReturnType<typeof newBlock>[];
    await db.delete(templates);
    await db.insert(templates).values({ id: "tpl_0000000000000001", name: "All of it", description: "", document: { ...blankDocument(), blocks }, createdBy: ctx.user.id, updatedBy: ctx.user.id });
    const [before] = await db.select().from(templates);
    const saved = await touch("templates", "all-of-it", "background: paper", "background: white");
    if (!saved.ok) expect(saved.problems.map((p) => p.path).filter((p) => !p.startsWith("blocks.0"))).toEqual([]);
    else expect((await db.select().from(templates))[0]!.document).toEqual({ ...before!.document, settings: { ...before!.document.settings, background: "white" } });
  }
});

it("each README's example saves as it stands, and a copy is a new one", async () => {
  for (const folder of growthFolders) {
    const example = /```yaml\n([\s\S]*?)```/.exec(folder.readme)![1]!;
    const name = /^(?:slug|name): (.*)$/m.exec(folder.path === "pages" ? example.replace(/^name.*\n/m, "") : example)![1]!.toLowerCase().replaceAll(" ", "-");
    expect(await write(folder.path, name, example, null)).toMatchObject({ ok: true, name });
    const file = await read(folder.path, name);
    expect(await write(folder.path, "a-copy", file.text, null)).toMatchObject({ ok: true, name: "a-copy" });
    expect(await write(folder.path, name, file.text, file.revision)).toEqual({ ok: true, name, revision: file.revision, notes: [] });
  }
});

it("a write changes the draft alone, and not one that changed since it was read", async () => {
  const db = getDb();
  await write("pages", "open-day", "blocks:\n  - { type: text, align: left, content: Come and see us }\n", null);
  const [page] = await db.select().from(pages);
  expect(await publishPage(db, ctx.user, page!.id, { via: "screen", fingerprint: pageFingerprint(page!) })).toMatchObject({ outcome: "published" });
  const live = (await db.select().from(pages))[0]!.liveVersionId;
  const first = await read("pages", "open-day");
  expect(await write("pages", "open-day", first.text.replace("see us", "see it"), first.revision)).toMatchObject({ ok: true });
  const [after] = await db.select().from(pages);
  expect(live).not.toBeNull();
  expect(after!.liveVersionId).toBe(live);
  expect(JSON.stringify(after!.draft)).toContain("see it");
  for (const revision of [first.revision, null]) expect(await write("pages", "open-day", first.text.replace("see us", "see them"), revision)).toMatchObject({ ok: false, code: "conflict" });

  await write("emails", "october", "subject: One\nblocks:\n  - { type: text, align: left, content: Hello }\n", null);
  await db.update(campaigns).set({ state: "waiting", askedAt: new Date(), askedBy: ctx.user.id });
  const email = await read("emails", "october");
  expect(await write("emails", "october", email.text.replace("subject: One", "subject: Two"), email.revision)).toMatchObject({ ok: true });
  expect((await db.select().from(campaigns))[0]).toMatchObject({ state: "draft", subject: "Two" });
  await db.update(campaigns).set({ state: "sending" });
  const sent = await read("emails", "october");
  expect(await write("emails", "october", sent.text.replace("subject: Two", "subject: Three"), sent.revision)).toMatchObject({ ok: false, code: "refused" });
});

it("what is wrong is named with its line", async () => {
  const text = "name: Open day\nblocks:\n  - type: text\n    align: middle\n    content: Hello\n  - { type: heading, level: 1, align: left, content: Hi, colour: red }\n";
  const bad = await write("pages", "open-day", text, null);
  expect(bad).toMatchObject({ ok: false, code: "invalid", problems: [{ path: "blocks.0.align", line: 4 }] });
  expect(await write("pages", "open-day", text.replace("middle", "left"), null)).toMatchObject({ ok: false, code: "invalid", problems: [{ path: "blocks.1.colour", line: 6 }] });
  expect(await getDb().select().from(pages)).toEqual([]);
});

it("a line that would be saved as something else is refused, with what it takes", async () => {
  const text = "blocks:\n  - { type: text, align: left, content: Hi }\n";
  for (const [folder, lines, path, says] of [
    ["templates", `settings:\n  footer:\n    why: "${"long ".repeat(61)}"`, "settings.footer.why", /up to 300 characters/],
    ["templates", "settings:\n  logo: true\n  footer: Some words", "settings.footer", /why, unsubscribe/],
    ["emails", "settings:\n  webCopy:\n    show: yes", "settings.webCopy.show", /true or false/],
    ["emails", `settings:\n  webCopy:\n    words: ${"x".repeat(61)}`, "settings.webCopy.words", /up to 60 characters/],
    ["emails", "name: One\nsubject: 2026", "subject", /in quotes/],
    ["pages", "settings:\n  index: true\n  header: false", "settings.header", /show/],
    ["pages", "settings:\n  index: true\n  footer: Company Ltd", "settings.footer", /words, privacyUrl, address/],
    ["blog", "head:\n  headline: Hi\n  byline: Ana Costa", "head.byline", /name, about, picture/],
  ] as const) {
    expect(await write(folder, "one", `${text}${lines}\n`, null), path).toMatchObject({ ok: false, code: "invalid", problems: [{ path, line: 2 + lines.split("\n").length, message: expect.stringMatching(says) }] });
  }
  expect(await write("templates", "one", `${text}settings:\n  footer: { why: " You asked. " }\n`, null)).toMatchObject({ ok: true });
  expect((await getDb().select().from(templates))[0]!.document.settings.footer.why).toBe("You asked.");
});

it("words keep every sign that was typed, or are refused, and HTML says what was taken out", async () => {
  const typed = "~~was $50~~ now `npm *i*`\n\n[terms]: https://example.com/terms";
  const file = (content: string) => `blocks:\n  - type: text\n    align: left\n    content: ${JSON.stringify(content)}\n  - { type: html, html: "<p onclick='x()'>Hi</p><!-- why --><form><input></form>" }\n`;
  for (const [folder, table] of [["templates", templates], ["emails", campaigns]] as const) {
    const saved = await write(folder, "one", file(typed), null);
    expect(saved).toMatchObject({ ok: true, notes: expect.arrayContaining(["The HTML block (block 2) was cleaned. Taken out: an event handler, a form and a comment."]) });
    const [row] = await getDb().select().from(table);
    expect(row!.document.blocks[0]).toMatchObject({ content: { content: [{ content: [t("~~was $50~~ now `npm *i*`")] }, { content: [t("[terms]: https://example.com/terms")] }] } });
    expect((await read(folder, "one")).text).toContain("~~was $50~~ now `npm *i*`\n\n      [terms]: https://example.com/terms");
    const again = await touch(folder, "one", "background: paper", "background: white");
    expect(again).toMatchObject({ ok: true });
    expect(JSON.stringify(again)).not.toContain("Taken out");
  }
  for (const lost of ['[here](https://example.com "a title")', "Go [](https://example.com)", "- # one", "- one\n\n  > two", "0. none"]) {
    expect(await write("templates", "two", file(lost), null), lost).toMatchObject({ ok: false, code: "invalid", problems: [{ path: "blocks.0.content", line: 4 }] });
  }
});

it("a copy of an email with nobody chosen saves, and says what a file does not hold", async () => {
  const db = getDb();
  await write("emails", "october", "subject: One\nblocks:\n  - { type: text, align: left, content: Hello }\n", null);
  const file = await read("emails", "october");
  const plain = await write("emails", "november", file.text, null);
  expect(plain).toMatchObject({ ok: true, name: "november" });
  expect(JSON.stringify(plain)).not.toContain("duplicate_campaign");

  const [{ id, document }] = (await db.select().from(campaigns)).filter((c) => c.name === "October") as [typeof campaigns.$inferSelect];
  await db.update(campaigns).set({ subjectTest: { what: "body", versions: 2, subjectB: "", sharePct: 20, hours: 4 } as never }).where(eq(campaigns.id, id));
  await db.insert(campaignTranslations).values({ id: "ctr_0000000000000001", campaignId: id, language: "de", document });
  expect(await write("emails", "december", file.text, null)).toMatchObject({
    ok: true,
    notes: expect.arrayContaining([`Not copied from October: its translations (German (Deutsch)) and its A/B test. swift duplicate_campaign --campaign_id ${id} makes a copy with all of it.`]),
  });
});

it("only the gateway's token opens the files", async () => {
  for (const authorization of ["", "Bearer usr_manager"]) {
    for (const { path } of growthFolders) {
      const answer = await POST(new Request("http://localhost/api/suite/tools", {
        method: "POST", headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
        body: JSON.stringify({ method: "files/list", params: { folder: path } }),
      }));
      expect(answer.status).toBe(401);
    }
  }
});
