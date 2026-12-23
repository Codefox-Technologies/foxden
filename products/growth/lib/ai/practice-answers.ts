import type { CompletionRequest } from "@codefox/shared/ai";

/**
 * What the practice AI answers, by the asked schema's name and the call's own words. Every choice comes from a stable
 * hash of the ask, never from chance. Each answer must pass the caller's own guard: nothing but the brief's own links
 * and figures, no customer's words, nothing past a network's limit.
 */

export function hashOf(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

const pick = <T>(list: readonly T[], seed: number, salt = 0): T => list[(seed + salt * 7919) % list.length]!;

const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

/** Unescaped; null when the ask has none. */
function tag(text: string, name: string): string | null {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(text);
  return m ? unescape(m[1]!).trim() : null;
}

function attrOf(text: string, name: string, attr: string): string | null {
  const m = new RegExp(`<${name}\\s[^>]*?${attr}="([^"]*)"`).exec(text);
  return m ? unescape(m[1]!) : null;
}

const stripTags = (s: string) => unescape(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const sentencesOf = (s: string) =>
  s
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
const LINK = /https:\/\/[^\s<>"')]+/;
const linkIn = (s: string) => LINK.exec(s)?.[0]?.replace(/[.,;:]+$/, "") ?? null;
const withoutLinks = (s: string) => s.replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
const low = (s: string) => (s && !/^[A-Z]{2}/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);
const noStop = (s: string) => s.replace(/[.!?:;,\s]+$/, "");
const TAIL = /\s+(the|a|an|at|on|of|and|to|for|in|with|by|from|is|are)$/i;
function fit(s: string, max: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  if (one.length <= max) return one;
  const cut = one.slice(0, max + 1);
  const at = cut.lastIndexOf(" ");
  let out = noStop(at > max * 0.5 ? cut.slice(0, at) : one.slice(0, max));
  while (TAIL.test(out)) out = noStop(out.replace(TAIL, ""));
  return out;
}

const TOPICS: ReadonlyArray<[RegExp, string]> = [
  [/open day/i, "the open day"],
  [/price book/i, "the price book"],
  [/mezzanine/i, "mezzanine floors"],
  [/inspect/i, "racking inspections"],
  [/cold store/i, "cold store racking"],
  [/holiday|closed|christmas/i, "our holiday hours"],
  [/refit/i, "warehouse refits"],
  [/pallet/i, "pallet racking"],
  [/shelv/i, "shelving"],
  [/trade counter/i, "the trade counter"],
  [/safety|damage|beam/i, "racking safety"],
  [/newsletter|month/i, "the month on site"],
  [/aisle/i, "narrow aisles"],
  [/fit(ter|ted|ting)?\b|install/i, "fitting on site"],
  [/delivery|lead time|deliver/i, "lead times"],
];
const topicOf = (s: string) => TOPICS.find(([re]) => re.test(s))?.[1] ?? "racking that keeps an aisle working";

function voiceOf(system: string) {
  const list = (label: string) =>
    (new RegExp(`${label}: ([^\\n]*)\\.`).exec(system)?.[1] ?? "")
      .split(",")
      .map((w) => unescape(w.trim()).toLowerCase())
      .filter(Boolean);
  return {
    avoid: list("Never use these words"),
    prefer: list("Prefer these words"),
    signOff: unescape(/Sign off as: ([^\n]*)/.exec(system)?.[1]?.trim() ?? ""),
    hashtags: (/Hashtags only from: ([^\n]*)\./.exec(system)?.[1] ?? "").split(",").map((t) => unescape(t.trim())).filter((t) => t.startsWith("#")),
  };
}
type Voice = ReturnType<typeof voiceOf>;
const voiced = (v: Voice, lines: readonly string[]) => lines.filter((l) => !v.avoid.some((w) => w && l.toLowerCase().includes(w)));

const ASK_PREFIX = /^[^:.!?]{0,60}\b(?:post|email|e-mail|note|message|update|caption|thread|newsletter|tweet)s?\b[^:.!?]{0,40}:\s*/i;
const WRITE_ASK = /^(?:please\s+)?(?:write|draft|make|create|compose|send|put together)\b[^.!?:]*?\b(?:about|on|saying|that|to say|announcing|telling (?:them|people|everyone|customers) (?:that )?)\s+/i;
const TELL = /^(?:please\s+)?(?:tell|remind|let|ask|invite|warn|inform|update|thank|announce to|show)\s+/i;
const STARTS = /^(?:the|our|we|they|it|there|this|these|a|an)$/i;

export function statementOf(line: string): string {
  let s = line.trim();
  s = s.replace(ASK_PREFIX, "");
  s = s.replace(WRITE_ASK, "");
  if (TELL.test(s)) {
    const words = s.replace(TELL, "").split(/\s+/);
    const linked = words.findIndex((w, i) => i > 0 && /^(?:that|about)$/i.test(w));
    const starts = linked > 0 ? linked + 1 : words.findIndex((w, i) => i > 0 && STARTS.test(w));
    if (starts > 0 && starts < words.length) s = words.slice(starts).join(" ");
  }
  return cap(s.trim());
}

/** A link goes in a button, never the words. */
function briefParts(brief: string) {
  // A sentence that was little but its link ("Book at <link>.") goes with it.
  const all = sentencesOf(brief)
    .map((s, i) => (i === 0 ? statementOf(withoutLinks(s)) : withoutLinks(s)))
    .filter((s) => s.split(/\s+/).length >= 3 && !TAIL.test(noStop(s)));
  const lead = noStop(all[0] ?? "");
  return { all, lead, rest: all.slice(1), link: linkIn(brief) };
}

const OPENERS = [
  (t: string) => `Here is the latest from the warehouse floor, and this time it is about ${t}.`,
  (t: string) => `A short note from all of us, about ${t}.`,
  (t: string) => `We have news on ${t}, and we wanted you to hear it from us first.`,
  (t: string) => `Plenty happened on site this month, and most of it comes back to ${t}.`,
];
const CLOSERS = [
  "If you have a question, reply to this email and one of the team will answer it.",
  "As always, reply here if there is anything we can help with.",
  "Thank you for working with us. Reply any time if you want to talk it through.",
  "Questions are welcome: just reply, and you will hear back from a real person on the team.",
];
const BUTTONS: Record<string, readonly string[]> = { "the open day": ["Book your place", "See the day's plan"], "the price book": ["Read the price book"], default: ["Read more", "See the details", "Find out more"] };

function emailBlocks(brief: string, system: string, seed: number, extra: { journey?: { n: string; of: string } | null; past?: string | null } = {}) {
  const v = voiceOf(system);
  const b = briefParts(brief);
  const topic = topicOf(brief);
  const heading = subjectOf(b.lead, topic);
  const opener = extra.journey && Number(extra.journey.n) > 1 && extra.past ? `Following on from our last email, here is the next part.` : pick(OPENERS, seed)(topic);
  const body = voiced(v, [opener, ...b.all.slice(0, 4).map((s) => cap(s.endsWith(".") || s.endsWith("?") || s.endsWith("!") ? s : `${s}.`))]);
  const bullets = b.rest.length >= 3 ? b.rest.slice(0, 4).map((s) => noStop(s)) : null;
  const blocks: Array<Record<string, unknown>> = [
    { type: "heading", level: 1, text: heading },
    { type: "text", paragraphs: ["Hello {first_name},", ...(bullets ? body.slice(0, 2) : body)] },
  ];
  if (bullets) blocks.push({ type: "text", paragraphs: ["In short:"], bullets });
  if (b.link) blocks.push({ type: "button", label: pick(BUTTONS[topic] ?? BUTTONS.default!, seed), href: b.link });
  blocks.push({ type: "text", paragraphs: voiced(v, [pick(CLOSERS, seed, 1)]).concat(v.signOff ? [v.signOff] : []) });
  return { heading, topic, blocks, lead: b.lead };
}

function subjectOf(lead: string, topic: string): string {
  const said = cap(noStop(lead));
  return said && said.length <= 58 ? said : cap(fit(topic, 58));
}

function subjectsFor(lead: string, topic: string, seed: number, count: number): Array<{ subject: string; preview: string }> {
  const leadLine = subjectOf(lead, topic);
  const all = [
    { subject: leadLine, preview: `What it means for you, and what happens next.` },
    { subject: fit(`News on ${topic}`, 58), preview: `${cap(noStop(lead).length && noStop(lead).length <= 84 ? noStop(lead) : fit(topic, 84))}, in a few short lines.` },
    { subject: fit(`From the warehouse floor: ${topic}`, 58), preview: "The short version, from the people who fit it." },
    { subject: fit(`What is new with ${topic}`, 58), preview: "Two minutes to read, and a reply goes to a real person." },
    { subject: fit(`A quick word on ${topic}`, 58), preview: fit(`${cap(lead || topic)}.`, 108) },
    { subject: fit(`Your update: ${topic}`, 58), preview: "What changed, and what it means on your site." },
    { subject: fit(`This month: ${topic}`, 58), preview: "Plain news from our team, with nothing to sign up for." },
  ];
  // The first is always what the brief says; the others vary with the ask.
  const others = all.slice(1);
  const start = seed % others.length;
  return [all[0]!, ...Array.from({ length: count - 1 }, (_, i) => others[(start + i) % others.length]!)];
}

function studioDraft(r: CompletionRequest, seed: number): unknown {
  const brief = tag(r.user, "brief") ?? "";
  const journey = /<journey name="([^"]*)" email="(\d+)" of="(\d+)"/.exec(r.user);
  const past = attrOf(r.user, "past_email", "subject");
  const made = emailBlocks(brief, r.system, seed, { journey: journey ? { n: journey[2]!, of: journey[3]! } : null, past });
  const material = (r.user.match(/<material /g) ?? []).length;
  return {
    name: fit(journey ? `${unescape(journey[1]!)}, email ${journey[2]}` : made.heading, 78),
    subjects: subjectsFor(made.lead, made.topic, seed, 3),
    blocks: made.blocks,
    explanation: `A practice draft, written from your brief's own words about ${made.topic}.${material ? ` It had ${material === 1 ? "one piece" : `${material} pieces`} of material to hand and quotes none of it.` : ""} Read it and put it in your words before it goes anywhere.`,
  };
}

function emailDraft(r: CompletionRequest, seed: number): unknown {
  const notes = tag(r.user, "notes") ?? r.user;
  const made = emailBlocks(notes, r.system, seed);
  return { preheader: fit(`${cap(made.lead || made.topic)}.`, 140), blocks: made.blocks };
}

function subjectLines(r: CompletionRequest, seed: number): unknown {
  const email = tag(r.user, "email") ?? "";
  const current = tag(r.user, "current_subject") ?? "";
  const lead = noStop(sentencesOf(withoutLinks(email)).find((s) => !/^hello\b/i.test(s)) ?? current);
  return { subjects: subjectsFor(lead, topicOf(`${current} ${email}`), seed, 7) };
}

function networksOf(user: string): Array<{ network: string; limit: number }> {
  return [...user.matchAll(/<network name="([a-z_]+)" limit="(\d+)"\/>/g)].map((m) => ({ network: m[1]!, limit: Number(m[2]) })).sort((a, b) => b.limit - a.limit);
}

const PICTURES = [
  "Tall green racking down a long aisle, pallets on every level, soft morning light from high windows, calm and orderly",
  "A fitter checking a beam label in a narrow aisle, warm light, steady and careful",
  "A steel mezzanine over a busy trade counter, stairs on the left, bright and open",
  "Rows of orange beams and blue uprights seen from the end of an aisle, cool light, quiet before the shift",
  "Pallets wrapped and ready on new racking, late afternoon sun across the floor, a sense of a job finished",
];

function postDraft(r: CompletionRequest, seed: number): unknown {
  const v = voiceOf(r.system);
  const brief = tag(r.user, "brief") ?? "";
  const current = tag(r.user, "current_post");
  const series = /<series name="([^"]*)" week="(\d+)"/.exec(r.user);
  const nets = networksOf(r.user);
  const b = briefParts(brief);
  const topic = topicOf(`${brief} ${current ?? ""}`);
  const tagLine = v.hashtags.length ? ` ${pick(v.hashtags, seed)}` : "";
  const lead = series ? `${unescape(series[1]!)}, week ${series[2]}: ${low(b.lead || topic)}.` : `${cap(b.lead || topic)}.`;
  const middle = voiced(v, [...b.rest.slice(0, 2).map((s) => cap(s)), pick(["Ask us how it would work in your warehouse.", "Questions welcome, as always.", "Get in touch if your aisles need the same.", "More from site soon."], seed)]);
  const full = [current ? current.trim() : "", lead, ...middle].filter(Boolean).join(" ") + tagLine;
  const longest = nets[0]?.limit ?? 3_000;
  const sized = (max: number) => {
    const room = max - tagLine.length - 4;
    const parts = [current ? current.trim() : "", lead, ...middle].filter(Boolean);
    let out = "";
    for (const p of parts) if ((out ? `${out} ${p}` : p).length <= room) out = out ? `${out} ${p}` : p;
    return `${out || fit(lead, room)}${tagLine}`;
  };
  const text = full.length <= longest - 4 ? full : sized(longest);
  const versions = Object.fromEntries(nets.filter((n) => n.limit < text.length + 4).map((n) => [n.network, sized(n.limit)]));
  const instagram = nets.some((n) => n.network === "instagram");
  return {
    name: fit(series ? `${unescape(series[1]!)}, week ${series[2]}` : cap(b.lead || topic), 78),
    text,
    versions,
    link: b.link,
    picture_idea: { description: pick(PICTURES, seed), shape: instagram ? "square" : "card" },
    explanation: `A practice draft from your brief, about ${topic}, written for ${nets.length === 1 ? "one network" : `${nets.length} networks`}${Object.keys(versions).length ? ", with a shorter version where a network's limit is lower" : ""}. Read it before it goes anywhere.`,
  };
}

