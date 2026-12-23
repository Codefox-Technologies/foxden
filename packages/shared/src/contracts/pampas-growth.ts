import { z } from "zod/v4";
import { boundedArray } from "../validation/bounded-array-v4.ts";
import { codeShapedId } from "./events.ts";
import { signBody, verifySignature } from "./hmac.ts";

/**
 * Pampas and Growth: a Pampas form as a source of subscribers. A Pampas destination of type Growth hands each
 * submission (not test mode, not spam) to Growth, which records a sign-up with the exact words the person agreed to and,
 * when its form confirms, its own confirmation by email.
 *
 * Asked by Pampas' server, never a browser:
 *
 * - **A sign-up** (`sign_up.take`): one response. Growth refuses it unless `agreed` is true and `wording`
 *   says what was agreed to (422: Pampas marks the delivery dead, never retried), answers 404 for a form key it does not
 *   have and 410 for an archived form, and records one response once (`response_id`): a repeat answers `repeat: true`.
 *   One Growth form takes one Pampas form's responses: the first Pampas form to deliver to it is its pair, and a
 *   delivery from any other is refused (422 `paired_elsewhere`). A sign-up meets Growth's own guards, as one through
 *   any other door does: it always confirms by email, and while Growth cannot send that email now (no mail service,
 *   or a burst switched the form's captcha on) the delivery waits (503 `not_now`, retried).
 * - **Growth's forms of kind pampas** (`sign_up.forms`): what the destination's dialog offers, each with the Pampas form it is paired with (`paired_with`), or null before its first delivery.
 *
 * One secret per pair, `GROWTH_PAMPAS_SECRET`, through the suite door (`../suite/door.ts`).
 * Everything is off until both ends hold it.
 */

/** The most forms one answer lists. */
export const PAMPAS_GROWTH_MAX_FORMS = 200;
/** The most fields a sign-up form asks beyond the address. */
export const PAMPAS_GROWTH_MAX_FIELDS = 8;

const formKey = z.string().regex(/^[a-z0-9]{6,20}$/);
const answer = z.string().max(200);
/** A Growth contact field a form may ask for beyond the names and company: `attr:<key>`. */
const attributeKey = z.string().regex(/^attr:[a-z][a-z0-9_]{0,59}$/);
const signupField = z.union([z.enum(["first_name", "last_name", "company"]), attributeKey]);
/** Growth's own id for one showing of a form: which page, post, site or referral it was. Opaque to Pampas. */
const contextId = z.string().regex(/^[A-Za-z0-9]{22}$/);
const httpsOrigin = z.string().max(300).refine((v) => {
  try {
    const u = new URL(v);
    return u.origin === v && (u.protocol === "https:" || u.hostname === "localhost" || u.hostname.endsWith(".localhost"));
  } catch {
    return false;
  }
}, "origin_expected");

export const pampasGrowthSignupSchema = z
  .object({
    v: z.literal(1),
    /** The Growth form (kind pampas) the destination names. */
    growth_form_key: formKey,
    /** Pampas' response id: a sign-up is recorded once per response. */
    response_id: codeShapedId(120),
    submitted_at: z.string().datetime(),
    email: z.string().trim().toLowerCase().email().max(320),
    /** The yes/no agreement field's answer: only true is a sign-up. */
    agreed: z.boolean(),
    /** That field's label as the person saw it, from the response's pinned form version: the words they agreed to. */
    wording: z.string().max(2000),
    answers: z.object({ first_name: answer.optional(), last_name: answer.optional(), company: answer.optional() }).strict(),
    pampas_form: z.object({ key: z.string().min(1).max(64), title: z.string().max(200), version: z.number().int().min(1) }).strict(),
    /**
     * The four below are optional and sent only when there is something to say, so a Pampas and a Growth of different
     * ages still agree. `context`: the id inside the context token Growth put in the form's address, once Pampas has
     * checked its signature.
     */
    context: contextId.optional(),
    /** Answers to the attribute fields, by `attr:<key>`. */
    attributes: z.record(attributeKey, answer).refine((v) => Object.keys(v).length <= PAMPAS_GROWTH_MAX_FIELDS).optional(),
    /** The topics the person ticked, on a form that lets them choose. */
    topic_ids: boundedArray(codeShapedId(120), 50).optional(),
    /** The page address's campaign tags. The visitor can edit them: a claim, never a proof. */
    utm: z.object({ utm_source: answer.optional(), utm_medium: answer.optional(), utm_campaign: answer.optional(), utm_content: answer.optional(), utm_term: answer.optional() }).strict().optional(),
  })
  .strict();
