import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { eq, inArray } from "drizzle-orm";
import { isRefused } from "@/lib/access/manage";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { forms, users } from "@/lib/db/schema";
import { guideFileOf, guideFilesOf, type GuideFileRow } from "@/lib/guides/files";
import { archiveGuide, createGuide, currentFile, getGuide, GUIDE_STATES, guideState, listGuides, restoreGuide, setGuideFile, shownCounts, topicBoxOf, updateGuide, whereGuideShown, type GuideInput, type GuideRow, type GuideState } from "@/lib/guides/guides";
import { pageAddress } from "@/lib/pages/pages";
import { columnOf, openGuideChange } from "@/lib/guides/held-changes";
import { guideAskFingerprint, takesRequests, turnOnGuide } from "@/lib/guides/switched-off";
import { fileWords, GUIDE_ASK_COPY, GUIDE_FILE_REFUSE, GUIDE_LIMITS, GUIDE_NOT_MAILABLE_WORDS, GUIDE_REFUSE } from "@/lib/guides/words";
import { guideResults, listGuideRequests, RESULT_DAYS } from "@/lib/guides/requests";
import { sitesShowingGuide } from "@/lib/sites/sites";
import { postAddress } from "@/lib/blog/posts";
import { postsShowingGuide } from "@/lib/blog/showing";
import { ADD, answer, CHANGE, OUTWARD, READ, refuse, type Tool } from "./kit";

/**
 * While the hold is on, a guide a tool makes is switched off until a person turns it on, and a change to a live
 * guide's public parts waits. No answer carries where a file is stored, a requester's address or a download link: a
 * request names its contact by id.
 */

const GUIDE_ID = { type: "string", description: "A guide_id from list_guides" } as const;
const NOTE = { type: "string", maxLength: 500, description: "Optional: a note the person who decides reads" } as const;
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

const fileOut = (f: Pick<GuideFileRow, "name" | "type" | "bytes" | "number" | "uploadedAt"> | null) =>
  f ? { name: f.name, type: f.type, bytes: f.bytes, size: fileWords(f.type, f.bytes), number: f.number, uploaded_at: f.uploadedAt.toISOString() } : null;

function guideOut(g: GuideRow) {
  return {
    guide_id: g.id,
    name: g.name,
    title: g.title,
    description: g.description,
    cover: g.cover || null,
    fields: g.fields.map((f) => ({ field: f.field, label: f.label, required: f.required })),
    button_label: g.buttonLabel,
    after_message: g.afterMessage,
    email_line: g.emailLine,
    form_id: g.formId,
    newsletter_ask: g.newsletterAsk,
    delivery: g.delivery,
    key: g.publicKey,
    state: guideState(g),
    takes_requests: takesRequests(g),
    archived: g.archivedAt !== null,
    updated_at: g.updatedAt.toISOString(),
  };
}

function inputOf(args: Record<string, unknown>): GuideInput {
  return {
    name: args.name,
    title: args.title,
    description: args.description,
    cover: args.cover,
    fields: args.fields,
    buttonLabel: args.button_label,
    afterMessage: args.after_message,
    emailLine: args.email_line,
    formId: args.form_id,
    newsletterAsk: args.newsletter_ask,
    delivery: args.delivery,
  };
}

const GUIDE_PROPS = {
  name: { type: "string", maxLength: GUIDE_LIMITS.name, description: "What the team calls it (only the team sees it; it changes at once)" },
  title: { type: "string", maxLength: GUIDE_LIMITS.title, description: "What people read first, where it is offered" },
  description: { type: "string", maxLength: GUIDE_LIMITS.description, description: "A few words under the title" },
  cover: { type: "string", description: "A picture's src from list_images or upload_image, or empty for none" },
  fields: {
    type: "array",
    description: "What it asks beyond the address, in order: [{ field: first_name | last_name | company, label, required }], each at most once",
    items: { type: "object" },
  },
  button_label: { type: "string", maxLength: GUIDE_LIMITS.button, description: "The button's words (default Send me the guide)" },
  after_message: { type: "string", maxLength: GUIDE_LIMITS.after, description: "The words people read once they asked" },
  email_line: { type: "string", maxLength: GUIDE_LIMITS.emailLine, description: "The line in the email that carries the download link" },
  form_id: { type: "string", description: "A live sign-up form (list_forms) whose topics come with the guide (newsletter_ask); empty for none" },
  newsletter_ask: { type: "string", enum: ["with", "box"], description: "with (the default): asking for the guide joins the form's topics, said beside the button: at once on a single opt-in form, and on a form that confirms by email, once the download from the guide's email confirms it; box: an unticked box asks separately" },
  delivery: { type: "string", enum: ["email", "both"], description: "email: a link by email; both: by email, and a download at once on the page" },
} as const;