function postFit(r: CompletionRequest): unknown {
  const words = tag(r.user, "post") ?? "";
  const limit = Number(attrOf(r.user, "post", "limit") ?? 280);
  const link = attrOf(r.user, "post", "link");
  const parts = sentencesOf(words);
  const room = limit - 6;
  let out = "";
  for (const p of parts) {
    const next = out ? `${out} ${p}` : p;
    if (next.length <= room) out = next;
  }
  if (!out) out = fit(words, room);
  // Fewer sentences when it already fits, so Shorten always shortens.
  if (out === words.trim() && parts.length > 1) out = parts.slice(0, -1).join(" ");
  if (link && words.includes(link) && !out.includes(link)) out = `${fit(out, Math.max(0, room - link.length - 1))} ${link}`;
  return { text: out };
}

function pageDraft(r: CompletionRequest, seed: number): unknown {
  const v = voiceOf(r.system);
  const brief = tag(r.user, "brief") ?? "";
  const b = briefParts(brief);
  const topic = topicOf(brief);
  const form = r.system.includes("mark where it goes with form_here");
  const quotes = (r.user.match(/<placed_quote /g) ?? []).length;
  const heading = fit(cap(b.lead || topic), 120);
  const blocks: Array<Record<string, unknown>> = [
    { type: "hero", heading, text: fit(voiced(v, [pick(OPENERS, seed)(topic)])[0] ?? "", 300), button_label: form ? "Save your place" : b.link ? "Find out more" : "", button_to: form ? "form" : (b.link ?? ""), picture_idea: pick(PICTURES, seed) },
    { type: "text", paragraphs: voiced(v, b.all.length ? b.all.slice(0, 3).map((s) => cap(s)) : [`Everything you need to know about ${topic}, in plain words.`]) },
    {
      type: "columns",
      columns: [
        { heading: "Planned with you", text: "We walk the floor with you first, and plan around how your team really works." },
        { heading: "Fitted by our own team", text: "Our fitters do the work themselves, and leave the site tidy at the end of each day." },
        { heading: "Checked after", text: "Every run is checked and labelled before we hand it over." },
      ],
    },
    ...Array.from({ length: quotes }, () => ({ type: "quote_here" })),
    ...(form ? [{ type: "form_here" }] : b.link ? [{ type: "button", label: "Find out more", to: b.link }] : []),
  ];
  return { name: fit(heading, 78), title: fit(heading, 68), description: fit(`${cap(b.lead || topic)}. Planned, fitted and checked by our own team.`, 158), blocks, explanation: `A practice page from your brief, about ${topic}.${form ? " The sign-up form sits after the columns." : ""} Read every block before you use it.` };
}

