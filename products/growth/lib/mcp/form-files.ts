import { isDeepStrictEqual } from "node:util";
import { asc, isNull } from "drizzle-orm";
import { z } from "zod";
import { FILE_LIST_MAX, refuseWrite, type FileProblem, type FileWrite, type ToolFolder } from "@codefox/shared/mcp/files.ts";
import { formatYamlFile, parseYamlFile, type ValueIssue } from "@codefox/shared/mcp/files-yaml.ts";
import { isRefused } from "@/lib/access/manage";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { destinations, forms, topics, type FormField } from "@/lib/db/schema";
import { createForm, getForm, readChange, shareOf, updateForm, type FormInput, type FormRow } from "@/lib/forms/forms";
import { PART_WORDS, type PublicFormPart } from "@/lib/forms/held-changes";
import { pampasLink } from "@/lib/forms/pampas-client";
import { isPracticePampasKey } from "@/lib/forms/pampas-link";
import { PAMPAS_STANDING_COPY } from "@/lib/forms/places";
import { confirmationProblem, FORM_ASK_COPY, takesSignups } from "@/lib/forms/switched-off";
import { FORM_MAIL_COPY, FORM_REFUSE } from "@/lib/forms/words";
import { fileNameOf, namedAfter, newName, revisionOf } from "./document-file";
import type { McpCtx } from "./suite-auth";

/**
 * A write goes through as a tool (`via: "tool"`), given only what the file changed: the same rules, refusals and hold
 * as the form's page meets from an agent. The form itself is Pampas's file; until Pampas has made it, what it will be
 * made from is under `starts_as`, so the person who turns a waiting form on reads the words it will have.
 */

const NAMED = { first_name: "First name", last_name: "Last name", company: "Company" } as const;
type Named = keyof typeof NAMED;

const words = z.string({ error: "Write words here, in quotes when they look like a number or a date." });
const flag = z.boolean({ error: "Write true or false." });
const count = z.int({ error: "Write a whole number." });
const list = z.preprocess((v) => (typeof v === "string" ? [v] : v), z.array(words, { error: "Write a list, one to a line, each after a dash." }));

const FullQuestion = z.strictObject({
  field: z.enum(["first_name", "last_name", "company"]), attribute: words, label: words, required: flag, ask: words, from_signup: count, measures: words,
}).partial();
const Question = z.union([
  z.enum(["first_name", "last_name", "company"]),
  FullQuestion.refine((q) => (q.field === undefined) !== (q.attribute === undefined)),
], { error: "Write first_name, last_name or company, or a line such as: { attribute: Role, label: Your role, required: true }." });

const StartsAs = z.strictObject({
  title: words, intro: words, button: words, questions: z.array(Question, { error: "Write a list, one to a line, each after a dash." }),
  new_at_once: count.nullable(), consent: words, message: words, redirect: words,
}, { error: "Write its parts on the lines below it: title, intro, button, questions, new_at_once, consent, message, redirect." }).partial();

const FormFile = z.strictObject({
  name: words, topic: words, topics: list, tags: list, allowed_sites: list,
  address_fields: z.record(z.string(), words, { error: "Write each as parameter: field of the person, such as ref: Source." }),
  post_signups_in: list, leave_out_people: flag, asks_ads: flag, starts_as: StartsAs,
}, { error: "A sign-up form is written as lines of \"name: value\"; name and topic are enough." }).partial();

type FormFile = z.infer<typeof FormFile>;

const KEYS = Object.keys(FormFile.shape);
const START_KEYS = Object.keys(StartsAs.shape);
const QUESTION_KEYS = Object.keys(FullQuestion.shape);

function shapeIssues(error: z.ZodError): ValueIssue[] {
  return error.issues.flatMap((issue): ValueIssue[] => {
    if (issue.code !== "unrecognized_keys") return [{ path: issue.path, message: issue.message }];
    const inStart = issue.path[0] === "starts_as";
    const takes = issue.path.length > 1 ? QUESTION_KEYS : inStart ? START_KEYS : KEYS;
    return issue.keys.map((key) => ({
      path: [...issue.path, key],
      message: !inStart && START_KEYS.includes(key)
        ? `"${key}" goes under starts_as, until Pampas has made the form; after that it is in the form's own file in /pampas/forms.`
        : `There is no "${key}" here. It takes ${takes.join(", ")}.`,
    }));
  });
}

