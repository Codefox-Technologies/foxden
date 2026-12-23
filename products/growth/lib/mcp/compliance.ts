import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { ERASE_COPY, PERSON_ACTION_WORDS, PERSON_COPY } from "@/lib/compliance/people/copy";
import { askErase } from "@/lib/compliance/people/erase-asks";
import { readStops, stopKeys, stopPerson, stopsWords } from "@/lib/compliance/people/stops";
import { exportSection } from "@/lib/compliance/people/export";
import { findPerson } from "@/lib/compliance/people/find";
import { PERSON_PAGE } from "@/lib/compliance/people/kit";
import { HANDLE_NETWORKS, HANDLES_MAX, readSubjectInput, readSubjectRef, subjectKey, subjectOf, subjectRef } from "@/lib/compliance/people/subject";
import { writeAudit } from "@/lib/audit/write";
import { getDb } from "@/lib/db/client";
import { answer, CHANGE, managersOnly, READ, refuse, type Tool } from "./kit";

const PERSON_ARGS = {
  email: { type: "string", description: "The person's email address: matched as one mailbox (case, a +tag and Gmail's dots are the same person)" },
  handles: {
    type: "array",
    items: { type: "string" },
    maxItems: HANDLES_MAX,
    description: `Optional social handles, each the network then the handle: bluesky:ana.bsky.social. Networks: ${Object.keys(HANDLE_NETWORKS).join(", ")}`,
  },
} as const;

async function subjectArgs(args: Record<string, unknown>) {
  const input = readSubjectInput(args.email, args.handles);
  if ("error" in input) return input;
  return { input, subject: await subjectOf(getDb(), input) };
}

const findPersonData: Tool = {
  def: {
    name: "find_person_data",
    title: "Find what is kept about a person",
    description:
      "For a person who can manage the app: every part of it that keeps something about one person (by their email address and any social " +
      "handles), each section with how many items and from when to when, what was sent out that the app cannot reach, whether a request about " +
      "the same mailbox was handled before, a fingerprint of the record, and a ref: read each section's rows with export_person_data and that ref. It is never scheduled. The address " +
      "is never written to the activity log. Changes nothing.",
    inputSchema: { type: "object", properties: PERSON_ARGS, required: ["email"] },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const denied = managersOnly(ctx);
    if (denied) return denied;
    const read = await subjectArgs(args);
    if ("error" in read) return refuse(read.error);
    const record = await findPerson(getDb(), read.subject, read.input.email);
    return answer({
      mailboxes: read.subject.mailboxes,
      handles: read.subject.handles,
      sections: record.sections.map((s) => ({ section: s.area, name: s.name, holds: s.found ? { what: s.found.title, count: s.found.count, from: s.found.from?.toISOString() ?? null, to: s.found.to?.toISOString() ?? null } : null })),
      outside: record.outside,
      handled_before: record.before ? { at: record.before.at.toISOString(), what: PERSON_ACTION_WORDS[record.before.action] ?? "handled" } : null,
      fingerprint: record.fingerprint,
      page: "/settings/privacy",
      // export_person_data takes this, never the address: sealed, it names no one, and it ends in an hour.
      ref: subjectRef(read.input),
    });
  },
};