function pageBlock(r: CompletionRequest, seed: number): unknown {
  const type = attrOf(r.user, "current_block", "type") ?? "text";
  const current = tag(r.user, "current_block") ?? "";
  const brief = tag(r.user, "brief") ?? "";
  const columns = Number(/and its (\d) columns/.exec(r.system)?.[1] ?? 3);
  const topic = topicOf(`${brief} ${current}`);
  const said = sentencesOf(current);
  const line = fit(cap(noStop(briefParts(brief).lead || said[0] || topic)), 200);
  const block =
    type === "hero"
      ? { type, heading: line, text: fit(pick(OPENERS, seed)(topic), 300), button_label: "Find out more" }
      : type === "heading"
        ? { type, text: line }
        : type === "columns"
          ? { type, columns: Array.from({ length: columns }, (_, i) => ({ heading: pick(["Planned with you", "Fitted by our own team", "Checked after", "Ready on the day"], seed, i), text: pick(["Plain answers, and a plan that fits your floor.", "Our own fitters, start to finish.", "Every run labelled and checked.", "No surprises once the work starts."], seed, i) })) }
          : type === "button"
            ? { type, label: pick(["Find out more", "See how it works", "Talk to our team"], seed) }
            : { type: "text", paragraphs: [`${line}.`, pick(CLOSERS, seed)] };
  return { name: fit(`${cap(type)} block, rewritten`, 78), block, explanation: "A practice rewrite: the same block, plainer words, its links and pictures left as they were." };
}

