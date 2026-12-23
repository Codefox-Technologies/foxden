/**
 * The client door: one place where somebody at a client signs in with their own address and finds what is shared with
 * them. Library keeps it; the client's page in Fennec is where a colleague lets a person in and shuts them out. Fennec
 * decides who may do that (the client's owner, and managers), so `by` is who pressed it.
 */
import { z } from "zod/v4";
import type { SuiteMessage } from "./message.ts";

type Of<S extends z.ZodType> = z.infer<S>;

export const DOOR_PEOPLE_MAX = 200;

const id = z.string().min(1).max(200);
const name = z.string().trim().min(1).max(300);
const address = z.email().max(320);
const at = z.iso.datetime({ offset: true });
const by = z.object({ email: address, name }).strict();

const person = z.object({ id, contactId: id, name, email: address, by: name, at, lastInAt: at.nullable() });
export type DoorPersonSaid = Of<typeof person>;

const read = z.object({ orgId: id, companyId: id }).strict();
/** `mail` false: no code can be sent, so nobody can be let in yet. */
const readAnswer = z.object({ address: z.url().max(500), mail: z.boolean(), people: z.array(person).max(DOOR_PEOPLE_MAX) });
export type DoorRead = Of<typeof read>;
export type DoorReadAnswer = Of<typeof readAnswer>;

const letIn = z.object({ orgId: id, company: z.object({ id, name }).strict(), contact: z.object({ id, name, email: address }).strict(), by }).strict();
const letInAnswer = z.discriminatedUnion("state", [z.object({ state: z.literal("in"), person }), z.object({ state: z.literal("no_mail") }), z.object({ state: z.literal("bad_address") })]);
export type DoorLetIn = Of<typeof letIn>;
export type DoorLetInAnswer = Of<typeof letInAnswer>;

const shutOut = z.object({ orgId: id, companyId: id, personId: id, by }).strict();
/** `rooms` and `pages`: the links of their own that stopped with it. */
const shutOutAnswer = z.discriminatedUnion("state", [z.object({ state: z.literal("out"), rooms: z.number().int().nonnegative(), pages: z.number().int().nonnegative() }), z.object({ state: z.literal("already") })]);
export type DoorShutOut = Of<typeof shutOut>;
export type DoorShutOutAnswer = Of<typeof shutOutAnswer>;

/** Who at one client has been let in. */
export const doorRead: SuiteMessage<DoorRead, DoorReadAnswer> = { name: "client_door.read", from: ["fennec"], perMinute: 600, ask: read, answer: readAnswer };
/** Let one person in, and mail them the address. */
export const doorLetIn: SuiteMessage<DoorLetIn, DoorLetInAnswer> = { name: "client_door.let_in", from: ["fennec"], perMinute: 60, changes: true, ask: letIn, answer: letInAnswer };
/** Shut one person out, and stop every link of their own. */
export const doorShutOut: SuiteMessage<DoorShutOut, DoorShutOutAnswer> = { name: "client_door.shut_out", from: ["fennec"], perMinute: 60, changes: true, ask: shutOut, answer: shutOutAnswer };

// What each app holds for somebody at the door. Library asks only for an address it has seen a code reach, and names the
// clients that address is let in for; the app's own rules decide what they may open.

export const DOOR_HOLDS_MAX = 50;
const who = { email: address.transform((v) => v.toLowerCase()), companyIds: z.array(id).min(1).max(50) };
const held = z.object({ id, title: z.string().min(1).max(500), detail: z.string().max(300).nullable() });
const holds = z.object(who).strict();
const holdsAnswer = z.object({
  /** What waits on them, longest first. */
  waiting: z.array(held.extend({ act: z.enum(["sign", "approve", "answer", "fill"]) })).max(DOOR_HOLDS_MAX),
  /** What is shared with them. `sha256`: a file Library may hand them, pinned. */
  shared: z.array(held.extend({ sha256: z.string().regex(/^[a-f0-9]{64}$/).optional() })).max(DOOR_HOLDS_MAX),
  /** They may start something here (a question to support): `open` takes `what: "new"`. */
  asks: z.boolean().optional(),
});
export type DoorHolds = Of<typeof holds>;
export type DoorHoldsAnswer = Of<typeof holdsAnswer>;

/** `name`: what they are called in Fennec, for something started new. */
const open = z.object({ ...who, what: z.enum(["waiting", "shared", "new"]), id, name: name.optional() }).strict();
/** `url` is a credential for one person: followed at once, never kept. */
const openAnswer = z.discriminatedUnion("state", [z.object({ state: z.literal("open"), url: z.url().max(4000).refine((v) => /^https?:\/\//.test(v), "http_url_expected") }), z.object({ state: z.literal("gone") })]);
export type DoorOpen = Of<typeof open>;
export type DoorOpenAnswer = Of<typeof openAnswer>;

const ended = z.object({ email: who.email, companyId: id }).strict();
export type DoorEnded = Of<typeof ended>;

/** What waits on one person, and what is shared with them. */
export const doorHolds: SuiteMessage<DoorHolds, DoorHoldsAnswer> = { name: "client_door.holds", from: ["library"], perMinute: 600, ask: holds, answer: holdsAnswer };
/** The way into one of those, for that person. */
export const doorOpen: SuiteMessage<DoorOpen, DoorOpenAnswer> = { name: "client_door.open", from: ["library"], perMinute: 300, changes: true, ask: open, answer: openAnswer };
/** Somebody was shut out of one client: the app ends the sign-in of its own it gave them there. */
export const doorEnded: SuiteMessage<DoorEnded, { ended: number }> = { name: "client_door.ended", from: ["library"], changes: true, ask: ended, answer: z.object({ ended: z.number().int().nonnegative() }) };
