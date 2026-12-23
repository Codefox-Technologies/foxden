import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { pageView } from "@/lib/pages/pages";
import { resultDays, RESULT_DAYS } from "@/lib/pages/results";
import { pageTestResults } from "@/lib/pages/test-results";
import {
  createPageTest,
  endPageTest,
  latestPageTest,
  pageTestView,
  promotePageTestVariant,
  removePageTestVariant,
  startPageTest,
  testFingerprint,
  undoPageTestPromotion,
  updatePageTest,
  updatePageTestVariant,
  type PageTestView,
} from "@/lib/pages/tests";
import { PAGE_REFUSE, PAGE_TEST_REFUSE } from "@/lib/pages/words";
import { ADD, answer, CHANGE, confirmProp, OUTWARD, READ, refuse, SEND, type Tool } from "./kit";

/**
 * Starting a test and making a variant the page put new content in front of visitors, so they are held like
 * publish_page. Ending a test, weights and drafts are never held.
 */

const TEST_ID = { type: "string", description: "A test_id from get_page_test" } as const;
const LETTER = { type: "string", enum: ["A", "B", "C", "D"], description: "The variant's letter" } as const;

export const testOut = (v: PageTestView) => ({
  test_id: v.test.id,
  page_id: v.page.id,
  name: v.test.name,
  state: v.test.state,
  auto_promote: v.test.autoPromote,
  started_at: v.test.startedAt?.toISOString() ?? null,
  ended_at: v.test.endedAt?.toISOString() ?? null,
  ended_how: v.test.endedHow,
  undone: v.test.undoneAt !== null,
  variants: v.variants.map((x) => ({ letter: x.letter, label: x.label, weight: x.weightNow, version: x.versionNumber, document: x.document })),
  waiting: v.ask ? { asks: v.ask.action === "start" ? "start the test" : `make ${v.ask.letter} the page`, asked_at: v.ask.askedAt.toISOString(), asked_by: v.ask.askedBy ? { name: v.ask.askedBy.name, agent: v.ask.askedBy.agent } : null, note: v.ask.note } : null,
  fingerprint: v.test.state === "draft" && !v.ask ? testFingerprint(v, "start") : null,
  // Per variant that could be made the page: not already it, not stopped.
  promote_fingerprints: promotable(v) ? Object.fromEntries(v.variants.filter((x) => x.versionId !== v.page.liveVersionId && x.weightNow > 0).map((x) => [x.letter, testFingerprint(v, "promote", x.letter)])) : {},
});

/** Running, or ended kept after it ran, with no ask waiting. */
const promotable = (v: PageTestView) => !v.ask && v.test.startedAt !== null && (v.test.state === "running" || (v.test.state === "ended" && v.test.endedHow === "kept"));

const getPageTest: Tool = {
  def: {
    name: "get_page_test",
    title: "Get a page's A/B test",
    description:
      "Read a page's A/B test (its newest, by page_id, or one by test_id): its state (draft, running, ended), each " +
      "variant's letter, label, weight in percent and document (a draft's, or the version it went live as), whether its " +
      "clear leader becomes the page by itself (auto_promote), an ask waiting for a person, on a draft test the " +
      "fingerprint start_page_test may carry, and on a running one promote_fingerprints, by letter, for " +
      "promote_page_test_variant. null when the page has no test. Changes nothing.",
    inputSchema: { type: "object", properties: { page_id: { type: "string", description: "A page_id from list_pages" }, test_id: TEST_ID } },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const testId = strArg(args.test_id);
    const pageId = strArg(args.page_id);
    if (!testId && !pageId) return refuse("Give a page_id or a test_id.");
    if (pageId && !(await pageView(db, pageId))) return refuse(PAGE_REFUSE.notFound(pageId));
    const view = testId ? await pageTestView(db, testId) : await latestPageTest(db, pageId);
    if (testId && !view) return refuse(PAGE_TEST_REFUSE.notFound(testId));
    return answer({ test: view ? testOut(view) : null });
  },
};

