import { strArg, withUntrustedNote } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { contactName, CONTACT_SORTS, listContacts, type ContactSort } from "@/lib/audience/contacts";
import { RULE_LIMITS, SEGMENT_LIMITS, SEGMENT_REFUSE } from "@/lib/audience/rules/words";
import { fieldCatalogue } from "@/lib/audience/rules/tree";
import {
  archiveSegment,
  createSegment,
  freezeSegment,
  getSegment,
  listSegments,
  openSegment,
  previewSegment,
  restoreSegment,
  updateSegment,
  type SegmentView,
} from "@/lib/audience/segments";
import { listTopics } from "@/lib/audience/topics";
import { getDb } from "@/lib/db/client";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { contactsAnswer } from "./contacts";
import { ADD, answer, CHANGE, READ, refuse, type Tool } from "./kit";
import { fennecPeer } from "@/lib/config/env";

const RULES = {
  type: "object",
  description:
    'Which contacts, as a tree: {"match":"all"|"any","rules":[...]}, each rule a condition {"field","key"?,"op","value"?} or ' +
    "a group of the same shape (groups nest 3 deep; at most 40 conditions). Fields and ops: search (contains); email (is, " +
    "contains, domain_is); first_name, last_name, company (is, contains, is_empty, is_not_empty); tag (has, has_not: a tag; " +
    "has_any, has_all: a list); attribute, key = its name (is, is_not, contains: text; greater_than, less_than, at_least, " +
    "at_most: a number; is_set, is_not_set); source (is, is_not: added, import, form or fennec); added (before, after: a day " +
    "YYYY-MM-DD; between: {from,to}; in_last_days: a number); topic, key = a topic_id (subscribed, unsubscribed, pending: " +
    "value an optional since day; not_subscribed, never); do_not_mail (yes, no; reason_is: unsubscribed, bounced, complained, " +
    "manual or fennec); archived (yes, no); managed_in_fennec (yes: mirrored from Fennec and managed there; no: the " +
    "contact's own); form, key = a form_id from list_forms (signed_up: signed up through it and " +
    "confirmed; not_signed_up); campaign, key = a campaign_id of one that was sent (was_sent, not_sent, clicked, " +
    "not_clicked, opened, no_open, left: unsubscribed from its link; capped: held back from it by the frequency cap; opened " +
    "means a recorded open, which is counted at least); " +
    "clicked_any (in_last_days, none_in_last_days: a number of days; clicks older than the tracking setting keeps are " +
    "not there to find); site_action, key = an action's name " +
    "from list_site_events (in_last_days, none_in_last_days: days up to 365; times_in_last_days: {times: 1 to 100, days}), " +
    "and goal_reached, key = a goal_id from list_goals (in_last_days, none_in_last_days); both match only known people whose " +
    "remembered browser was joined to them; while the link to Fennec is on: " +
    "fennec_lifecycle (is, is_not: lead, opportunity, customer or lost, by Fennec's rule over its deals), fennec_deal_stage, " +
    "key = a stage_id from list_fennec_stages (open_at, not_open_at, entered_in_last_days: a number of days), both only " +
    "for a person who may see revenue, and fennec_lead_stage (is, is_not: a lead stage key); activity (did_in_last_days, " +
    "did_not_in_last_days: {match,days,times}, a match as list_activity_kinds describes it; did_ever: {match}); score, key = " +
    "main or a group_id from get_scoring (at_least, at_most: a number; between: {from,to}; rose_by: {points,days}; " +
    "no_score; no score counts as 0); score_band (is, is_not, at_or_above: a threshold_id); top_interest (is, is_not: a " +
    "group_id); while the link to Fennec is on, fennec_company (id_is: a company's id in Fennec; vertical_is, " +
    "size_is, location_contains: text; score_at_least: a number, its people's scores summed; people_at_least: " +
    "{people,score}; someone_did: {match,days,times}) and, for a person who may see revenue, fennec_company_deals " +
    "(is_customer; open_at: a stage_id). Text compares without regard to case. Without archived " +
    "only live contacts count. " +
    'Example: {"match":"all","rules":[{"field":"tag","op":"has","value":"customer"},{"field":"attribute","key":"City","op":"is","value":"Leeds"}]}',
} as const;

const SEGMENT_ID = { type: "string", description: "A segment_id from list_segments" } as const;

function segmentOut(s: SegmentView) {
  return {
    segment_id: s.id,
    name: s.name,
    description: s.description,
    kind: s.kind,
    sentence: s.sentence,
    count: s.count,
    counted_at: s.countedAt?.toISOString() ?? null,
    frozen_from: s.frozenFrom ? { segment_id: s.frozenFrom.id, name: s.frozenFrom.name } : null,
    made_by: s.createdBy,
    created_at: s.createdAt.toISOString(),
    updated_at: s.updatedAt.toISOString(),
    archived: s.archivedAt !== null,
  };
}

const opt = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

