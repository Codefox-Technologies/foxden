import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { addTestimonial, getTestimonial, latestAgreement, listTestimonials, testimonialUse, updateTestimonial, withdrawTestimonial, type TestimonialFilter, type TestimonialRow } from "@/lib/feedback/testimonials";
import { TESTIMONIAL_REFUSE } from "@/lib/feedback/words";
import { ADD, answer, CHANGE, confirmProp, DESTROY, READ, refuse, type Tool } from "./kit";

/**
 * Never the address or browser string kept as evidence, and never the agreement link (a person sends that from the
 * testimonial's page).
 */

const TESTIMONIAL_ID = { type: "string", description: "A testimonial_id from list_testimonials" } as const;

export function testimonialOut(t: TestimonialRow) {
  const use = testimonialUse(t);
  return {
    testimonial_id: t.id,
    text: t.text,
    author_name: t.authorName,
    shown_as: t.shownAs,
    detail: t.authorDetail,
    name_as: t.nameAs,
    contact_id: t.contactId,
    source: t.source,
    state: t.state,
    featured: t.featured,
    may_use: use.ok,
    quote_as: use.ok ? { words: use.words, attribution: use.attribution } : null,
    agreed_at: t.agreedAt?.toISOString() ?? null,
    agreement_wording: latestAgreement(t)?.wording ?? null,
    withdrawn_at: t.withdrawnAt?.toISOString() ?? null,
    campaign_id: t.campaignId,
    survey_answer_id: t.surveyAnswerId,
    material: t.materialId ? { material_id: t.materialId, title: t.materialTitle, at: t.materialAt?.toISOString() ?? null } : null,
    updated_at: t.updatedAt.toISOString(),
  };
}

const FILTERS: readonly TestimonialFilter[] = ["agreed", "featured", "waiting", "withdrawn", "all"];

const listTestimonialsTool: Tool = {
  def: {
    name: "list_testimonials",
    title: "List testimonials",
    description:
      "List customers' testimonials, as the Reviews page does, newest change first: the words, the name as they chose it " +
      "(shown_as) and a detail line, the state (waiting: for their agreement; agreed; withdrawn), featured, and may_use with " +
      "the words and attribution to quote exactly. Quote only an agreed one, word for word: an email that quotes words not " +
      "agreed is refused at its check. state filters (agreed, featured, waiting, withdrawn, all); page with cursor.",
    inputSchema: {
      type: "object",
      properties: {
        state: { type: "string", enum: [...FILTERS], description: "Which ones (default all)" },
        featured: { type: "boolean", description: "true: only the featured ones" },
        contact_id: { type: "string", description: "Only this contact's" },
        cursor: { type: "string", description: "The next_cursor a previous page answered" },
        limit: { type: "integer", description: "At most this many (default 50, at most 200)" },
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const filter: TestimonialFilter = args.featured === true ? "featured" : FILTERS.includes(args.state as TestimonialFilter) ? (args.state as TestimonialFilter) : "all";
    const page = await listTestimonials(getDb(), { filter, contactId: typeof args.contact_id === "string" ? args.contact_id : undefined, after: typeof args.cursor === "string" ? args.cursor : null, limit: typeof args.limit === "number" ? args.limit : undefined });
    return answer({ testimonials: page.rows.map(testimonialOut), next_cursor: page.next });
  },
};

const getTestimonialTool: Tool = {
  def: {
    name: "get_testimonial",
    title: "Get a testimonial",
    description: "Read one testimonial: its words, the name as shown, its state, whether it may be used and how to quote it, and the agreement's wording and time.",
    inputSchema: { type: "object", properties: { testimonial_id: TESTIMONIAL_ID }, required: ["testimonial_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const t = await getTestimonial(getDb(), strArg(args.testimonial_id));
    return t ? answer(testimonialOut(t)) : refuse(TESTIMONIAL_REFUSE.notFound);
  },
};

const addTestimonialTool: Tool = {
  def: {
    name: "add_testimonial",
    title: "Add a customer's words",
    description:
      "Add a customer's words (from a call, an email, a conversation), waiting for their agreement: a person sends them the " +
      "agreement link from the testimonial's page, where they may change the words before they agree. Needs the company's " +
      "own page on Reviews (it holds the words they agree to). Nothing is sent.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Their words, as they said them, at most 2,000 characters" },
        author_name: { type: "string", description: "Their name" },
        author_detail: { type: "string", description: "A line under the name: their company or role" },
        contact_id: { type: "string", description: "Their contact_id, when they are a contact" },
        name_as: { type: "string", enum: ["full", "initial", "none"], description: "How the name is shown (default full); they may change it when they agree" },
      },
      required: ["text", "author_name"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const made = await addTestimonial(getDb(), ctx.user, { text: args.text, authorName: args.author_name, detail: args.author_detail, contactId: args.contact_id, nameAs: args.name_as });
    return isRefused(made) ? refuse(made.error) : answer(testimonialOut(made));
  },
};

const updateTestimonialTool: Tool = {
  def: {
    name: "update_testimonial",
    title: "Change a testimonial",
    description: "Feature or unfeature an agreed testimonial (featured: the ones the team chose to use), or change the words and name of one still waiting for agreement. Agreed words never change: the customer agreed to them as they are.",
    inputSchema: {
      type: "object",
      properties: {
        testimonial_id: TESTIMONIAL_ID,
        featured: { type: "boolean", description: "Featured or not (only an agreed one)" },
        text: { type: "string", description: "New words (only while waiting)" },
        author_name: { type: "string", description: "Their name (only while waiting)" },
        author_detail: { type: "string", description: "The line under the name (only while waiting)" },
      },
      required: ["testimonial_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateTestimonial(getDb(), ctx.user, strArg(args.testimonial_id), { featured: args.featured, text: args.text, authorName: args.author_name, detail: args.author_detail });
    return isRefused(done) ? refuse(done.error) : answer(testimonialOut(done));
  },
};

const withdrawTestimonialTool: Tool = {
  def: {
    name: "withdraw_testimonial",
    title: "Withdraw a testimonial on the customer's behalf",
    description: "Withdraw a testimonial because the customer asked (by email, on a call): its words may no longer be used anywhere, and every person who can manage the app is told. A note says why. It cannot be undone; the customer may agree again from their own page.",
    inputSchema: { type: "object", properties: { testimonial_id: TESTIMONIAL_ID, note: { type: "string", description: "Why, for example: they asked by email on 3 December" }, ...confirmProp("testimonial_id") }, required: ["testimonial_id", "note", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "testimonial_id" },
  },
  handler: async (ctx, args) => {
    const done = await withdrawTestimonial(getDb(), ctx.user, strArg(args.testimonial_id), { note: args.note });
    return isRefused(done) ? refuse(done.error) : answer(testimonialOut(done));
  },
};

export const testimonialTools: readonly Tool[] = [listTestimonialsTool, getTestimonialTool, addTestimonialTool, updateTestimonialTool, withdrawTestimonialTool];
