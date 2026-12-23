import { pampasGrowthSignupSchema, type GrowthPampasForm, type GrowthPampasFormAnswer, pampasGrowthSurveyPairSchema, pampasGrowthSurveyResponseSchema, type PampasSurveyQuestion } from "@codefox/shared/contracts/pampas-growth.ts";
import { HEAD } from "@/lib/brand/head";
import type { Db } from "@/lib/db/client";
import { pampasSurveysList, receivePampasSurveyAnswer, receivePampasSurveyPair } from "@/lib/feedback/pampas-surveys";
import { isPracticePampasKey, practicePampasDir, PRACTICE_PAMPAS_ORIGIN } from "./pampas-link";
import { pampasForms, receivePampasSignup } from "./pampas";

/**
 * The practice Pampas (`PAMPAS_FAKE_DIR`) runs inside Growth's own process, so nothing leaves the box. Growth's own
 * Pampas doors still read the real secret only, so they answer 503 while the practice is on. A box with a real link
 * refuses the switch (`lib/config/env.ts`). A form paired with a practice form carries its key, so with the switch
 * off it takes nothing from a real Pampas.
 */

const fs = () => process.getBuiltinModule("node:fs");
const join = (...parts: string[]) => process.getBuiltinModule("node:path").join(...parts);

export { PRACTICE_PAMPAS_ORIGIN };

export interface PracticePampasForm {
  key: string;
  title: string;
  version: number;
  kind: "signup" | "survey";
  agreement?: string;
  questions?: PampasSurveyQuestion[];
}

export interface PracticePampasBook {
  /** By the Pampas form's key: the Growth form or survey it delivers to. */
  destinations: Record<string, { growthKey: string; kind: "signup" | "survey"; addedAt: string }>;
  /** By response id: what was delivered, and Growth's answer. */
  responses: Record<string, { form: string; at: string; status: number; answer: unknown }>;
  /** By the Growth form's key: the origins Growth said may frame its form (`setPampasOrigins`). */
  origins?: Record<string, string[]>;
}

export const practicePampasAddress = (key: string): string => `${PRACTICE_PAMPAS_ORIGIN}/f/${key}`;

export function readPracticePampasForms(dir: string): PracticePampasForm[] {
  const file = join(dir, "forms.json");
  return fs().existsSync(file) ? (JSON.parse(fs().readFileSync(file, "utf8")) as PracticePampasForm[]) : [];
}

export function writePracticePampasForms(dir: string, forms: PracticePampasForm[]): void {
  if (forms.some((f) => !isPracticePampasKey(f.key))) throw new Error("A practice Pampas form's key starts pf_practice_.");
  fs().mkdirSync(dir, { recursive: true });
  fs().writeFileSync(join(dir, "forms.json"), JSON.stringify(forms));
}

export function readPracticePampasBook(dir: string): PracticePampasBook {
  const file = join(dir, "book.json");
  const empty: PracticePampasBook = { destinations: {}, responses: {} };
  return fs().existsSync(file) ? { ...empty, ...(JSON.parse(fs().readFileSync(file, "utf8")) as Partial<PracticePampasBook>) } : empty;
}

function writeBook(dir: string, book: PracticePampasBook): void {
  fs().mkdirSync(dir, { recursive: true });
  const part = join(dir, `book.json.${process.pid}.part`);
  fs().writeFileSync(part, JSON.stringify(book));
  fs().renameSync(part, join(dir, "book.json"));
}

const formOf = (dir: string, key: string) => readPracticePampasForms(dir).find((f) => f.key === key) ?? null;

function practiceOn(): string | { error: string } {
  return practicePampasDir() ?? { error: PRACTICE_PAMPAS_WORDS.off };
}

export async function addPracticeDestination(db: Db, formKey: string, growthKey: string, now: Date = new Date()): Promise<{ ok: true } | { error: string }> {
  const dir = practiceOn();
  if (typeof dir !== "string") return dir;
  const form = formOf(dir, formKey);
  if (!form) return { error: `The practice Pampas has no form ${formKey}.` };
  const offered = form.kind === "signup" ? (await pampasForms(db)).forms.map((f) => ({ key: f.key, paired: f.paired_with })) : (await pampasSurveysList(db)).surveys.map((s) => ({ key: s.key, paired: s.paired_with }));
  const pick = offered.find((o) => o.key === growthKey);
  if (!pick) return { error: `${HEAD.name} does not offer that form here.` };
  if (pick.paired && pick.paired !== form.key) return { error: `That ${HEAD.name} form takes another Pampas form's responses.` };
  if (form.kind === "survey") {
    const body = pampasGrowthSurveyPairSchema.parse({ v: 1, growth_survey_key: growthKey, pampas_form: { key: form.key, title: form.title, version: form.version, address: practicePampasAddress(form.key) }, questions: form.questions ?? [] });
    const answer = await receivePampasSurveyPair(db, JSON.stringify(body), now);
    if (answer.status !== 200) return { error: answer.body.message };
  }
  const book = readPracticePampasBook(dir);
  book.destinations[form.key] = { growthKey, kind: form.kind, addedAt: now.toISOString() };
  writeBook(dir, book);
  return { ok: true };
}