const exportPersonData: Tool = {
  def: {
    name: "export_person_data",
    title: "Export what is kept about a person",
    description:
      "For a person who can manage the app: one section's rows of what is kept about a person, by the ref find_person_data answered " +
      `(sealed, good for an hour; never the address), a page of up to ${PERSON_PAGE} at a time from cursor, each row with its kind and when, ` +
      "the same rows the person's file holds. The first page of a section writes one activity entry, naming the contacts by id, never the " +
      "address. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string", description: "The ref find_person_data answered for the person" },
        section: { type: "string", description: "The section, as find_person_data names it (core, paid, listening, ...)" },
        cursor: { type: "string", description: "The next page's cursor, from the last answer" },
      },
      required: ["ref", "section"],
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const denied = managersOnly(ctx);
    if (denied) return denied;
    const input = readSubjectRef(strArg(args.ref) ?? "");
    if (!input) return refuse(PERSON_COPY.refExpired);
    const read = { input, subject: await subjectOf(getDb(), input) };
    const section = strArg(args.section) ?? "";
    const cursor = strArg(args.cursor) ?? null;
    const page = await exportSection(getDb(), read.subject, section, cursor);
    if (!page) return refuse(PERSON_COPY.noArea);
    if (cursor === null) {
      await writeAudit(getDb(), {
        actor: { type: "user", id: ctx.user.id },
        action: "compliance.person_exported",
        targetType: "person",
        meta: { contact_ids: read.subject.contactIds.join(",") || null, subject_key: subjectKey(read.input.email), sections: 1, section, via: "tool" },
      });
    }
    return answer({ section, rows: page.rows, next: page.next });
  },
};

const stopPersonData: Tool = {
  def: {
    name: "stop_person_data",
    title: "Stop something for a person",
    description:
      "For a person who can manage the app, on a person's request: stop mailing them (Do not mail), stop connecting their visits to them, " +
      "record their no to ads, forget them in listening (by the handles given), or any other stop a part of the app declares (stops names " +
      "them), or all of these that apply. Each stop is recorded where it applies, as the stop's own page records it, and never waits, hold " +
      "on or off. It is never scheduled. Answers the stops made.",
    inputSchema: {
      type: "object",
      properties: {
        ...PERSON_ARGS,
        stops: {
          type: "array",
          // The stops are what the parts of the app declare (`person.stops`), read each time the schema is.
          get items() {
            return { type: "string", enum: stopKeys() };
          },
          description: "The stops (mail, visits, ads, listening, and any a part of the app adds; a wrong name is refused with the list); leave out for every one that applies to them",
        },
        received: { type: "string", description: "Optional: the day the request was received, YYYY-MM-DD, kept with the record" },
      },
      required: ["email"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const denied = managersOnly(ctx, "change");
    if (denied) return denied;
    const input = readSubjectInput(args.email, args.handles);
    if ("error" in input) return refuse(input.error);
    const stops = args.stops === undefined ? "all" : readStops(args.stops);
    if (stops !== "all" && "error" in stops) return refuse(stops.error);
    const done = await stopPerson(getDb(), ctx.user, input, stops, { via: "tool", received: args.received });
    if (isRefused(done)) return refuse(done.error);
    return answer({ stopped: done.stopped, words: ERASE_COPY.stopped(stopsWords(done.stopped)) });
  },
};

const erasePersonData: Tool = {
  def: {
    name: "erase_person_data",
    title: "Ask to erase what is kept about a person",
    description:
      "For a person who can manage the app: ask to erase everything kept about one person, bound to the fingerprint find_person_data answered. " +
      "An erase never happens through a tool, hold on or off: it waits for a person who can manage the app to press Erase on the person's page " +
      "(list_waiting, kind person_erase). For one contact alone erase_contact keeps its own behaviour. Answers the ask.",
    inputSchema: {
      type: "object",
      properties: {
        ...PERSON_ARGS,
        fingerprint: { type: "string", description: "The fingerprint find_person_data answered: the ask is refused if the record changed since" },
        note: { type: "string", maxLength: 300, description: "A note for the person who decides: how the request arrived" },
      },
      required: ["email", "fingerprint"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const denied = managersOnly(ctx, "change");
    if (denied) return denied;
    const input = readSubjectInput(args.email, args.handles);
    if ("error" in input) return refuse(input.error);
    const done = await askErase(getDb(), ctx.user, input, args.fingerprint, args.note);
    if (isRefused(done)) return refuse(done.error);
    return answer({ asked: true, ask_id: done.asked, words: ERASE_COPY.askWaits });
  },
};

export const complianceTools: readonly Tool[] = [findPersonData, exportPersonData, stopPersonData, erasePersonData];
