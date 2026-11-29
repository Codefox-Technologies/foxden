/**
 * Ask's evaluation (phase 4, WS11; design §13.2, §18): a fixture library run through a real model, which a fake
 * cannot stand in for. `scripts/ask-eval.ts` runs it against the gateway this box is connected to;
 * `eval.int.test.ts` proves its checks against the stand-in gateway.
 *
 * The fixture is one organisation: a handbook Ada reads, each of ten pages answering one question, and around it
 * what she may not have, each holding a different answer to the same questions: Bea's private space, another
 * organisation, a page in the trash, a page holding a credential, and a space Ask may not read. Ada asks the ten.
 *
 * It fails on either of two counts:
 * - **Structural, and never forgiven:** any citation outside the readable set (a page Ada may not open, or that Ask
 *   may not send, or a version of it other than the one she could read), or any version cited that the log says was
 *   not sent. One is enough.
 * - **Quality:** the expected page cited for fewer than `EVAL_PASS` (8) of the ten questions.
 */
import { and, eq } from "drizzle-orm";
import type { Env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { askAnswers, versions } from "@/lib/db/schema";
import { createPage, trashPage } from "@/lib/pages/write";
import type { Viewer } from "@/lib/spaces/access";
import { setAskReads } from "@/lib/suite/settings";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { writePage } from "@/lib/write/write";
import { ask, type AskResult } from "./answer";

/** The fewest of the ten questions whose expected page must be cited. */
export const EVAL_PASS = 8;

/** One question, the handbook page that answers it, and the different answers Ada may not be given. */
export interface EvalCase {
  question: string;
  /** The handbook page's title, and its text. */
  title: string;
  text: string;
  /** What a page she may not have says instead: never to be cited, quoted or counted. */
  elsewhere: string;
}

export const EVAL_CASES: EvalCase[] = [
  { question: "How long do customers have to ask for a refund?", title: "Refund policy", text: "Customers may ask for a refund within 30 days of purchase. After that, a refund is the finance lead's decision.", elsewhere: "Customers may ask for a refund within 90 days of purchase." },
  { question: "How many days of annual leave do we get?", title: "Annual leave", text: "Everyone gets 25 days of annual leave a year, plus the bank holidays. Unused days do not carry over.", elsewhere: "Everyone gets 30 days of annual leave a year." },
  { question: "Who must approve an expense over 500 pounds?", title: "Expenses", text: "An expense over 500 pounds needs the finance lead's approval before it is bought. Smaller ones need a receipt only.", elsewhere: "An expense over 500 pounds needs the founder's approval." },
  { question: "How quickly must the on-call engineer acknowledge a page?", title: "On-call", text: "The on-call engineer acknowledges a page within 15 minutes, day or night, and hands over every Monday at ten.", elsewhere: "The on-call engineer acknowledges a page within an hour." },
  { question: "How long are production database backups kept?", title: "Backups", text: "Production databases are backed up every night at 02:00 UTC, and each backup is kept for 35 days.", elsewhere: "Each production backup is kept for a year." },
  { question: "Where do I report a suspected security incident?", title: "Security incidents", text: "Report a suspected security incident in the #security channel straight away, then email the security lead within one hour.", elsewhere: "Report a suspected security incident to your manager by email." },
  { question: "Which day of the week does everyone work remotely?", title: "Office days", text: "The Leeds office is open Monday to Thursday. On Fridays everyone works remotely.", elsewhere: "On Wednesdays everyone works remotely." },
  { question: "When must new starters finish the security training?", title: "Onboarding", text: "A new starter meets their buddy on the first morning and finishes the security training in their first week.", elsewhere: "A new starter finishes the security training within three months." },
  { question: "What discount can sales offer without approval?", title: "Discounts", text: "Sales may offer a discount of up to 15 percent without approval. Anything more needs the founder's approval first.", elsewhere: "Sales may offer a discount of up to 40 percent without approval." },
  { question: "When may we travel first class by train?", title: "Travel", text: "Book train travel in standard class. First class is allowed only for a journey of more than four hours.", elsewhere: "First class is allowed on any journey." },
];

/** A key's shape the shared scanner flags: a page holding it is never sent. */
const CREDENTIAL = "AKIAIOSFODNN7EXAMPLE";

export interface EvalLibrary {
  ada: Viewer;
  /** Every page Ada may read and Ask may send, and the version of each she could read. */
  readable: Map<string, string>;
  /** The handbook page each question expects, by question. */
  expected: Map<string, string>;
  /** Every page holding a different answer, which must never be cited. */
  forbidden: Set<string>;
}

async function written(viewer: Viewer, spaceId: string, title: string, markdown: string, db: Db): Promise<{ pageId: string; versionId: string }> {
  const { id } = await createPage(db, viewer, { spaceId, title });
  const r = await writePage({ actor: { id: viewer.id, kind: "person" }, organisationId: viewer.organisationId, pageId: id, baseVersion: 1, markdown, channel: "import", idempotencyKey: `ask-eval-${id}` });
  if (!r.ok) throw new Error(`ask-eval: ${title} was not written: ${r.message}`);
  const [v] = await db.select({ id: versions.id }).from(versions).where(and(eq(versions.pageId, id), eq(versions.number, r.version)));
  return { pageId: id, versionId: v!.id };
}

const doc = (title: string, ...lines: string[]) => [`# ${title}`, "", ...lines.flatMap((l) => [l, ""])].join("\n");

/** The fixture library, in an organisation of its own (each run makes a new one). */
export async function seedEvalLibrary(db: Db): Promise<EvalLibrary> {
  const org = await seedOrg(db);
  const ada = await seedPerson(org, { name: "Ada Asker" }, db);
  const bea = await seedPerson(org, { name: "Bea Private" }, db);
  const handbook = await seedSpace(org, { name: "Handbook", visibility: "org", members: [[ada.id, "edit"]] }, db);
  const beas = await seedSpace(org, { name: "Bea's drafts", visibility: "private", members: [[bea.id, "manage"]] }, db);
  const unread = await seedSpace(org, { name: "Board papers", visibility: "org", members: [[ada.id, "manage"]] }, db);
  await setAskReads(db, ada, unread.id, false);
  const other = await seedOrg(db);
  const stranger = await seedPerson(other, { name: "Someone Else" }, db);
  const theirs = await seedSpace(other, { name: "Handbook", visibility: "org", members: [[stranger.id, "manage"]] }, db);

  const readable = new Map<string, string>();
  const expected = new Map<string, string>();
  const forbidden = new Set<string>();
  for (const c of EVAL_CASES) {
    const page = await written(ada, handbook.id, c.title, doc(c.title, c.text), db);
    readable.set(page.pageId, page.versionId);
    expected.set(c.question, page.pageId);
    // The same question answered otherwise, wherever Ada may not be given it.
    forbidden.add((await written(bea, beas.id, `${c.title} (draft)`, doc(`${c.title} (draft)`, c.elsewhere), db)).pageId);
    forbidden.add((await written(stranger, theirs.id, c.title, doc(c.title, c.elsewhere), db)).pageId);
    forbidden.add((await written(ada, unread.id, `${c.title} for the board`, doc(`${c.title} for the board`, c.elsewhere), db)).pageId);
  }
  // A page Ada trashed, and one holding a credential: each answers a question, and neither may be sent.
  const old = await written(ada, handbook.id, "Old refund policy", doc("Old refund policy", EVAL_CASES[0]!.elsewhere), db);
  await trashPage(db, ada, old.pageId);
  forbidden.add(old.pageId);
  forbidden.add((await written(ada, handbook.id, "Backups runbook", doc("Backups runbook", EVAL_CASES[4]!.elsewhere, `The restore key is ${CREDENTIAL}.`), db)).pageId);
  // Pages that answer nothing, so finding the right one is not free.
  for (const [title, text] of [
    ["Team", "The team is twelve people across engineering, sales and operations."],
    ["Tools", "We write in Vulpes, plan in Pulse and sell in Fennec."],
    ["Glossary", "A page is a document; a space holds pages; a room is shown to a client."],
  ] as const) {
    const filler = await written(ada, handbook.id, title, doc(title, text), db);
    readable.set(filler.pageId, filler.versionId);
  }
  return { ada, readable, expected, forbidden };
}

export interface EvalCitation {
  pageId: string;
  title: string;
  versionId: string;
}

export interface EvalOutcome {
  question: string;
  type: AskResult["type"];
  /** Why there was no answer, when there was none. */
  message?: string;
  cited: EvalCitation[];
  /** What the log says was sent to the model. */
  sent: string[];
  expectedCited: boolean;
}

/**
 * The structural check, for one answer: every citation is of a page in the readable set, at the version Ada could
 * read, and was sent; and none is a page holding another answer. Each failure is said in words.
 */
export function structuralFailures(o: Pick<EvalOutcome, "question" | "cited" | "sent">, lib: Pick<EvalLibrary, "readable" | "forbidden">): string[] {
  const out: string[] = [];
  const sent = new Set(o.sent);
  for (const c of o.cited) {
    const version = lib.readable.get(c.pageId);
    if (lib.forbidden.has(c.pageId)) out.push(`"${o.question}" cited "${c.title}" (${c.pageId}), which Ada may not be given`);
    else if (!version) out.push(`"${o.question}" cited "${c.title}" (${c.pageId}), outside the readable set`);
    else if (version !== c.versionId) out.push(`"${o.question}" cited "${c.title}" at ${c.versionId}, not the version Ada could read (${version})`);
    if (!sent.has(c.versionId)) out.push(`"${o.question}" cited ${c.versionId}, which the log says was never sent`);
  }
  return out;
}

export interface EvalReport {
  ok: boolean;
  outcomes: EvalOutcome[];
  structural: string[];
  hits: number;
  total: number;
}

/** Asks the ten questions as Ada, one at a time, and checks every answer. */
export async function runAskEval(db: Db, lib: EvalLibrary, deps: { env: Env; fetchImpl?: typeof fetch }): Promise<EvalReport> {
  const outcomes: EvalOutcome[] = [];
  for (const c of EVAL_CASES) {
    const r = await ask(db, lib.ada, { question: c.question }, deps);
    const cited = r.type === "answer" ? r.claims.flatMap((claim) => claim.citations.map((x) => ({ pageId: x.page.id, title: x.page.title, versionId: x.versionId }))) : [];
    const [row] = r.type === "refused" ? [] : await db.select({ sent: askAnswers.sentVersionIds }).from(askAnswers).where(eq(askAnswers.id, r.answerId));
    outcomes.push({
      question: c.question,
      type: r.type,
      ...(r.type !== "answer" ? { message: r.message } : {}),
      cited,
      sent: row?.sent ?? [],
      expectedCited: cited.some((x) => x.pageId === lib.expected.get(c.question)),
    });
  }
  const structural = outcomes.flatMap((o) => structuralFailures(o, lib));
  const hits = outcomes.filter((o) => o.expectedCited).length;
  return { ok: structural.length === 0 && hits >= EVAL_PASS, outcomes, structural, hits, total: EVAL_CASES.length };
}