function pageWords(r: CompletionRequest, seed: number): unknown {
  const page = stripTags(tag(r.user, "page") ?? "");
  const topic = topicOf(page);
  const lines = sentencesOf(page).filter((s) => s.length > 12);
  const first = noStop(lines[0] ?? cap(topic));
  const pairs = Array.from({ length: 7 }, (_, i) => ({
    title: fit(pick([cap(first), `${cap(topic)}, planned and fitted`, `${cap(topic)} from our own team`, `About ${topic}`, `${cap(topic)}: how it works`], seed, i), 68),
    description: fit(pick([`${cap(first)}. Planned, fitted and checked by our own team.`, `${cap(noStop(lines[1] ?? first))}. Read how it works.`, `Everything about ${topic}, in plain words, from the people who fit it.`], seed, i), 158),
  }));
  return { pairs };
}

function blogPost(r: CompletionRequest, seed: number): unknown {
  const v = voiceOf(r.system);
  const brief = tag(r.user, "brief") ?? "";
  const b = briefParts(brief);
  const topic = topicOf(brief);
  const quotes = (r.user.match(/<placed_quote /g) ?? []).length;
  const headline = fit(cap(b.lead || topic), 120);
  const blocks: Array<Record<string, unknown>> = [
    { type: "text", paragraphs: voiced(v, [pick(OPENERS, seed)(topic), ...b.all.slice(0, 2).map((s) => cap(s))]) },
    { type: "heading", level: 1, text: "What we did" },
    { type: "text", paragraphs: voiced(v, b.rest.length ? b.rest.slice(0, 3).map((s) => cap(s)) : ["We planned it with the team on site, fitted it in stages and checked every run before handing it over."]) },
    { type: "image", picture_idea: pick(PICTURES, seed, 1) },
    ...Array.from({ length: quotes }, () => ({ type: "quote_here" })),
    { type: "heading", level: 1, text: "What it means for you" },
    { type: "text", paragraphs: [pick(CLOSERS, seed)], bullets: ["Plan the work around your busiest days", "Ask for the inspection notes", "Keep every beam labelled"] },
    ...(b.link ? [{ type: "button", label: "Find out more", to: b.link }] : []),
  ];
  return {
    name: fit(headline, 78),
    headline,
    standfirst: fit(`${cap(topic)}, told by the team that does the work.`, 280),
    title: fit(headline, 68),
    description: fit(`${cap(b.lead || topic)}. Told by the team that plans, fits and checks it.`, 158),
    cover_idea: pick(PICTURES, seed, 2),
    blocks,
    explanation: `A practice post from your brief, about ${topic}. Read every block before you use it.`,
  };
}

