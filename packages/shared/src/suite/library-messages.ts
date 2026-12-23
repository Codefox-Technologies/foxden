/**
 * What Support (Culpeo) says to Documents (Library) with nobody at the screen, and the one thing it makes there. A
 * page's words never cross by these: they are read as a person, with that person there (`./library-pages.ts`).
 */
import { z } from "zod/v4";
import { codeShapedId } from "../contracts/events.ts";
import { boundedArray } from "../validation/bounded-array-v4.ts";
import type { SuiteMessage } from "./message.ts";

export const PAGE_TIMES_MAX = 200;
export const PAGE_QUESTION_MAX = 2_000;
export const PAGE_ANSWER_MAX = 20_000;

const id = codeShapedId(120);
const webUrl = z.string().max(2000).url().refine((v) => /^https?:\/\//i.test(v), "http_url_expected");

const timesAsk = z.object({ ids: boundedArray(id, PAGE_TIMES_MAX, 1) }).strict();
/** A page Library no longer gives out (in the trash, marked internal, not there) is left out, without saying why. */
const timesAnswer = z.object({ pages: boundedArray(z.object({ id, at: z.string().datetime({ offset: true }) }), PAGE_TIMES_MAX) });
/** When each of these pages was last changed: how an answer taken from one learns that it is out of date. */
export const pageTimes: SuiteMessage<z.infer<typeof timesAsk>, z.infer<typeof timesAnswer>> = {
  name: "page.times", from: ["communications"], ask: timesAsk, answer: timesAnswer,
};

const startAsk = z.object({
  /** Whose page it is: it is made in their own space, where nobody else reads it until they move it. */
  viewerEmail: z.string().trim().toLowerCase().email().max(320),
  question: z.string().trim().min(1).max(PAGE_QUESTION_MAX),
  answer: z.string().trim().min(1).max(PAGE_ANSWER_MAX),
  /** Asking twice with one key makes one page. */
  key: id,
}).strict();
export type PageStartAsk = z.infer<typeof startAsk>;
const startAnswer = z.discriminatedUnion("state", [
  z.object({ state: z.literal("no_access") }),
  z.object({ state: z.literal("made"), page: z.object({ id, title: z.string().min(1).max(300), url: webUrl }) }),
]);
export type PageStarted = z.infer<typeof startAnswer>;
/** A question and the answer a person gave it, begun as a page of theirs. */
export const pageStart: SuiteMessage<PageStartAsk, PageStarted> = {
  name: "page.start", from: ["communications"], changes: true, ask: startAsk, answer: startAnswer,
};
