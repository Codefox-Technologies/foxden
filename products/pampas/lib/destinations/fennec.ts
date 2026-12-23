import { placeName } from "@codefox/shared/apps/places.ts";
import { SIGNATURE_HEADER, signBody } from "@codefox/shared/contracts/hmac.ts";
import { decryptSecret } from "@/lib/crypto/secretbox";
import type { DestinationConfig } from "@/lib/db/schema";
import type { AnswerLine } from "@/lib/email/templates";
import { isBareAddrSpec } from "./auto-reply";
import type { DeliveryContext } from "./deliver";
import { redactRequestHeaders, scrubResponseBody } from "./envelope";
import { pinnedPost, resolveOutboundUrl } from "./outbound";
import { getPairing, markPairingOk } from "./pairing";
import { type AttemptDetail, DeliveryHttpError, type WebhookOutcome } from "./webhook";

/**
 * Fennec validates nothing at ingest: it answers 202 to any signed body and parses it later, where an invalid lead
 * fails silently. So the clamps in renderFennecLead are the only net.
 */

/** Terminal: no retry can conjure an email or a phone number the respondent did not leave (ruling 11). */
export class FennecNoContact extends Error {}

/**
 * Fennec's schema maxes: a field one character over is a lead that silently never arrives. `email` is absent on
 * purpose: `isBareAddrSpec`, which is stricter, gates it.
 */
const CLAMPS = {
  name: 200,
  company: 200,
  phone: 40,
  website: 400,
  message: 10_000,
  firstName: 120,
  lastName: 120,
  jobTitle: 120,
  linkedinUrl: 300,
  hqPhone: 40,
  vertical: 120,
  companySize: 40,
  location: 200,
  // Fennec's own max for the intake token.
  submissionToken: 400,
} as const;

export const TEST_MODE_LINE = "TEST: this came from a test-mode response, not a real enquiry.";

/** Where a lead came from, as the person reading it in Customers sees it: the form's name, and its key to tell two apart. */
export function fromForm(form: { name: string; key: string }): string {
  return `From the form “${form.name}” (${form.key}) in ${placeName("pampas", "Pampas")}.`;
}

type FennecResponseContext = Pick<DeliveryContext, "form" | "definition" | "response" | "answers">;

export function leadContact(
  mapping: Record<string, string>,
  answers: ReadonlyArray<Pick<AnswerLine, "fieldKey" | "text" | "value">>,
  verifiedEmail: string | null,
): { email?: string; phone?: string } | null {
  const answered = (lead: "email" | "phone") => {
    const answer = mapping[lead] ? answers.find((a) => a.fieldKey === mapping[lead]) : undefined;
    return answer?.text ?? (typeof answer?.value === "string" ? answer.value : undefined);
  };
  const address = verifiedEmail ?? answered("email");
  const email = address && isBareAddrSpec(address) ? address : undefined;
  const phone = answered("phone")?.slice(0, CLAMPS.phone) || undefined;
  if (!email && (phone ?? "").replace(/\D/g, "").length < 6) return null;
  return { email, phone };
}

/**
 * `JSON.stringify` exactly once, with a fixed key order, so the signature over the body is stable. Empty optional
 * keys are omitted: Fennec rejects `null` for `submittedAt`.
 * `response.deleted` carries name, email (or phone) and the fixed erasure note only: identity, so Fennec can fold it
 * onto the lead, never content.
 */
export function renderFennecLead(
  ctx: FennecResponseContext,
  config: Extract<DestinationConfig, { type: "fennec" }>,
  event: "response.submitted" | "response.deleted",
  now: Date,
): string {
  void now; // interface parity with the other renderers — the lead carries no emit time
  const byKey = new Map(ctx.answers.map((a) => [a.fieldKey, a]));
  const answerText = (a: AnswerLine | undefined): string | undefined => {
    const t = a?.text ?? (typeof a?.value === "string" ? a.value : undefined);
    return t ? t : undefined; // empty string counts as absent
  };
  const mapped = (lead: string): string | undefined => {
    const key = config.mapping[lead];
    return key ? answerText(byKey.get(key)) : undefined;
  };

  const hidden = (ctx.response.hidden ?? {}) as Record<string, unknown>;
  const contact = leadContact(config.mapping, ctx.answers, ctx.response.verifiedEmail);
  if (!contact) throw new FennecNoContact("no usable respondent email or phone number");
  const { email, phone } = contact;

  // Mapping `name` to the first-name field would silently ship a lead whose full name is "Thabo", so it
  // is composed here.
  const firstName = mapped("firstName")?.slice(0, CLAMPS.firstName);
  const lastName = mapped("lastName")?.slice(0, CLAMPS.lastName);
  const joined = [firstName, lastName].filter(Boolean).join(" ").trim();
  const name = (joined || mapped("name") || email || phone || "").slice(0, CLAMPS.name);
  const lines = [fromForm(ctx.form), ...(ctx.response.testMode ? [TEST_MODE_LINE] : []), ""];

  if (event === "response.deleted") {
    // Ruling (§10 erasure direction): the deletion note carries the fold
    // identity ONLY: name + email (or the phone it was filed by) + the note. Everything else is content
    // and must not be re-transmitted at the moment of erasure.
    lines.push(`This submission was deleted in Pampas (response ${ctx.response.id}). Treat this as the erasure signal for their data.`);
    return JSON.stringify({ name, ...(email ? { email } : { phone }), message: lines.join("\n").slice(0, CLAMPS.message) });
  }

  const company = mapped("company")?.slice(0, CLAMPS.company);
  const website = mapped("website")?.slice(0, CLAMPS.website);
  const lang = mapped("language");
  const language = lang === "ar" || lang === "fr" || lang === "en" ? lang : undefined;

  const messageAnswer = mapped("message");
  if (messageAnswer) lines.push(messageAnswer);
  const mappedKeys = new Set(Object.values(config.mapping));
  for (const field of ctx.definition.fields) {
    if (field.type === "statement" || field.type === "section" || mappedKeys.has(field.key)) continue;
    const text = answerText(byKey.get(field.key));
    if (text) lines.push(`${field.label}: ${text}`);
  }
  const message = lines.join("\n").slice(0, CLAMPS.message);
  const submittedAt = ctx.response.submittedAt?.toISOString();

  // Position is part of the contract: the signature is computed over the stringified bytes, so these go after
  // `submittedAt` and stay there.
  const extended = (["jobTitle", "linkedinUrl", "hqPhone", "vertical", "companySize", "location"] as const)
    .reduce<Record<string, string>>((acc, key) => {
      const value = mapped(key)?.slice(0, CLAMPS[key]);
      if (value) acc[key] = value;
      return acc;
    }, {});

  // A hidden field, not an answer, so it comes off `response.hidden`. Without it Fennec files a signed-in partner's
  // referral uncredited.
  const submissionToken =
    typeof hidden.submission_token === "string" && hidden.submission_token
      ? hidden.submission_token.slice(0, CLAMPS.submissionToken)
      : undefined;

  return JSON.stringify({
    name,
    ...(email ? { email } : {}),
    ...(company ? { company } : {}),
    ...(phone ? { phone } : {}),
    ...(website ? { website } : {}),
    ...(language ? { language } : {}),
    message,
    ...(submittedAt ? { submittedAt } : {}),
    ...(submissionToken ? { submissionToken } : {}),
    ...(firstName ? { firstName } : {}),
    ...(lastName ? { lastName } : {}),
    ...extended,
    pampasResponseId: ctx.response.id,
  });
}