/** A name that would not lead back to its id is left as the id, so a file always reads back. */
interface Book {
  nameOf(id: string): string;
  idOf(name: string): string | { error: string };
}

function book(rows: ReadonlyArray<{ id: string; name: string; off?: boolean }>, own: readonly string[], what: { none: (name: string) => string }): Book {
  const idOf: Book["idOf"] = (name) => {
    const said = name.trim().toLowerCase();
    const named = rows.filter((r) => r.name.trim().toLowerCase() === said);
    const [mine] = own.flatMap((id) => named.filter((r) => r.id === id));
    const found = mine ? [mine] : named.some((r) => !r.off) ? named.filter((r) => !r.off) : named;
    if (found.length === 1) return found[0]!.id;
    if (found.length > 1) return { error: `${found.length} are called "${name}". Write the id of one: ${found.map((r) => r.id).join(", ")}.` };
    return rows.find((r) => r.id === name.trim())?.id ?? { error: what.none(name) };
  };
  return {
    idOf,
    nameOf: (id) => {
      const row = rows.find((r) => r.id === id);
      return row && idOf(row.name) === id ? row.name : id;
    },
  };
}

type Books = { topics: Book; destinations: Book };

async function booksOf(dbx: DbOrTx): Promise<(form: Pick<FormRow, "topicIds" | "signupDestinationIds"> | null) => Books> {
  const [t, d] = await Promise.all([
    dbx.select({ id: topics.id, name: topics.name, archivedAt: topics.archivedAt }).from(topics).orderBy(asc(topics.createdAt), asc(topics.id)),
    dbx.select({ id: destinations.id, name: destinations.name }).from(destinations).orderBy(asc(destinations.name), asc(destinations.id)),
  ]);
  const live = t.filter((r) => !r.archivedAt).map((r) => r.name).slice(0, 20).join(", ");
  const places = d.map((r) => r.name).slice(0, 20).join(", ");
  return (form) => ({
    topics: book(t.map((r) => ({ ...r, off: r.archivedAt !== null })), form?.topicIds ?? [], { none: (n) => `No topic is called "${n}". ${live ? `The topics are ${live}.` : "Make one first (create_topic)."}` }),
    destinations: book(d, form?.signupDestinationIds ?? [], { none: (n) => `No destination is called "${n}". ${places ? `The destinations are ${places}.` : "A manager adds one first (list_destinations)."}` }),
  });
}

/** It is one of its own, and Pampas has not made it. */
const unmade = (form: Pick<FormRow, "kind" | "pampasForm">) => form.kind === "growth" && !form.pampasForm;

function questionOut(f: FormField): z.infer<typeof Question> {
  const extras = {
    ...(f.required ? { required: true } : {}), ...(f.ask && f.ask !== "always" ? { ask: f.ask } : {}),
    ...(f.fromSignup ? { from_signup: f.fromSignup } : {}), ...(f.measures ? { measures: f.measures } : {}),
  };
  if (f.field === "attribute") return { attribute: f.key ?? "", ...(f.label === f.key ? {} : { label: f.label }), ...extras };
  const own = f.label === NAMED[f.field as Named];
  return own && Object.keys(extras).length === 0 ? (f.field as Named) : { field: f.field as Named, ...(own ? {} : { label: f.label }), ...extras };
}

const startsAs = (form: FormRow) => ({
  title: form.title, intro: form.intro, button: form.buttonLabel, questions: form.fields.map(questionOut),
  ...(form.newAtOnce === null ? {} : { new_at_once: form.newAtOnce }),
  consent: form.consentWording, message: form.afterMessage, ...(form.afterKind === "redirect" && form.afterUrl ? { redirect: form.afterUrl } : {}),
});

