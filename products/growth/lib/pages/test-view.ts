import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import type { PageTestLetter } from "@/lib/db/schema";
import type { TestCardView } from "@/components/pages/TestCard";
import { pageContextFor, type PageSite } from "./context";
import type { PageView } from "./pages";
import { renderPage } from "./render";
import { pageTestResults } from "./test-results";
import { latestPageTest, testFingerprint } from "./tests";

export async function testCardView(db: Db, user: User, view: PageView, site: PageSite): Promise<TestCardView> {
  const test = await latestPageTest(db, view.page.id);
  const base = { pageId: view.page.id, pageName: view.page.name, live: view.live !== null, decide: user.kind !== "agent", editHref: `/pages/${view.page.id}/edit?variant=B` };
  if (!test) return { ...base, test: null, variants: [], finding: null, startFingerprint: null, promoteFingerprints: {}, ask: null };
  const results = test.test.state === "draft" ? null : await pageTestResults(db, test.test);
  const variants = await Promise.all(
    test.variants.map(async (v) => {
      const r = results?.variants.find((x) => x.letter === v.letter);
      const html = renderPage(v.document, await pageContextFor(db, site, view.page, view.domain, v.document), { preview: true, noScript: true }).html;
      return {
        letter: v.letter,
        label: v.label,
        weight: v.weightNow,
        views: r?.views ?? 0,
        signups: r?.signups ?? 0,
        per100: r?.per100 ?? null,
        servedShare: r?.servedShare ?? null,
        spark: r?.byDay.map((d) => d.views) ?? [],
        html,
        hasForm: v.document.blocks.some((b) => b.type === "form" && b.formId),
      };
    }),
  );
  const winner = test.test.winnerVariantId ? (test.variants.find((v) => v.id === test.test.winnerVariantId)?.letter ?? null) : null;
  return {
    ...base,
    test: {
      id: test.test.id,
      state: test.test.state,
      autoPromote: test.test.autoPromote,
      endedHow: test.test.endedHow,
      winner,
      undone: test.test.undoneAt !== null,
      startedAt: test.test.startedAt?.toISOString() ?? null,
      endedAt: test.test.endedAt?.toISOString() ?? null,
    },
    variants,
    finding: results ? { sentence: results.finding.sentence, clear: results.finding.clear, leader: results.finding.leader } : null,
    startFingerprint: test.test.state === "draft" ? testFingerprint(test, "start") : null,
    // Not for the one the page already serves, nor a stopped one (weight 0).
    promoteFingerprints: Object.fromEntries(test.variants.filter((v) => v.versionId !== test.page.liveVersionId && v.weightNow > 0).map((v) => [v.letter, testFingerprint(test, "promote", v.letter as PageTestLetter)])),
    ask: test.ask
      ? { action: test.ask.action, letter: test.ask.letter, askedBy: test.ask.askedBy ? { name: test.ask.askedBy.name, agent: test.ask.askedBy.agent } : null, askedAt: test.ask.askedAt.toISOString(), note: test.ask.note, fingerprint: test.ask.fingerprint }
      : null,
  };
}