const createPageTestTool: Tool = {
  def: {
    name: "create_page_test",
    title: "Start drafting a page A/B test",
    description:
      "Make an A/B test on a page, as its Test card's Test does: a draft in which A is the page's own draft and B a copy " +
      "of it to change with update_page_test_variant (C and D the same way). Nothing public changes until " +
      "start_page_test. One open test a page. auto_promote (on by default) makes the clear leader the page by itself " +
      "once the result is clear. Returns the test as get_page_test gives it.",
    inputSchema: {
      type: "object",
      properties: {
        page_id: { type: "string", description: "A page_id from list_pages" },
        name: { type: "string", maxLength: 120, description: "What the test tries, for the team: \"A bolder headline\"" },
        auto_promote: { type: "boolean", description: "Make the clear leader the page by itself (default true)" },
      },
      required: ["page_id"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await createPageTest(getDb(), ctx.user, strArg(args.page_id), { name: args.name, autoPromote: args.auto_promote });
    if (isRefused(done)) return refuse(done.error);
    return answer(testOut(done));
  },
};

const updatePageTestTool: Tool = {
  def: {
    name: "update_page_test",
    title: "Change a page test's name, split or switch",
    description:
      "Change a page test's name, its split (weights: every variant's whole percent at once, adding up to 100, e.g. " +
      "{ A: 70, B: 30 }; on a running test it applies from the next view) or auto_promote. A tool may turn auto_promote " +
      "off, never on: only a person turns it on, on the page. Returns the test as get_page_test gives it.",
    inputSchema: {
      type: "object",
      properties: {
        test_id: TEST_ID,
        name: { type: "string", maxLength: 120, description: "A new name" },
        weights: { type: "object", description: "Every variant's weight by its letter, whole percents adding up to 100" },
        auto_promote: { type: "boolean", description: "Make the clear leader the page by itself" },
      },
      required: ["test_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updatePageTest(getDb(), ctx.user, strArg(args.test_id), { name: args.name, weights: args.weights, autoPromote: args.auto_promote }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer(testOut(done));
  },
};

const updateVariantTool: Tool = {
  def: {
    name: "update_page_test_variant",
    title: "Change a page test's variant",
    description:
      "Change one variant of a draft page test: its document (a page document, as list_page_blocks describes), its label, " +
      "or its weight in percent. Naming C or D adds that variant (a copy of the page's draft unless a document is given); " +
      "remove: true takes it out again (the last one first). A is the page's own draft: change its file (/swift/pages). Once " +
      "a test runs its variants are frozen. Returns the test as get_page_test gives it.",
    inputSchema: {
      type: "object",
      properties: {
        test_id: TEST_ID,
        letter: LETTER,
        document: { type: "object", description: "The variant's page document: { version: 2, blocks: [...], settings: {...} }" },
        label: { type: "string", maxLength: 60, description: "A short name for it: \"Bolder headline\"" },
        weight: { type: ["integer", "null"], minimum: 0, maximum: 100, description: "Its whole percent of the views; null for an even share" },
        remove: { type: "boolean", description: "true takes variant C or D out of a draft test (the last one first)" },
      },
      required: ["test_id", "letter"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    if (args.remove === true) {
      const gone = await removePageTestVariant(getDb(), ctx.user, strArg(args.test_id), args.letter);
      if (isRefused(gone)) return refuse(gone.error);
      return answer(testOut(gone));
    }
    const done = await updatePageTestVariant(getDb(), ctx.user, strArg(args.test_id), args.letter, { document: args.document, label: args.label, weight: args.weight });
    if (isRefused(done)) return refuse(done.error);
    return answer(testOut(done));
  },
};

const startPageTestTool: Tool = {
  def: {
    name: "start_page_test",
    title: "Start a page A/B test",
    description:
      "Ask for a draft page test to start: every variant is frozen into a version of the page and its visitors are split " +
      "between them by weight. While the workspace's hold is on (the default) every call asks: the frozen versions wait " +
      "for a person, who starts exactly them or sends the ask back on the page's record. With the hold off it starts at " +
      "once. Refused with the first thing that stops a variant going live, and, with fingerprint, when the test changed " +
      "since you read it. Pass confirm equal to test_id. Returns { test_id, outcome: started or asked, test }.",
    inputSchema: {
      type: "object",
      properties: {
        test_id: TEST_ID,
        note: { type: "string", maxLength: 500, description: "Why it should start, for the person who decides" },
        fingerprint: { type: "string", description: "Optional: the fingerprint get_page_test answered. Refused if the test changed since." },
        ...confirmProp("test_id"),
      },
      required: ["test_id", "confirm"],
    },
    annotations: SEND,
    confirm: { arg: "test_id" },
  },
  handler: async (ctx, args) => {
    const done = await startPageTest(getDb(), ctx.user, strArg(args.test_id), { via: "tool", note: args.note, fingerprint: args.fingerprint });
    if (isRefused(done)) return refuse(done.error);
    return answer({ test_id: done.view.test.id, outcome: done.outcome, test: testOut(done.view), words: done.outcome === "asked" ? "The variants are frozen and wait for a person, who starts the test or sends it back on the page's record. Nothing public changes until then." : "The test is running: the page's visitors are split between its variants." });
  },
};

const endPageTestTool: Tool = {
  def: {
    name: "end_page_test",
    title: "End a page A/B test",
    description:
      "End a page test and keep the page as it stands (its own live version), as the Test card's End does; a draft test " +
      "is dropped, and an ask waiting on it closed. Never held: stopping is always open. Its results stay readable. " +
      "Returns the test as get_page_test gives it.",
    inputSchema: { type: "object", properties: { test_id: TEST_ID }, required: ["test_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await endPageTest(getDb(), ctx.user, strArg(args.test_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(testOut(done));
  },
};

const promoteTool: Tool = {
  def: {
    name: "promote_page_test_variant",
    title: "Make a page test's variant the page",
    description:
      "Ask for one variant of a running page test to become the page: its frozen version becomes the live one (the old " +
      "stays in the page's versions) and the test ends. While the hold is on every call asks, and a person makes it the " +
      "page or sends it back on the page's record. Read get_page_test_results first: say its finding, never call a " +
      "variant a winner. Pass confirm equal to test_id. Returns { test_id, outcome: promoted or asked, test }.",
    inputSchema: {
      type: "object",
      properties: {
        test_id: TEST_ID,
        letter: LETTER,
        note: { type: "string", maxLength: 500, description: "Why, for the person who decides" },
        fingerprint: { type: "string", description: "Optional: the letter's entry in get_page_test's promote_fingerprints. Refused if the test or the page changed since you read them" },
        ...confirmProp("test_id"),
      },
      required: ["test_id", "letter", "confirm"],
    },
    annotations: SEND,
    confirm: { arg: "test_id" },
  },
  handler: async (ctx, args) => {
    const done = await promotePageTestVariant(getDb(), ctx.user, strArg(args.test_id), args.letter, { via: "tool", note: args.note, fingerprint: args.fingerprint });
    if (isRefused(done)) return refuse(done.error);
    return answer({ test_id: done.view.test.id, outcome: done.outcome, test: testOut(done.view) });
  },
};

const undoTool: Tool = {
  def: {
    name: "undo_page_test_promotion",
    title: "Undo a page test's promotion",
    description:
      "Put a page back as it was before its test made a variant the page by itself (ended_how auto): the version it " +
      "replaced is live again. A variant a person made the page is undone only by a person, on the page. Only while the " +
      "page still serves that variant, refused once someone published it since, and refused when the version put back " +
      "could not go live now. Returns the test as get_page_test gives it.",
    inputSchema: { type: "object", properties: { test_id: TEST_ID }, required: ["test_id"] },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await undoPageTestPromotion(getDb(), ctx.user, strArg(args.test_id), "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer(testOut(done));
  },
};

const resultsTool: Tool = {
  def: {
    name: "get_page_test_results",
    title: "Get a page A/B test's results",
    description:
      "A page test's figures, as its Test card shows them: per variant its views, sign-ups, confirmed sign-ups, sign-ups " +
      "per 100 views, by day, and the split actually served; and the finding over the whole run (the leader, the gap " +
      "and its 95% interval, whether it is clear) in one sentence. The whole run, or the last 7, 30 or 90 UTC days. Report " +
      "the sentence as it is: it never names a winner. words says what is counted. Changes nothing.",
    inputSchema: { type: "object", properties: { test_id: TEST_ID, days: { type: "integer", enum: [...RESULT_DAYS], description: "Only the last this many days (the whole run when left out)" } }, required: ["test_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const id = strArg(args.test_id);
    const view = await pageTestView(db, id);
    if (!view) return refuse(PAGE_TEST_REFUSE.notFound(id));
    const r = await pageTestResults(db, view.test, args.days === undefined ? null : resultDays(args.days));
    return answer({
      test_id: id,
      state: view.test.state,
      days: r.days,
      variants: r.variants.map((v) => ({ letter: v.letter, label: v.label, weight: v.weight, views: v.views, signups: v.signups, confirmed: v.confirmed, per_100_views: v.per100, served_share: v.servedShare, by_day: v.byDay })),
      finding: { leader: r.finding.leader, gap: r.finding.gap, low: r.finding.low, high: r.finding.high, clear: r.finding.clear, sentence: r.finding.sentence },
      words: r.words,
    });
  },
};

export const pageTestTools: readonly Tool[] = [getPageTest, createPageTestTool, updatePageTestTool, updateVariantTool, startPageTestTool, endPageTestTool, promoteTool, undoTool, resultsTool];