/** `starts_as` is always among them; `textOf` leaves it out once the form is Pampas's. */
function fileOf(form: FormRow, books: Books): FormFile {
  const named = form.topicIds.map(books.topics.nameOf);
  return {
    name: form.name,
    ...(form.kind === "growth" && form.topicMode === "one" && named.length === 1 ? { topic: named[0]! } : { topics: named }),
    ...(form.tags.length ? { tags: form.tags } : {}),
    ...(form.allowedOrigins.length ? { allowed_sites: form.allowedOrigins } : {}),
    ...(form.addressFields.length ? { address_fields: Object.fromEntries(form.addressFields.map((a) => [a.param, a.field])) } : {}),
    ...(form.signupDestinationIds.length ? { post_signups_in: form.signupDestinationIds.map(books.destinations.nameOf) } : {}),
    ...(form.leaveOutPeople ? { leave_out_people: true } : {}),
    ...(form.asksAds ? { asks_ads: true } : {}),
    starts_as: startsAs(form),
  };
}

const pampasFile = (form: Pick<FormRow, "pampasForm">) =>
  form.pampasForm && !isPracticePampasKey(form.pampasForm.key) ? `/pampas/forms/${form.pampasForm.key}.yaml` : null;

function textOf(form: FormRow, books: Books): string {
  const { starts_as, ...settings } = fileOf(form, books);
  const its = pampasFile(form);
  const head = [
    `# Form id ${form.id}.${form.kind === "growth" ? ` Its address: ${shareOf(form).link}` : ""}`,
    ...(its ? [`# Its questions, words and look: ${its}`] : unmade(form) ? ["# Pampas makes the form from starts_as. After that its questions, words and look are a file in /pampas/forms."] : []),
  ];
  return `${head.join("\n")}\n${formatYamlFile(unmade(form) ? { ...settings, starts_as } : settings)}`;
}

/** For a refusal that is about one of them. */
const WRITTEN: Partial<Record<keyof FormInput, readonly string[]>> = {
  name: ["name"], tags: ["tags"], allowedOrigins: ["allowed_sites"], addressFields: ["address_fields"], signupDestinationIds: ["post_signups_in"],
  leaveOutPeople: ["leave_out_people"], asksAds: ["asks_ads"], title: ["starts_as", "title"], intro: ["starts_as", "intro"], buttonLabel: ["starts_as", "button"],
  fields: ["starts_as", "questions"], newAtOnce: ["starts_as", "new_at_once"], consentWording: ["starts_as", "consent"], afterMessage: ["starts_as", "message"],
  afterUrl: ["starts_as", "redirect"], topicIds: ["topic"],
};

const questionIn = (q: z.infer<typeof Question>) =>
  typeof q === "string" ? { field: q } : { ...q, field: q.field ?? "attribute", ...(q.attribute === undefined ? {} : { key: q.attribute }) };