const listSegmentFields: Tool = {
  def: {
    name: "list_segment_fields",
    title: "List what a segment's rules can use",
    description:
      "List the fields a segment's rules can name, as the segment builder offers them: each field, what its key names (an " +
      "attribute's name or a topic_id), its operators and each operator's value (none, text, a list of text, a number, a day " +
      "YYYY-MM-DD, a number of days, a {from,to} range, a source, a do-not-mail reason or a Fennec lifecycle), with the limits on " +
      "a tree. Fennec's fields come only while the link is on, and the two that read its deals only to a person who may see " +
      "revenue (list_fennec_stages names the stages). Read it before writing rules for create_segment, update_segment or preview_segment.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async (ctx) =>
    answer({
      tree: '{"match":"all"|"any","rules":[condition or group, ...]}',
      condition: '{"field","key"?,"op","value"?}',
      limits: { depth: RULE_LIMITS.depth, conditions: RULE_LIMITS.conditions, groups: RULE_LIMITS.groups, value_length: RULE_LIMITS.value, values: RULE_LIMITS.values },
      archived: "Unless a condition names archived, a segment holds only contacts who are not archived.",
      fields: fieldCatalogue({ fennec: fennecPeer() !== null, deals: await mayReadRevenue(getDb(), ctx.user) }).map((f) => ({ field: f.field, label: f.label, key: f.key === "none" ? null : f.key, about: f.about, ops: f.ops })),
    }),
};

const listSegmentsTool: Tool = {
  def: {
    name: "list_segments",
    title: "List segments",
    description:
      "List the audience's segments, as the Segments page does: each with its segment_id, name, the plain sentence of who it " +
      "holds, kind (dynamic: read afresh for every list and send; frozen: the contacts it held when frozen), its stored count " +
      "and when that was counted, and when it last changed. archived: true lists the archived ones instead.",
    inputSchema: { type: "object", properties: { archived: { type: "boolean", description: "true: the archived segments instead of the live ones" } } },
    annotations: READ,
  },
  handler: async (_ctx, args) => answer({ segments: (await listSegments(getDb(), { archived: args.archived === true })).map(segmentOut) }),
};

const getSegmentTool: Tool = {
  def: {
    name: "get_segment",
    title: "Get a segment",
    description:
      "Read one segment as its page shows it: its rules (the tree), the plain sentence, its kind, and how many contacts it " +
      "holds, counted afresh as it is read. list_segment_contacts pages through those contacts.",
    inputSchema: { type: "object", properties: { segment_id: SEGMENT_ID }, required: ["segment_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const segment = await openSegment(getDb(), strArg(args.segment_id));
    if (!segment) return refuse(SEGMENT_REFUSE.notFound);
    return answer({ ...segmentOut(segment), rules: segment.rules });
  },
};

const previewSegmentTool: Tool = {
  def: {
    name: "preview_segment",
    title: "Count who some rules would hold",
    description:
      "Count the contacts some rules hold, with nothing saved, as the segment builder's live count does: how many match, the " +
      "first ten (newest first) and the plain sentence. Use it to answer how many contacts are in a group (how many customers " +
      "in Leeds are subscribed to the newsletter) or to try rules before create_segment. With segment_id, the rules are that " +
      "segment's as you would change them. Rules that hold a condition on Fennec's deals are counted only for people who can see " +
      "revenue, or, with segment_id, exactly as that segment's saved rules.",
    inputSchema: { type: "object", properties: { rules: RULES, segment_id: { type: "string", description: "The segment these rules would change (list_segments), when you are changing one" } }, required: ["rules"] },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const preview = await previewSegment(getDb(), args.rules, ctx.user, { segmentId: typeof args.segment_id === "string" ? args.segment_id : null });
    if (isRefused(preview)) return refuse(preview.error);
    return withUntrustedNote(
      answer({
        count: preview.count,
        sentence: preview.sentence,
        sample: preview.sample.map((c) => ({ contact_id: c.id, email: c.email, name: contactName(c), company: c.company })),
      }),
    );
  },
};

const createSegmentTool: Tool = {
  def: {
    name: "create_segment",
    title: "Make a segment",
    description:
      "Make a segment, as New segment does: a name, an optional description, and rules saying which contacts it holds (everyone " +
      "who joined this year; customers in Leeds subscribed to the newsletter). It is live, read afresh for every list and " +
      "send. Returns { segment_id, count }. preview_segment tries rules first; list_segment_fields lists the fields.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: SEGMENT_LIMITS.name, description: "What the segment is called, unique among live segments" },
        description: { type: "string", maxLength: SEGMENT_LIMITS.description, description: "What it is for, in a line" },
        rules: RULES,
      },
      required: ["name", "rules"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const made = await createSegment(getDb(), ctx.user, { name: args.name, description: args.description, rules: args.rules });
    if (isRefused(made)) return refuse(made.error);
    return answer({ segment_id: made.id, count: made.count });
  },
};

const updateSegmentTool: Tool = {
  def: {
    name: "update_segment",
    title: "Change a segment",
    description:
      "Change a segment, as its Edit does: rename it, describe it, or replace its rules (a live segment's only: a frozen one's " +
      "contacts never change). Only what is passed changes, and its count is taken again. Rules that hold a condition on " +
      "Fennec's deals stay exactly as they were set for people who cannot see revenue: they rename and describe it. " +
      "Returns { segment_id, changed, count }.",
    inputSchema: {
      type: "object",
      properties: {
        segment_id: SEGMENT_ID,
        name: { type: "string", maxLength: SEGMENT_LIMITS.name, description: "A new name" },
        description: { type: "string", maxLength: SEGMENT_LIMITS.description, description: "A new description; an empty string clears it" },
        rules: { ...RULES, description: `The whole new tree, replacing the old. ${RULES.description}` },
      },
      required: ["segment_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateSegment(getDb(), ctx.user, strArg(args.segment_id), { name: args.name, description: args.description, rules: args.rules });
    if (isRefused(done)) return refuse(done.error);
    return answer({ segment_id: done.id, changed: done.changed, count: done.count });
  },
};

const archiveSegmentTool: Tool = {
  def: {
    name: "archive_segment",
    title: "Archive a segment",
    description:
      "Archive a segment, as its Archive does: it leaves the list of segments and can no longer be changed or sent to; it " +
      "stays readable (list_segments with archived: true). Refused while a campaign uses it. Returns { segment_id, archived }.",
    inputSchema: { type: "object", properties: { segment_id: SEGMENT_ID }, required: ["segment_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await archiveSegment(getDb(), ctx.user, strArg(args.segment_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ segment_id: done.id, archived: done.archived });
  },
};

const restoreSegmentTool: Tool = {
  def: {
    name: "restore_segment",
    title: "Bring back an archived segment",
    description:
      "Bring an archived segment back, as its page's Restore does: it can be changed and sent to again, and its count is " +
      "taken afresh (a frozen one keeps its contacts). Refused while a segment in use has its name. list_segments with " +
      "archived: true names the archived ones. Returns { segment_id, restored }.",
    inputSchema: { type: "object", properties: { segment_id: SEGMENT_ID }, required: ["segment_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await restoreSegment(getDb(), ctx.user, strArg(args.segment_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ segment_id: done.id, restored: done.restored });
  },
};

const freezeSegmentTool: Tool = {
  def: {
    name: "freeze_segment",
    title: "Freeze a segment",
    description:
      "Freeze a live segment, as its Freeze does: the contacts it holds today are copied into a new frozen segment that never " +
      "changes, for a fixed list (who was offered the spring sale). name is optional (the segment's name and today's date). " +
      "Returns the new frozen segment's { segment_id, name, count }.",
    inputSchema: {
      type: "object",
      properties: { segment_id: SEGMENT_ID, name: { type: "string", maxLength: SEGMENT_LIMITS.name, description: "The frozen copy's name" } },
      required: ["segment_id"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await freezeSegment(getDb(), ctx.user, strArg(args.segment_id), { name: opt(args.name) });
    if (isRefused(done)) return refuse(done.error);
    return answer({ segment_id: done.id, name: done.name, count: done.count });
  },
};

const listSegmentContacts: Tool = {
  def: {
    name: "list_segment_contacts",
    title: "List a segment's contacts",
    description:
      "List a segment's contacts, as its page does, in the shape list_contacts answers: search by name, address or company, " +
      "sort, a page at a time (keyset: pass next_cursor back as cursor). total counts every contact of the segment that " +
      "matches.",
    inputSchema: {
      type: "object",
      properties: {
        segment_id: SEGMENT_ID,
        query: { type: "string", description: "Words in the name, address or company" },
        sort: { type: "string", enum: [...CONTACT_SORTS], description: "newest (the default), oldest, updated (recently changed) or email (A to Z)" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Contacts per page, default 50" },
        cursor: { type: "string", description: "next_cursor from the previous page" },
      },
      required: ["segment_id"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    if (args.sort !== undefined && !(CONTACT_SORTS as readonly unknown[]).includes(args.sort)) return refuse('sort must be "newest", "oldest", "updated" or "email".');
    const db = getDb();
    const id = strArg(args.segment_id);
    if (!(await getSegment(db, id))) return refuse(SEGMENT_REFUSE.notFound);
    const page = await listContacts(db, {
      filter: { segment: id, q: strArg(args.query) || undefined },
      sort: (args.sort as ContactSort | undefined) ?? "newest",
      after: strArg(args.cursor) || null,
      limit: typeof args.limit === "number" ? args.limit : 50,
    });
    if (isRefused(page)) return refuse(page.error);
    return contactsAnswer(page, await listTopics(db));
  },
};

export const segmentTools: readonly Tool[] = [
  listSegmentFields,
  listSegmentsTool,
  getSegmentTool,
  listSegmentContacts,
  previewSegmentTool,
  createSegmentTool,
  updateSegmentTool,
  freezeSegmentTool,
  archiveSegmentTool,
  restoreSegmentTool,
];
