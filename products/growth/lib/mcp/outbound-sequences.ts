import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import type { SequenceRow, SequenceVersionRow } from "@/lib/db/schema";
import { checkSequence } from "@/lib/outbound/check";
import { MERGE_FIELDS, SEQUENCE_LIMITS, stepDays, type SequenceDefinition } from "@/lib/outbound/definition";
import { publishSequence, archiveSequence, pauseSequence, resumeSequence, startSequence, type SequenceReleased } from "@/lib/outbound/release";
import { createSequence, discardSequenceDraft, duplicateSequence, listSequences, sequenceWithVersions, updateSequence, workingVersion, type SequenceWithVersions } from "@/lib/outbound/sequences";
import { SEQUENCE_STARTERS, STARTER_WORDS, starterKinds } from "@/lib/outbound/starters";
import { sequenceSummary, stepLine } from "@/lib/outbound/summary";
import { ADD, answer, CHANGE, confirmProp, READ, refuse, SEND, type Tool } from "./kit";

/**
 * A start or a publish is an ask that waits for a person while the hold is on, bound to the print the tool read.
 * Pausing is anyone's; resuming is a person's while the hold is on.
 */

const SEQUENCE_ID = { type: "string", description: "A sequence_id from list_sequences" } as const;
const REVISION = { type: "integer", description: "Optional: the revision get_sequence answered. Refused, with nothing changed, if the sequence changed since." } as const;
const PRINT = { type: "string", description: "The fingerprint get_sequence answered for the version you read: refused, with nothing started, if it changed since." } as const;
const NOTE = { type: "string", description: "Optional: a note for the person who lets it go (at most 500 characters)." } as const;

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

function definitionOut(def: SequenceDefinition) {
  const days = stepDays(def);
  return {
    mailbox_ids: def.mailbox_ids,
    window: def.window,
    tracking: def.tracking,
    steps: def.steps.map((s, i) => ({ ...s, step_id: s.id, day: days[i], words: stepLine(s, days[i]!) })),
    words: sequenceSummary(def),
  };
}

function versionOut(v: SequenceVersionRow | null) {
  if (!v) return null;
  return { version: v.number, state: v.state, revision: v.revision, fingerprint: v.fingerprint, released_at: iso(v.releasedAt), asked_at: iso(v.askedAt), ask_note: v.askNote, definition: definitionOut(v.definition) };
}

const rowOut = (s: SequenceRow) => ({
  sequence_id: s.id,
  name: s.name,
  description: s.description,
  state: s.state,
  time_zone: s.timeZone,
  daily_new: s.dailyNew,
  rule_entries: s.ruleEntries,
  paused_at: iso(s.pausedAt),
  updated_at: iso(s.updatedAt),
});

function sequenceOut(s: SequenceWithVersions) {
  const working = workingVersion(s);
  return { ...rowOut(s.sequence), revision: working?.revision ?? null, fingerprint: working?.fingerprint ?? null, live: versionOut(s.live), draft: versionOut(s.draft) };
}

function releasedOut(done: SequenceReleased) {
  return {
    sequence_id: done.sequence.id,
    state: done.sequence.state,
    version: done.version.number,
    waiting: done.waiting,
    words: done.waiting ? "It waits for a person, who lets it go or sends it back on the sequence's page. Nothing is sent before then." : done.sequence.state === "live" ? "It is live: people let in go through its steps." : "Done.",
  };
}