export const pampasGrowthSignupAnswerSchema = z
  .object({
    state: z.literal("done"),
    /** Growth sends its own confirmation email before anything is sent to the person. */
    confirm: z.boolean(),
    /** This response was recorded already: nothing changed. */
    repeat: z.boolean(),
  })
  .strict();
export type PampasGrowthSignupAnswer = z.infer<typeof pampasGrowthSignupAnswerSchema>;

export const pampasGrowthFormsAnswerSchema = z
  .object({
    forms: boundedArray(
      z
        .object({
          key: formKey,
          name: z.string().min(1).max(120),
          /** The topics a sign-up joins, by name. */
          topics: boundedArray(z.string().min(1).max(120), 50),
          confirm: z.boolean(),
          /** The key of the Pampas form whose responses it takes, or null until one delivers: only that one may. */
          paired_with: z.string().min(1).max(64).nullable(),
        })
        .strict(),
      PAMPAS_GROWTH_MAX_FORMS,
    ),
  })
  .strict();
export type PampasGrowthFormsAnswer = z.infer<typeof pampasGrowthFormsAnswerSchema>;

/**
 * What Growth answers when it does not take a delivery, by status: 404 unknown form, 410 archived, 422 not agreed (or
 * no wording, or paired with another Pampas form), 503 not now (retried).
 */
export const pampasGrowthRefusalSchema = z
  .object({ error: z.enum(["unknown_form", "archived_form", "not_agreed", "no_wording", "bad_request", "paired_elsewhere", "not_now"]), message: z.string().max(300) })
  .strict();
export type PampasGrowthRefusal = z.infer<typeof pampasGrowthRefusalSchema>;

// ---- Growth shows and makes Pampas forms ---------------------------------------------------------------------------------

/**
 * Pampas builds and serves every sign-up form; Growth shows it on its pages, posts and sites, in a frame, and records
 * the subscription. Two things make that work.
 *
 * **The context token** (`GROWTH_CONTEXT_PARAM` in the frame's address): minted by Growth's server for one showing of
 * one form. It names Growth's own record of the showing (page, post, site, referral, known person) and the fields
 * Growth already has an answer to, which Pampas then leaves out. Signed with the pair secret, bound to one Pampas form
 * and to an expiry, so a visitor cannot make one, move it to another form, or skip a required field of their choosing.
 * It holds no personal data. An absent or bad token is no error: the form shows whole, and the sign-up has no context.
 *
 * **The other way** (`form.make`, `form.origins`), asked by Growth's server: make the Pampas form for a Growth form (once per
 * `growth_form_key`: a repeat answers the form already made, unchanged), and say which origins may frame it.
 */
export const GROWTH_CONTEXT_PARAM = "gc";
/** How long a showing's token is good for: a page left open overnight still signs its reader up. */
export const GROWTH_CONTEXT_TTL_SECONDS = 24 * 60 * 60;

export const growthContextSchema = z
  .object({
    v: z.literal(1),
    id: contextId,
    /** The Pampas form it is for. */
    form: z.string().min(1).max(64),
    /** Fields to leave out. Never the address or the agreement: the schema has no name for either. */
    skip: boundedArray(signupField, PAMPAS_GROWTH_MAX_FIELDS),
    /** Epoch seconds. */
    exp: z.number().int().positive(),
  })
  .strict();
export type GrowthContext = z.infer<typeof growthContextSchema>;

/** Keeps this signature apart from every request signature made with the same secret. */
const contextPayload = (encoded: string): string => `pampas-growth-context.${encoded}`;

export function signGrowthContext(context: GrowthContext, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(growthContextSchema.parse(context)), "utf8").toString("base64url");
  return `${encoded}.${signBody(contextPayload(encoded), secret).slice("sha256=".length)}`;
}

