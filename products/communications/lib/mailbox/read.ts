import { looksLikeAllowedImage } from "@codefox/shared/contracts/bug-report.ts";
import { dkimVerify } from "mailauth/lib/dkim/verify.js";
import { type AddressObject, type Attachment, type ParsedMail, simpleParser } from "mailparser";
import { attachmentTypeSchema } from "@/lib/attachments/limits";
import { isOwnAddress } from "./config";

/** One mail as the conversation needs it. */
export type Mail = {
  /** Its Message-ID without the brackets, or null when it carries none. */
  mailId: string | null;
  /** The mails it answers, the nearest first. */
  answers: string[];
  /** Who to answer: the Reply-To when it names somebody else (a group or a contact form writes the From itself), else the From. */
  from: { address: string; name: string | null } | null;
  subject: string;
  body: string;
  /** A machine sent it (an out-of-office, a delivery report, a bulk mail): kept, never answered. */
  automatic: boolean;
  /** The sender's own domain signed this mail, all of it. Anything less is only what the mail says about itself. */
  verified: boolean;
  files: MailFile[];
};
export type MailFile = { filename: string; contentType: string; bytes: Buffer };

/** The resolver mailauth asks for the sender's key: `(name, "TXT")`, as `dns.promises.resolve`. */
export type Resolver = (name: string, type: string) => Promise<unknown>;

/** The sender's key could not be looked up just now: read the mail again in a while. */
export class LookupFailed extends Error {}

const BODY_MAX = 10_000;
const FILES_MAX = 50;
/** An image inside the text smaller than this is a signature's logo or a tracking pixel, not something they sent. */
const LOGO_BYTES = 8 * 1024;
/** Turning HTML into text holds up everything else in this process, for this much under a second. More, in all its parts, is a file. */
const HTML_MAX = 256 * 1024;
/** A line a mail program wrote is short. A longer one is not searched: the time that takes grows with its square. */
const LINE_MAX = 1_000;
const PARSE = { skipImageLinks: true, skipTextLinks: true, skipTextToHtml: true } as const;

// Postgres keeps no NUL, and a name or a subject is one line.
const text = (value: string) => value.replace(/\u0000/g, "");
const line = (value: string, max: number) => text(value).replace(/[\u0001-\u001f\u007f\s]+/g, " ").trim().slice(0, max);
const bare = (id: string | undefined): string | null => id?.replace(/[\u0000-\u001f\u007f]/g, "").trim().replace(/^<|>$/g, "").trim().slice(0, 998) || null;

/**
 * Reads a raw mail. `lookupsLeft` false means the last try: a key that still cannot be looked up is then no signature.
 */
export async function readMail(raw: Buffer, options: { resolver?: Resolver; lookupsLeft?: boolean } = {}): Promise<Mail> {
  let mail = await simpleParser(raw, { ...PARSE, skipHtmlToText: true });
  const html = mail.html || "";
  const htmlIsFile = html.length > HTML_MAX;
  if (html && !htmlIsFile) mail = await simpleParser(raw, PARSE);
  const writers = people(mail.from);
  const writer = writers[0] ?? null;
  const from = whoToAnswer(mail, writer);
  const references = typeof mail.references === "string" ? mail.references.split(/\s+/) : mail.references ?? [];
  const answers = [bare(mail.inReplyTo), ...references.map(bare).reverse()].filter((id): id is string => id !== null);
  const files = filesOf(mail);
  const whole = text(mail.text ?? "").replace(/\r\n?/g, "\n").trim();
  const inFile = htmlIsFile || (html !== "" && !whole);
  if (inFile) files.unshift({ filename: "message.html", contentType: "application/octet-stream", bytes: Buffer.from(html, "utf8") });
  let body = answers.length ? withoutQuoted(whole) : whole;
  if (body.length > BODY_MAX) {
    files.unshift({ filename: "whole-message.txt", contentType: "text/plain", bytes: Buffer.from(whole, "utf8") });
    body = `${body.slice(0, BODY_MAX - 60).trimEnd()}\n\n(The rest is in whole-message.txt.)`;
  }
  return {
    mailId: bare(mail.messageId),
    answers: [...new Set(answers)].slice(0, 100),
    from,
    subject: line(mail.subject ?? "", 200),
    body: body || (inFile ? "(The message is in message.html.)" : files.length ? "(Files, with no text.)" : "(An email with no text.)"),
    automatic: isAutomatic(mail, writer?.address ?? ""),
    // The signature speaks for the one From address, and for nobody a Reply-To names.
    verified: writers.length === 1 && from === writer && (await signedBySender(raw, mail, options)),
    files,
  };
}

/** The headers whose words or meaning reach the conversation. */
const SAID_ONCE = ["from", "subject", "reply-to", "content-type", "content-transfer-encoding", "message-id", "in-reply-to", "references"];

/** The addresses of a From or a Reply-To that can be written to, a group's members among them. */
function people(said: AddressObject | AddressObject[] | undefined): Array<{ address: string; name: string | null }> {
  return (Array.isArray(said) ? said : said ? [said] : []).flatMap((one) => one.value).flatMap((one) => (one.group ? one.group : [one])).flatMap((one) => {
    const address = one.address?.trim().toLowerCase() ?? "";
    return /^[^\s@<>\u0000-\u001f]+@[^\s@<>\u0000-\u001f]+$/.test(address) && address.length <= 320 ? [{ address, name: line(one.name ?? "", 200) || null }] : [];
  });
}

