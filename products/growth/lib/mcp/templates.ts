import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { eq } from "drizzle-orm";
import { isRefused } from "@/lib/access/manage";
import { ADDRESS_LINES, ADDRESS_MAX, addressRuleRefusal, companyAddress, refuseWithoutAddress, setCompanyAddress, setRefuseWithoutAddress } from "@/lib/company/address";
import { getDb } from "@/lib/db/client";
import { contacts } from "@/lib/db/schema";
import { designContext, personValues } from "@/lib/design/context";
import { BOOKING_WORDS } from "@/lib/booking/words";
import { BLOCK_KINDS, checkDocument, COLUMN_KINDS, DOCUMENT_VERSION, FOOTER_DEFAULTS, LIMITS, MERGE_FIELDS, WEB_COPY_WORDS } from "@/lib/design/document";
import { readShowAs } from "@/lib/design/conditions-server";
import { CONDITION_LIMITS } from "@/lib/design/conditions";
import { getCampaign } from "@/lib/campaigns/campaigns";
import { ARCHIVE_LEAVES_OUT, archiveDraftCopy, archivePreview } from "@/lib/emails/archive";
import { CAMPAIGN_REFUSE } from "@/lib/campaigns/words";
import { DRAFT_LIMITS, draftEmail, TONES } from "@/lib/design/draft";
import { cropImage, getImage, IMAGE_PAGE_MAX, imagePath, IMAGE_REFUSALS, listImages, MAX_IMAGE_BYTES, searchImages, storeImage, type ImageRow } from "@/lib/design/images";
import { ACCENTS, BACKGROUNDS, SPACER_HEIGHTS, WIDTH_LABELS, WIDTHS } from "@/lib/design/palette";
import { renderDocument, type MergeValues } from "@/lib/design/render";
import { STARTERS } from "@/lib/design/starters";
import { archiveTemplate, getTemplate, listTemplates, type TemplateRow } from "@/lib/design/templates";
import { sendDesignTest } from "@/lib/mail/test-send";
import { ADD, answer, CHANGE, OUTWARD, READ, refuse, type Tool } from "./kit";

/** The postal address is a manager's to change. */

const TEMPLATE_ID = { type: "string", description: "A template_id from list_templates" } as const;
const DOCUMENT = {
  type: "object",
  description: "An email document: { version: 1, blocks: [...], settings: {...} }. list_email_blocks describes every field; a missing footer is added, and an HTML block's html is cleaned",
} as const;

export const SHOW = {
  description: 'An email with conditions: the condition ids to treat as holding (["c1"]), or "every" to draw every block. Left out: a reader who matches none of them',
  anyOf: [{ type: "array", items: { type: "string" }, maxItems: 5 }, { type: "string", enum: ["every"] }],
} as const;

const templateOut = (t: TemplateRow) => ({
  template_id: t.id,
  name: t.name,
  description: t.description,
  starter: t.starter,
  blocks: t.document.blocks.length,
  created_at: t.createdAt.toISOString(),
  updated_at: t.updatedAt.toISOString(),
  archived: t.archivedAt !== null,
});

const imageOut = (i: ImageRow) => ({
  image_id: i.id,
  // The renderer makes it absolute from this server's address.
  src: imagePath(i.name),
  file_name: i.originalName,
  type: i.mime,
  width: i.width,
  height: i.height,
  bytes: i.bytes,
  uploaded_at: i.createdAt.toISOString(),
  // A picture the studio made is marked.
  ...(i.madeByAi ? { made_with_ai: true, description: i.aiPrompt ?? "" } : {}),
});

