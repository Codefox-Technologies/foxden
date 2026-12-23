import type { Metadata } from "next";
import { textParam } from "@codefox/shared/list/params.ts";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import NextLink from "next/link";
import { Icon } from "@/packages/brand/react/icons";
import { buttonClass } from "@/packages/brand/react/controls";
import { WaitingForYou } from "@/components/outward/WaitingForYou";
import { waitingLooks } from "@/lib/home/brief";
import { PageCards } from "@/components/pages/PageCards";
import { firstHeading, firstPicture } from "@/components/pages/poster";
import { LinkSentence, type LinkSentencePart } from "@/packages/brand/react/LinkSentence";
import { figure } from "@/lib/audience/words";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { waitingForPeople } from "@/lib/outward/registry";
import { pageContextFor, pageSite } from "@/lib/pages/context";
import { formViews, guideViews } from "@/lib/pages/findings";
import { menuHref } from "@/lib/pages/menus";
import { listPages, starterGuide, type PageListState } from "@/lib/pages/pages";
import { shownDocument } from "@/lib/pages/quotes";
import { pagesTesting } from "@/lib/pages/tests";
import { renderPage } from "@/lib/pages/render";
import { recentFigures } from "@/lib/pages/results";
import { PAGE_STARTERS } from "@/lib/pages/starters";
import { PAGES_EMPTY } from "@/lib/pages/words";
import { archivePageAction, createPageAction, duplicatePageAction, restorePageAction } from "./actions";
import { createPageInPlanAction } from "@/app/(app)/plans/in-plan-actions";
import { pageStudio } from "./studio";
import { Menus } from "./Menus";
import { NewPage } from "./NewPage";
import { PageHead } from "@/components/shell/PageHead";

export const metadata: Metadata = { title: "Pages" };
export const dynamic = "force-dynamic";

const SHOW: Record<string, PageListState> = { live: "live", drafts: "draft", "taken-down": "taken_down", archived: "archived" };

/**
 * Pages: the company's landing pages, each a card with a small copy of it as a visitor sees it (its live version, or
 * its draft), where it lives and its state. New page makes one from a starter and opens it in the editor. What a tool
 * asked to publish waits at the top.
 */