/** The context a token carries for this form, or null for any reason at all. */
export function readGrowthContext(token: string | null | undefined, opts: { form: string; secret: string; now?: Date }): GrowthContext | null {
  if (!token || token.length > 2000) return null;
  const [encoded, mac, extra] = token.split(".");
  if (!encoded || !mac || extra !== undefined) return null;
  if (!verifySignature(contextPayload(encoded), opts.secret, `sha256=${mac}`)) return null;
  try {
    const read = growthContextSchema.safeParse(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")));
    if (!read.success || read.data.form !== opts.form) return null;
    return read.data.exp > Math.floor((opts.now ?? new Date()).getTime() / 1000) ? read.data : null;
  } catch {
    return null;
  }
}

/** The most origins one form may be framed on for Growth. */
export const GROWTH_PAMPAS_MAX_ORIGINS = 100;

export const growthPampasFormSchema = z
  .object({
    v: z.literal(1),
    growth_form_key: formKey,
    name: z.string().trim().min(1).max(120),
    title: z.string().trim().min(1).max(200),
    intro: z.string().max(1000),
    button_label: z.string().trim().min(1).max(60),
    /** The agreement's words, exactly as they will be kept as evidence. */
    consent_wording: z.string().trim().min(1).max(2000),
    fields: boundedArray(z.object({ field: signupField, label: z.string().trim().min(1).max(200), required: z.boolean() }).strict(), PAMPAS_GROWTH_MAX_FIELDS),
    /** The topics to choose from; none when everyone joins the form's own. */
    topics: boundedArray(z.object({ id: codeShapedId(120), name: z.string().min(1).max(120) }).strict(), 50),
    after_message: z.string().max(1000),
    after_url: z.string().url().max(2000).startsWith("https://").nullable(),
  })
  .strict();
export type GrowthPampasForm = z.infer<typeof growthPampasFormSchema>;

export const growthPampasFormAnswerSchema = z
  .object({
    pampas_form: z.object({ key: z.string().min(1).max(64), title: z.string().max(200), version: z.number().int().min(1) }).strict(),
    /** `<Pampas origin>/f/<key>`, and where a person edits it. */
    address: z.string().url().max(2000),
    edit_address: z.string().url().max(2000),
    /** False: this Growth form's Pampas form was there already, and nothing about it changed. */
    made: z.boolean(),
  })
  .strict();
export type GrowthPampasFormAnswer = z.infer<typeof growthPampasFormAnswerSchema>;

/** The whole list, each time: Pampas keeps it apart from the origins a person set on the form, and never touches those. */
export const growthPampasOriginsSchema = z.object({ v: z.literal(1), growth_form_key: formKey, origins: boundedArray(httpsOrigin, GROWTH_PAMPAS_MAX_ORIGINS) }).strict();
export const growthPampasOriginsAnswerSchema = z.object({ state: z.literal("done") }).strict();

export const growthPampasRefusalSchema = z.object({ error: z.enum(["not_linked", "bad_signature", "bad_request", "unknown_form", "too_many"]), message: z.string().max(300) }).strict();
export type GrowthPampasRefusal = z.infer<typeof growthPampasRefusalSchema>;

/**
 * What a framed form tells the page around it, by `postMessage`: its height, and that it was sent. Nothing about the
 * person or their answers. The page checks the event's origin is Pampas' and its source is that frame; the form acts on
 * no message from the page.
 */
export const pampasFrameMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("pampas:height"), v: z.literal(1), form: z.string().min(1).max(64), height: z.number().int().min(0).max(20_000) }).strict(),
  z.object({ type: z.literal("pampas:submitted"), v: z.literal(1), form: z.string().min(1).max(64) }).strict(),
]);
export type PampasFrameMessage = z.infer<typeof pampasFrameMessageSchema>;

// ---- a Pampas form as a longer Growth survey (Growth's round B, surveys and site capture) -------------------------------

/** The most questions one pair names, and answers one response carries. */
export const PAMPAS_GROWTH_MAX_QUESTIONS = 100;

/** Pampas' question types a survey answer may carry: never a file upload, a signature, a statement or a section. */
export const PAMPAS_SURVEY_QUESTION_TYPES = [
  "short_text",
  "long_text",
  "email",
  "phone",
  "url",
  "number",
  "select",
  "multi_select",
  "yes_no",
  "picture_choice",
  "date",
  "rating",
  "opinion_scale",
  "ranking",
  "matrix",
  "address",
] as const;
export type PampasSurveyQuestionType = (typeof PAMPAS_SURVEY_QUESTION_TYPES)[number];