const listEmailBlocks: Tool = {
  def: {
    name: "list_email_blocks",
    title: "List the email blocks",
    description:
      "Describe an email document, the blocks an email or a template can be built from, as its file (/swift/emails, /swift/templates) holds one and render_email or " +
      "send_test_template takes one: its version, settings and their choices, every kind of block with its fields, the rich text " +
      "format (paragraphs, lists, bold, italic, underline, links, merge fields), the merge fields with the attribute " +
      "keys this audience holds, the limits, and the starters (create_campaign takes one). In a file, a block's words are " +
      "Markdown and an id may be left out. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const ctx = await designContext(getDb());
    return answer({
      version: DOCUMENT_VERSION,
      shape: "{ version: 1, blocks: Block[], settings: Settings }. Every block has an id: 4 to 24 lower-case letters and digits, unique in the email.",
      settings: {
        preheader: `The inbox's preview line, up to ${LIMITS.preheader} characters`,
        width: Object.fromEntries(WIDTHS.map((w) => [w, WIDTH_LABELS[w]])),
        background: Object.fromEntries(Object.entries(BACKGROUNDS).map(([k, v]) => [k, v.label])),
        accent: Object.fromEntries(Object.entries(ACCENTS).map(([k, v]) => [k, v.label])),
        logo: "true draws the company's logo above the email, when Foxden Admin holds one",
        footer: {
          why: `Why the reader gets this email, up to ${LIMITS.why} characters (default: "${FOOTER_DEFAULTS.why}")`,
          unsubscribe: `The unsubscribe link's words (default "${FOOTER_DEFAULTS.unsubscribe}"). The link itself is always there and cannot be removed`,
        },
        webCopy: `{ show: boolean, words: up to ${LIMITS.webCopy} characters (default "${WEB_COPY_WORDS}") }: a small line above the logo linking to each reader's own copy of the email on the web. Absent or show false: no line. Its link is never tracked; in a preview or a test it opens a page that says so`,
        defaults: { preheader: "", width: 600, background: "paper", accent: "brand", logo: true },
      },
      blocks: BLOCK_KINDS.map((k) => ({ type: k.type, label: k.label, about: k.about })),
      fields: {
        text: "{ type: 'text', id, align: 'left' | 'center', content: RichText }",
        heading: "{ type: 'heading', id, align: 'left' | 'center', level: 1 | 2, content: Array<TextNode without marks | MergeField> }",
        image: `{ type: 'image', id, src: '/api/public/images/<name>' (from list_images or upload_image) or an https address, alt (required once there is a picture), href: '' or a link, width: 100 | 75 | 50 | 33, align: 'left' | 'center' }`,
        button: "{ type: 'button', id, label, href: https://, mailto: or tel:, align: 'left' | 'center' | 'right' }",
        divider: "{ type: 'divider', id }",
        spacer: `{ type: 'spacer', id, size: ${Object.keys(SPACER_HEIGHTS).map((s) => `'${s}'`).join(" | ")} }`,
        quote: "{ type: 'quote', id, content: Array<TextNode | HardBreak | MergeField>, attribution: '' or who said it }",
        columns: `{ type: 'columns', id, columns: [{ blocks: [...] }, { blocks: [...] }] }: each column holds ${COLUMN_KINDS.join(", ")} blocks, at most ${LIMITS.columnBlocks}; they stack on a phone`,
        html:
          `{ type: 'html', id, html }: your own HTML, top level only. It is cleaned when saved: tables, text, links, pictures and inline styles mail apps draw are kept; ` +
          `scripts, forms, style blocks, class names and styles that hide words are taken out. Merge fields go in its words as {{first_name|there}}, {{last_name|...}}, ` +
          `{{company|...}}, {{email|...}} or {{attribute:<key>|...}}, a fallback always. Links: https://, mailto: or tel:; pictures: an image you uploaded or https, each with alt. ` +
          `Its own unsubscribe link is refused (the footer carries one). text and links are derived from it; at most ${LIMITS.html} characters once cleaned`,
      },
      rich_text: {
        RichText: "{ type: 'doc', content: Array<Paragraph | BulletList | OrderedList> }",
        Paragraph: "{ type: 'paragraph', content?: Array<TextNode | HardBreak | MergeField> }",
        BulletList: "{ type: 'bulletList', content: Array<{ type: 'listItem', content: Array<Paragraph | BulletList | OrderedList> }> } (orderedList the same, with attrs: { start })",
        TextNode: "{ type: 'text', text, marks?: Array<{ type: 'bold' } | { type: 'italic' } | { type: 'underline' } | { type: 'link', attrs: { href } }> }",
        HardBreak: "{ type: 'hardBreak' }",
        MergeField:
          "{ type: 'mergeField', attrs: { field, key? (for attribute: which one; for booking_link: the person's id from merge_fields' people), " +
          "fallback (required: the words used when a contact has none; for booking_link, the link's words) } }",
      },
      // A booking link is listed only while Arctic is linked.
      merge_fields: Object.entries(MERGE_FIELDS)
        .filter(([field]) => field !== "booking_link" || ctx.bookingPeople.length > 0)
        .map(([field, f]) => ({
          field,
          label: f.label,
          ...(field === "attribute" ? { keys: ctx.attributeKeys } : {}),
          ...(field === "booking_link" ? { about: BOOKING_WORDS.fieldAbout, people: ctx.bookingPeople } : {}),
        })),
      links: "Links and button links must start with https://, mailto: or tel:. javascript:, data: and http: are refused.",
      conditions:
        `settings.conditions: up to ${CONDITION_LIMITS.perEmail} named conditions, each { id: 'c1' (c and 1 to 8 letters or digits), name: 'Customers' (up to ${CONDITION_LIMITS.name} characters), ` +
        "when: { kind: 'rules', rules: RuleGroup (the fields list_segment_fields names) } or { kind: 'segment', segment_id } }. " +
        "A top-level block but a survey, a review request or a referral link may carry show: { when: 'matches', condition: 'c1' } (only those people), " +
        "{ when: 'does_not_match', condition: 'c1' } (everyone else) or { when: 'email_only' } (never in the public archive). " +
        "Each person is read once, when the send starts; render_email with show or contact_id draws a version.",
      limits: { blocks: LIMITS.blocks, bytes: LIMITS.bytes, preheader: LIMITS.preheader, html: LIMITS.html, conditions: CONDITION_LIMITS.perEmail },
      starters: STARTERS.map((s) => ({ starter: s.id, name: s.name, description: s.description })),
      footer: "Every email ends with the company's name and postal address, the why line and the unsubscribe link. The address is set with set_company_address.",
    });
  },
};