async function names(dbx: DbOrTx, ids: Array<string | null>): Promise<Map<string, { name: string; agent: boolean }>> {
  const want = [...new Set(ids.filter((x): x is string => x !== null))];
  const rows = want.length ? await dbx.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(inArray(users.id, want)) : [];
  return new Map(rows.map((r) => [r.id, { name: r.name, agent: r.kind === "agent" }]));
}

const listGuidesTool: Tool = {
  def: {
    name: "list_guides",
    title: "List guides",
    description:
      "List the guides (files people get by email for their address), as the Guides page shows them, most recently " +
      "changed first: each guide_id, name, title, state (live: takes requests; no_file: on, but no file yet; waiting: a " +
      "tool asked to turn it on; switched_off; archived), its file's kind and size, whether a change waits for a " +
      "person, and on how many pages it is shown (shown_on_pages). state narrows it (archived lists the archived ones). " +
      "Changes nothing.",
    inputSchema: { type: "object", properties: { state: { type: "string", enum: GUIDE_STATES, description: "Only guides in this state" } } },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const state = typeof args.state === "string" && (GUIDE_STATES as readonly string[]).includes(args.state) ? (args.state as GuideState) : undefined;
    const db = getDb();
    const rows = await listGuides(db, { state });
    const shown = await shownCounts(db, rows.map((g) => g.id));
    return answer({
      guides: rows.map((g) => ({ guide_id: g.id, name: g.name, title: g.title, state: g.state, takes_requests: g.state === "live", file: g.file ? { name: g.file.name, type: g.file.type, size: fileWords(g.file.type, g.file.bytes), number: g.file.number } : null, change_waits: g.changeWaits, shown_on_pages: shown.get(g.id) ?? 0 })),
    });
  },
};