export const practiceKeyFor = (growthKey: string): string => `pf_practice_${growthKey}`;

export function practicePampasMake(dir: string, body: GrowthPampasForm): GrowthPampasFormAnswer {
  const key = practiceKeyFor(body.growth_form_key);
  const made = formOf(dir, key);
  const form: PracticePampasForm = made ?? { key, title: body.title, version: 1, kind: "signup", agreement: body.consent_wording };
  if (!made) {
    writePracticePampasForms(dir, [...readPracticePampasForms(dir), form]);
    const book = readPracticePampasBook(dir);
    book.destinations[key] = { growthKey: body.growth_form_key, kind: "signup", addedAt: new Date().toISOString() };
    writeBook(dir, book);
  }
  return { pampas_form: { key, title: form.title, version: form.version }, address: practicePampasAddress(key), edit_address: `${PRACTICE_PAMPAS_ORIGIN}/forms/${key}`, made: !made };
}

export function practicePampasOrigins(dir: string, growthKey: string, origins: string[]): void {
  const book = readPracticePampasBook(dir);
  book.origins = { ...book.origins, [growthKey]: origins };
  writeBook(dir, book);
}

export interface PracticePampasResponse {
  n: number;
  at: Date;
  email?: string;
  agreed?: boolean;
  firstName?: string;
  lastName?: string;
  company?: string;
  emailProven?: string | null;
  emailTyped?: string | null;
  hidden?: { gk?: string; gw?: string };
  answers?: Array<{ key: string; value: string | number | boolean | string[] | null }>;
  context?: string;
  attributes?: Record<string, string>;
  topicIds?: string[];
  utm?: Record<string, string>;
}

export const practiceResponseId = (formKey: string, n: number): string => `rsp_practice_${formKey.replace(/^pf_practice_/, "")}_${n}`;

export async function practicePampasRespond(db: Db, formKey: string, r: PracticePampasResponse, now: Date = new Date()): Promise<{ status: number; answer: unknown } | { error: string }> {
  const dir = practiceOn();
  if (typeof dir !== "string") return dir;
  const form = formOf(dir, formKey);
  const dest = readPracticePampasBook(dir).destinations[formKey];
  if (!form || !dest) return { error: `The practice Pampas form ${formKey} has no ${HEAD.name} destination.` };
  const responseId = practiceResponseId(form.key, r.n);
  const pampasForm = { key: form.key, title: form.title, version: form.version };
  let got: { status: number; body: unknown };
  if (form.kind === "signup") {
    const body = pampasGrowthSignupSchema.parse({
      v: 1,
      growth_form_key: dest.growthKey,
      response_id: responseId,
      submitted_at: r.at.toISOString(),
      email: r.email,
      agreed: r.agreed ?? false,
      wording: form.agreement ?? "",
      answers: { ...(r.firstName ? { first_name: r.firstName } : {}), ...(r.lastName ? { last_name: r.lastName } : {}), ...(r.company ? { company: r.company } : {}) },
      pampas_form: pampasForm,
      ...(r.context ? { context: r.context } : {}),
      ...(r.attributes ? { attributes: r.attributes } : {}),
      ...(r.topicIds ? { topic_ids: r.topicIds } : {}),
      ...(r.utm ? { utm: r.utm } : {}),
    });
    got = await receivePampasSignup(db, JSON.stringify(body), now);
  } else {
    const body = pampasGrowthSurveyResponseSchema.parse({
      v: 1,
      growth_survey_key: dest.growthKey,
      response_id: responseId,
      submitted_at: r.at.toISOString(),
      pampas_form: pampasForm,
      email_proven: r.emailProven ?? null,
      email_typed: r.emailTyped ?? null,
      hidden: r.hidden ?? {},
      answers: r.answers ?? [],
    });
    got = await receivePampasSurveyAnswer(db, JSON.stringify(body), now);
  }
  const book = readPracticePampasBook(dir);
  book.responses[responseId] = { form: form.key, at: r.at.toISOString(), status: got.status, answer: got.body };
  writeBook(dir, book);
  return { status: got.status, answer: got.body };
}

export const PRACTICE_PAMPAS_WORDS = {
  off: "The practice Pampas is not on here.",
  chip: "Practice",
  linked: "Linked to the practice Pampas of this demo, kept inside this app: its forms and responses are made up, and nothing is sent to any other server.",
  paired: "Paired with a form of the practice Pampas of this demo: its responses are made up, and it opens nowhere.",
  pairedOff: "Paired with a form of the practice Pampas of a demo, which is not on here: it takes nothing from this Pampas, whose forms are others.",
};

export function practicePairWords(key: string | null | undefined): { title: string; words: string } | null {
  const on = practicePampasDir() !== null;
  if (isPracticePampasKey(key)) return on ? { title: "Practice Pampas", words: PRACTICE_PAMPAS_WORDS.paired } : { title: "A practice Pampas form", words: PRACTICE_PAMPAS_WORDS.pairedOff };
  return on ? { title: "Practice Pampas", words: PRACTICE_PAMPAS_WORDS.linked } : null;
}
