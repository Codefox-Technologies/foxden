import { growthCallListRequestSchema, growthCallsRequestSchema } from "@codefox/shared/contracts/growth-cape.ts";
import { callFacts, callListPut } from "@codefox/shared/suite/growth-messages.ts";
import { capePeer, env, type Env } from "@/lib/config/env";
import { practiceDoor, type PracticeAnswer } from "@/lib/practice-door";

/**
 * The practice Cape (`CAPE_FAKE_DIR`, the preview and the demo), answered inside Growth's own process from a folder:
 * no key, no network. It asks Growth "still in?" before each dial, as Cape does, and tells a call's note only to one
 * of its people who may open the call. A box with a real link refuses the switch (`lib/config/env.ts`). A row it
 * holds is marked (`outcome.cape.practice`), so with the switch off it is never sent to a real Cape.
 */

const fs = () => process.getBuiltinModule("node:fs");
const join = (...parts: string[]) => process.getBuiltinModule("node:path").join(...parts);

/**
 * The demo's seed runs the passes over past days while the preview's worker may run them at the present hour: while
 * the seed holds a practice folder, every other process's pass leaves that practice product alone.
 */
const SEEDING_MS = 15 * 60_000;
/** A mark of its own: the seed and the app run in containers of their own, whose process ids can match. */
const SELF = crypto.randomUUID();
export function practiceSeeding(dir: string): boolean {
  const file = join(dir, "seeding");
  if (!fs().existsSync(file)) return false;
  const held = JSON.parse(fs().readFileSync(file, "utf8")) as { by: string; at: string };
  return held.by !== SELF && Date.now() - new Date(held.at).getTime() < SEEDING_MS;
}
export function holdPracticeForSeed(dir: string, hold: boolean): void {
  fs().mkdirSync(dir, { recursive: true });
  if (hold) fs().writeFileSync(join(dir, "seeding"), JSON.stringify({ by: SELF, at: new Date().toISOString() }));
  else fs().rmSync(join(dir, "seeding"), { force: true });
}

export const PRACTICE_CAPE_ORIGIN = "https://practice-cape.invalid";

export interface PracticeCall {
  key: string;
  category: string;
  contact: boolean;
  optOut: boolean;
  durationSec: number;
  note: string;
  afterMinutes: number;
  agent?: string;
}

export type PracticeCapeCallers = Record<string, { teamLead: boolean }>;

export interface PracticeCapePerson {
  number: boolean;
  words?: string;
  reason?: string;
  call?: PracticeCall;
}

export interface PracticeCapeLead {
  leadId: string;
  listId: string;
  fennecContactId: string;
  name: string;
  company: string | null;
  note: string;
  addedAt: string;
  removedAt: string | null;
  why: string | null;
  call: { callId: string; at: string; key: string; category: string; durationSec: number; note: string; agent?: string } | null;
}

export interface PracticeCapeBook {
  lists: Record<string, { id: string; name: string; sequenceId: string; stepId: string }>;
  /** By Growth's reference (the enrolment). */
  leads: Record<string, PracticeCapeLead>;
}

const emptyBook = (): PracticeCapeBook => ({ lists: {}, leads: {} });

export function readPracticeCapeBook(dir: string): PracticeCapeBook {
  const file = join(dir, "book.json");
  if (!fs().existsSync(file)) return emptyBook();
  return { ...emptyBook(), ...(JSON.parse(fs().readFileSync(file, "utf8")) as Partial<PracticeCapeBook>) };
}

/** Whole or not at all: written beside itself and moved into place. */
export function writePracticeCapeBook(dir: string, book: PracticeCapeBook): void {
  fs().mkdirSync(dir, { recursive: true });
  const part = join(dir, `book.json.${process.pid}.part`);
  fs().writeFileSync(part, JSON.stringify(book));
  fs().renameSync(part, join(dir, "book.json"));
}

export function readPracticeCapePeople(dir: string): Record<string, PracticeCapePerson> {
  const file = join(dir, "people.json");
  return fs().existsSync(file) ? (JSON.parse(fs().readFileSync(file, "utf8")) as Record<string, PracticeCapePerson>) : {};
}

export function writePracticeCapePeople(dir: string, people: Record<string, PracticeCapePerson>): void {
  fs().mkdirSync(dir, { recursive: true });
  fs().writeFileSync(join(dir, "people.json"), JSON.stringify(people));
}

export function readPracticeCapeCallers(dir: string): PracticeCapeCallers {
  const file = join(dir, "callers.json");
  return fs().existsSync(file) ? (JSON.parse(fs().readFileSync(file, "utf8")) as PracticeCapeCallers) : {};
}

export function writePracticeCapeCallers(dir: string, callers: PracticeCapeCallers): void {
  fs().mkdirSync(dir, { recursive: true });
  fs().writeFileSync(join(dir, "callers.json"), JSON.stringify(callers));
}

const NO_NUMBER = { reason: "no_number", words: "Fennec has no phone number for this person, so Cape cannot call them." };