export default async function PagesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const query = await searchParams;
  const show = textParam(query.show);
  // Opened from a plan (`?plan=`): the page it makes is added to that plan.
  const plan = textParam(query.plan);
  const create = plan ? createPageInPlanAction.bind(null, plan) : createPageAction;
  const state = show ? SHOW[show] : undefined;
  const db = getDb();
  const [views, site, waiting, firstForms, newestGuide] = await Promise.all([listPages(db, { state }), pageSite(db), waitingForPeople(db, user, "page"), formViews(db), starterGuide(db, null)]);
  // Each row as Home draws it: the thing's picture, its words, its networks.
  const looks = await waitingLooks(db, waiting);
  // Every page's last 7 days, whatever the filter, so the head's sentence stays the same from filter to filter.
  const every = state ? await listPages(db) : views;
  const figures = await recentFigures(db, every.map((v) => v.page.id));
  const testing = await pagesTesting(db, views.map((v) => v.page.id));
  const thumbnails = await Promise.all(
    views.map(async (v) => {
      const doc = v.live ? await shownDocument(db, v.live.document) : v.page.draft;
      return renderPage(doc, await pageContextFor(db, site, v.page, v.domain, doc), { preview: true, noScript: true }).html;
    }),
  );
  // The starters as a new page gets them: on the form a starter's sign-up block would start on, and the guide its guide
  // block would offer (the newest that takes requests).
  const form = firstForms[0];
  const guide = newestGuide && !("error" in newestGuide) ? newestGuide : null;
  const starterLook = { name: "", company: site.company, companyAccent: site.companyAccent, baseUrl: site.baseUrl, address: site.baseUrl, pageId: "", forms: form ? { [form.id]: form } : {}, guides: guide ? await guideViews(db, [guide.id]) : {}, pampasOrigin: site.pampasOrigin };
  const starters = PAGE_STARTERS.map((s) => {
    const doc = s.document({ formId: form?.id ?? "", guide });
    return { id: s.id, name: s.name, description: s.description, html: s.id === "blank" ? null : renderPage(doc, { ...starterLook, name: s.name }, { preview: true, noScript: true }).html };
  });
  const studio = await pageStudio(db, user, views);
  const archived = state === "archived";
  const nothingAtAll = views.length === 0 && !show;
  // The filter's counts, as the blog's filter has them.
  const live = every.filter((v) => v.page.liveVersionId).length;
  const drafts = every.filter((v) => !v.page.liveVersionId).length;
  const takenDown = every.filter((v) => !v.page.liveVersionId && v.page.unpublishedAt).length;
  const week = [...figures.values()].reduce((t, f) => ({ views: t.views + f.views, signups: t.signups + f.signups }), { views: 0, signups: 0 });
  // The pages' last 7 days, said once in the head (each card keeps its own two figures). How many are live is the
  // filter's to say, so the head does not say it again.
  const sentence: LinkSentencePart[] = live
    ? [week.views ? `Your live ${live === 1 ? "page" : "pages"} had ${figure(week.views)} ${week.views === 1 ? "view" : "views"} and ${figure(week.signups)} ${week.signups === 1 ? "sign-up" : "sign-ups"} in the last 7 days.` : `No views on your live ${live === 1 ? "page" : "pages"} in the last 7 days.`]
    : ["Landing pages for your offers, each at its own address."];

  return (
    <>
      <PageHead
        title="Pages"
        description={<LinkSentence as="span" className="growth-tallies" parts={sentence} />}
        // One primary action in the first screen: deciding a page that waits for this person leads. Short links are the
        // row's third section, beside Pages and Forms.
        // Each address's menu opens over the list, beside New page.
        actions={
          nothingAtAll ? undefined : (
            <>
              <NextLink href={menuHref(null)} scroll={false} className={buttonClass({ variant: "secondary" })}>
                <Icon name="menu" />
                Menus
              </NextLink>
              <NewPage action={create} openNow={Boolean(plan)} starters={starters} primary studio={studio ?? undefined} />
            </>
          )
        }
      />
      <div className="growth-body">
        <WaitingForYou items={waiting} looks={looks} />
        {nothingAtAll ? (
          <EmptyState headingLevel={2} title={PAGES_EMPTY.title} hint={PAGES_EMPTY.hint} action={<NewPage action={create} openNow={Boolean(plan)} starters={starters} label={PAGES_EMPTY.action} studio={studio ?? undefined} />} />
        ) : (
          <>
            <div className="growth-actions">
              <SegmentedLinks
                label="Show"
                className="growth-list-filter"
                size="sm"
                value={show && SHOW[show] ? show : "all"}
                href={(v) => (v === "all" ? "/pages" : `/pages?show=${v}`)}
                options={[
                  { value: "all", label: "All" },
                  { value: "live", label: `Live${live ? ` ${live}` : ""}` },
                  { value: "drafts", label: `Drafts${drafts ? ` ${drafts}` : ""}` },
                  { value: "taken-down", label: `Taken down${takenDown ? ` ${takenDown}` : ""}` },
                  { value: "archived", label: "Archived" },
                ]}
              />
            </div>
            {views.length === 0 ? (
              <EmptyState
                headingLevel={2}
                title={archived ? "No archived pages" : state === "live" ? "No live pages" : state === "taken_down" ? "No page taken down" : "No drafts"}
                hint={archived ? "A page you archive is kept here. Bring it back as a draft from its menu." : state === "live" ? "Publish a page from its own page, and it shows here." : state === "taken_down" ? "A live page you take down from its own page shows here until it goes live again." : "Every page is live: a new page starts as a draft."}
              />
            ) : (
              <PageCards
                archived={archived}
                actions={{ duplicate: duplicatePageAction, archive: archivePageAction, restore: restorePageAction }}
                pages={views.map((v, i) => ({ poster: firstPicture(v.live?.document ?? v.page.draft), heading: firstHeading(v.live?.document ?? v.page.draft), id: v.page.id, name: v.page.name, address: v.live ? v.address : null, state: v.state, takenDownAt: v.takenDownAt?.toISOString() ?? null, updatedAt: v.page.updatedAt.toISOString(), html: thumbnails[i]!, figures: v.live || v.page.publishedAt ? figures.get(v.page.id) : null, testRunning: testing.has(v.page.id) }))}
              />
            )}
          </>
        )}
      </div>
      {textParam(query.menu) ? <Menus user={user} domainId={textParam(query.address) || null} closeHref="/pages" /> : null}
    </>
  );
}