const questionKey = z.string().min(1).max(64).regex(/^[a-z][a-z0-9_]*$/);
const pampasFormRef = z.object({ key: z.string().min(1).max(64), title: z.string().max(200), version: z.number().int().min(1) }).strict();

export const pampasSurveyQuestionSchema = z
  .object({
    key: questionKey,
    type: z.enum(PAMPAS_SURVEY_QUESTION_TYPES),
    label: z.string().max(300),
    options: boundedArray(z.object({ id: z.string().min(1).max(64), label: z.string().max(300) }).strict(), 50).optional(),
    scale: z.object({ min: z.number().int().min(-100).max(100), max: z.number().int().min(-100).max(100) }).strict().optional(),
  })
  .strict();
export type PampasSurveyQuestion = z.infer<typeof pampasSurveyQuestionSchema>;

export const pampasGrowthSurveysAnswerSchema = z
  .object({
    surveys: boundedArray(z.object({ key: formKey, name: z.string().min(1).max(120), paired_with: z.string().min(1).max(64).nullable() }).strict(), PAMPAS_GROWTH_MAX_FORMS),
  })
  .strict();
export type PampasGrowthSurveysAnswer = z.infer<typeof pampasGrowthSurveysAnswerSchema>;

export const pampasGrowthSurveyPairSchema = z
  .object({
    v: z.literal(1),
    growth_survey_key: formKey,
    /** The form, its published version, and its hosted address (`<Pampas origin>/f/<key>`). */
    pampas_form: pampasFormRef.extend({ address: z.string().url().max(2000) }).strict(),
    questions: boundedArray(pampasSurveyQuestionSchema, PAMPAS_GROWTH_MAX_QUESTIONS),
  })
  .strict();
export const pampasGrowthSurveyPairAnswerSchema = z.object({ state: z.literal("paired"), survey_name: z.string().min(1).max(120) }).strict();
export type PampasGrowthSurveyPairAnswer = z.infer<typeof pampasGrowthSurveyPairAnswerSchema>;

/** One answer's value: words (cut at 2,000 by Pampas), a number, yes or no, option ids, or nothing. */
export const pampasSurveyValueSchema = z.union([z.string().max(2000), z.number().finite(), z.boolean(), boundedArray(z.string().min(1).max(64), 50), z.null()]);

export const pampasGrowthSurveyResponseSchema = z
  .object({
    v: z.literal(1),
    growth_survey_key: formKey,
    response_id: codeShapedId(120),
    submitted_at: z.string().datetime(),
    pampas_form: pampasFormRef,
    /** The address Pampas proved by a one-time code, or null. */
    email_proven: z.string().trim().toLowerCase().email().max(320).nullable(),
    /** An address typed and not proven: never a proof, never kept by Growth. */
    email_typed: z.string().trim().toLowerCase().email().max(320).nullable(),
    /** The reserved hidden keys Pampas passes through: Growth's email link handle, and the site survey it came from. */
    hidden: z.object({ gk: z.string().regex(/^[A-Za-z0-9]{22}$/).optional(), gw: formKey.optional() }).strict(),
    answers: boundedArray(z.object({ key: questionKey, value: pampasSurveyValueSchema }).strict(), PAMPAS_GROWTH_MAX_QUESTIONS),
  })
  .strict();
export const pampasGrowthSurveyResponseAnswerSchema = z.object({ state: z.literal("done"), joined: z.boolean(), repeat: z.boolean() }).strict();
export type PampasGrowthSurveyResponseAnswer = z.infer<typeof pampasGrowthSurveyResponseAnswerSchema>;

/** What Growth answers when it does not take a pair or a response: 404 unknown survey, 410 archived, 422 as named. */
export const pampasGrowthSurveyRefusalSchema = z.object({ error: z.enum(["unknown_survey", "archived_survey", "paired_elsewhere", "bad_request"]), message: z.string().max(300) }).strict();
export type PampasGrowthSurveyRefusal = z.infer<typeof pampasGrowthSurveyRefusalSchema>;