const listTemplatesTool: Tool = {
  def: {
    name: "list_templates",
    title: "List email templates",
    description:
      "List the email templates, as the Templates page shows them, most recently changed first: each template_id, " +
      "name, description, the starter it began from, how many blocks it has and when it changed. archived: true lists " +
      "the archived ones instead. Changes nothing.",
    inputSchema: { type: "object", properties: { archived: { type: "boolean", description: "List archived templates instead" } } },
    annotations: READ,
  },
  handler: async (_ctx, args) => answer({ templates: (await listTemplates(getDb(), { archived: args.archived === true })).map(templateOut) }),
};

const archiveTemplateTool: Tool = {
  def: {
    name: "archive_template",
    title: "Archive an email template",
    description:
      "Take a template off the Templates page, as its Archive does. It stays readable (list_templates with archived: " +
      "true, or its file by its id) and can be copied. Returns it as list_templates gives it.",
    inputSchema: { type: "object", properties: { template_id: TEMPLATE_ID }, required: ["template_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await archiveTemplate(getDb(), ctx.user, strArg(args.template_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(templateOut(done));
  },
};

const renderEmailTool: Tool = {
  def: {
    name: "render_email",
    title: "Render an email",
    description:
      "Render an email document, a saved template or a campaign's email, as a reader gets it, as the editor's preview does: " +
      "the HTML, the plain-text part and the findings (`fix`: a save refuses it; `advice`: never blocks). Merge fields are " +
      "filled from a contact you name, or from you. A subject, when given, is read by the wording rules too. An email with " +
      "conditions is drawn as a reader who matches none of them, unless show names the ones to treat as holding (or " +
      '"every" block), or contact_id reads which hold for that person now; drawn_as says which. Nothing is saved or sent.',
    inputSchema: {
      type: "object",
      properties: {
        document: DOCUMENT,
        template_id: { type: "string", description: "Render this saved template instead of a document" },
        contact_id: { type: "string", description: "Fill merge fields from this contact (a contact_id from list_contacts), and draw the conditions that hold for them now" },
        subject: { type: "string", maxLength: 200, description: "The subject, for its wording rules" },
        campaign_id: { type: "string", description: "Render this campaign's email instead of a document (a campaign_id from list_campaigns)" },
        show: SHOW,
        place: {
          type: "string",
          enum: ["email", "archive"],
          description: 'archive: the public archive\'s copy, drawn for nobody (no names, asks, tracked links or unsubscribe; no block shown only in the email or by a condition); for a sent campaign_id, exactly the copy its archive page shows',
        },
      },
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const id = strArg(args.template_id);
    const template = id ? await getTemplate(db, id) : null;
    if (id && !template) return refuse("No template has that id: list_templates, or the Templates page, names them.");
    const campaignId = strArg(args.campaign_id);
    const campaign = campaignId ? await getCampaign(db, campaignId) : null;
    if (campaignId && !campaign) return refuse(CAMPAIGN_REFUSE.notFound);
    const source = args.document ?? template?.document ?? campaign?.frozen?.document ?? campaign?.document;
    if (source === undefined) return refuse("Give a document to render, a template_id or a campaign_id.");
    const design = await designContext(db);
    let values: MergeValues = personValues(ctx.user, design.company.name);
    const contactId = strArg(args.contact_id);
    let contactName: string | undefined;
    if (contactId) {
      const [c] = await db.select().from(contacts).where(eq(contacts.id, contactId)).limit(1);
      if (!c) return refuse("No contact has that id: list_contacts names them.");
      values = { first_name: c.firstName, last_name: c.lastName, company: c.company, email: c.email, attributes: c.attributes };
      contactName = [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email;
    }
    const read = checkDocument(source);
    const shown = read.document ? await readShowAs(db, read.document, { show: args.show, contactId: contactId || null, contactName }) : null;
    if (shown && "error" in shown) return refuse(shown.error);
    const place = args.place === "archive" ? "archive" : "email";
    // Exactly as its archive page draws it.
    if (place === "archive" && campaign?.state === "sent" && args.document === undefined) {
      const copy = await archivePreview(db, campaign);
      if (copy) return answer({ readable: true, html: copy.html, text: copy.text, findings: [], drawn_as: { words: ARCHIVE_LEAVES_OUT, conditions: [], place }, address: copy.address });
    }
    // Drawn for nobody, never with the caller's values or a reader's footer.
    if (place === "archive") {
      const read = checkDocument(source, { attributeKeys: new Set(design.attributeKeys) });
      if (!read.document) return refuse("The document cannot be read: list_email_blocks describes one.");
      const copy = await archiveDraftCopy(db, { document: read.document, subject: strArg(args.subject) || campaign?.subject || "", topicId: campaign?.topicId ?? null });
      return answer({ readable: true, html: copy.html, text: copy.text, findings: [], drawn_as: { words: ARCHIVE_LEAVES_OUT, conditions: [], place } });
    }
    const subject = strArg(args.subject) || campaign?.frozen?.subject || campaign?.subject || "";
    const out = renderDocument(source, { ...design, values, ...(subject ? { subject } : {}), ...(shown?.as ? { show: shown.as } : {}), place }, { attributeKeys: new Set(design.attributeKeys) });
    return answer({ readable: out.document !== null, html: out.html, text: out.text, findings: out.findings, ...(shown ? { drawn_as: { words: shown.words, conditions: shown.conditions, place } } : {}) });
  },
};

const sendTestTemplate: Tool = {
  def: {
    name: "send_test_template",
    title: "Send yourself a test of an email",
    description:
      "Send a test of a design to yourself and nobody else, as the editor's Send me a test does: a saved template or a " +
      "document, rendered with the merge fields filled from you, from a sender you name or the default one. It counts " +
      "against today's limit and goes through the mail service, outside the app. Refused while anything a save refuses " +
      "is in the design, or while no mail service is set up.",
    inputSchema: {
      type: "object",
      properties: {
        template_id: { type: "string", description: "Send this saved template" },
        document: DOCUMENT,
        sender_id: { type: "string", description: "Send from this sender (from list_senders); the default sender otherwise" },
        subject: { type: "string", maxLength: 200, description: "The test's subject, after 'Test:'; the template's name otherwise" },
        show: SHOW,
        as_contact_id: { type: "string", description: "Draw it as this contact now: their merge values and the conditions that hold for them (a contact_id from list_contacts)" },
      },
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await sendDesignTest(getDb(), ctx.user, {
      document: args.document,
      templateId: strArg(args.template_id) || undefined,
      senderId: strArg(args.sender_id) || undefined,
      subject: strArg(args.subject) || undefined,
      ...(args.show !== undefined ? { show: args.show } : {}),
      ...(strArg(args.as_contact_id) ? { asContactId: strArg(args.as_contact_id) } : {}),
    });
    if (isRefused(done)) return refuse(done.error);
    return answer({ test_send_id: done.id, to: done.to, outcome: done.outcome, sender: { sender_id: done.sender.id, name: done.sender.name, email: done.sender.email } });
  },
};

const listImagesTool: Tool = {
  def: {
    name: "list_images",
    title: "List email images",
    description:
      "List the pictures uploaded for emails, newest first, as the editor's image library shows them: each image_id, " +
      "the src an image block takes, its file name, type, size in pixels and bytes. With no arguments, the newest 200. " +
      "query narrows to pictures whose file name (or, for one the studio made, whose description) contains it; limit " +
      "(1 to 200) and cursor (the last answer's next_cursor) page through the library. get_image reads one. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional: only pictures whose file name or studio description contains this, case ignored" },
        limit: { type: "integer", minimum: 1, maximum: IMAGE_PAGE_MAX, description: `Optional: at most this many (default ${IMAGE_PAGE_MAX})` },
        cursor: { type: "string", description: "Optional: next_cursor from the previous page" },
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const query = strArg(args.query);
    const cursor = strArg(args.cursor);
    if (args.limit !== undefined && (typeof args.limit !== "number" || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > IMAGE_PAGE_MAX)) return refuse(`limit is a whole number from 1 to ${IMAGE_PAGE_MAX}.`);
    if (!query && !cursor && args.limit === undefined) return answer({ images: (await listImages(db)).map(imageOut) });
    const page = await searchImages(db, { query, limit: args.limit as number | undefined, after: cursor || null });
    if ("error" in page) return refuse(page.error);
    return answer({ images: page.rows.map(imageOut), ...(page.next ? { next_cursor: page.next } : {}) });
  },
};

const getImageTool: Tool = {
  def: {
    name: "get_image",
    title: "Get one email image",
    description:
      "Read one picture of the image library by its image_id: the src an image block (or a page's, a post's) takes, its " +
      "file name, type, size in pixels and bytes, when it was uploaded and, for one the studio made, the description it " +
      "was made from. Changes nothing.",
    inputSchema: { type: "object", properties: { image_id: { type: "string", description: "An image_id from list_images or upload_image" } }, required: ["image_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const id = strArg(args.image_id);
    const image = id ? await getImage(getDb(), id) : null;
    if (!image) return refuse("No picture has that id: list_images names them.");
    return answer(imageOut(image));
  },
};

const uploadImage: Tool = {
  def: {
    name: "upload_image",
    title: "Upload an email image",
    description:
      `Upload a picture for emails, as the editor's image library does: a PNG, JPEG, GIF or WebP up to ${MAX_IMAGE_BYTES / 1024 / 1024} MB ` +
      "(through the gateway, about 3 MB: a call carries at most 4 MB, base64 and all; the editor takes the rest), " +
      "as base64 or a foxden-file:<id> handle. It is read for what it is, drawn again without its metadata, made no " +
      "wider than an email needs and kept; SVG is refused. Returns the image with the src an image block takes.",
    inputSchema: {
      type: "object",
      properties: {
        file_name: { type: "string", maxLength: 200, description: "The picture's file name, e.g. spring-range.jpg" },
        content_base64: { type: "string", description: "The picture's bytes as base64, or a foxden-file:<id> handle" },
      },
      required: ["content_base64"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const b64 = typeof args.content_base64 === "string" ? args.content_base64.replace(/\s+/g, "") : "";
    if (!b64 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 === 1) return refuse("content_base64 must be the picture's bytes as base64, or a foxden-file:<id> handle.");
    const bytes = Buffer.from(b64, "base64");
    if (bytes.length > MAX_IMAGE_BYTES) return refuse(IMAGE_REFUSALS.tooLarge);
    const done = await storeImage(getDb(), ctx.user, { bytes, filename: strArg(args.file_name) });
    if (isRefused(done)) return refuse(done.error);
    return answer(imageOut(done));
  },
};

const cropImageTool: Tool = {
  def: {
    name: "crop_image",
    title: "Crop a picture to a shape",
    description:
      "Crop a picture of the library to the part given, as the composer's Crop does for a post's picture: the crop is kept " +
      "as a new picture (the original and every use of it stay as they were), drawn again like any upload; a picture made " +
      "with AI stays marked. area is the part kept, as fractions of the picture's width and height (0 to 1): for the " +
      "networks' shapes, square, 4:5, 1.91:1 and 16:9, work it from the picture's width and height (get_image). A moving " +
      "GIF is refused. Returns the new picture; put its image_id in the post's media with the same alt text.",
    inputSchema: {
      type: "object",
      properties: {
        image_id: { type: "string", description: "An image_id from list_images or upload_image" },
        area: {
          type: "object",
          description: "The part kept, as fractions of the picture: { x, y, width, height }, x and y its top left corner",
          properties: { x: { type: "number", minimum: 0, maximum: 1 }, y: { type: "number", minimum: 0, maximum: 1 }, width: { type: "number", exclusiveMinimum: 0, maximum: 1 }, height: { type: "number", exclusiveMinimum: 0, maximum: 1 } },
          required: ["x", "y", "width", "height"],
        },
        shape: { type: "string", maxLength: 16, description: "Optional: the shape's name for the new picture's name and the activity log, e.g. 4:5" },
      },
      required: ["image_id", "area"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await cropImage(getDb(), ctx.user, { imageId: strArg(args.image_id), area: args.area, shape: strArg(args.shape) });
    if (isRefused(done)) return refuse(done.error);
    return answer(imageOut(done));
  },
};

const draftEmailTool: Tool = {
  def: {
    name: "draft_email",
    title: "Draft an email with AI",
    description:
      "Draft an email from notes or an outline, as the editor's Draft with AI does: a whole email document (headings, " +
      "paragraphs, lists, a quote, a button only when its link is in the notes) whose blocks go in the file of " +
      "an email or a template (/swift/emails, /swift/templates). It uses only what the notes say and writes [placeholders] for facts they do " +
      `not give, in the company's brand voice when one is set (get_brand_voice); tone leans it. Through Foxden Admin's AI; ` +
      `refused while AI is off or not ready. Nothing is saved. Notes up to ${DRAFT_LIMITS.notes} characters.`,
    inputSchema: {
      type: "object",
      properties: {
        notes: { type: "string", maxLength: DRAFT_LIMITS.notes, description: "What the email should say: notes, an outline or a rough draft" },
        tone: { type: "string", enum: Object.keys(TONES), description: "How it should lean; the brand voice alone (or friendly, with no voice) unless you say" },
      },
      required: ["notes"],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  handler: async (ctx, args) => {
    const done = await draftEmail(getDb(), ctx.user, { notes: args.notes, tone: args.tone });
    if (isRefused(done)) return refuse(done.error);
    return answer({ document: done.document, notes: done.notes });
  },
};

const getCompanyAddress: Tool = {
  def: {
    name: "get_company_address",
    title: "Get the company's postal address",
    description:
      "Read the company's postal address, which every marketing email carries in its footer, as Settings, Sending " +
      "shows it (Foxden Admin's while connected, where it is set on Company): its lines, or null while none is set (then a campaign or journey email goes without one, with advice in " +
      "Before it goes, unless refuse_to_send_without is on: then nothing goes until it is set). Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const address = await companyAddress(getDb());
    return answer({ address, lines: address ? address.split("\n") : [], set: address !== null, max_lines: ADDRESS_LINES, max_characters: ADDRESS_MAX, refuse_to_send_without: await refuseWithoutAddress(getDb()) });
  },
};

const setCompanyAddressTool: Tool = {
  def: {
    name: "set_company_address",
    title: "Set the company's postal address",
    description:
      "Set the company's postal address, as Settings, Sending's Postal address does: one line per line of the " +
      `address (up to ${ADDRESS_LINES}), written into every marketing email's footer. Blank clears it. ` +
      "refuse_to_send_without sets the workspace's rule: on, no campaign or journey email goes until an address is set (off " +
      "by default: they go without one). While Foxden Admin is connected the address is set there, and an address given here " +
      "is refused; the rule still changes here. Leave address out to change only the rule; an empty address clears it. For a manager.",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", maxLength: ADDRESS_MAX * 2, description: "The address, its lines separated by line breaks" },
        refuse_to_send_without: { type: "boolean", description: "Refuse to send without a postal address: true blocks every send until one is set; false (the default) lets them go with advice" },
      },
      
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    // The level is the function's to judge, so the tool refuses in the page's own sentence.
    if (args.refuse_to_send_without !== undefined && typeof args.refuse_to_send_without !== "boolean") return refuse("refuse_to_send_without is true or false.");
    if (args.address === undefined && args.refuse_to_send_without === undefined) return refuse("Give address, refuse_to_send_without, or both.");
    // The rule's refusal first, so a refused call changes nothing.
    if (typeof args.refuse_to_send_without === "boolean") {
      const refused = await addressRuleRefusal(getDb(), ctx.user, args.refuse_to_send_without, "tool");
      if (refused) return refuse(refused);
    }
    // Left out, the address stays as it is.
    const done = args.address === undefined ? { changed: false, address: await companyAddress(getDb()) } : await setCompanyAddress(getDb(), ctx.user, typeof args.address === "string" ? args.address : "");
    if (isRefused(done)) return refuse(done.error);
    const rule = typeof args.refuse_to_send_without === "boolean" ? await setRefuseWithoutAddress(getDb(), ctx.user, args.refuse_to_send_without, "tool") : null;
    if (rule && isRefused(rule)) return refuse(rule.error);
    return answer({ changed: done.changed || rule?.changed === true, address: done.address, lines: done.address ? done.address.split("\n") : [], refuse_to_send_without: rule ? rule.on : await refuseWithoutAddress(getDb()) });
  },
};

export const templateTools: Tool[] = [
  listEmailBlocks,
  listTemplatesTool,
  archiveTemplateTool,
  renderEmailTool,
  sendTestTemplate,
  listImagesTool,
  getImageTool,
  uploadImage,
  cropImageTool,
  draftEmailTool,
  getCompanyAddress,
  setCompanyAddressTool,
];
