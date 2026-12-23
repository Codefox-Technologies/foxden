
/** Client-safe: no server import. */

export const IDEA_NOTE_MAX = 200;

export const IDEA_COPY = {
  make: "Make it an idea",
  clear: "Not an idea any more",
  dialogTitle: "Make it an idea for the studio",
  dialogLine: "It waits on Studio under Ideas from what people said. A draft made from it says what they meant in your words, never theirs.",
  noteLabel: "Why it is worth a post",
  noteHint: "It shows beside the idea on Studio.",
  notePlaceholder: "Customers love the stool: worth a post of its own.",
  save: "Save the idea",
  saved: "Saved as an idea for the studio.",
  cleared: "Taken off the studio's ideas.",
  cardTitle: "Ideas from what people said",
  cardAside: "What people wrote that is worth a post. A draft says it in your words, never theirs.",
  quote: "Quote it, with a link",
  unquote: "Say it in our words instead",
  quoted: "A studio draft may quote it, with who wrote it and a link to it.",
  unquoted: "A studio draft says it in your words again.",
  draftFrom: "Draft from this",
  drafted: "Drafted",
  savedBy: (name: string | null) => (name ? `Saved by ${name}` : "Saved"),
} as const;

export const IDEA_REFUSE = {
  noteLong: `Keep the line to ${IDEA_NOTE_MAX} characters.`,
  noteShape: "The line is words, or nothing.",
  gone: "Its words are no longer kept, so there is nothing to draft from.",
  notToAi: "Its source's terms keep what was written from AI (Reddit's always, a data provider's unless ticked), so the studio cannot draft from it.",
  quotePerson: "A person marks a mention to quote: it is their judgement that the author may be quoted.",
  quoteTerms: "Its source's terms keep what was written short (LinkedIn's comments, Reddit, a provider that keeps less), so it is never quoted.",
  quoteNoLink: "This mention has no web address to link to, so it cannot be quoted.",
} as const;

export const SUGGEST_COPY = {
  button: "Suggest a reply",
  busy: "Writing a suggestion",
  line: "Written by the AI from what they wrote; read it before you send it.",
  by: "The studio",
  clear: "Clear the suggestion",
  cleared: "The suggestion is cleared.",
  done: "A suggestion is in the reply box. Read it before you send it.",
} as const;

export const SUGGEST_REFUSE = {
  gone: "Its words are no longer kept, so there is nothing to answer from.",
  notToAi: "Its source's terms keep what was written from AI, so no answer can be suggested from it.",
  requestId: "A request_id is 8 to 64 letters, digits, - or _. Send the same one again to get what the first call suggested.",
  notSuggested: "That answer is not one that was suggested for you.",
  requestOther: "That request_id was already used on another item: send a new one for this item.",
} as const;
