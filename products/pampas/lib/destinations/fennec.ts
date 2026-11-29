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
 * The fennec destination (spec §14): a response rendered as Fennec's
 * website-lead shape and POSTed to the paired instance's
 * `/api/webhooks/website`, signed over the raw body with the pairing
 * secret (the `den` profile — exactly what Fennec's receiver verifies).
 *
 * Fennec validates NOTHING at ingest: the receiver answers 202 for any
 * signed body and parses it later in an async worker, where an invalid
 * lead fails silently on Fennec's side. The clamps in renderFennecLead
 * are therefore the ONLY net — every field must leave here already
 * conforming to Fennec's websiteLeadSchema. The rendered lead is pinned
 * to the shared golden fixture (fennec-website-lead.json), which Fennec's
 * own test suite parses with that schema; the contract crosses the
 * product boundary as data, never as a cross-product import.
 */

/** Terminal: no retry can conjure a respondent address (ruling 11). */
export class FennecNoEmail extends Error {}

/**
 * Every lead field a mapping may bind to a fieldKey, with Fennec's schema maxes.
 *
 * These clamps are the ONLY validation on this wire. Fennec answers 202 to any
 * signed body and parses later, in a worker, where a lead that fails its schema
 * fails where nobody is looking — so a field that leaves here one character over
 * its max is a referral that silently never arrives. `email` is absent on
 * purpose: it is gated by `isBareAddrSpec` instead, which is stricter.
 */
const CLAMPS = {
  name: 200,
  company: 200,
  phone: 40,
  website: 400,
  message: 10_000,
  // The partner-referral shape (Fennec's websiteLeadSchema, extended). Each one
  // is a column Fennec already has and which used to arrive as a `Label: value`
  // line inside `message` — unreadable by a report and invisible to every play
  // that groups by it.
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

/**
 * Under the source line of a test-mode response's lead or note. Test responses
 * still reach Fennec (the preview proves the destination), so the lead says it
 * is one; there is no field for it on Fennec's wire.
 */
export const TEST_MODE_LINE = "TEST: this came from a test-mode response, not a real enquiry.";

export type FennecResponseContext =Pick<DeliveryContext, "form" | "definition" | "response" | "answers">;

/**
 * Render one lead — `JSON.stringify` exactly ONCE with the fixed key order
 * `name, email, company, phone, website, language, message, submittedAt`,
 * so the body hash (and the signature over it) is stable across renders.
 * After `submittedAt` come `submissionToken`, `firstName`, `lastName`, the
 * extended keys, and last `pampasResponseId` (submit only), which Fennec's
 * find page uses to open the lead this response became. Fennec's website
 * schema is not strict, so an older Fennec drops the key.
 *
 * `email` = the OTP-proven inbox when one exists, else the mapped answer;
 * either way it must be a bare addr-spec or the lead is unsendable
 * (FennecNoEmail — terminal). `name` falls back to the email. `language`
 * rides only when the mapped answer is exactly one of Fennec's enum;
 * empty optional keys are omitted entirely — Fennec rejects `null` for
 * `submittedAt`. The message carries the `source: pampas:<form-key>`
 * attribution header (there is no source field on the wire), then for a
 * submit the mapped message answer plus every unmapped visible answer as
 * `Label: value` lines. `response.deleted` carries name + email + the
 * fixed erasure note ONLY (rulings 12/13 + §10's erasure direction:
 * identity rides so Fennec can fold onto the lead, content does not —
 * Fennec folds by email; name is schema-required).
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
  const email = ctx.response.verifiedEmail ?? mapped("email");
  if (!email || !isBareAddrSpec(email)) throw new FennecNoEmail("no usable respondent email");

  // `name` is Fennec's required field and stays the JOINED pair, so the eight-key
  // shape and Fennec's schema are both untouched. A form with its own first-name
  // and surname boxes composes it here rather than asking an author to map a
  // third field that says the same thing — which is a trap: mapping `name` to
  // the first-name field is the obvious thing to do and silently ships a lead
  // whose full name is "Thabo".
  const firstName = mapped("firstName")?.slice(0, CLAMPS.firstName);
  const lastName = mapped("lastName")?.slice(0, CLAMPS.lastName);
  const joined = [firstName, lastName].filter(Boolean).join(" ").trim();
  const name = (joined || mapped("name") || email).slice(0, CLAMPS.name);
  const lines = [`source: pampas:${ctx.form.key}`, ...(ctx.response.testMode ? [TEST_MODE_LINE] : []), ""];

  if (event === "response.deleted") {
    // Ruling (§10 erasure direction): the deletion note carries the fold
    // identity ONLY — name + email + the note. Everything else is content
    // and must not be re-transmitted at the moment of erasure.
    lines.push(`This submission was deleted in Pampas (response ${ctx.response.id}). Treat this as the erasure signal for their data.`);
    return JSON.stringify({ name, email, message: lines.join("\n").slice(0, CLAMPS.message) });
  }

  const company = mapped("company")?.slice(0, CLAMPS.company);
  const phone = mapped("phone")?.slice(0, CLAMPS.phone);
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

  // The extended shape. Every one of these is optional on Fennec's side and
  // omitted entirely when the form does not map it, so a contact form that binds
  // only the original seven renders byte-for-byte what it rendered before.
  //
  // Position is part of the contract: the body is stringified exactly ONCE and
  // the signature is computed over those bytes, so these go after `submittedAt`
  // and stay there. Re-ordering them is a signature that does not verify.
  const extended = (["jobTitle", "linkedinUrl", "hqPhone", "vertical", "companySize", "location"] as const)
    .reduce<Record<string, string>>((acc, key) => {
      const value = mapped(key)?.slice(0, CLAMPS[key]);
      if (value) acc[key] = value;
      return acc;
    }, {});

  // The partner-intake token (Fennec Phase 3, S-3). It is a HIDDEN FIELD, not an
  // answer, so it comes off `response.hidden` rather than off the mapping — and
  // it has to be carried explicitly, because this renderer reads answers and
  // nothing else. Without this line a signed-in partner's referral arrives with
  // no token at all, which Fennec reads as "no claim" and files uncredited: the
  // whole feature, silently doing nothing.
  //
  // Fennec verifies it at the door and never stores it. Pampas cannot mint it,
  // cannot check it, and does not need to.
  const submissionToken =
    typeof hidden.submission_token === "string" && hidden.submission_token
      ? hidden.submission_token.slice(0, CLAMPS.submissionToken)
      : undefined;

  return JSON.stringify({
    name,
    email,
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
    email: string;
  };
  const footer = `Originating response: ${ctx.response.id}`;
  const withoutFooter = note.endsWith(footer) ? note.slice(0, -footer.length).trimEnd() : note;
  const attributed = `source: pampas:${ctx.form.key}\n${ctx.response.testMode ? `${TEST_MODE_LINE}\n` : ""}\n${withoutFooter}`;
  const room = Math.max(0, CLAMPS.message - footer.length - 2);
  const message = `${attributed.slice(0, room).trimEnd()}\n\n${footer}`;
  return JSON.stringify({ name: identity.name, email: identity.email, message });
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
 * Deliver one lead to the paired Fennec. A missing pairing throws plain —
 * retryable, the operator may pair mid-backoff. A FennecNoEmail from the
 * render propagates for deliver.ts's case to terminal-skip. 2xx (Fennec
 * answers 202 for fresh AND replayed bodies) stamps the pairing's
 * last_ok_at and delivers; anything else throws DeliveryHttpError so the
 * job rides Corsac's backoff. The secret is decrypted here and never
 * logged or echoed.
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