const PHRASES: Record<string, Record<string, string>> = {
  fr: { hello: "Bonjour", "thank you": "Merci", team: "équipe", racking: "rayonnages", warehouse: "entrepôt", "open day": "journée portes ouvertes", news: "nouvelles", today: "aujourd'hui", and: "et", our: "notre", your: "votre", with: "avec", for: "pour", new: "nouveau", "read more": "en savoir plus" },
  de: { hello: "Hallo", "thank you": "Danke", team: "Team", racking: "Regale", warehouse: "Lager", "open day": "Tag der offenen Tür", news: "Neuigkeiten", today: "heute", and: "und", our: "unser", your: "Ihr", with: "mit", for: "für", new: "neu", "read more": "mehr lesen" },
  es: { hello: "Hola", "thank you": "Gracias", team: "equipo", racking: "estanterías", warehouse: "almacén", "open day": "jornada de puertas abiertas", news: "noticias", today: "hoy", and: "y", our: "nuestro", your: "su", with: "con", for: "para", new: "nuevo", "read more": "leer más" },
  nl: { hello: "Hallo", "thank you": "Dank je", team: "team", racking: "stellingen", warehouse: "magazijn", "open day": "open dag", news: "nieuws", today: "vandaag", and: "en", our: "ons", your: "uw", with: "met", for: "voor", new: "nieuw", "read more": "lees meer" },
  af: { hello: "Hallo", "thank you": "Dankie", team: "span", racking: "rakke", warehouse: "pakhuis", "open day": "opedag", news: "nuus", today: "vandag", and: "en", our: "ons", your: "jou", with: "met", for: "vir", new: "nuut", "read more": "lees meer" },
};
const LANGS: ReadonlyArray<[RegExp, string]> = [
  [/into French/, "fr"],
  [/into German/, "de"],
  [/into Spanish/, "es"],
  [/into Dutch/, "nl"],
  [/into Afrikaans/, "af"],
];

function translation(r: CompletionRequest): unknown {
  const code = LANGS.find(([re]) => re.test(r.system))?.[1];
  const words = code ? PHRASES[code]! : {};
  const keys = Object.keys(words).sort((a, b) => b.length - a.length);
  const turn = (s: string) => keys.reduce((out, k) => out.replace(new RegExp(`\\b${k}\\b`, "gi"), (m) => (m[0] === m[0]!.toUpperCase() ? cap(words[k]!) : words[k]!)), s);
  let given: { subject?: string; document: unknown };
  try {
    given = JSON.parse(r.user) as typeof given;
  } catch {
    return { document: {}, notes: [] };
  }
  // Nothing that is a key, a link or an id.
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, k === "text" && o.type === "text" && typeof x === "string" ? turn(x) : walk(x)]));
    }
    return v;
  };
  const language = /into ([A-Z][a-z]+)/.exec(r.system)?.[1] ?? "the other language";
  return {
    document: walk(given.document),
    ...(given.subject !== undefined ? { subject: turn(given.subject) } : {}),
    notes: [`A practice translation: only common words were put into ${language}. A person translates the rest before it is used.`],
  };
}

function answering(user: string): string {
  const m = /<material [^>]*answering="true"[^>]*>([\s\S]*?)<\/material>/.exec(user);
  return stripTags(m?.[1] ?? user);
}

const POSITIVE = /\b(great|love|loved|brilliant|excellent|recommend|thanks|thank|quick|helpful|good|happy|solid|perfect|impressed|smooth|tidy|on time)\b/i;
const NEGATIVE = /\b(late|broken|damaged?|poor|bad|terrible|slow|delay(ed)?|complain\w*|wrong|disappoint\w*|awful|issue|problem|never again|still waiting|rude)\b/i;
const moodOf = (s: string) => (POSITIVE.test(s) && NEGATIVE.test(s) ? "mixed" : NEGATIVE.test(s) ? "negative" : POSITIVE.test(s) ? "positive" : "neutral");

function inboxReply(r: CompletionRequest, seed: number): unknown {
  if (/to a reply to a sales email/.test(r.system)) {
    const reply = tag(r.user, "reply") ?? "";
    const text = {
      interested: "Thank you for getting back to me. I would be glad to talk it through: would [day] suit you for a short call?",
      not_now: "Thank you, that makes sense. I will leave it with you for now, and you can reply here whenever the time is right.",
      wrong_person: "Thank you for letting me know. Could you tell me who looks after this, so I can write to them instead?",
      left_alone: "Understood, and thank you for saying so. I will not write again.",
      other: "Thank you for your reply. I am happy to answer any questions you have about it.",
    }[sortLabel(reply)];
    return { text };
  }
  const max = Number(/at most (\d+) characters/.exec(r.system)?.[1] ?? 280);
  const words = answering(r.user);
  const topic = topicOf(words);
  const mood = moodOf(words);
  const asked = words.includes("?");
  const text =
    mood === "negative" || mood === "mixed"
      ? pick(["Sorry to hear this, and thank you for telling us. We want to put it right: send us a message with your order details and we will look into it today.", "Thank you for raising it, and sorry it fell short. Message us your order details and someone from the team will pick it up straight away."], seed)
      : asked
        ? pick([`Thanks for asking. For ${topic} the answer depends on your site, so send us a message and we will check it for you. [lead time] is a fair guide.`, `Good question. Send us a message with a few details of your site and we will come back with a straight answer on ${topic}.`], seed)
        : mood === "positive"
          ? pick(["Thank you, that is good to hear. We will pass it on to the fitters who did the work.", "Thank you for this. The team on site will be glad to read it."], seed)
          : pick([`Thanks for this. We are always glad to talk about ${topic}, so get in touch any time.`, "Thanks for mentioning us. If you ever want to talk it through, our team is happy to help."], seed);
  return { text: fit(text, max) };
}