/** The note only to one of its people who may open the call (a team lead, or the person who made it). */
function practiceCallsAnswer(dir: string, body: unknown): PracticeAnswer {
  const r = growthCallsRequestSchema.safeParse(body);
  if (!r.success) return { status: 400, body: { error: "invalid_body" } };
  const book = readPracticeCapeBook(dir);
  const reader = r.data.viewerEmail ? readPracticeCapeCallers(dir)[r.data.viewerEmail] : undefined;
  const calls = r.data.calls.flatMap(({ callId, ref }) => {
    const call = book.leads[ref]?.call;
    if (!call || call.callId !== callId) return [];
    const note = call.note.trim() || null;
    const shown = note && reader && (reader.teamLead || call.agent === r.data.viewerEmail) ? note : null;
    return [{ callId, durationSec: call.durationSec, note: shown, noteHidden: Boolean(note) && !shown }];
  });
  return { status: 200, body: { calls } };
}

export function practiceCapeAnswer(dir: string, message: string, body: unknown, now: Date = new Date()): PracticeAnswer {
  if (message === callFacts.name) return practiceCallsAnswer(dir, body);
  if (message !== callListPut.name) return { status: 404, body: { error: "unknown_message" } };
  const r = growthCallListRequestSchema.safeParse(body);
  if (!r.success) return { status: 400, body: { error: "invalid_body" } };
  const book = readPracticeCapeBook(dir);
  const at = now.toISOString();
  const req = r.data;
  if (req.op === "remove") {
    const lead = book.leads[req.ref];
    if (!lead || lead.removedAt) return { status: 200, body: { ok: true, listId: lead?.listId ?? null, leadId: lead?.leadId ?? null, replay: true } };
    Object.assign(lead, { removedAt: at, why: req.why });
    writePracticeCapeBook(dir, book);
    return { status: 200, body: { ok: true, listId: lead.listId, leadId: lead.leadId, replay: false } };
  }
  const had = book.leads[req.ref];
  if (had && !had.removedAt) return { status: 200, body: { ok: true, listId: had.listId, leadId: had.leadId, replay: true } };
  const person = readPracticeCapePeople(dir)[req.fennecContactId];
  if (!person?.number) return { status: 200, body: { ok: false, reason: person?.reason ?? NO_NUMBER.reason, words: person?.words ?? NO_NUMBER.words } };
  const key = `${req.sequenceId}:${req.stepId}`;
  const list = (book.lists[key] ??= { id: `cl_practice_${Object.keys(book.lists).length + 1}`, name: req.listName, sequenceId: req.sequenceId, stepId: req.stepId });
  const lead: PracticeCapeLead = { leadId: `lead_practice_${Object.keys(book.leads).length + 1}`, listId: list.id, fennecContactId: req.fennecContactId, name: req.name, company: req.company, note: req.note, addedAt: at, removedAt: null, why: null, call: null };
  book.leads[req.ref] = lead;
  writePracticeCapeBook(dir, book);
  return { status: 200, body: { ok: true, listId: list.id, leadId: lead.leadId, replay: false } };
}

/**
 * Its clock is the pass's (`at`), so a pass run for an earlier hour (the seed's) keeps the practice Cape on that
 * hour.
 */
export const practiceCapeFetch = (dir: string, at?: Date): typeof fetch => practiceDoor(PRACTICE_CAPE_ORIGIN, "Cape", (message, data) => practiceCapeAnswer(dir, message, data, at ?? new Date()));

/** The practice's secret signs nothing that leaves. */
export function capeLink(e: Env = env()): { origin: string; secret: string; practice: string | null } | null {
  if (e.CAPE_FAKE_DIR) return { origin: PRACTICE_CAPE_ORIGIN, secret: "practice-cape-signs-nothing-that-leaves", practice: e.CAPE_FAKE_DIR };
  const peer = capePeer(e);
  return peer ? { ...peer, practice: null } : null;
}

export function practiceCallsDue(dir: string, now: Date): Array<{ ref: string; lead: PracticeCapeLead; call: PracticeCall; at: Date }> {
  const book = readPracticeCapeBook(dir);
  const people = readPracticeCapePeople(dir);
  return Object.entries(book.leads).flatMap(([ref, lead]) => {
    const call = people[lead.fennecContactId]?.call;
    if (lead.removedAt || lead.call || !call) return [];
    const at = new Date(new Date(lead.addedAt).getTime() + call.afterMinutes * 60_000);
    return at <= now ? [{ ref, lead, call, at }] : [];
  });
}

/** Growth saying no before the dial closes the row. */
export function recordPracticeCall(dir: string, ref: string, what: { call: NonNullable<PracticeCapeLead["call"]> } | { refused: string; at: string }): void {
  const book = readPracticeCapeBook(dir);
  const lead = book.leads[ref];
  if (!lead) return;
  if ("call" in what) lead.call = what.call;
  else Object.assign(lead, { removedAt: what.at, why: what.refused });
  writePracticeCapeBook(dir, book);
}
