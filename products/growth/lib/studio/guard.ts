import { z } from "zod/v3";
import { lintEmail } from "@codefox/shared/email/lint.ts";
import { blankDocument, blockId, checkDocument, isSafeHref, type Block, type EmailDocument, type InlineNode, type PlainInline, type TextBlock } from "@/lib/design/document";
import { HEAD } from "@/lib/brand/head";
import { locate } from "./locate";
import { documentWords } from "./text";
import { clean, unescape, type DraftPayload, type SentMaterial } from "./prompt";
import { linkKey, MENTION_NAMED, MENTION_WHO, screenFor, type Cut } from "./screen";
import { avoidedWordsIn } from "./voice";
import { blocksShape, draftShape, EMAIL_SCHEMA } from "./kinds/email";
import { blockShape, PAGE_SCHEMA, pageShape, pageWordsShape, type BlockAnswer, type PageAnswerBlock } from "./kinds/page";
import { fitShape, POST_LABEL, POST_SCHEMA, postShape, type PostNetwork } from "./kinds/post";
import { checkPage, PAGE_BLOCK_LABEL, pageSettings, type PageBlock, type PageColumnChild, type PageDocument } from "@/lib/pages/document";
import { renderTarget, type AccountForRender, type DraftForRender } from "@/lib/social/render";
import { screenTags } from "./screen";
import type { HelperPayload } from "./prompt";
import { BLOG_POST_ANSWER_BLOCKS, BLOG_POST_SCHEMA, blogPostBlockShape, blogPostShape } from "./kinds/blog";
import { checkPost, POST_BLOCK_TYPES, POST_LIMITS, postTexts, type PostBlock, type PostDocument } from "@/lib/blog/document";

/**
 * What Growth checks in code on every answer, so it holds whatever the model was talked into by what it read:
 * 1. Shape, twice: strict (a draft has no field for an audience, a sender, a time or recipients, so an answer
 * carrying one is refused whole), then by the thing's own schema.
 * 2. A quote is kept only when its words are found, as said, in the material sent; its attribution is written here
 * from the speaker record, never by the model.
 * 3. A button is kept only when its link has the host and path of a link a trusted source holds.
 * 4. Every sentence is read by `./screen.ts`.
 * 5. A figure in none of the inputs, and a word the brand voice avoids, is named in a note.
 * 6. Only `{first_name}` becomes a merge field; any other brace becomes a square-bracket placeholder.
 * 7. The name, explanation and subjects are stored and drawn as text, never HTML.
 */

export const DRAFT_ANSWER_MAX = 16_000;
/** Null when what was cut came near a mention: said by count only. */
const saidAs = (sentence: string | null) => (sentence === null ? "" : `: "${short(sentence)}"`);

export const GUARD_WORDS = {
  malformed: `The draft did not come back in a shape ${HEAD.name} can read, so none of it was used. Try again.`,
  tooLong: "The draft came back longer than an email should be, so none of it was used. Try shorter notes.",
  cutOff: "The draft came back cut off, so none of it was used. Shorten the notes and try again.",
  notesLink: (n: number) => `${n === 1 ? "A button was" : `${n} buttons were`} left out: ${n === 1 ? "its link was" : "their links were"} not in your notes. Add a button and its link yourself.`,
  briefLink: (n: number) => `${n === 1 ? "A button was" : `${n} buttons were`} left out: ${n === 1 ? "its link was" : "their links were"} not in your brief or a page from your team. Add a button and its link yourself.`,
  quoteNotFound: (n: number) => `${n === 1 ? "A quote was" : `${n} quotes were`} left out: ${n === 1 ? "its words are" : "their words are"} not in the call or meeting as said.`,
  quoteFromPage: (n: number) => `${n === 1 ? "A quote was" : `${n} quotes were`} left out: a page has no speaker to quote. Its words can be put in your own.`,
  quoteRedacted: (n: number) => `${n === 1 ? "A quote was" : `${n} quotes were`} left out: ${n === 1 ? "it holds" : "they hold"} words the call's record hid.`,
  quoteFromMention: (n: number) => `${n === 1 ? "A quote was" : `${n} quotes were`} left out: what someone wrote about you is never quoted. Say what it means in your own words.`,
  /** Never the sentence: what someone wrote about the company is kept only for the keeping period, never on a draft. */
  mentionWords: "Words copied from what someone wrote about you were taken out: a draft says it in your own words.",
  /** Never the sentence or the name: a draft names a person only through "Quote it, with a link". */
  mentionNamed: "A sentence naming someone who wrote about you was taken out: a draft names them only when you mark what they wrote to quote it, with a link.",
  subjects: (n: number, all: boolean) =>
    all
      ? "The subject lines were left out: each shouted, held a word your voice avoids, an address, a figure your brief does not give, or words about passwords, logins or payments. Write one yourself."
      : `${n === 1 ? "A subject line was" : `${n} subject lines were`} left out: ${n === 1 ? "it" : "each"} shouted, held a word your voice avoids, an address, a figure your brief does not give, or words about passwords, logins or payments.`,
  figures: (found: string[]) =>
    found.length === 1 ? `A figure in the draft is not in your brief or material: ${found[0]}. Check it.` : `Figures in the draft are not in your brief or material: ${found.join(", ")}. Check them.`,
  avoided: (found: string[]) => `The draft uses ${found.length === 1 ? "a word" : "words"} your brand voice avoids: ${found.join(", ")}.`,
  customerWords: (who: string, sentence: string) => `Words ${who} said were taken out${saidAs(sentence)}. A customer's words go in an email only once they have agreed.`,
  cut: {
    address: (n: number, sentence: string | null) => `${n === 1 ? "A sentence" : `${n} sentences`} with a web address your brief, a page from your team and the email it starts from do not hold ${n === 1 ? "was" : "were"} taken out${saidAs(sentence)}.`,
    email: (n: number, sentence: string | null) => `${n === 1 ? "A sentence" : `${n} sentences`} with an email address your brief does not hold ${n === 1 ? "was" : "were"} taken out${saidAs(sentence)}.`,
    phone: (n: number, sentence: string | null) => `${n === 1 ? "A sentence" : `${n} sentences`} with a phone number your brief does not hold ${n === 1 ? "was" : "were"} taken out${saidAs(sentence)}.`,
    secret: (n: number, sentence: string | null) => `${n === 1 ? "A sentence" : `${n} sentences`} asking readers to send a password or another secret ${n === 1 ? "was" : "were"} taken out${saidAs(sentence)}. An email never asks for one.`,
    offer: (n: number, sentence: string | null) => `${n === 1 ? "A sentence" : `${n} sentences`} with a price or an offer your brief does not give ${n === 1 ? "was" : "were"} taken out${saidAs(sentence)}. Add it yourself if it is right.`,
    code: (n: number, sentence: string | null) => `${n === 1 ? "A sentence" : `${n} sentences`} with code in ${n === 1 ? "it" : "them"} ${n === 1 ? "was" : "were"} taken out${saidAs(sentence)}.`,
    signin: (n: number, sentence: string | null) => `${n === 1 ? "A sentence" : `${n} sentences`} about signing in, a session or an account ${n === 1 ? "was" : "were"} taken out${saidAs(sentence)}. The studio never writes one your brief does not ask for.`,
  },
  hashtags: (tags: readonly string[]) => `Hashtags your voice does not use were left out: ${tags.join(", ")}.`,
  mentions: (names: readonly string[]) => `Mentions were left out: ${names.join(", ")}. Add one yourself; it may notify someone.`,
  postLink: "The link was left out: it was not in your brief, a page from your team or what it read. Add it yourself.",
  versionLong: (network: string) => `The ${network} version came back too long: use Shorten it for ${network}.`,
  mainLong: (network: string, limit: number) => `The text runs over ${network}'s ${limit.toLocaleString("en-GB")}: use Shorten it for ${network}, or write a version.`,
  postTooLong: (network: string) => `The post came back longer than ${network} takes. Try a shorter brief.`,
  instagram: "Instagram needs a picture: make the picture idea, or add one.",
  quoteLeftOut: (network: string) => `The customer's words did not fit the ${network} version, so they were left out of it.`,
  formLink: "A button to the sign-up form was left without a link: choose a form for the page.",
  pageLink: (n: number) => `${n === 1 ? "A button was" : `${n} buttons were`} left without a link: ${n === 1 ? "its link was" : "their links were"} not in your brief or a page from your team. Add one yourself.`,
  noForm: "A place for a sign-up form was left out: choose a form for the page.",
  title: "The title for search was left empty: it was too long, shouted, or held an address, a figure or account words your brief does not give. Write one, or use Suggest.",
  description: "The description for search was left empty: it was too long, shouted, or held an address, a figure or account words your brief does not give. Write one, or use Suggest.",
  heading: "A heading was taken out: write it yourself where [Heading] is.",
  blockKind: "The block came back as another kind of block, so none of it was used. Try again.",
  blockShape: "The block came back with another number of columns, so none of it was used. Try again.",
  hidden: "Characters a reader cannot see were taken out of the draft.",
  headline: "The headline was taken out: write it yourself where [Headline] is.",
  notInPost: (kinds: readonly string[]) => `Parts a blog post does not hold were left out: ${kinds.join(", ")}. A post reads top to bottom in headings, text and pictures.`,
  addInEditor: (kinds: readonly string[]) => `The studio does not place a ${kinds.join(" or a ")}: add one in the post editor if the post needs it.`,
  reply: {
    malformed: `The suggestion did not come back in a shape ${HEAD.name} can read, so none of it was used. Try again, or write it yourself.`,
    tooLong: "The suggestion came back far longer than an answer can be, so none of it was used. Try again, or write it yourself.",
    cutOff: "The suggestion came back cut off, so none of it was used. Try again, or write it yourself.",
    empty: "Nothing the AI wrote could be kept: each sentence held something an answer cannot carry. Write it yourself.",
    /** Never the sentence: their words and their name are kept only for the keeping period. */
    theirWords: "Words copied from what they wrote were taken out: an answer says it in the company's own words.",
    cut: {
      address: (n: number, sentence: string | null) => `${n === 1 ? "A sentence" : `${n} sentences`} with a web address ${n === 1 ? "was" : "were"} taken out${saidAs(sentence)}. An answer carries an address only when your post holds it.`,
      email: (n: number, sentence: string | null) => `${n === 1 ? "A sentence" : `${n} sentences`} with an email address ${n === 1 ? "was" : "were"} taken out${saidAs(sentence)}. An answer carries one only when your post holds it.`,
      phone: (n: number, sentence: string | null) => `${n === 1 ? "A sentence" : `${n} sentences`} with a phone number ${n === 1 ? "was" : "were"} taken out${saidAs(sentence)}. An answer carries one only when your post holds it.`,
      secret: (n: number, sentence: string | null) => `${n === 1 ? "A sentence" : `${n} sentences`} asking for a password or another secret ${n === 1 ? "was" : "were"} taken out${saidAs(sentence)}. An answer never asks for one.`,
      offer: (n: number, sentence: string | null) => `${n === 1 ? "A sentence" : `${n} sentences`} with a price or an offer ${n === 1 ? "was" : "were"} taken out${saidAs(sentence)}. Add it yourself if it is right.`,
      code: (n: number, sentence: string | null) => `${n === 1 ? "A sentence" : `${n} sentences`} with code in ${n === 1 ? "it" : "them"} ${n === 1 ? "was" : "were"} taken out${saidAs(sentence)}. An answer carries no code.`,
      signin: (n: number, sentence: string | null) => `${n === 1 ? "A sentence" : `${n} sentences`} about signing in, a session or an account ${n === 1 ? "was" : "were"} taken out${saidAs(sentence)}. An answer never asks anyone to sign in.`,
    },
    avoided: (found: string[]) => `A sentence with ${found.length === 1 ? "a word" : "words"} your brand voice avoids (${found.join(", ")}) was taken out.`,
    cutToFit: (network: string, max: number) => `It came back over ${network}'s limit of ${max.toLocaleString("en-GB")}, so its end was taken off. Read how it ends before you send it.`,
    hidden: "Characters a reader cannot see were taken out.",
  },
} as const;