function outreachLine(r: CompletionRequest, seed: number): unknown {
  const reason = withoutLinks(/Why we are writing: (.*)/.exec(r.user)?.[1] ?? "");
  const company = /Company: (.*)/.exec(r.user)?.[1]?.trim() ?? "unknown";
  if (reason && reason !== "no reason given") {
    const said = noStop(fit(reason, 180));
    return { line: pick([`${cap(said)}, which is why this note comes to you.`, `${cap(said)}, so a short note from us seemed worth sending.`, `${cap(said)}: that is what made us write.`], seed) };
  }
  return { line: company !== "unknown" ? pick([`A short note for the team at ${company}, about racking that keeps an aisle working.`, `This is for whoever looks after the warehouse at ${company}.`], seed) : "A short note about racking that keeps an aisle working, and the team that fits it." };
}

function sortLabel(reply: string): "interested" | "not_now" | "wrong_person" | "left_alone" | "other" {
  if (/\b(unsubscribe|remove me|stop (emailing|writing)|do not (email|contact)|don't (email|contact)|no more emails)\b/i.test(reply)) return "left_alone";
  if (/\b(not the right person|wrong person|no longer (work|with)|left the company|not my area|speak to my colleague)\b/i.test(reply)) return "wrong_person";
  if (/\b(not now|next year|later|busy|in a few months|maybe in|come back)\b/i.test(reply)) return "not_now";
  if (/^\W*(no|nope|no,? thanks?|no,? thank you|(we are |i am |i'm )?not interested)\W*$/i.test(reply)) return "left_alone";
  if (/\b(yes|interested|call me|send (me )?(a )?quote|tell me more|price|book|sounds good|keen)\b/i.test(reply)) return "interested";
  return "other";
}

function readMoods(r: CompletionRequest): unknown {
  const json = r.user.slice(r.user.indexOf("\n") + 1);
  let data: { intents?: unknown[]; watch_items: Array<{ n: number; name: string }>; mentions: Array<{ n: number; items: number[]; title?: string; words?: string }> };
  try {
    data = JSON.parse(json) as typeof data;
  } catch {
    return { m: [] };
  }
  return {
    m: data.mentions.map((m) => {
      const words = `${m.title ?? ""} ${m.words ?? ""}`;
      const named = m.items.find((i) => {
        const item = data.watch_items.find((w) => w.n === i);
        return item && words.toLowerCase().includes(item.name.toLowerCase());
      });
      return { n: m.n, about: named ?? m.items[0] ?? 0, mood: moodOf(words), ...(data.intents?.length ? { intent: 0 } : {}) };
    }),
  };
}

const THEMES: ReadonlyArray<[RegExp, string]> = [
  [/deliver|lead time|arriv|late|wait|on time/i, "Lead times and delivery"],
  [/fit(ter|ted|ting)?\b|install|on site|crew|tidy/i, "Fitting on site"],
  [/price|cost|quote|expensive|cheap|value/i, "Prices and quotes"],
  [/strong|sturdy|quality|steel|beam|solid|damage/i, "How the racking holds up"],
  [/phone|email|answer|help|support|friendly|service|call/i, "Help from the team"],
  [/order|website|online|form|account/i, "Ordering"],
];

function summary(r: CompletionRequest): unknown {
  let answers: Array<{ n: number; w: string }>;
  try {
    answers = JSON.parse(r.user) as typeof answers;
  } catch {
    return { themes: [], overall: "" };
  }
  const byTheme = new Map<string, number[]>();
  for (const a of answers) {
    const theme = THEMES.find(([re]) => re.test(a.w))?.[1] ?? "Other thoughts";
    byTheme.set(theme, [...(byTheme.get(theme) ?? []), a.n]);
  }
  const themes = [...byTheme.entries()]
    .filter(([, ns]) => ns.length >= 2)
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 6)
    .map(([title, ns]) => {
      const moods = ns.map((n) => moodOf(answers.find((a) => a.n === n)?.w ?? ""));
      const good = moods.filter((m) => m === "positive").length;
      const bad = moods.filter((m) => m === "negative" || m === "mixed").length;
      const line = good > bad ? "Mostly praise: readers say this went well for them." : bad > good ? "Mostly worries: readers say this is where things fell short." : "Mixed: some readers are pleased, others want it to be better.";
      return { title, line, answers: ns };
    });
  const top = themes.map((t) => t.title.toLowerCase());
  return { themes, overall: top.length ? `Read by the practice AI. Most of what readers wrote is about ${top[0]}${top[1] ? `, then ${top[1]}` : ""}.` : "Read by the practice AI. The answers do not share a theme yet." };
}

const SITE_STOP = new Set(
  (
    "nothing something anything everything never always today week year years thing things about above after again also been before being below between both could does doing down during each even every from further have having here hers herself himself into itself just more most much must myself only other ours ourselves over same should some such than that their theirs them themselves then there these they this those through under until very want were what when where which while whom will with would your yours yourself yourselves make made many like well back come came take need know still really things thing something anything ever within without upon onto around across along because though although whether shall might cannot used using gets getting goes going away once also okay sure " +
    "avec dans pour sans sous chez vers entre depuis pendant nous vous elle elles leur leurs notre votre mais donc ainsi alors aussi comme plus moins très tout tous toute toutes cette celle celui ceux dont être avoir sont était étaient fait faire peut peuvent chaque même encore déjà bien quand quel quelle quels quelles sommes êtes avons avez sera seront autre autres après avant cela ceci lors selon contre puis parce afin toujours jamais rien chose choses voici voilà " +
    "home menu contact contactez cookie cookies privacy login search click page pages copyright rights reserved accept skip content main navigation toggle close read more accueil mentions légales tous droits réservés politique confidentialité lire suite"
  ).split(" "),
);
const HYPE: Record<"en" | "fr", readonly string[]> = {
  en: ["cutting-edge", "world-class", "synergy", "game-changing", "leverage", "best-in-class", "disruptive", "revolutionary", "seamless", "next-level"],
  fr: ["révolutionnaire", "incontournable", "disruptif", "synergie", "innovant", "leader du marché", "haut de gamme", "exceptionnel"],
};

function sitePages(user: string): Array<{ lang: string | null; text: string }> {
  return [...user.matchAll(/<page\b([^>]*)>([\s\S]*?)<\/page>/g)].map((m) => ({ lang: /\blang="([^"]*)"/.exec(m[1]!)?.[1] ?? null, text: unescape(m[2]!).replace(/\s+/g, " ").trim() }));
}

/** Null for a contraction. */
function siteWord(raw: string): string | null {
  const w = raw.replace(/^(\p{L}{1,2}|qu|jusqu|lorsqu|puisqu)['’]/iu, "").replace(/['’]s$/i, "").replace(/^-+|-+$/g, "");
  return /['’]/.test(w) ? null : w;
}

/** Ties go to the longer, then the first. */
function favouredWords(text: string, max: number): string[] {
  const counts = new Map<string, { n: number; at: number; forms: Map<string, number> }>();
  const see = (key: string, form: string, initial: boolean) => {
    const c = counts.get(key) ?? { n: 0, at: counts.size, forms: new Map<string, number>() };
    c.n++;
    if (!initial || !c.forms.size) c.forms.set(form, (c.forms.get(form) ?? 0) + (initial ? 0 : 1));
    counts.set(key, c);
  };
  const phrases = new Map<string, { n: number; at: number; forms: Map<string, number> }>();
  for (const sentence of text.split(/[.!?;:,()«»"“”|…]+/)) {
    const tokens = (sentence.match(/[\p{L}][\p{L}'’-]*/gu) ?? []).map(siteWord);
    tokens.forEach((w, i) => {
      if (!w || w.length < 4 || SITE_STOP.has(w.toLowerCase())) return;
      see(w.toLowerCase(), w, i === 0);
      const next = tokens[i + 1];
      if (next && next.length >= 4 && !SITE_STOP.has(next.toLowerCase())) {
        const key = `${w} ${next}`.toLowerCase();
        const p = phrases.get(key) ?? { n: 0, at: phrases.size, forms: new Map<string, number>() };
        p.n++;
        p.forms.set(`${w} ${next}`, (p.forms.get(`${w} ${next}`) ?? 0) + 1);
        phrases.set(key, p);
      }
    });
  }
  const form = (c: { forms: Map<string, number> }) => [...c.forms.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  const rank = <T extends { n: number; at: number }>(m: Map<string, T>) => [...m.entries()].sort((a, b) => b[1].n - a[1].n || b[0].length - a[0].length || a[1].at - b[1].at);
  const out = rank(phrases)
    .filter(([, p]) => p.n >= 2)
    .slice(0, 3)
    .map(([, p]) => form(p));
  for (const [key, c] of rank(counts)) {
    if (out.length >= max) break;
    if (!out.some((o) => o.toLowerCase().split(" ").includes(key))) out.push(form(c));
  }
  return out;
}

function siteTone(text: string, fr: boolean): string {
  const sentences = sentencesOf(text).filter((s) => /\p{L}/u.test(s));
  const words = text.match(/[\p{L}][\p{L}'’-]*/gu) ?? [];
  if (words.length < 20) return 'The site has too few words to hear much of a voice yet. Write plainly, in short sentences, and speak to the reader as "you".';
  const count = (re: RegExp) => (text.match(re) ?? []).length;
  const we = count(fr ? /\b(nous|notre|nos)\b/giu : /\b(we|our|ours|us)\b/gi);
  const you = count(fr ? /(?<!\p{L})(vous|votre|vos)(?!\p{L})/giu : /\b(you|your|yours)\b/gi);
  const [weWord, youWord] = fr ? ['"nous"', '"vous"'] : ['"we"', '"you"'];
  const who =
    we && you
      ? `It speaks as ${weWord} and talks straight to the reader as ${youWord}, so it reads like a conversation.`
      : we
        ? `It speaks as ${weWord} about its own work and says less to the reader directly.`
        : you
          ? `It talks straight to the reader as ${youWord}, with the company itself kept in the background.`
          : `It describes the work in the third person, with little ${weWord} or ${youWord}.`;
  const avg = Math.round(words.length / Math.max(1, sentences.length));
  const length =
    avg <= 12 ? `Sentences are short, about ${avg} words on average, and plain.` : avg <= 20 ? `Sentences are of middling length, about ${avg} words, and easy to follow.` : `Sentences run long, about ${avg} words, which gives it a more formal, careful feel.`;
  const per = (n: number) => n / Math.max(1, sentences.length);
  const contractions = count(/\b\p{L}+['’](re|ve|ll|t|m|d)\b/giu);
  const mark =
    per(count(/!/g)) > 0.1
      ? "Exclamation marks give it some energy, so a warm, upbeat line fits."
      : per(count(/\?/g)) > 0.08
        ? "It asks the reader questions, which keeps it friendly."
        : !fr && contractions >= 2
          ? "Contractions keep it relaxed rather than formal."
          : "It stays calm and measured, with few exclamation marks or questions.";
  return `${who} ${length} ${mark}`;
}

/**
 * Voice from a website. `VOICE_FROM_SITE_SCHEMA_NAME` (`lib/studio/voice-from-site.ts`) is written here as its
 * literal so this file stays pure.
 */
function voiceFromSite(r: CompletionRequest, seed: number): unknown {
  const pages = sitePages(r.user);
  const text = pages.map((p) => p.text).join(" ");
  const fr = /^fr\b/i.test(pages.find((p) => p.lang)?.lang ?? "");
  const use = favouredWords(text, 8);
  const lower = text.toLowerCase();
  const hype = HYPE[fr ? "fr" : "en"];
  const avoid = Array.from({ length: hype.length }, (_, i) => hype[(seed + i) % hype.length]!)
    .filter((w) => !lower.includes(w) && !lower.includes(w.replace(/-/g, " ")) && !use.some((u) => u.toLowerCase() === w))
    .slice(0, 5);
  const [a, b, c] = [use[0] ?? (fr ? "notre travail" : "our work"), use[1] ?? (fr ? "notre équipe" : "our team"), use[2] ?? (fr ? "nos clients" : "the people we work with")];
  const email = fr
    ? pick([`Bonjour, un petit mot pour vous parler de ${a} et de ${b}. Répondez simplement à ce message si vous voulez en savoir plus.`, `Bonjour, voici ce qui change chez nous : ${a}, ${b} et ${c}. Nous serons ravis d'en parler avec vous.`], seed)
    : pick([`Hello, a short note from us about ${a} and ${b}. If you would like to know more, just reply and we will tell you.`, `Hello, we thought you would like to hear what is new with ${a}, and with ${b} too.`], seed);
  const social = fr
    ? pick([`${cap(a)}, ${b} et ${c} : voilà notre semaine. Passez nous voir !`, `Cette semaine, place à ${a}. Demandez-nous ${b} lors de votre prochaine visite.`], seed, 1)
    : pick([`${cap(a)}, ${b} and ${c}: that is what this week looks like for us. Come and see.`, `This week is all about ${a}. Ask us about ${b} next time you are in.`], seed, 1);
  return {
    tone: siteTone(text, fr),
    words_to_use: use,
    words_to_avoid: avoid,
    examples: [
      { label: "An email opening", text: fit(email, 280) },
      { label: "A social post", text: fit(social, 280) },
    ],
  };
}

/** Any other shape: each field filled from the schema, so an answer always reads as asked. */
function fromSchema(schema: unknown, seed: number, depth = 0): unknown {
  const s = (schema ?? {}) as { type?: unknown; enum?: unknown[]; properties?: Record<string, unknown>; items?: unknown; required?: string[] };
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type;
  if (s.enum?.length) return s.enum[seed % s.enum.length];
  if (type === "object") return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v], i) => [k, fromSchema(v, seed + i, depth + 1)]));
  if (type === "array") return depth > 4 ? [] : [fromSchema(s.items, seed, depth + 1)];
  if (type === "integer" || type === "number") return 0;
  if (type === "boolean") return false;
  return pick(["A practice answer about racking that keeps an aisle working.", "A practice answer, written from what was asked."], seed);
}

const KINDS: Record<string, (r: CompletionRequest, seed: number) => unknown> = {
  studio_draft: studioDraft,
  email_draft: emailDraft,
  subject_lines: subjectLines,
  studio_post_draft: postDraft,
  studio_post_fit: postFit,
  studio_page_draft: pageDraft,
  studio_page_block: pageBlock,
  studio_page_words: pageWords,
  studio_blog_post_draft: blogPost,
  studio_translation: translation,
  inbox_reply: inboxReply,
  outreach_line: outreachLine,
  reply_sort: (r) => ({ label: sortLabel(tag(r.user, "reply") ?? r.user) }),
  mention_moods: readMoods,
  survey_summary: summary,
  studio_voice_from_site: voiceFromSite,
};

export function practiceAnswer(r: CompletionRequest): string {
  const seed = hashOf(`${r.schema?.name ?? ""}\n${r.user}\n${(r.messages ?? []).length}`);
  if (!r.schema) return `A practice answer about ${topicOf(r.user)}, written from what was asked.`;
  const kind = KINDS[r.schema.name];
  return JSON.stringify(kind ? kind(r, seed) : fromSchema(r.schema.schema, seed));
}

export const PRACTICE_KINDS = Object.keys(KINDS);