/**
 * Who a reply goes to. A group often puts its own address in the From or the Reply-To, and answering that would only
 * come back here, so an address the mail was sent to, or one of ours, is nobody to answer.
 */
function whoToAnswer(mail: ParsedMail, writer: { address: string; name: string | null } | null): { address: string; name: string | null } | null {
  const sentTo = new Set([...people(mail.to), ...people(mail.cc)].map((one) => one.address));
  const nobody = (address: string) => sentTo.has(address) || isOwnAddress(address);
  const [answerTo] = people(mail.replyTo);
  if (answerTo && answerTo.address !== writer?.address && !nobody(answerTo.address)) return { address: answerTo.address, name: answerTo.name ?? writer?.name ?? null };
  if (writer && !nobody(writer.address)) return writer;
  const said = ["x-original-from", "x-original-sender"].map((name) => mail.headerLines.find((one) => one.key === name)?.line.slice(0, LINE_MAX).match(/[^\s<>@:"]+@[^\s<>@,;"]+/)?.[0].toLowerCase()).find((one) => one && !nobody(one));
  return said && said.length <= 320 ? { address: said, name: writer?.name ?? null } : null;
}

/**
 * Whether the domain in the From address signed the whole mail (DKIM, aligned as DMARC asks). Checked from the
 * raw mail, because a sender can also write the header a provider adds. SPF is not asked: forwarding a support
 * address here breaks it.
 */
async function signedBySender(raw: Buffer, mail: ParsedMail, { resolver, lookupsLeft = false }: { resolver?: Resolver; lookupsLeft?: boolean }): Promise<boolean> {
  // A line written twice: one could be signed and the other shown.
  if (SAID_ONCE.some((name) => mail.headerLines.filter((header) => header.key === name).length > 1)) return false;
  const { results } = await dkimVerify(raw, { rejectRsaSha1: true, ...(resolver ? { resolver: resolver as never } : {}) });
  const own = results.filter((result) => result.status.aligned);
  // A signature over only the start of the body (`l=`) leaves room to add to it.
  const covers = (keys: string, name: string) => keys.toLowerCase().split(":").some((key) => key.trim() === name);
  if (own.some((result) => result.status.result === "pass" && !result.canonBodyLengthLimited
    && (!mail.subject || covers(result.signingHeaders?.keys ?? "", "subject")))) return true;
  if (lookupsLeft && results.some((result) => result.status.result === "temperror")) throw new LookupFailed();
  return false;
}

/**
 * Mail no person wrote (RFC 3834 and older marks). A mailing list's marks do not count: a support address is often a
 * group, which puts those on every customer's mail.
 */
function isAutomatic(mail: ParsedMail, address: string): boolean {
  const header = (name: string) => (mail.headerLines.find((one) => one.key === name)?.line.replace(/^[^:]*:/, "") ?? "").trim().toLowerCase();
  const submitted = header("auto-submitted");
  return (submitted !== "" && !submitted.startsWith("no"))
    || /^(bulk|junk|auto_reply)\b/.test(header("precedence"))
    || header("x-autoreply") !== "" || header("x-autorespond") !== ""
    || header("return-path") === "<>"
    || header("content-type").startsWith("multipart/report")
    || /^(mailer-daemon|postmaster)@/.test(address);
}

/**
 * The words above the quoted mail. Cut only when a line saying who wrote it leads into a quote that runs to the end,
 * so an answer between the lines is never lost. A mail this does not recognise stays whole.
 */
function withoutQuoted(body: string): string {
  const lines = body.split("\n");
  let start = lines.length;
  while (start > 0 && (lines[start - 1]!.trim() === "" || lines[start - 1]!.startsWith(">"))) start--;
  const at = (index: number) => (lines[index] ?? "").slice(0, LINE_MAX + 1).trim();
  const last = at(start - 1);
  if (start === 0 || last.length > LINE_MAX || !lines.slice(start).some((one) => one.startsWith(">")) || !WROTE.test(last)) return body;
  // Mail programs wrap this line over two.
  const cut = OPENS.test(last) ? start - 1 : OPENS.test(at(start - 2)) ? start - 2 : -1;
  return cut < 0 ? body : lines.slice(0, cut).join("\n").trim() || body;
}
const WROTE = /(wrote|writes|schrieb|écrit|escribió|escreveu|ha scritto|schreef|skrev|napisał(?:\(a\))?)(?:[\s,<(].{0,120}|\s?)[:：]$/iu;
// "On Wed, 23 Dec 2026 at 09:12, ...": a date or a time, and not a sentence of its own.
const OPENS = /^(on|am|le|el|il|em|op|den|w dniu)\s.*(\b(19|20)\d\d\b|\d{1,2}[:.h]\d{2}).*[^.!?]$/iu;

function filesOf(mail: ParsedMail): MailFile[] {
  const kept = mail.attachments.filter((file) => file.content.length > 0 && !(isInline(file) && file.content.length < LOGO_BYTES));
  return kept.slice(0, FILES_MAX).map((file, i) => ({
    filename: line(file.filename ?? "", 200).replace(/[/\\]/g, "_") || `file-${i + 1}`,
    contentType: contentTypeOf(file),
    bytes: file.content,
  }));
}

const isInline = (file: Attachment) => file.related || (file.contentDisposition === "inline" && file.contentType.startsWith("image/"));

/** An image the thread can draw keeps its type; every other file is only ever downloaded. */
function contentTypeOf(file: Attachment): string {
  const image = attachmentTypeSchema.safeParse(file.contentType);
  return image.success && looksLikeAllowedImage(file.content) ? image.data : "application/octet-stream";
}