const listStartersTool: Tool = {
  def: {
    name: "list_sequence_starters",
    title: "List outreach sequence starters",
    description:
      "An outreach sequence is a few emails, a call in Cape, a LinkedIn note sent by hand and a task, to one person at a time " +
      "from a member's own outreach mailbox, stopping when they reply, book or opt out. List the starters a new one may begin " +
      `from, with their steps, and the merge fields an email may use (${MERGE_FIELDS.join(", ")}; a field a person may lack ` +
      "is written with a fallback, {{first_name|there}}). Returns { starters: [{ starter, name, line, steps }], merge_fields, limits }.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () =>
    answer({
      starters: SEQUENCE_STARTERS.map((s) => ({ starter: s, name: STARTER_WORDS[s].name, line: STARTER_WORDS[s].line, steps: starterKinds(s) })),
      merge_fields: MERGE_FIELDS,
      limits: { steps: SEQUENCE_LIMITS.steps, body: SEQUENCE_LIMITS.body, subject: SEQUENCE_LIMITS.subject, after_days: SEQUENCE_LIMITS.afterDays, linkedin_note: SEQUENCE_LIMITS.connect, versions_to_try: SEQUENCE_LIMITS.versions },
    }),
};

const listSequencesTool: Tool = {
  def: {
    name: "list_sequences",
    title: "List outreach sequences",
    description:
      "List the company's outreach sequences (cold email and follow-up to one person at a time, from members' outreach " +
      "mailboxes), newest change first: each with its state (draft, live, paused, archived), its steps in words and its daily " +
      "limit of new people. archived: true lists archived ones too. Returns { sequences: [{ sequence_id, name, state, words, ... }] }.",
    inputSchema: { type: "object", properties: { archived: { type: "boolean", description: "Optional: list archived sequences too" } } },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const rows = await listSequences(getDb(), { archived: args.archived === true });
    const out = [];
    for (const row of rows) {
      const s = await sequenceWithVersions(getDb(), row.id);
      const working = s ? workingVersion(s) : null;
      out.push({ ...rowOut(row), words: working ? sequenceSummary(working.definition) : null, waiting: s?.draft?.state === "waiting" });
    }
    return answer({ sequences: out });
  },
};

const getSequenceTool: Tool = {
  def: {
    name: "get_sequence",
    title: "Read an outreach sequence",
    description:
      "Read one outreach sequence as its page shows it: its settings, its live version and its draft (or the version that " +
      "waits for a person), each step with its day and words, and the fingerprint of the version you read, which " +
      "start_sequence and publish_sequence take so that what starts is what you read. Returns { sequence_id, name, state, " +
      "revision, fingerprint, live, draft, ... }.",
    inputSchema: { type: "object", properties: { sequence_id: SEQUENCE_ID }, required: ["sequence_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const s = await sequenceWithVersions(getDb(), strArg(args.sequence_id));
    if (!s) return refuse("No sequence has that id: list_sequences names them.");
    return answer(sequenceOut(s));
  },
};

const createSequenceTool: Tool = {
  def: {
    name: "create_sequence",
    title: "Make an outreach sequence",
    description:
      "Make a new outreach sequence as a draft, from a starter (list_sequence_starters) or blank, as New does. It sends from " +
      "your own active outreach mailboxes, else every active one; nothing is sent until a person starts it. Returns the " +
      "sequence as get_sequence does.",
    inputSchema: {
      type: "object",
      properties: {
        starter: { type: "string", enum: [...SEQUENCE_STARTERS], description: "Optional: the starter (blank by default)" },
        name: { type: "string", description: "Optional: its name (the starter's by default)" },
        time_zone: { type: "string", description: "Optional: the zone for people whose country has several or is not known, such as America/New_York (UTC by default)" },
      },
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await createSequence(getDb(), ctx.user, { starter: args.starter, name: args.name, timeZone: args.time_zone });
    if (isRefused(done)) return refuse(done.error);
    return answer(sequenceOut((await sequenceWithVersions(getDb(), done.id))!));
  },
};

const duplicateSequenceTool: Tool = {
  def: {
    name: "duplicate_sequence",
    title: "Copy an outreach sequence",
    description: "Copy an outreach sequence's steps and settings into a new draft (its draft, else its live version); nobody in it comes with it. Returns the copy as get_sequence does.",
    inputSchema: { type: "object", properties: { sequence_id: SEQUENCE_ID, name: { type: "string", description: "Optional: the copy's name" } }, required: ["sequence_id"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await duplicateSequence(getDb(), ctx.user, strArg(args.sequence_id), { name: args.name });
    if (isRefused(done)) return refuse(done.error);
    return answer(sequenceOut((await sequenceWithVersions(getDb(), done.id))!));
  },
};

const updateSequenceTool: Tool = {
  def: {
    name: "update_sequence",
    title: "Change an outreach sequence",
    description:
      "Change an outreach sequence's draft, as its editor does: its name, description, daily limit of new people, whether a " +
      "Fennec rule or a journey may add people, its zone, and its definition (the whole of it: { mailbox_ids, window, " +
      "tracking: { opens, clicks }, steps }; each step an email { thread: new|same, subject, body, variants }, a call " +
      "{ note }, a LinkedIn step { action: connect|message, text, due_within_days }, a WhatsApp step { template, variables } or " +
      "a task { words, due_within_days }, with after_days, business days after the step before). A started sequence gets a " +
      "draft; its live version runs on until it is published. A version that waited for a person goes back to a draft. " +
      "Returns { sequence_id, revision, fingerprint, blocking, advice }.",
    inputSchema: {
      type: "object",
      properties: {
        sequence_id: SEQUENCE_ID,
        revision: REVISION,
        name: { type: "string", description: "Optional: its name, at most 120 characters" },
        description: { type: "string", description: "Optional: what it is for, at most 500 characters; only the team sees it" },
        daily_new: { type: "integer", description: "People whose first step starts a day, 1 to 200" },
        rule_entries: { type: "boolean", description: "Whether a Fennec rule or a journey's step may add people, within the daily limit" },
        time_zone: { type: "string", description: "Optional: the zone for people whose country has several or is not known, such as America/New_York" },
        definition: { type: "object", description: "The whole definition, as get_sequence answers it" },
      },
      required: ["sequence_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateSequence(getDb(), ctx.user, strArg(args.sequence_id), {
      revision: args.revision,
      name: args.name,
      description: args.description,
      dailyNew: args.daily_new,
      ruleEntries: args.rule_entries,
      timeZone: args.time_zone,
      definition: args.definition,
      via: "tool",
    });
    if (isRefused(done)) return refuse(done.error);
    const check = await checkSequence(getDb(), done.version.definition);
    return answer({ sequence_id: done.sequence.id, revision: done.version.revision, fingerprint: done.version.fingerprint, blocking: check.blocking.map((p) => p.sentence), advice: check.advice.map((p) => p.sentence) });
  },
};

const discardDraftTool: Tool = {
  def: {
    name: "discard_sequence_draft",
    title: "Throw away an outreach sequence's changes",
    description: "Throw away a started outreach sequence's draft; its live version runs on as it is. A sequence that never started is archived instead. Pass confirm equal to sequence_id. Returns { discarded }.",
    inputSchema: { type: "object", properties: { sequence_id: SEQUENCE_ID, ...confirmProp("sequence_id") }, required: ["sequence_id", "confirm"] },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    confirm: { arg: "sequence_id" },
  },
  handler: async (ctx, args) => {
    const done = await discardSequenceDraft(getDb(), ctx.user, strArg(args.sequence_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(done);
  },
};

const checkSequenceTool: Tool = {
  def: {
    name: "check_sequence",
    title: "Check an outreach sequence before it starts",
    description:
      "Say what stops an outreach sequence from starting (blocking: a mailbox not active, a new thread with no subject, a field " +
      "with no fallback, a subject that pretends to be a reply, a call step with Cape not linked) and the advice beside it " +
      "(more than one link in a first email, tracking on, words that read as spam). Returns { blocking, advice }.",
    inputSchema: { type: "object", properties: { sequence_id: SEQUENCE_ID }, required: ["sequence_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const s = await sequenceWithVersions(getDb(), strArg(args.sequence_id));
    const working = s ? workingVersion(s) : null;
    if (!working) return refuse("No sequence has that id: list_sequences names them.");
    const check = await checkSequence(getDb(), working.definition);
    return answer({ blocking: check.blocking.map((p) => ({ step_id: p.stepId, words: p.sentence })), advice: check.advice.map((p) => ({ step_id: p.stepId, words: p.sentence })) });
  },
};

const startSequenceTool: Tool = {
  def: {
    name: "start_sequence",
    title: "Start an outreach sequence",
    description:
      "Start an outreach sequence that has never started, as its Start does, against the fingerprint get_sequence answered. A " +
      "person who can manage the app may; through a tool while the hold is on it is an ask that waits for a person on the " +
      "sequence's page (note is shown to them), and nothing is sent before then. Refused while check_sequence says something " +
      "stops it. Pass confirm equal to sequence_id. Returns { sequence_id, state, version, waiting, words }.",
    inputSchema: { type: "object", properties: { sequence_id: SEQUENCE_ID, fingerprint: PRINT, note: NOTE, ...confirmProp("sequence_id") }, required: ["sequence_id", "fingerprint", "confirm"] },
    annotations: SEND,
    confirm: { arg: "sequence_id" },
  },
  handler: async (ctx, args) => {
    const done = await startSequence(getDb(), ctx.user, strArg(args.sequence_id), { fingerprint: args.fingerprint, note: args.note, via: "tool" });
    if (isRefused(done)) return refuse(done.error);
    return answer(releasedOut(done));
  },
};

const publishSequenceTool: Tool = {
  def: {
    name: "publish_sequence",
    title: "Publish a change to an outreach sequence",
    description:
      "Put a started outreach sequence's draft live, as Publish changes does, against the fingerprint get_sequence answered: " +
      "people go on to the new version at their next step. Through a tool while the hold is on it is an ask that waits for a " +
      "person. Pass confirm equal to sequence_id. Returns { sequence_id, state, version, waiting, words }.",
    inputSchema: { type: "object", properties: { sequence_id: SEQUENCE_ID, fingerprint: PRINT, note: NOTE, ...confirmProp("sequence_id") }, required: ["sequence_id", "fingerprint", "confirm"] },
    annotations: SEND,
    confirm: { arg: "sequence_id" },
  },
  handler: async (ctx, args) => {
    const done = await publishSequence(getDb(), ctx.user, strArg(args.sequence_id), { fingerprint: args.fingerprint, note: args.note, via: "tool" });
    if (isRefused(done)) return refuse(done.error);
    return answer(releasedOut(done));
  },
};

const pauseSequenceTool: Tool = {
  def: {
    name: "pause_sequence",
    title: "Pause an outreach sequence",
    description:
      "Pause a live outreach sequence, as its Pause does: nothing more is sent and nobody new starts until a person resumes " +
      "it; replies and stops still apply. Anyone may, agents included: stopping is never held. Returns { sequence_id, state }.",
    inputSchema: { type: "object", properties: { sequence_id: SEQUENCE_ID }, required: ["sequence_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await pauseSequence(getDb(), ctx.user, strArg(args.sequence_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ sequence_id: done.id, state: done.state });
  },
};

const resumeSequenceTool: Tool = {
  def: {
    name: "resume_sequence",
    title: "Resume an outreach sequence",
    description:
      "Resume a paused outreach sequence, as its Resume does: mail goes again to everyone in it. A person who can manage the " +
      "app may; while asks through a tool wait for a person, a person resumes it on its page, so this tool is refused then. " +
      "Pass confirm equal to sequence_id. Returns { sequence_id, state }.",
    inputSchema: { type: "object", properties: { sequence_id: SEQUENCE_ID, ...confirmProp("sequence_id") }, required: ["sequence_id", "confirm"] },
    annotations: SEND,
    confirm: { arg: "sequence_id" },
  },
  handler: async (ctx, args) => {
    const done = await resumeSequence(getDb(), ctx.user, strArg(args.sequence_id), "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ sequence_id: done.id, state: done.state });
  },
};

const archiveSequenceTool: Tool = {
  def: {
    name: "archive_sequence",
    title: "Archive an outreach sequence",
    description: "Archive an outreach sequence nobody is in or waiting to go into, as its Archive does; its history stays. A person who can manage the app may. Pass confirm equal to sequence_id. Returns { sequence_id, state }.",
    inputSchema: { type: "object", properties: { sequence_id: SEQUENCE_ID, ...confirmProp("sequence_id") }, required: ["sequence_id", "confirm"] },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    confirm: { arg: "sequence_id" },
  },
  handler: async (ctx, args) => {
    const done = await archiveSequence(getDb(), ctx.user, strArg(args.sequence_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ sequence_id: done.id, state: done.state });
  },
};

export const outboundSequenceTools: readonly Tool[] = [
  listStartersTool,
  listSequencesTool,
  getSequenceTool,
  createSequenceTool,
  duplicateSequenceTool,
  updateSequenceTool,
  discardDraftTool,
  checkSequenceTool,
  startSequenceTool,
  publishSequenceTool,
  pauseSequenceTool,
  resumeSequenceTool,
  archiveSequenceTool,
];