export function renderFennecNote(
  ctx: FennecResponseContext,
  config: Extract<DestinationConfig, { type: "fennec" }>,
  note: string,
): string {
  const identity = JSON.parse(renderFennecLead(ctx, config, "response.submitted", new Date())) as {
    name: string;
    email?: string;
    phone?: string;
  };
  const footer = `Originating response: ${ctx.response.id}`;
  const withoutFooter = note.endsWith(footer) ? note.slice(0, -footer.length).trimEnd() : note;
  const attributed = `${fromForm(ctx.form)}\n${ctx.response.testMode ? `${TEST_MODE_LINE}\n` : ""}\n${withoutFooter}`;
  const room = Math.max(0, CLAMPS.message - footer.length - 2);
  const message = `${attributed.slice(0, room).trimEnd()}\n\n${footer}`;
  return JSON.stringify({ name: identity.name, ...(identity.email ? { email: identity.email } : { phone: identity.phone }), message });
}

async function postFennecBody(
  body: string,
  pairing: NonNullable<Awaited<ReturnType<typeof getPairing>>>,
  opts: {
    resolveUrl?: (u: string) => Promise<Array<{ address: string; family: number }>>;
    now?: Date;
    answers?: AnswerLine[];
  } = {},
): Promise<WebhookOutcome> {
  const url = new URL("/api/webhooks/website", pairing.baseUrl);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    [SIGNATURE_HEADER]: signBody(body, decryptSecret(pairing.secretEnc)),
  };
  const addrs = await (opts.resolveUrl ?? resolveOutboundUrl)(url.toString());
  const res = await pinnedPost({ url, address: addrs[0].address, headers, body });
  const detail: AttemptDetail = {
    statusCode: res.status,
    requestHeaders: redactRequestHeaders(headers),
    responseHeaders: res.headers,
    responseBody: scrubResponseBody(res.body, opts.answers ?? []),
  };
  if (res.status >= 200 && res.status < 300) {
    await markPairingOk("fennec", opts.now);
    return { outcome: "delivered", detail };
  }
  throw new DeliveryHttpError(detail, `fennec returned ${res.status}`);
}

/** Post a generated brief through Fennec's signed website-lead path; a matching open lead folds it into a note. */
export async function deliverFennecNote(
  ctx: FennecResponseContext,
  config: Extract<DestinationConfig, { type: "fennec" }>,
  note: string,
): Promise<WebhookOutcome> {
  const pairing = await getPairing("fennec");
  if (!pairing) throw new Error("fennec pairing missing");
  return postFennecBody(renderFennecNote(ctx, config, note), pairing, { answers: ctx.answers });
}

/**
 * A missing pairing throws plain, so it is retried: the operator may pair meanwhile. The secret is decrypted here and
 * never logged or echoed.
 */
export async function deliverFennec(
  ctx: DeliveryContext,
  config: Extract<DestinationConfig, { type: "fennec" }>,
  opts: { resolveUrl?: (u: string) => Promise<Array<{ address: string; family: number }>>; now?: Date } = {},
): Promise<WebhookOutcome> {
  const now = opts.now ?? new Date();
  const pairing = await getPairing("fennec");
  if (!pairing) throw new Error("fennec pairing missing");

  const event = ctx.delivery.event === "response.deleted" ? "response.deleted" : "response.submitted";
  const body = renderFennecLead(ctx, config, event, now);
  return postFennecBody(body, pairing, { ...opts, now, answers: ctx.answers });
}