/** `now` is null for a new one. */
function changeOf(file: FormFile, now: FormFile | null, books: Books, kind: FormRow["kind"]): { input: FormInput; issues: ValueIssue[] } {
  const issues: ValueIssue[] = [];
  const input: FormInput = {};
  const ids = (names: readonly string[], from: Book, path: (i: number) => PropertyKey[]) =>
    names.flatMap((name, i) => {
      const id = from.idOf(name);
      if (typeof id === "string") return [id];
      issues.push({ path: path(i), message: id.error });
      return [];
    });
  const moved = <K extends keyof FormFile>(key: K) => !isDeepStrictEqual(file[key], now?.[key]);

  if (file.name !== undefined && moved("name")) input.name = file.name;
  if (file.topic !== undefined && file.topics !== undefined) {
    issues.push({ path: ["topics"], message: "Write topic (everyone joins it) or topics (people choose among them), not both." });
  } else if ((file.topic !== undefined || file.topics !== undefined) && (moved("topic") || moved("topics"))) {
    input.topicIds = file.topic !== undefined ? ids([file.topic], books.topics, () => ["topic"]) : ids(file.topics!, books.topics, (i) => ["topics", i]);
    if (kind === "growth") input.topicMode = file.topic !== undefined ? "one" : "choose";
  }
  // A line that was there and is not any more is taken off.
  if (moved("tags")) input.tags = file.tags ?? [];
  if (moved("allowed_sites")) input.allowedOrigins = file.allowed_sites ?? [];
  if (moved("address_fields")) input.addressFields = Object.entries(file.address_fields ?? {}).map(([param, field]) => ({ param, field }));
  if (moved("post_signups_in")) input.signupDestinationIds = ids(file.post_signups_in ?? [], books.destinations, (i) => ["post_signups_in", i]);
  if ((file.leave_out_people ?? false) !== (now?.leave_out_people ?? false)) input.leaveOutPeople = file.leave_out_people ?? false;
  if ((file.asks_ads ?? false) !== (now?.asks_ads ?? false)) input.asksAds = file.asks_ads ?? false;

  if (file.starts_as) {
    const was = now?.starts_as ?? {};
    const given = file.starts_as;
    const changed = <K extends keyof typeof given>(key: K) => given[key] !== undefined && !isDeepStrictEqual(given[key], was[key]);
    if (changed("title")) input.title = given.title;
    if (changed("intro")) input.intro = given.intro;
    if (changed("button")) input.buttonLabel = given.button;
    if (changed("questions")) input.fields = given.questions!.map(questionIn);
    if ((given.new_at_once ?? null) !== (was.new_at_once ?? null)) input.newAtOnce = given.new_at_once ?? null;
    if (changed("consent")) input.consentWording = given.consent;
    if (changed("message")) input.afterMessage = given.message;
    if (given.redirect !== was.redirect) Object.assign(input, given.redirect ? { afterKind: "redirect", afterUrl: given.redirect } : { afterKind: "message" });
  }
  return { input, issues };
}

/**
 * Pampas shows every sign-up form and every sign-up is confirmed by email, so a form takes sign-ups only while Pampas
 * is connected, the form is made there and mail can go.
 */
export function availability(f: Pick<FormRow, "kind" | "archivedAt" | "switchedOffAt" | "pampasForm">, problem: string | null) {
  const pampas = !pampasLink() ? PAMPAS_STANDING_COPY.notConnected : f.switchedOffAt ? PAMPAS_STANDING_COPY.switchedOff : f.pampasForm?.address ? null : PAMPAS_STANDING_COPY.beingMade;
  return {
    takes_signups: takesSignups(f) && !problem && !pampas,
    ...(takesSignups(f) && pampas ? { pampas } : {}),
    ...(problem ? { confirmation_problem: problem, setup: problem === FORM_MAIL_COPY.noSender ? "/settings/services?feature=sender" : "/settings/services?feature=email" } : {}),
  };
}

const CHANGED = "The form changed since it was read. Read it again and make your change on that.";

/** A topic renamed since changes what an old text means, so the names are part of it. */
const revisionIn = (form: FormRow, books: Books) => revisionOf(textOf(form, books));

export async function formFiles(dbx: DbOrTx): Promise<Array<{ file: string; form: FormRow }>> {
  const rows = await dbx.select().from(forms).where(isNull(forms.archivedAt)).orderBy(asc(forms.createdAt), asc(forms.id));
  return namedAfter(rows).map(({ file }, i) => ({ file, form: rows[i]! }));
}

const formFileName = async (dbx: DbOrTx, id: string, otherwise: string) => (await formFiles(dbx)).find((f) => f.form.id === id)?.file ?? otherwise;

const stateOf = (form: FormRow) => (form.askedAt ? "waits for a person" : form.switchedOffAt ? "off" : unmade(form) ? "being made" : "on");

/** On the line of the part it is about when one part alone earns it. */
async function refusal(sentence: string, input: FormInput, base: FormRow | null, problems: (issues: readonly ValueIssue[]) => FileProblem[]): Promise<FileWrite> {
  const alone = base ?? ({ topicMode: "one", topicIds: [], fields: [], addressFields: [], allowedOrigins: [], afterKind: "message", afterUrl: null } as unknown as FormRow);
  for (const [part, path] of Object.entries(WRITTEN)) {
    const value = input[part as keyof FormInput];
    if (value === undefined) continue;
    // A topic is read with whether people choose, and a redirect with the sites it may lead to.
    const beside = part === "topicIds" ? { topicMode: input.topicMode } : part === "afterUrl" ? { afterKind: "redirect", allowedOrigins: input.allowedOrigins } : {};
    const read = await readChange(getDb(), alone, { [part]: value, ...beside });
    if (isRefused(read) && read.error === sentence) return refuseWrite("invalid", ...problems([{ path, message: sentence }]));
  }
  return refuseWrite("refused", sentence);
}