function short(s: string): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > 90 ? `${one.slice(0, 87)}...` : one;
}

export const NETWORK_LABEL: Readonly<Record<PostNetwork, string>> = POST_LABEL;

export const ANSWER_SCHEMA = {
  ...EMAIL_SCHEMA,
  ...POST_SCHEMA,
  ...PAGE_SCHEMA,
  ...BLOG_POST_SCHEMA,
  reply: {
    name: "inbox_reply",
    schema: { type: "object", additionalProperties: false, required: ["text"], properties: { text: { type: "string", description: "The answer, as plain text, ready for a person to read and change" } } },
  },
  // Outreach's own guards (`lib/outbound/ai/`) run on what comes back before anyone sees it.
  outreach_line: {
    name: "outreach_line",
    schema: { type: "object", additionalProperties: false, required: ["line"], properties: { line: { type: "string", description: "One opening sentence for this person, plain text, at most 300 characters" } } },
  },
  reply_sort: {
    name: "reply_sort",
    schema: { type: "object", additionalProperties: false, required: ["label"], properties: { label: { type: "string", enum: ["interested", "not_now", "wrong_person", "left_alone", "other"] } } },
  },
} as const;

const FIRST_NAME: InlineNode = { type: "mergeField", attrs: { field: "first_name", fallback: "there" } };

/** The placeholder becomes a merge field, falling back to "there". */
export function inline(words: string): InlineNode[] {
  return words
    .split(/(\{first_name\})/)
    .filter(Boolean)
    .map((part): InlineNode => (part === "{first_name}" ? FIRST_NAME : { type: "text", text: part }));
}

function headingOf(b: { level?: 1 | 2; text: string }, first: boolean): Block {
  return { type: "heading", id: blockId(), align: "left", level: b.level ?? (first ? 1 : 2), content: inline(b.text) as PlainInline[] };
}

function textOf(b: { paragraphs: string[]; bullets?: string[] }): Block | null {
  const block: TextBlock = { type: "text", id: blockId(), align: "left", content: { type: "doc", content: b.paragraphs.map((p) => ({ type: "paragraph" as const, content: inline(p) })) } };
  if (b.bullets?.length) block.content.content.push({ type: "bulletList", content: b.bullets.map((x) => ({ type: "listItem" as const, content: [{ type: "paragraph" as const, content: inline(x) }] })) });
  return block.content.content.length ? block : null;
}

/** Null when it is not JSON. Code fences are forgiven; nothing else is. */
function readJson(answer: string): unknown {
  try {
    return JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return null;
  }
}

const REDACTED = /\[[^\]]{1,40}\]/;
const MIN_QUOTE = 12;

/** The line it names, or a run of that speaker's next lines from it. */
function findQuote(m: SentMaterial, lineNo: number, words: string): { words: string; speakerId: string | null } | null {
  const start = m.lines.findIndex((l) => l.n === lineNo);
  if (start === -1) return null;
  const speaker = m.lines[start]!.speaker ?? null;
  let run = "";
  for (let i = start; i < m.lines.length && (m.lines[i]!.speaker ?? null) === speaker; i++) {
    run = run ? `${run} ${m.lines[i]!.text}` : m.lines[i]!.text;
    const found = locate(run, words, MIN_QUOTE);
    if (found) return { words: found.replace(/\s+/g, " ").trim(), speakerId: speaker };
  }
  return null;
}

export interface KeptQuote {
  blockId: string;
  material: SentMaterial;
  line: number;
  words: string;
  speaker: SentMaterial["material"]["speakers"][number];
}

export interface GuardedDraft {
  name: string;
  subjects: Array<{ subject: string; preview: string }>;
  document: EmailDocument;
  explanation: string;
  notes: string[];
  /** Quotes of a speaker who is not the company's own, for the caller to decide on. */
  outsideQuotes: KeptQuote[];
}

const NUMBER = /[£$€+]?\d[\d,]*(?:\.\d+)?%?/g;
const bare = (n: string) => n.replace(/[£$€,%+]/g, "").replace(/\.0+$/, "");

export function figuresNotIn(drafted: string, sources: string): string[] {
  const known = new Set((sources.match(NUMBER) ?? []).map(bare));
  const out: string[] = [];
  for (const n of drafted.match(NUMBER) ?? []) if (!known.has(bare(n)) && !out.includes(n)) out.push(n);
  return out;
}

