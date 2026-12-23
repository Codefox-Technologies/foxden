import { HEAD } from "@/lib/brand/head";
import { LANGUAGE_LIMITS, languageLabel } from "./codes";

export const TRANSLATION_RULE = "A visitor whose browser asks for one of these languages is sent from this address to its live translation once. Search engines, links and typed addresses get the page they ask for.";

export const LANGUAGES_COPY = {
  title: "Languages",
  whatItDoes: "Turning on another language lets you add translations of your pages, blog posts and emails, and write the words under every email in it.",
  whoGetsIt: `A contact gets their own language where ${HEAD.name} knows it, and a visitor their browser's. ${HEAD.name}'s own screens stay as they are: that is the suite's, not this page's.`,
  rtl: "Languages written right to left are not offered yet: the pages and emails cannot draw them.",
  defaultLabel: "Default language",
  defaultHint: "What a contact who never said a language gets, and what your pages and emails are first written in.",
  onTitle: "Turned on",
  add: "Turn on a language",
  addLabel: "Another language",
  noneToAdd: `Every language ${HEAD.name} knows is on, or eight are.`,
  limit: `At most ${LANGUAGE_LIMITS.on} languages at once, the default among them.`,
  turnOff: "Turn off",
  isDefault: "Default",
  manageOnly: `A person who can manage ${HEAD.name} turns languages on and off.`,
  counts: (c: { pages: number; posts: number; campaigns: number; journeys?: number }) => {
    const parts = [plural(c.pages, "page"), plural(c.posts, "post"), plural(c.campaigns, "email translation"), plural(c.journeys ?? 0, "journey email translation")].filter(Boolean);
    return parts.length ? parts.join(", ") : "Nothing translated yet";
  },
  footerTitle: "Words under every email",
  footerLine: "Around your company's name and postal address, which stay as they are in every language: why the reader gets the email, and the unsubscribe link's words. A reader gets their own language's. An email whose footer you wrote yourself keeps its own words.",
  footerBorrowed: (name: string) => `Borrows ${name}'s words until you write its own.`,
  /** A finding, never a stop. */
  olderThanBase: (base: string, what: "page" | "post") => `Older than the base: the ${base} ${what} went live again after this translation was last published. Read the two side by side before it goes; it does not stop it.`,
  /** A finding, never a stop. */
  olderThanEmail: (language: string) => `The ${language} translation is older than the email: the email changed after it was marked ready. Read the two side by side; it does not stop it.`,
  olderChip: "Older than the email",
  journeyStepLanguages: (step: string, languages: readonly string[], older: readonly string[]) =>
    `${step} goes in ${languages.join(", ")} too, to each person who said one; everyone else gets it as written.${older.length ? ` ${older.join(", ")} ${older.length === 1 ? "is" : "are"} older than the email: read ${older.length === 1 ? "it" : "them"} side by side first; it does not stop it.` : ""}`,
  journeyLanguagesTitle: "In other languages",
  removeTranslation: (language: string, ready: boolean) => ({
    title: `Remove the ${language} translation?`,
    message: `Its words go for good${ready ? ", and it no longer rides" : ""}: its readers get this email instead.`,
    confirmLabel: "Remove",
  }),
  yours: `Your company answers for how it writes to people in each language under the laws where it works; ${HEAD.name} only sends what a person readied.`,
} as const;

const plural = (n: number, one: string): string => (n === 0 ? "" : `${n} ${one}${n === 1 ? "" : "s"}`);

/** Null when it is not older than its base. */
export function olderThanBaseOf(group: ReadonlyArray<{ id: string; language: string; isBase: boolean; stale: boolean }>, id: string, what: "page" | "post"): string | null {
  const mine = group.find((g) => g.id === id);
  if (!mine?.stale) return null;
  const base = group.find((g) => g.isBase);
  return base ? LANGUAGES_COPY.olderThanBase(languageLabel(base.language).replace(/ \(.*\)$/, ""), what) : null;
}

/** Refused by name, so the person knows why. */
export const RTL_LANGUAGES: Readonly<Record<string, string>> = { ar: "Arabic", he: "Hebrew", fa: "Persian", ur: "Urdu", yi: "Yiddish", ps: "Pashto", sd: "Sindhi", ug: "Uyghur", dv: "Dhivehi" };

export const LANGUAGES_REFUSE = {
  unknown: (raw: string) => `"${raw}" is not a language ${HEAD.name} knows. Give its two letters, such as "fr" or "de": list_languages names every one.`,
  rtl: (name: string) => `${name} is written right to left, which ${HEAD.name}'s pages and emails cannot draw yet.`,
  tooMany: `At most ${LANGUAGE_LIMITS.on} languages can be on at once, the default among them. Turn one off first.`,
  noneOn: "Keep at least one language on: the default.",
  offDefault: (name: string) => `${name} is the default. Choose another default first, then turn it off.`,
  inUse: (name: string, what: string) => `${name} still has ${what}. Remove those first, then turn it off.`,
  /** It would lose that translation at its start. */
  defaultInUse: (name: string, what: string) => `${name} has ${what} of emails that may still go, and an email is written in the default language. Remove those translations first, then make ${name} the default.`,
} as const;