const getGuideTool: Tool = {
  def: {
    name: "get_guide",
    title: "Get a download guide",
    description:
      "Read one guide as its page shows it: its words, what it asks, the newsletter box (its form, topics and consent " +
      "wording), delivery, its current file (name, kind, size, number) and every file it has had, its key, whether it " +
      "takes requests, and what waits for a person: a tool's ask to turn it on, or a held change (its fields, and a new " +
      "file it would make current), its last 30 days in figures (requests, delivered, downloaded, joined the " +
      "newsletter), and where it is shown (shown_on: each page whose live version or draft offers it in a guide block; " +
      "a page with a guide block (its file, /swift/pages) is a landing page for it; shown_on_sites: each of the company's websites that " +
      "lists it, get_site gives its placeholder; shown_on_posts: each blog post that offers it, and end_of_every_post when it is the blog's ending). fingerprint is what turn_on_guide may carry. " +
      "Changes nothing.",
    inputSchema: { type: "object", properties: { guide_id: GUIDE_ID }, required: ["guide_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const guide = await getGuide(db, strArg(args.guide_id));
    if (!guide) return refuse(GUIDE_REFUSE.notFound);
    const [file, files, box, held, figures, shownOn, onSites, onBlog] = await Promise.all([
      currentFile(db, guide),
      guideFilesOf(db, guide.id),
      topicBoxOf(db, guide.formId),
      openGuideChange(db, guide.id),
      guideResults(db, guide.id, 30),
      whereGuideShown(db, guide.id),
      sitesShowingGuide(db, guide.id),
      postsShowingGuide(db, guide.id),
    ]);
    const who = await names(db, [guide.askedBy, held?.askedBy ?? null]);
    const heldFile = held && typeof (held.change as { fileId?: unknown }).fileId === "string" ? await guideFileOf(db, guide.id, (held.change as { fileId: string }).fileId) : null;
    const [form] = guide.formId ? await db.select({ name: forms.name }).from(forms).where(eq(forms.id, guide.formId)).limit(1) : [];
    return answer({
      ...guideOut(guide),
      newsletter_box: box ? { form_id: box.formId, form_name: form?.name ?? null, topics: box.topics, consent_wording: box.wording } : null,
      file: fileOut(file),
      files: files.map(fileOut),
      ask: guide.askedAt ? { asked_by: who.get(guide.askedBy ?? "")?.name ?? null, asked_at: iso(guide.askedAt), note: guide.askNote, asks: GUIDE_ASK_COPY.asks } : null,
      change_waiting: held
        ? { change_id: held.id, fields: held.fields.map(columnOf), asked_by: who.get(held.askedBy ?? "")?.name ?? null, asked_at: iso(held.askedAt), note: held.askNote, new_file: fileOut(heldFile) }
        : null,
      fingerprint: guide.switchedOffAt ? guideAskFingerprint(guide) : null,
      last_30_days: figuresOut(figures),
      shown_on: shownOn.map((p) => ({ page_id: p.pageId, name: p.name, address: pageAddress(p, p.host ? { host: p.host } : null), live: p.live, in_draft: p.draft })),
      shown_on_sites: onSites.map((x) => ({ site_id: x.id, name: x.name, origins: x.origins, on: x.live })),
      shown_on_posts: onBlog.posts.map((p) => ({ post_id: p.postId, headline: p.headline, address: postAddress(p, onBlog.host ? { host: onBlog.host } : null), live: p.live, in_draft: p.draft })),
      end_of_every_post: onBlog.endOfEveryPost,
    });
  },
};

const figuresOut = (f: Awaited<ReturnType<typeof guideResults>>) => ({ days: f.days, requests: f.requests, delivered: f.delivered, downloaded: f.downloaded, downloads: f.downloads, joined_newsletter: f.joined });

const listGuideRequestsTool: Tool = {
  def: {
    name: "list_guide_requests",
    title: "List who asked for a guide",
    description:
      "List who asked for a guide (a price list, a checklist or any lead magnet), newest first, as its Requests page shows " +
      "them, a page at a time: each request's " +
      "contact_id (get_contact reads the person), when it was asked, where (a web page, a blog post, the company's site " +
      "or its pop-up, with the host), whether its email was delivered (or why not), how often it was downloaded, and " +
      "whether the person also joined the newsletter (the box's sign-up: pending, confirmed or expired). No address and " +
      "no download link. cursor is a page's next_cursor. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: { guide_id: GUIDE_ID, limit: { type: "integer", minimum: 1, maximum: 200, description: "How many, at most (default 50)" }, cursor: { type: "string", description: "next_cursor from the page before" } },
      required: ["guide_id"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const guide = await getGuide(db, strArg(args.guide_id));
    if (!guide) return refuse(GUIDE_REFUSE.notFound);
    const page = await listGuideRequests(db, guide.id, { cursor: typeof args.cursor === "string" ? args.cursor : null, limit: typeof args.limit === "number" ? args.limit : undefined });
    return answer({
      guide_id: guide.id,
      total: page.total,
      requests: page.rows.map((r) => ({
        request_id: r.id,
        contact_id: r.contactId,
        asked_at: r.createdAt.toISOString(),
        where: { kind: r.via.kind, host: r.via.host, id: r.via.id ?? null },
        state: r.state,
        not_mailed_because: r.notMailable ? GUIDE_NOT_MAILABLE_WORDS[r.notMailable] : (r.mailProblem ?? null),
        downloads: r.downloads,
        first_download_at: iso(r.firstDownloadAt),
        newsletter: r.signup,
      })),
      next_cursor: page.next,
    });
  },
};

const getGuideResultsTool: Tool = {
  def: {
    name: "get_guide_results",
    title: "Get a guide's requests and downloads",
    description:
      "How many people asked for a guide and downloaded it over the last days (7, 30 or 90; default 30), as its Requests " +
      "page's figures: requests made in that time, how many got their email, how many were downloaded and the downloads " +
      "in all, and how many also joined the newsletter. Changes nothing.",
    inputSchema: { type: "object", properties: { guide_id: GUIDE_ID, days: { type: "integer", enum: [...RESULT_DAYS], description: "The window: 7, 30 or 90 days (default 30)" } }, required: ["guide_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const guide = await getGuide(db, strArg(args.guide_id));
    if (!guide) return refuse(GUIDE_REFUSE.notFound);
    const days = (RESULT_DAYS as readonly number[]).includes(Number(args.days)) ? Number(args.days) : 30;
    return answer({ guide_id: guide.id, title: guide.title, ...figuresOut(await guideResults(db, guide.id, days)) });
  },
};

const createGuideTool: Tool = {
  def: {
    name: "create_guide",
    title: "Make a guide (a lead magnet)",
    description:
      "Make a guide, a free ebook, checklist or other file people get by email for their address (a lead magnet), as " +
      "the Guides page's New guide does: a name (only the team sees it) and a title, a first-name field, " +
      "the default button, words after asking and email line, delivered by email; anything else given is set too. Give " +
      "it its file with set_guide_file: a guide takes requests only once it has one. While the hold is on, the guide is " +
      "made switched off: it takes no requests until a person turns it on, on its page (it waits in list_waiting). " +
      "Returns { guide_id, name, state, takes_requests, waiting }.",
    inputSchema: { type: "object", properties: { ...GUIDE_PROPS, note: NOTE }, required: ["name", "title"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await createGuide(getDb(), ctx.user, inputOf(args), { via: "tool", note: args.note });
    if (isRefused(done)) return refuse(done.error);
    return answer({ guide_id: done.id, name: done.name, state: guideState(done), takes_requests: takesRequests(done), waiting: done.askedAt ? { says: GUIDE_ASK_COPY.waits, href: `/guides/${done.id}` } : null });
  },
};

const updateGuideTool: Tool = {
  def: {
    name: "update_guide",
    title: "Change a guide",
    description:
      "Change a guide, as its page saves it: only what is given changes. An archived guide is not changed. While the hold " +
      "is on, a change to what a live guide's visitors read or get (title, words, cover, fields, button, words after, the " +
      "email's line, the newsletter box, delivery) waits for a person to release it on the guide's page, and the guide " +
      "stays as it is; its name changes at once. Returns { guide_id, changed, waiting } (waiting: the change that waits, " +
      "or null).",
    inputSchema: { type: "object", properties: { guide_id: GUIDE_ID, ...GUIDE_PROPS, note: NOTE }, required: ["guide_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateGuide(getDb(), ctx.user, strArg(args.guide_id), inputOf(args), { via: "tool", note: args.note });
    if (isRefused(done)) return refuse(done.error);
    return answer({ guide_id: done.guide.id, changed: done.changed, waiting: done.waiting ? { change_id: done.waiting.id, fields: done.waiting.fields, href: `/guides/${done.guide.id}` } : null });
  },
};

const setGuideFileTool: Tool = {
  def: {
    name: "set_guide_file",
    title: "Give a guide its file",
    description:
      `Give a guide its file, as its page's upload does: a PDF, an EPUB, or a Word, Excel or PowerPoint file, up to ${GUIDE_LIMITS.bytes / 1024 / 1024} MB ` +
      "(through the gateway, about 3 MB: a call carries at most 4 MB, base64 and all; the page takes the rest), as base64 " +
      "or a foxden-file:<id> handle. It is read for what it is from its bytes, never its name, and people get it exactly " +
      "as it is. Each file is kept and numbered. While the hold is on, a live guide's new file waits for a person to " +
      "release it on the guide's page: it is kept, but people get the old one until then. Returns { guide_id, file, " +
      "current, waiting }.",
    inputSchema: {
      type: "object",
      properties: {
        guide_id: GUIDE_ID,
        file_name: { type: "string", maxLength: GUIDE_LIMITS.fileName, description: "The file's name, e.g. racking-guide-2027.pdf" },
        content_base64: { type: "string", description: "The file's bytes as base64, or a foxden-file:<id> handle" },
        note: NOTE,
      },
      required: ["guide_id", "file_name", "content_base64"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const b64 = typeof args.content_base64 === "string" ? args.content_base64.replace(/\s+/g, "") : "";
    if (!b64 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 === 1) return refuse(GUIDE_FILE_REFUSE.base64);
    const bytes = Buffer.from(b64, "base64");
    const done = await setGuideFile(getDb(), ctx.user, strArg(args.guide_id), { bytes, name: strArg(args.file_name) }, { via: "tool", note: args.note });
    if (isRefused(done)) return refuse(done.error);
    return answer({ guide_id: done.guide.id, file: fileOut(done.file), current: done.waiting === null, waiting: done.waiting ? { change_id: done.waiting.id, href: `/guides/${done.guide.id}` } : null });
  },
};

const turnOnGuideTool: Tool = {
  def: {
    name: "turn_on_guide",
    title: "Turn a guide on",
    description:
      "Ask for a switched-off guide to take requests, as its page's Turn on does. While the hold is on this is an ask: " +
      "the guide stays switched off and waits for a person on its page (list_waiting lists it), who turns it on as they " +
      "read it or sends it back with a reason. With the hold off it is turned on at once; fingerprint (from get_guide) " +
      "refuses it if the guide changed since. Returns { guide_id, state, takes_requests, waiting }.",
    inputSchema: { type: "object", properties: { guide_id: GUIDE_ID, fingerprint: { type: "string", description: "Optional: the fingerprint get_guide answered" }, note: NOTE }, required: ["guide_id"] },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await turnOnGuide(getDb(), ctx.user, strArg(args.guide_id), { via: "tool", fingerprint: typeof args.fingerprint === "string" ? args.fingerprint : undefined, note: args.note });
    if (isRefused(done)) return refuse(done.error);
    return answer({ guide_id: done.guide.id, state: guideState(done.guide), takes_requests: takesRequests(done.guide), waiting: done.waiting ? { says: GUIDE_ASK_COPY.turnOnWaits, href: `/guides/${done.guide.id}` } : null });
  },
};

const archiveGuideTool: Tool = {
  def: {
    name: "archive_guide",
    title: "Archive a guide",
    description:
      "Archive a guide, as its page's Archive does: it takes no more requests, and where it is offered it says it is no " +
      "longer offered. A change waiting for it closes. Its files stay. Never held. Returns { guide_id, archived, changed }.",
    inputSchema: { type: "object", properties: { guide_id: GUIDE_ID }, required: ["guide_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await archiveGuide(getDb(), ctx.user, strArg(args.guide_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ guide_id: done.guide.id, archived: true, changed: done.changed });
  },
};

const restoreGuideTool: Tool = {
  def: {
    name: "restore_guide",
    title: "Bring back an archived guide",
    description:
      "Bring an archived guide back with its file, switched off, as the archived list's Restore does: it takes no " +
      "requests until a person turns it on on its page (turn_on_guide asks for it). " +
      "Returns { guide_id, state, takes_requests, changed }.",
    inputSchema: { type: "object", properties: { guide_id: GUIDE_ID }, required: ["guide_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await restoreGuide(getDb(), ctx.user, strArg(args.guide_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ guide_id: done.guide.id, state: guideState(done.guide), takes_requests: takesRequests(done.guide), changed: done.changed });
  },
};

export const guideTools: readonly Tool[] = [listGuidesTool, getGuideTool, createGuideTool, updateGuideTool, setGuideFileTool, turnOnGuideTool, archiveGuideTool, restoreGuideTool, listGuideRequestsTool, getGuideResultsTool];