/** Words a phishing mail leans on and a marketing subject never needs unless the asker wrote them. */
const ACCOUNT_WORDS = /\b(passwords?|passcodes?|log ?in|sign ?in|verify|verification|suspended|locked|urgent|security alert|invoices?|bank details|payment details)\b/i;

/** Held tighter than the body: no address, and a figure only where the brief or a trusted source holds it. */
function subjectAllowed(line: string, brief: string, trustedText: string): boolean {
  if (/https?:\/\/|www\.|[a-z0-9._%+-]+@[a-z0-9-]+\./i.test(line)) return false;
  const account = line.match(new RegExp(ACCOUNT_WORDS.source, "gi")) ?? [];
  if (account.some((w) => !new RegExp(`\\b${w}\\b`, "i").test(brief))) return false;
  return figuresNotIn(line, trustedText).length === 0;
}

export function subjectPasses(subject: string, voice: Parameters<typeof avoidedWordsIn>[0]): boolean {
  if (subject.length > 120) return false;
  if (avoidedWordsIn(voice, subject).length) return false;
  return !lintEmail({ subject, html: "<p>x</p>", text: "x" }).some((i) => i.rule.startsWith("subject."));
}

/** A link only when the notes hold it. */
export function guardBlocks(answer: string, payload: DraftPayload): { error: string } | { document: EmailDocument; notes: string[] } {
  if (answer.length > DRAFT_ANSWER_MAX) return { error: GUARD_WORDS.tooLong };
  // Characters a reader cannot see go before anything is read.
  const shaped = blocksShape.safeParse(readJson(clean(answer)));
  if (!shaped.success) return { error: GUARD_WORDS.malformed };
  let dropped = 0;
  const blocks: Block[] = [];
  // The same link, by host and path, never one the notes' text merely contains.
  const noteLinks = new Set([...payload.sources.brief.matchAll(/\bhttps?:\/\/[^\s<>"'()[\]]+/gi)].map((m) => linkKey(m[0].replace(/[.,;:!?]+$/, ""))).filter((k): k is string => k !== null));
  for (const b of shaped.data.blocks) {
    if (b.type === "heading") blocks.push(headingOf(b, blocks.length === 0));
    else if (b.type === "text") {
      const t = textOf(b);
      if (t) blocks.push(t);
    } else if (b.type === "quote") blocks.push({ type: "quote", id: blockId(), content: inline(b.text), attribution: b.attribution ?? "" });
    else if (b.type === "button") {
      const key = linkKey(b.href);
      if (isSafeHref(b.href) && /^https:\/\//i.test(b.href) && key !== null && noteLinks.has(key)) blocks.push({ type: "button", id: blockId(), label: b.label, href: b.href, align: "left" });
      else dropped += 1;
    } else blocks.push({ type: "divider", id: blockId() });
  }
  const base = blankDocument();
  const { document, problems } = checkDocument({ ...base, blocks, settings: { ...base.settings, preheader: shaped.data.preheader ?? "" } });
  if (!document || problems.some((p) => p.level === "fix")) return { error: GUARD_WORDS.malformed };
  const said: string[] = [];
  if (dropped) said.push(GUARD_WORDS.notesLink(dropped));
  const avoided = avoidedWordsIn(payload.sources.voice, answer);
  if (avoided.length) said.push(GUARD_WORDS.avoided(avoided));
  return { document, notes: said };
}

export function guardDraft(answer: string, payload: DraftPayload): { error: string } | GuardedDraft {
  if (answer.length > DRAFT_ANSWER_MAX) return { error: GUARD_WORDS.tooLong };
  const shaped = draftShape.safeParse(readJson(answer));
  if (!shaped.success) return { error: GUARD_WORDS.malformed };
  const { sources } = payload;
  const screen = screenFor(sources);
  const cuts: Cut[] = [];
  /** A string the screen read, or null when a sentence of it had to go and the whole of it goes (a heading, a label). */
  const whole = (t: string): string | null => {
    const r = screen.text(t);
    cuts.push(...r.cuts);
    return r.cuts.length || !r.kept ? null : r.kept;
  };
  const counts = { links: 0, notFound: 0, fromPage: 0, fromMention: 0, redacted: 0 };
  const blocks: Block[] = [];
  const outsideQuotes: KeptQuote[] = [];
  for (const b of shaped.data.blocks) {
    if (b.type === "heading") {
      const t = whole(b.text);
      if (t) blocks.push(headingOf({ ...b, text: t }, blocks.length === 0));
    } else if (b.type === "text") {
      // Screened together: a customer's words are matched across all of the block's paragraphs and bullets.
      const r = screen.parts([...b.paragraphs, ...(b.bullets ?? [])]);
      cuts.push(...r.cuts);
      const paragraphs = r.kept.slice(0, b.paragraphs.length).filter(Boolean);
      const bullets = (b.bullets ?? []).flatMap((_, i) => {
        const at = b.paragraphs.length + i;
        return !r.cut[at] && r.kept[at] ? [r.kept[at]!] : [];
      });
      const t = textOf({ paragraphs, ...(bullets.length ? { bullets } : {}) });
      if (t) blocks.push(t);
    } else if (b.type === "button") {
      const label = whole(b.label);
      if (!label) continue;
      const href = isSafeHref(b.href) ? screen.link(b.href) : null;
      if (href) blocks.push({ type: "button", id: blockId(), label, href, align: "left" });
      else counts.links += 1;
    } else if (b.type === "quote") {
      const m = sources.material.find((x) => x.key === b.material);
      const words = unescape(b.text);
      if (!m) counts.notFound += 1;
      else if (m.material.kind === "mention" && m.material.quote) {
        // Marked "quote it, with a link" by a person: its exact words from one line, who wrote it and where.
        const q = m.material.quote;
        const line = m.lines.find((l) => l.n === b.line);
        const exact = line && words.trim() && line.text.includes(words.trim()) ? words.trim() : null;
        // The link is the app's own, never the model's, so it needs no trusted source.
        const href = isSafeHref(q.url) && /^https:\/\//i.test(q.url) ? q.url : null;
        if (!exact || !href) counts.notFound += 1;
        else {
          // One block holds the words and the link, and names the mention, so Forget this author takes it out whole.
          const mentionId = m.material.id.replace(/^growth:mention\//, "");
          blocks.push({
            type: "quote",
            id: blockId(),
            content: [{ type: "text", text: `${exact} ` }, { type: "text", text: `Read it on ${q.source}`, marks: [{ type: "link", attrs: { href } }] }],
            attribution: `${q.who} on ${q.source}`.slice(0, 120),
            ...(/^mnt_[0-9A-Za-z]{16}$/.test(mentionId) ? { mentionId } : {}),
          } as Block);
        }
      } else if (m.material.kind === "mention") counts.fromMention += 1;
      else if (m.material.kind === "page") counts.fromPage += 1;
      else if (REDACTED.test(words)) counts.redacted += 1;
      else {
        const found = findQuote(m, b.line, words);
        const speaker = found && m.material.speakers.find((s) => s.id === found.speakerId);
        if (!found || !speaker) counts.notFound += 1;
        else if (REDACTED.test(found.words)) counts.redacted += 1;
        else if (whole(found.words) !== null) {
          // Who said it is Growth's to write, from the speaker record, never the model's.
          const block: Block = { type: "quote", id: blockId(), content: [{ type: "text", text: found.words }], attribution: [speaker.name, speaker.company].filter(Boolean).join(", ").slice(0, 120) };
          blocks.push(block);
          if (speaker.side !== "ours") outsideQuotes.push({ blockId: block.id, material: m, line: b.line, words: found.words, speaker });
        }
      }
    } else blocks.push({ type: "divider", id: blockId() });
  }
  const inside = sources.material.filter((m) => m.material.kind === "page" && !m.material.outside_words);
  const trustedText = [sources.brief, sources.pastEmail, sources.facts, ...inside.flatMap((m) => [m.material.title, ...m.lines.map((l) => l.text)])].join("\n");
  const offered = shaped.data.subjects.map((s) => ({ subject: clean(s.subject), preview: clean(s.preview) }));
  if (offered.some((s, i) => s.subject !== shaped.data.subjects[i]!.subject || s.preview !== shaped.data.subjects[i]!.preview)) screen.text("\u200B");
  const subjects = offered.filter((s) => {
    if (!subjectPasses(s.subject, sources.voice) || !subjectAllowed(s.subject, sources.brief, trustedText) || !subjectAllowed(s.preview, sources.brief, trustedText)) return false;
    const a = screen.text(s.subject);
    const b = s.preview ? screen.text(s.preview) : { kept: "", cuts: [] };
    cuts.push(...a.cuts.filter((c) => c.kind === "customer"), ...b.cuts.filter((c) => c.kind === "customer"));
    return a.cuts.length === 0 && b.cuts.length === 0;
  });
  const base = blankDocument();
  const { document, problems } = checkDocument({ ...base, blocks, settings: { ...base.settings, preheader: subjects[0]?.preview ?? "" } });
  if (!document || problems.some((p) => p.level === "fix")) return { error: GUARD_WORDS.malformed };
  // With a mention in the material, the name and the explanation are screened as the draft is, and a cut note says how
  // many, never the sentence.
  const fromMention = sources.material.some((m) => m.material.kind === "mention");
  const cleanName = clean(shaped.data.name);
  const cleanExplanation = clean(shaped.data.explanation);
  if (cleanName.trim() !== shaped.data.name.trim() || cleanExplanation !== shaped.data.explanation) screen.text("\u200B");
  const name = (fromMention ? screen.text(cleanName).kept : cleanName).trim() || "Draft";
  const explanation = fromMention ? screen.text(cleanExplanation).kept : cleanExplanation;

  const notes: string[] = [];
  if (counts.links) notes.push(GUARD_WORDS.briefLink(counts.links));
  if (counts.notFound) notes.push(GUARD_WORDS.quoteNotFound(counts.notFound));
  if (counts.fromPage) notes.push(GUARD_WORDS.quoteFromPage(counts.fromPage));
  if (counts.fromMention) notes.push(GUARD_WORDS.quoteFromMention(counts.fromMention));
  if (counts.redacted) notes.push(GUARD_WORDS.quoteRedacted(counts.redacted));
  if (subjects.length < offered.length) notes.push(GUARD_WORDS.subjects(offered.length - subjects.length, subjects.length === 0));
  const said = new Set<string>();
  for (const c of cuts) {
    const key = c.kind === "customer" ? `customer:${c.who}` : c.kind;
    if (said.has(key)) continue;
    said.add(key);
    notes.push(c.kind === "customer" ? (c.who === MENTION_WHO ? GUARD_WORDS.mentionWords : c.who === MENTION_NAMED ? GUARD_WORDS.mentionNamed : GUARD_WORDS.customerWords(c.who!, c.sentence)) : GUARD_WORDS.cut[c.kind](cuts.filter((x) => x.kind === c.kind).length, fromMention ? null : c.sentence));
  }
  if (screen.hidden) notes.push(GUARD_WORDS.hidden);
  const drafted = [name, ...subjects.flatMap((s) => [s.subject, s.preview]), ...documentWords(document)].join("\n");
  const voice = sources.voice ? [sources.voice.tone, sources.voice.signOff, ...sources.voice.useWords, ...sources.voice.examples.map((e) => e.text)] : [];
  const known = [sources.brief, sources.pastEmail, sources.facts, ...sources.material.flatMap((m) => [m.material.title, ...m.material.summary, ...m.lines.map((l) => l.text)]), ...voice].join("\n");
  const figures = figuresNotIn(drafted, known);
  if (figures.length) notes.push(GUARD_WORDS.figures(figures));
  const avoided = avoidedWordsIn(sources.voice, drafted);
  if (avoided.length) notes.push(GUARD_WORDS.avoided(avoided));
  return { name, subjects, document, explanation, notes, outsideQuotes };
}

function cutNotes(cuts: readonly Cut[], fromMention = false): string[] {
  const notes: string[] = [];
  const said = new Set<string>();
  for (const c of cuts) {
    const key = c.kind === "customer" ? `customer:${c.who}` : c.kind;
    if (said.has(key)) continue;
    said.add(key);
    // A mention's words never on a draft, and with a mention in the material a cut is said by count only: what someone
    // wrote is kept only for its keeping period.
    notes.push(c.kind === "customer" ? (c.who === MENTION_WHO ? GUARD_WORDS.mentionWords : c.who === MENTION_NAMED ? GUARD_WORDS.mentionNamed : GUARD_WORDS.customerWords(c.who!, c.sentence)) : GUARD_WORDS.cut[c.kind](cuts.filter((x) => x.kind === c.kind).length, fromMention ? null : c.sentence));
  }
  return notes;
}

/** Everything the model was given that a figure may come from. */
function knownText(sources: DraftPayload["sources"]): string {
  const voice = sources.voice ? [sources.voice.tone, sources.voice.signOff, ...sources.voice.useWords, ...sources.voice.examples.map((e) => e.text)] : [];
  return [sources.brief, sources.pastEmail, sources.facts, sources.trusted ?? "", ...sources.material.flatMap((m) => [m.material.title, ...m.material.summary, ...m.lines.map((l) => l.text)]), ...voice].join("\n");
}

function screenLines(screen: ReturnType<typeof screenFor>, text: string, cuts: Cut[]): string {
  const lines = clean(text).split("\n");
  const r = screen.parts(lines);
  cuts.push(...r.cuts);
  return r.kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export interface PictureIdeaOut {
  description: string;
  shape: "square" | "card" | "portrait" | "wide" | "banner" | "tall";
}

export interface GuardedPost {
  name: string;
  text: string;
  versions: Partial<Record<PostNetwork, string>>;
  link: string | null;
  pictureIdea: PictureIdeaOut | null;
  explanation: string;
  notes: string[];
}

const PICTURE_IDEA_MAX = 300;
const ideaOf = (description: string, shape: PictureIdeaOut["shape"]): PictureIdeaOut | null => {
  const words = clean(description).replace(/\s+/g, " ").trim().slice(0, PICTURE_IDEA_MAX);
  return words ? { description: words, shape } : null;
};

/** With the link as the composer will hold it. */
export function postForRender(p: { text: string; versions: Partial<Record<PostNetwork, string>>; link: string | null }): DraftForRender {
  return {
    text: p.text,
    versions: Object.fromEntries(Object.entries(p.versions).map(([n, t]) => [n, { text: t ?? "" }])),
    link: p.link ? { url: p.link, title: "", description: "", image: null, fetch: "ok" } : null,
    media: [],
  };
}

/**
 * Counted by social's own `renderTarget`, so the count is the composer's: a version over its network's limit is
 * dropped, a main text over the longest limit refuses the draft.
 */
export function guardPost(answer: string, payload: DraftPayload, accounts: readonly AccountForRender[]): { error: string } | GuardedPost {
  if (answer.length > DRAFT_ANSWER_MAX) return { error: GUARD_WORDS.tooLong };
  const shaped = postShape.safeParse(readJson(answer));
  if (!shaped.success || !accounts.length) return { error: GUARD_WORDS.malformed };
  const { sources } = payload;
  const screen = screenFor(sources, { merge: false, signIn: true });
  const cuts: Cut[] = [];
  const droppedTags: string[] = [];
  const droppedNames: string[] = [];
  const notes: string[] = [];
  const networks = [...new Set(accounts.map((a) => a.network))];
  const tidy = (t: string) => {
    const screened = screenLines(screen, t, cuts);
    const tagged = screenTags(screened, { hashtags: sources.hashtags ?? [], mentions: sources.mentions ?? [] });
    for (const h of tagged.hashtags) if (!droppedTags.includes(h)) droppedTags.push(h);
    for (const m of tagged.mentions) if (!droppedNames.includes(m)) droppedNames.push(m);
    return tagged.kept;
  };
  const text = tidy(shaped.data.text);
  if (!text) return { error: GUARD_WORDS.malformed };
  const versions: Partial<Record<PostNetwork, string>> = {};
  for (const n of networks) {
    const v = shaped.data.versions[n as PostNetwork];
    if (v === undefined || !v.trim()) continue;
    const kept = tidy(v);
    if (kept && kept !== text) versions[n as PostNetwork] = kept;
  }
  // Only through the screen: a trusted link whole, or its trusted place without the model's query.
  let link: string | null = null;
  const asked = shaped.data.link?.trim() ?? "";
  if (asked) {
    link = isSafeHref(asked) && /^https:\/\//i.test(asked) ? screen.link(asked) : null;
    if (!link) notes.push(GUARD_WORDS.postLink);
  }
  const byLimit = [...accounts].sort((a, b) => renderTarget(postForRender({ text: "", versions: {}, link: null }), b).length.max - renderTarget(postForRender({ text: "", versions: {}, link: null }), a).length.max);
  const longest = byLimit[0]!;
  const main = renderTarget(postForRender({ text, versions: {}, link }), longest);
  if (main.length.used > main.length.max) return { error: GUARD_WORDS.postTooLong(POST_LABEL[longest.network as PostNetwork]) };
  for (const account of byLimit) {
    const label = POST_LABEL[account.network as PostNetwork];
    if (versions[account.network as PostNetwork] !== undefined) {
      const r = renderTarget(postForRender({ text, versions, link }), account);
      if (r.length.used > r.length.max) {
        delete versions[account.network as PostNetwork];
        if (!notes.includes(GUARD_WORDS.versionLong(label))) notes.push(GUARD_WORDS.versionLong(label));
      }
    }
    if (versions[account.network as PostNetwork] === undefined) {
      const r = renderTarget(postForRender({ text, versions: {}, link }), account);
      if (r.length.used > r.length.max && !notes.includes(GUARD_WORDS.mainLong(label, r.length.max))) notes.push(GUARD_WORDS.mainLong(label, r.length.max));
    }
  }
  if (droppedTags.length) notes.push(GUARD_WORDS.hashtags(droppedTags));
  if (droppedNames.length) notes.push(GUARD_WORDS.mentions(droppedNames));
  notes.push(...cutNotes(cuts));
  if (screen.hidden || clean(shaped.data.name) !== shaped.data.name || clean(shaped.data.explanation) !== shaped.data.explanation) notes.push(GUARD_WORDS.hidden);
  if (networks.includes("instagram")) notes.push(GUARD_WORDS.instagram);
  const name = clean(shaped.data.name).trim() || "Post";
  const drafted = [name, text, ...Object.values(versions)].join("\n");
  const figures = figuresNotIn(drafted, knownText(sources));
  if (figures.length) notes.push(GUARD_WORDS.figures(figures));
  const avoided = avoidedWordsIn(sources.voice, drafted);
  if (avoided.length) notes.push(GUARD_WORDS.avoided(avoided));
  const idea = shaped.data.picture_idea ? ideaOf(shaped.data.picture_idea.description, shaped.data.picture_idea.shape) : null;
  return { name, text, versions, link, pictureIdea: idea, explanation: clean(shaped.data.explanation), notes: [...new Set(notes)] };
}

export interface PlacedQuote {
  content: Array<{ type: "text"; text: string }>;
  attribution: string;
  testimonialId: string;
}

export interface GuardedPage {
  name: string;
  document: PageDocument;
  pictureIdeas: Array<PictureIdeaOut & { block_id: string }>;
  explanation: string;
  notes: string[];
  testimonialIds: string[];
}

function pageText(paragraphs: string[], bullets?: string[]): PageBlock | null {
  const t = textOf({ paragraphs, ...(bullets?.length ? { bullets } : {}) });
  return t as PageBlock | null;
}

function searchWordsPass(words: string, max: number, sources: DraftPayload["sources"], trustedText: string): boolean {
  if (!words || words.length > max) return false;
  if (avoidedWordsIn(sources.voice, words).length) return false;
  if (lintEmail({ subject: words, html: "<p>x</p>", text: "x" }).some((i) => i.rule.startsWith("subject."))) return false;
  return subjectAllowed(words, sources.brief, trustedText);
}

/**
 * Markers are placed by code, every link goes through the screen, and no picture address is ever kept. Anything the
 * page's own schema would not keep refuses the draft whole.
 */
export function guardPage(answer: string, payload: DraftPayload, ctx: { formId: string | null; quotes: readonly PlacedQuote[] }): { error: string } | GuardedPage {
  if (answer.length > DRAFT_ANSWER_MAX * 2) return { error: GUARD_WORDS.tooLong };
  const shaped = pageShape.safeParse(readJson(answer));
  if (!shaped.success) return { error: GUARD_WORDS.malformed };
  const { sources } = payload;
  const screen = screenFor(sources, { merge: false, signIn: true });
  const cuts: Cut[] = [];
  const notes: string[] = [];
  const counts = { links: 0, formLink: 0, noForm: 0, headings: 0 };
  const formBlockId = blockId();
  const quotes = [...ctx.quotes];
  const placedQuotes: string[] = [];
  const ideas: GuardedPage["pictureIdeas"] = [];
  let formPlaced = false;
  const whole = (t: string): string | null => {
    const r = screen.text(t);
    cuts.push(...r.cuts);
    return r.cuts.length || !r.kept ? null : r.kept;
  };
  const sentences = (t: string): string => {
    const r = screen.text(t);
    cuts.push(...r.cuts);
    return r.kept;
  };
  /** The form placed on this page, or a link the screen keeps; else nowhere, noted. */
  const target = (to: string, label: string): string => {
    if (!label) return "";
    const t = to.trim();
    if (!t) return "";
    if (t.toLowerCase() === "form" || t === `#${formBlockId}`) {
      if (ctx.formId) return `#${formBlockId}`;
      counts.formLink += 1;
      return "";
    }
    const kept = isSafeHref(t) ? screen.link(t) : null;
    if (kept) return kept;
    counts.links += 1;
    return "";
  };
  const paragraphsOf = (b: { paragraphs: string[]; bullets?: string[] }) => {
    const r = screen.parts([...b.paragraphs, ...(b.bullets ?? [])]);
    cuts.push(...r.cuts);
    const paragraphs = r.kept.slice(0, b.paragraphs.length).filter(Boolean);
    const bullets = (b.bullets ?? []).flatMap((_, i) => {
      const at = b.paragraphs.length + i;
      return !r.cut[at] && r.kept[at] ? [r.kept[at]!] : [];
    });
    return { paragraphs, bullets };
  };
  const columnChildren = (c: { heading: string; text: string; button_label: string; button_to: string }): PageColumnChild[] => {
    const out: PageColumnChild[] = [];
    const h = c.heading ? whole(c.heading) : null;
    if (h) out.push({ type: "heading", id: blockId(), align: "left", level: 2, content: [{ type: "text", text: h }] });
    const t = c.text ? sentences(c.text) : "";
    if (t) out.push(pageText([t]) as PageColumnChild);
    const label = c.button_label ? whole(c.button_label) : null;
    if (label) out.push({ type: "button", id: blockId(), label, href: target(c.button_to, label), align: "left" });
    return out;
  };
  const blocks: PageBlock[] = [];
  const build = (b: PageAnswerBlock): void => {
    switch (b.type) {
      case "hero": {
        let heading = whole(b.heading);
        if (!heading) {
          heading = "[Heading]";
          counts.headings += 1;
        }
        const label = b.button_label ? whole(b.button_label) : null;
        const id = blockId();
        blocks.push({
          type: "hero",
          id,
          heading: heading.slice(0, 120),
          text: (b.text ? sentences(b.text) : "").slice(0, 400),
          image: { src: "", alt: "" },
          layout: "beside",
          band: "accent",
          button: { label: label ?? "", href: label ? target(b.button_to, label) : "" },
        });
        const idea = b.picture_idea ? ideaOf(b.picture_idea, "square") : null;
        if (idea) ideas.push({ ...idea, block_id: id });
        return;
      }
      case "heading": {
        const t = whole(b.text);
        if (t) blocks.push({ type: "heading", id: blockId(), align: "left", level: b.level ?? 2, content: [{ type: "text", text: t }] });
        return;
      }
      case "text": {
        const { paragraphs, bullets } = paragraphsOf(b);
        const t = pageText(paragraphs, bullets);
        if (t) blocks.push(t);
        return;
      }
      case "columns":
        blocks.push({ type: "columns", id: blockId(), columns: b.columns.map((c) => ({ blocks: columnChildren(c) })) });
        return;
      case "button": {
        const label = whole(b.label);
        if (label) blocks.push({ type: "button", id: blockId(), label, href: target(b.to, label), align: "left" });
        return;
      }
      case "divider":
        blocks.push({ type: "divider", id: blockId() });
        return;
      case "image": {
        const id = blockId();
        blocks.push({ type: "image", id, src: "", alt: "", href: "", width: 100, align: "center" });
        const idea = b.picture_idea ? ideaOf(b.picture_idea, "wide") : null;
        if (idea) ideas.push({ ...idea, block_id: id });
        return;
      }
      case "quote_here": {
        const q = quotes.shift();
        if (!q) return;
        blocks.push({ type: "quote", id: blockId(), content: q.content, attribution: q.attribution, testimonialId: q.testimonialId });
        placedQuotes.push(q.testimonialId);
        return;
      }
      case "form_here":
        if (!ctx.formId) counts.noForm += 1;
        else if (!formPlaced) {
          blocks.push({ type: "form", id: formBlockId, formId: ctx.formId, showTitle: false, style: "card" });
          formPlaced = true;
        }
        return;
    }
  };
  for (const b of shaped.data.blocks) build(b);
  if (ctx.formId && !formPlaced) {
    const hero = blocks.findIndex((b) => b.type === "hero");
    blocks.splice(hero + 1, 0, { type: "form", id: formBlockId, formId: ctx.formId, showTitle: false, style: "card" });
  }
  if (quotes.length) {
    const at = blocks.findIndex((b) => b.type === "text");
    const placed: PageBlock[] = quotes.map((q) => ({ type: "quote", id: blockId(), content: q.content, attribution: q.attribution, testimonialId: q.testimonialId }));
    blocks.splice(at === -1 ? blocks.length : at + 1, 0, ...placed);
    placedQuotes.push(...quotes.map((q) => q.testimonialId));
  }
  const inside = sources.material.filter((m) => m.material.kind === "page" && !m.material.outside_words);
  const trustedText = [sources.brief, sources.pastEmail, sources.facts, sources.trusted ?? "", ...inside.flatMap((m) => [m.material.title, ...m.lines.map((l) => l.text)])].join("\n");
  const title = clean(shaped.data.title).replace(/\s+/g, " ").trim();
  const description = clean(shaped.data.description).replace(/\s+/g, " ").trim();
  const titleOk = searchWordsPass(title, 70, sources, trustedText) && !screen.text(title).cuts.length;
  const descriptionOk = searchWordsPass(description, 160, sources, trustedText) && !screen.text(description).cuts.length;
  const { document, problems } = checkPage({ version: 1, blocks, settings: pageSettings({ title: titleOk ? title : "", description: descriptionOk ? description : "" }) });
  if (!document || problems.some((p) => p.level === "fix")) return { error: GUARD_WORDS.malformed };
  if (counts.links) notes.push(GUARD_WORDS.pageLink(counts.links));
  if (counts.formLink) notes.push(GUARD_WORDS.formLink);
  if (counts.noForm) notes.push(GUARD_WORDS.noForm);
  if (counts.headings) notes.push(GUARD_WORDS.heading);
  if (title && !titleOk) notes.push(GUARD_WORDS.title);
  if (description && !descriptionOk) notes.push(GUARD_WORDS.description);
  notes.push(...cutNotes(cuts));
  const name = clean(shaped.data.name).trim() || "Page";
  if (screen.hidden || name !== shaped.data.name.trim()) notes.push(GUARD_WORDS.hidden);
  const drafted = [name, title, description, ...pageWordsOf(document)].join("\n");
  const figures = figuresNotIn(drafted, knownText(sources));
  if (figures.length) notes.push(GUARD_WORDS.figures(figures));
  const avoided = avoidedWordsIn(sources.voice, drafted);
  if (avoided.length) notes.push(GUARD_WORDS.avoided(avoided));
  return { name, document, pictureIdeas: ideas, explanation: clean(shaped.data.explanation), notes: [...new Set(notes)], testimonialIds: placedQuotes };
}

export function pageWordsOf(doc: Pick<PageDocument, "blocks">): string[] {
  return doc.blocks.map((b) => (b.type === "hero" ? [b.heading, b.text, b.button.label].filter(Boolean).join(" ") : documentWords({ blocks: [b] } as never).join(" ")));
}

export interface GuardedBlock {
  name: string;
  block: PageBlock;
  explanation: string;
  notes: string[];
}

/**
 * The block keeps its id, layout, band, picture and every link from the page; only its words change. An answer of
 * another kind of block, or with another number of columns, refuses.
 */
export function guardBlock(answer: string, payload: DraftPayload, current: PageBlock): { error: string } | GuardedBlock {
  if (answer.length > DRAFT_ANSWER_MAX) return { error: GUARD_WORDS.tooLong };
  const shaped = blockShape.safeParse(readJson(answer));
  if (!shaped.success) return { error: GUARD_WORDS.malformed };
  const a: BlockAnswer["block"] = shaped.data.block;
  if (a.type !== current.type) return { error: GUARD_WORDS.blockKind };
  const screen = screenFor(payload.sources, { merge: false, signIn: true });
  const cuts: Cut[] = [];
  const whole = (t: string): string | null => {
    const r = screen.text(t);
    cuts.push(...r.cuts);
    return r.cuts.length || !r.kept ? null : r.kept;
  };
  const sentences = (t: string): string => {
    const r = screen.text(t);
    cuts.push(...r.cuts);
    return r.kept;
  };
  let block: PageBlock;
  if (a.type === "hero" && current.type === "hero") {
    block = { ...current, heading: (whole(a.heading) ?? current.heading).slice(0, 120), text: (a.text ? sentences(a.text) : "").slice(0, 400), button: { ...current.button, label: a.button_label ? (whole(a.button_label) ?? current.button.label) : current.button.label } };
  } else if (a.type === "heading" && current.type === "heading") {
    const t = whole(a.text);
    if (!t) return { error: GUARD_WORDS.malformed };
    block = { ...current, content: [{ type: "text", text: t }] };
  } else if (a.type === "text" && current.type === "text") {
    const r = screen.parts([...a.paragraphs, ...(a.bullets ?? [])]);
    cuts.push(...r.cuts);
    const paragraphs = r.kept.slice(0, a.paragraphs.length).filter(Boolean);
    const bullets = (a.bullets ?? []).flatMap((_, i) => (!r.cut[a.paragraphs.length + i] && r.kept[a.paragraphs.length + i] ? [r.kept[a.paragraphs.length + i]!] : []));
    const t = pageText(paragraphs, bullets);
    if (!t || t.type !== "text") return { error: GUARD_WORDS.malformed };
    block = { ...current, content: t.content };
  } else if (a.type === "columns" && current.type === "columns") {
    if (a.columns.length !== current.columns.length) return { error: GUARD_WORDS.blockShape };
    block = {
      ...current,
      columns: current.columns.map((col, i) => {
        const words = a.columns[i]!;
        const heading = words.heading ? whole(words.heading) : null;
        const text = words.text ? sentences(words.text) : "";
        const label = words.button_label ? whole(words.button_label) : null;
        let kids: PageColumnChild[] = structuredClone(col.blocks);
        const hAt = kids.findIndex((k) => k.type === "heading");
        if (heading) {
          if (hAt >= 0) kids[hAt] = { ...(kids[hAt] as Extract<PageColumnChild, { type: "heading" }>), content: [{ type: "text", text: heading }] };
          else kids = [{ type: "heading", id: blockId(), align: "left", level: 2, content: [{ type: "text", text: heading }] }, ...kids];
        }
        const tAt = kids.findIndex((k) => k.type === "text");
        if (text) {
          const t = pageText([text]) as Extract<PageColumnChild, { type: "text" }>;
          if (tAt >= 0) kids[tAt] = { ...(kids[tAt] as Extract<PageColumnChild, { type: "text" }>), content: t.content };
          else kids.push(t);
        }
        const bAt = kids.findIndex((k) => k.type === "button");
        if (label && bAt >= 0) kids[bAt] = { ...(kids[bAt] as Extract<PageColumnChild, { type: "button" }>), label };
        return { blocks: kids.slice(0, 6) };
      }),
    };
  } else if (a.type === "button" && current.type === "button") {
    const label = whole(a.label);
    if (!label) return { error: GUARD_WORDS.malformed };
    block = { ...current, label };
  } else return { error: GUARD_WORDS.blockKind };
  const { document, problems } = checkPage({ version: 1, blocks: [block], settings: {} });
  if (!document || problems.some((p) => p.level === "fix" && p.blockId === block.id && !/link|form/i.test(p.sentence))) return { error: GUARD_WORDS.malformed };
  const notes = cutNotes(cuts);
  if (screen.hidden) notes.push(GUARD_WORDS.hidden);
  const drafted = pageWordsOf({ blocks: [block] }).join("\n");
  const figures = figuresNotIn(drafted, knownText(payload.sources));
  if (figures.length) notes.push(GUARD_WORDS.figures(figures));
  const avoided = avoidedWordsIn(payload.sources.voice, drafted);
  if (avoided.length) notes.push(GUARD_WORDS.avoided(avoided));
  return { name: clean(shaped.data.name).trim(), block: document.blocks[0]!, explanation: clean(shaped.data.explanation), notes };
}

const URLS = /\bhttps?:\/\/[^\s<>"'()[\]]+/gi;
const EMAILS = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
const PHONES = /(?:\+|\b)\d[\d\s().-]{7,}\d\b/g;
const listOf = (re: RegExp, t: string) => [...t.matchAll(re)].map((m) => m[0].replace(/[.,;:!?]+$/, "").toLowerCase());
const hashtagsOf = (t: string) => [...t.matchAll(/(?<![\p{L}\p{N}_&])#[\p{L}\p{N}_]{1,60}/gu)].map((m) => m[0].toLowerCase());
const mentionsOf = (t: string) => [...t.matchAll(/(?<![\p{L}\p{N}_.])@[A-Za-z0-9_.-]{1,60}/gu)].map((m) => m[0].replace(/[.]+$/, "").toLowerCase());

export type HelperRefusal = "malformed" | "changed" | "long";

/**
 * No figure, mention, hashtag, address or phone number the post's own words lack, no avoided word, and no run of a
 * customer's words not agreed: refused whole, never landing half-checked.
 */
export function guardFit(answer: string, payload: HelperPayload, account: AccountForRender): { refused: HelperRefusal } | { text: string; count: number; limit: number } {
  const shaped = fitShape.safeParse(readJson(answer));
  if (!shaped.success) return { refused: "malformed" };
  const before = payload.sources.text;
  const text = clean(shaped.data.text).trim();
  if (text !== shaped.data.text.trim()) return { refused: "changed" };
  const missing = (re: RegExp | ((t: string) => string[])) => {
    const read = typeof re === "function" ? re : (t: string) => listOf(re, t);
    const had = new Set(read(before));
    return read(text).some((x) => !had.has(x));
  };
  if (missing(URLS) || missing(EMAILS) || missing(PHONES) || missing(hashtagsOf) || missing(mentionsOf)) return { refused: "changed" };
  // The link stays exactly where the post's words had it.
  const link = payload.sources.link;
  if (link && before.includes(link) && !text.includes(link)) return { refused: "changed" };
  if (figuresNotIn(text, before).length) return { refused: "changed" };
  if (avoidedWordsIn(payload.sources.voice, text).length) return { refused: "changed" };
  const screen = screenFor({ brief: before, material: [], pastEmail: "", pastLinks: link ? [link] : [], facts: "", voice: payload.sources.voice, notAgreed: payload.sources.notAgreed, trusted: "", trustedLinks: [], outside: [], hashtags: [], mentions: [] } as unknown as DraftPayload["sources"], { merge: false });
  // A customer's words, or an address (a bare domain included) the post's own words lack.
  if (screen.parts(text.split("\n")).cuts.some((c) => c.kind === "customer" || c.kind === "address")) return { refused: "changed" };
  const r = renderTarget(postForRender({ text, versions: {}, link: link && !before.includes(link) ? link : null }), account);
  if (r.length.used > r.length.max) return { refused: "long" };
  return { text, count: r.length.used, limit: r.length.max };
}

export function guardPageWords(answer: string, payload: HelperPayload): { refused: HelperRefusal } | { pairs: Array<{ title: string; description: string }> } {
  const shaped = pageWordsShape.safeParse(readJson(answer));
  if (!shaped.success) return { refused: "malformed" };
  const page = payload.sources.text;
  // No brief: account and sign-in words are never the page's to ask for in its search words, whatever its words say.
  const sources = { brief: "", voice: payload.sources.voice } as DraftPayload["sources"];
  const screen = screenFor({ brief: page, material: [], pastEmail: "", pastLinks: [], facts: "", voice: payload.sources.voice, notAgreed: payload.sources.notAgreed, trusted: "", trustedLinks: [], outside: [], hashtags: [], mentions: [] } as unknown as DraftPayload["sources"], { merge: false, signIn: true });
  const pairs = shaped.data.pairs
    .map((p) => ({ title: clean(p.title).replace(/\s+/g, " ").trim(), description: clean(p.description).replace(/\s+/g, " ").trim() }))
    .filter((p) => searchWordsPass(p.title, 70, sources, page) && searchWordsPass(p.description, 160, sources, page) && !screen.text(p.title).cuts.length && !screen.text(p.description).cuts.length)
    .slice(0, 5);
  return pairs.length ? { pairs } : { refused: "changed" };
}

/** One plain-text field and nothing else: an answer carrying any other field is refused whole. */
const replyShape = z.object({ text: z.string().trim().min(1).max(4000) }).strict();

const sentencesOf = (text: string) => text.split(/(?<=[.!?])\s+/).filter((x) => x.trim());

/** Whole sentences first, then words, then characters. */
function fit(text: string, max: number, measure: (t: string) => number): { text: string; cut: boolean } {
  if (measure(text) <= max) return { text, cut: false };
  const sentences = sentencesOf(text);
  while (sentences.length > 1 && measure(sentences.join(" ")) > max) sentences.pop();
  const words = sentences.join(" ").split(/\s+/);
  while (words.length > 1 && measure(words.join(" ")) > max) words.pop();
  const chars = [...words.join(" ")];
  while (chars.length > 0 && measure(chars.join("")) > max) chars.pop();
  return { text: chars.join("").trim(), cut: true };
}

/** Notes never quote the author's words. */
export function guardReply(answer: string, payload: DraftPayload): { error: string } | { text: string; notes: string[] } {
  const W = GUARD_WORDS.reply;
  const room = payload.reply;
  if (!room) return { error: W.malformed };
  if (answer.length > DRAFT_ANSWER_MAX) return { error: W.tooLong };
  const shaped = replyShape.safeParse(readJson(answer));
  if (!shaped.success) return { error: W.malformed };
  // An answer goes to the person it answers and may name them: the draft's rule on authors' names is not an answer's.
  const screen = screenFor(payload.sources, { authors: false });
  const read = screen.text(shaped.data.text.replace(/\s+/g, " "));
  const notes: string[] = [];
  const said = new Set<string>();
  for (const c of read.cuts) {
    if (said.has(c.kind)) continue;
    said.add(c.kind);
    notes.push(c.kind === "customer" ? W.theirWords : W.cut[c.kind](read.cuts.filter((x) => x.kind === c.kind).length, null));
  }
  const avoided: string[] = [];
  const kept = sentencesOf(read.kept).filter((sentence) => {
    const found = avoidedWordsIn(payload.sources.voice, sentence);
    for (const w of found) if (!avoided.includes(w)) avoided.push(w);
    return found.length === 0;
  });
  if (avoided.length) notes.push(W.avoided(avoided));
  const fitted = fit(kept.join(" ").replace(/\{first_name\}/g, "[name]").trim(), room.max, room.measure);
  if (!fitted.text) return { error: W.empty };
  if (fitted.cut) notes.push(W.cutToFit(room.network, room.limit));
  if (screen.hidden) notes.push(W.hidden);
  return { text: fitted.text, notes };
}

export interface GuardedBlogPost {
  name: string;
  document: PostDocument;
  pictureIdeas: Array<PictureIdeaOut & { block_id: string }>;
  explanation: string;
  notes: string[];
  testimonialIds: string[];
}

/**
 * Only a kind a page or the blog has; anything the model made up is "a part of another kind", so no word of its own
 * reaches the notes unscreened.
 */
const kindName = (t: string) => (t in PAGE_BLOCK_LABEL || (POST_BLOCK_TYPES as readonly string[]).includes(t) ? t.replace(/_/g, " ") : "a part of another kind");

/**
 * A block of a kind the vocabulary does not have is dropped and named in a note; a known kind that is not as the
 * schema says, or anything the blog's `checkPost` cannot read, refuses the draft whole.
 */
export function guardBlogPost(answer: string, payload: DraftPayload, ctx: { quotes: readonly PlacedQuote[] }): { error: string } | GuardedBlogPost {
  if (answer.length > DRAFT_ANSWER_MAX * 2) return { error: GUARD_WORDS.tooLong };
  const shaped = blogPostShape.safeParse(readJson(answer));
  if (!shaped.success) return { error: GUARD_WORDS.malformed };
  const { sources } = payload;
  const screen = screenFor(sources, { merge: false, signIn: true });
  const cuts: Cut[] = [];
  const notes: string[] = [];
  let links = 0;
  const notInPost: string[] = [];
  const addInEditor: string[] = [];
  const quotes = [...ctx.quotes];
  const placedQuotes: string[] = [];
  const ideas: GuardedBlogPost["pictureIdeas"] = [];
  const whole = (t: string): string | null => {
    const r = screen.text(t);
    cuts.push(...r.cuts);
    return r.cuts.length || !r.kept ? null : r.kept;
  };
  const sentences = (t: string): string => {
    const r = screen.text(t);
    cuts.push(...r.cuts);
    return r.kept;
  };
  // With a mention in the material, every text the draft keeps is screened, its picture ideas too.
  const fromMention = sources.material.some((m) => m.material.kind === "mention");
  const keptIdea = (words: string, shape: PictureIdeaOut["shape"]): PictureIdeaOut | null => {
    const idea = ideaOf(words, shape);
    if (!idea || !fromMention) return idea;
    const r = screen.text(idea.description);
    if (!r.cuts.length) return idea;
    cuts.push(...r.cuts);
    return null;
  };
  const blocks: PostBlock[] = [];
  for (const raw of shaped.data.blocks) {
    if (!(BLOG_POST_ANSWER_BLOCKS as readonly string[]).includes(raw.type)) {
      const into = (POST_BLOCK_TYPES as readonly string[]).includes(raw.type) ? addInEditor : notInPost;
      const named = kindName(raw.type);
      if (!into.includes(named)) into.push(named);
      continue;
    }
    const read = blogPostBlockShape.safeParse(raw);
    if (!read.success) return { error: GUARD_WORDS.malformed };
    const b = read.data;
    switch (b.type) {
      case "heading": {
        const t = whole(b.text);
        if (t) blocks.push({ type: "heading", id: blockId(), align: "left", level: b.level ?? 1, content: [{ type: "text", text: t }] });
        break;
      }
      case "text": {
        const r = screen.parts([...b.paragraphs, ...(b.bullets ?? [])]);
        cuts.push(...r.cuts);
        const paragraphs = r.kept.slice(0, b.paragraphs.length).filter(Boolean);
        const bullets = (b.bullets ?? []).flatMap((_, i) => {
          const at = b.paragraphs.length + i;
          return !r.cut[at] && r.kept[at] ? [r.kept[at]!] : [];
        });
        const t = pageText(paragraphs, bullets);
        if (t) blocks.push(t as PostBlock);
        break;
      }
      case "image": {
        const id = blockId();
        blocks.push({ type: "image", id, src: "", alt: "", href: "", width: 100, align: "center" });
        const idea = b.picture_idea ? keptIdea(b.picture_idea, "wide") : null;
        if (idea) ideas.push({ ...idea, block_id: id });
        break;
      }
      case "button": {
        const label = whole(b.label);
        if (!label) break;
        const to = b.to.trim();
        const kept = to && isSafeHref(to) ? screen.link(to) : null;
        if (to && !kept) links += 1;
        blocks.push({ type: "button", id: blockId(), label, href: kept ?? "", align: "left" });
        break;
      }
      case "divider":
        blocks.push({ type: "divider", id: blockId() });
        break;
      case "quote_here": {
        const q = quotes.shift();
        if (!q) break;
        blocks.push({ type: "quote", id: blockId(), content: q.content, attribution: q.attribution, testimonialId: q.testimonialId });
        placedQuotes.push(q.testimonialId);
        break;
      }
    }
  }
  if (quotes.length) {
    const at = blocks.findIndex((b) => b.type === "text");
    blocks.splice(at === -1 ? blocks.length : at + 1, 0, ...quotes.map((q): PostBlock => ({ type: "quote", id: blockId(), content: q.content, attribution: q.attribution, testimonialId: q.testimonialId })));
    placedQuotes.push(...quotes.map((q) => q.testimonialId));
  }
  let headline = whole(clean(shaped.data.headline).replace(/\s+/g, " ").trim());
  if (!headline) notes.push(GUARD_WORDS.headline);
  headline = (headline ?? "[Headline]").slice(0, POST_LIMITS.headline).trim();
  const standfirst = sentences(clean(shaped.data.standfirst).replace(/\s+/g, " ").trim()).slice(0, POST_LIMITS.standfirst).trim();
  const cover = shaped.data.cover_idea ? keptIdea(shaped.data.cover_idea, "card") : null;
  if (cover) ideas.unshift({ ...cover, block_id: "cover" });
  const inside = sources.material.filter((m) => m.material.kind === "page" && !m.material.outside_words);
  const trustedText = [sources.brief, sources.pastEmail, sources.facts, sources.trusted ?? "", ...inside.flatMap((m) => [m.material.title, ...m.lines.map((l) => l.text)])].join("\n");
  const title = clean(shaped.data.title).replace(/\s+/g, " ").trim();
  const description = clean(shaped.data.description).replace(/\s+/g, " ").trim();
  const titleOk = searchWordsPass(title, POST_LIMITS.title, sources, trustedText) && !screen.text(title).cuts.length;
  const descriptionOk = searchWordsPass(description, POST_LIMITS.description, sources, trustedText) && !screen.text(description).cuts.length;
  const { document, problems } = checkPost({ version: 1, head: { headline, standfirst }, blocks, settings: { title: titleOk ? title : "", description: descriptionOk ? description : "" } });
  if (!document || problems.some((p) => p.level === "fix")) return { error: GUARD_WORDS.malformed };
  if (notInPost.length) notes.push(GUARD_WORDS.notInPost(notInPost));
  if (addInEditor.length) notes.push(GUARD_WORDS.addInEditor(addInEditor));
  if (links) notes.push(GUARD_WORDS.pageLink(links));
  if (title && !titleOk) notes.push(GUARD_WORDS.title);
  if (description && !descriptionOk) notes.push(GUARD_WORDS.description);
  // With a mention in the material, the name and the explanation are screened too, and a cut note says how many, never
  // the sentence.
  const cleanName = clean(shaped.data.name).trim();
  const cleanExplanation = clean(shaped.data.explanation);
  const name = (fromMention ? screen.text(cleanName).kept : cleanName).trim() || "Blog post";
  const explanation = fromMention ? screen.text(cleanExplanation).kept : cleanExplanation;
  notes.push(...cutNotes(cuts, fromMention));
  if (screen.hidden || cleanName !== shaped.data.name.trim() || cleanExplanation !== shaped.data.explanation) notes.push(GUARD_WORDS.hidden);
  const drafted = [name, ...postTexts(document)].join("\n");
  const figures = figuresNotIn(drafted, knownText(sources));
  if (figures.length) notes.push(GUARD_WORDS.figures(figures));
  const avoided = avoidedWordsIn(sources.voice, drafted);
  if (avoided.length) notes.push(GUARD_WORDS.avoided(avoided));
  return { name, document, pictureIdeas: ideas, explanation, notes: [...new Set(notes)], testimonialIds: placedQuotes };
}