export const formsFolder: ToolFolder<McpCtx> = {
  path: "forms",
  ext: ".yaml",
  title: "Sign-up forms",
  readme: `# Sign-up forms

One file is what one sign-up form is for: \`/swift/forms/<name>.yaml\`, named after the form. Its questions, words and
look are not here: Pampas builds and shows every form, and the file's first lines name that form's own file in
\`/pampas/forms\`. Saving that one saves a draft there; \`pampas publish_form\` puts it live.

\`\`\`yaml
name: Trade newsletter
topic: Newsletter
tags: [trade]
allowed_sites:
  - https://www.example.com
address_fields:
  ref: Source
starts_as:
  title: News for the trade
  questions:
    - first_name
    - { attribute: Role, label: What do you do?, required: true }
\`\`\`

| | |
|---|---|
| \`name\` | what the team calls it; the file is named after it |
| \`topic\` | the one topic everyone joins, by name. Left out of a new form, the oldest |
| \`topics\` | instead of \`topic\`: the ones people choose among |
| \`tags\` | given to everyone who signs up |
| \`allowed_sites\` | the websites that may show the form in a frame |
| \`address_fields\` | \`parameter: field\`: a part of the page's address (\`?ref=spring\`) kept in a field of the person, when that is empty |
| \`post_signups_in\` | where each sign-up is posted: destinations by name (\`swift list_destinations\`). Adding one is a manager's, on the form's page while the hold is on |
| \`leave_out_people\` | \`true\`: those posts say how many signed up, never who |
| \`asks_ads\` | \`true\`: ask about ads beside a guide request that names this form |
| \`starts_as\` | what Pampas makes the form from: \`title\`, \`intro\`, \`button\`, \`questions\` (\`first_name\`, \`last_name\`, \`company\`, or an \`attribute\` of the person; at most 8, 3 of them attributes), \`consent\`, \`message\` (after signing up) or \`redirect\` (a page on an allowed site). Every line has a default |

- \`starts_as\` works until Pampas has made the form, which takes a moment. Then it leaves this file, and the form's own
  file is where those are changed. Name an attribute you want to ask for here: one added in Pampas later is not kept.
- **Saving takes effect at once, unless it waits for a person.** While the hold is on, a new form is made switched off
  and a change to what visitors meet waits on the form's page; the answer says which. \`swift list_waiting\` lists both.
- Take a line out to clear it. A form always has a name and a topic.
- Every sign-up is confirmed by email. \`swift list_forms\` gives each form's id, address and sign-ups,
  \`swift get_form_embed\` its frame, and \`swift archive_form\` closes one.
- Comments are not kept.
`,

  async list(_ctx, { cursor, query }) {
    const q = query?.toLowerCase() ?? "";
    const found = (await formFiles(getDb()))
      .filter(({ file, form }) => (!cursor || file > cursor) && (file.includes(q) || form.name.toLowerCase().includes(q)))
      .sort((a, b) => (a.file < b.file ? -1 : 1));
    const page = found.slice(0, FILE_LIST_MAX);
    const books = await booksOf(getDb());
    return {
      entries: page.map(({ file, form }) => ({ name: file, title: form.name, state: stateOf(form), updatedAt: form.updatedAt.toISOString(), revision: revisionIn(form, books(form)) })),
      nextCursor: found.length > page.length ? page.at(-1)!.file : null,
    };
  },

  async read(_ctx, name) {
    const db = getDb();
    const form = (await formFiles(db)).find((f) => f.file === name)?.form;
    if (!form) return null;
    const text = textOf(form, (await booksOf(db))(form));
    return { text, revision: revisionOf(text) };
  },

  async write(ctx, name, text, at) {
    const db = getDb();
    const files = await formFiles(db);
    const form = files.find((f) => f.file === name)?.form ?? null;
    const books = (await booksOf(db))(form);
    const revision = form && revisionIn(form, books);
    if (revision && text === textOf(form, books)) return { ok: true, name, revision, notes: [] };
    if (!form && at.revision !== null) return refuseWrite("conflict", "This form is no longer here: it was archived, or has another name now. List the folder.");
    if (at.revision !== revision) {
      return refuseWrite("conflict", at.revision === null ? "There is a form with this name already. Read it before writing it, or use another name." : CHANGED);
    }

    const yaml = parseYamlFile(text);
    if (!yaml.ok) return refuseWrite("invalid", ...yaml.problems);
    const read = FormFile.safeParse(yaml.value);
    if (!read.success) return refuseWrite("invalid", ...yaml.problems(shapeIssues(read.error)));
    const now = form && fileOf(form, books);
    const { input, issues } = changeOf(read.data, now, books, form?.kind ?? "growth");
    if (issues.length) return refuseWrite("invalid", ...yaml.problems(issues));

    if (!form) {
      const { name: called, notes } = newName(name, input.name, files.map(({ file, form: f }) => ({ id: f.id, title: f.name, file })));
      input.name = String(called);
      const slug = fileNameOf(String(called));
      if (files.some((f) => f.file === slug)) return refuseWrite("invalid", ...yaml.problems([{ path: ["name"], message: `A form is called "${String(called)}" already: /swift/forms/${slug}.yaml. Change that one, or use another name.` }]));
      const made = await createForm(db, ctx.user, input, { via: "tool" });
      if (isRefused(made)) return refusal(made.error, input, null, yaml.problems);
      const file = await formFileName(db, made.id, name);
      const open = availability(made, await confirmationProblem(db));
      return {
        ok: true, name: file, revision: revisionIn(made, (await booksOf(db))(made)),
        notes: [
          ...notes,
          ...(file === name ? [] : [`Its file is named after it: /swift/forms/${file}.yaml.`]),
          `Made; its form id is ${made.id} and its address ${shareOf(made).link}.`,
          ...(made.askedAt ? [`${FORM_ASK_COPY.waits} /forms/${made.id}`] : [open.pampas, open.confirmation_problem].filter((s) => s !== undefined)),
        ],
      };
    }

    if (form.kind === "pampas" && Object.keys(input).some((k) => WRITTEN[k as keyof FormInput]?.[0] === "starts_as" || k === "afterKind")) {
      return refuseWrite("invalid", ...yaml.problems([{ path: ["starts_as"], message: `This form takes the answers of a Pampas form${pampasFile(form) ? `, ${pampasFile(form)}` : ""}: its questions and words are changed there. Take starts_as out.` }]));
    }
    if (Object.keys(input).length === 0) return { ok: true, name, revision: revisionIn(form, books), notes: [] };
    const done = await updateForm(db, ctx.user, form.id, input, { via: "tool", ifUpdatedAt: form.updatedAt.toISOString() });
    if (isRefused(done)) {
      if (done.error === FORM_REFUSE.stale) return refuseWrite("conflict", CHANGED);
      const its = form.pampasForm && Object.keys(input).some((k) => WRITTEN[k as keyof FormInput]?.[0] === "starts_as" || k === "topicIds" || k === "topicMode" || k === "afterKind") ? pampasFile(form) : null;
      return refusal(its && done.error.startsWith("Pampas builds this form") ? `${done.error} As a file: ${its}.` : done.error, input, form, yaml.problems);
    }
    const after = (await getForm(db, form.id)) ?? done.form;
    const file = await formFileName(db, form.id, name);
    const held = done.waiting?.fields.map((f) => PART_WORDS[f.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()) as PublicFormPart]);
    return {
      ok: true, name: file, revision: revisionIn(after, (await booksOf(db))(after)),
      notes: [
        ...(file === name ? [] : [`Its file is named after it: /swift/forms/${file}.yaml.`]),
        ...(held ? [`Not changed yet, until a person releases it on /forms/${form.id}: ${held.join(", ")}.`] : []),
      ],
    };
  },
};
