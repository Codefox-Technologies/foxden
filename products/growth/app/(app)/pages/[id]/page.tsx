import { meetingsBooked } from "@/lib/booking/results";
import { BOOKING_WORDS } from "@/lib/booking/words";
import type { Metadata } from "next";
import NextLink from "next/link";
import { notFound } from "next/navigation";
import { textParam } from "@codefox/shared/list/params.ts";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { CopyField } from "@/packages/brand/react/copy";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { LinkPreview } from "@/packages/brand/react/LinkPreview";
import { Banner } from "@/packages/brand/react/Notice";
import { PageMenu } from "@/components/pages/PageMenu";
import { lookOf, RecordLook } from "@/components/pages/RecordLook";
import { VersionList } from "@/components/pages/VersionList";
import { PageResults } from "@/components/pages/PageResults";
import { PublishButton, UnpublishButton, VersionActions, WaitingAsk } from "@/components/pages/PageDecisions";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { countryFileState } from "@/lib/analytics/geo-update";
import { getDb } from "@/lib/db/client";
import { pageContextFor, pageSite } from "@/lib/pages/context";
import { firstFix } from "@/lib/pages/document";
import { checkPageNow } from "@/lib/pages/findings";
import { pageFingerprint, sameDocument } from "@/lib/pages/fingerprint";
import { listVersions, pageView } from "@/lib/pages/pages";
import { changesBetween, SEND_BACK_MAX } from "@/lib/pages/publish";
import { pageResults, resultDays } from "@/lib/pages/results";
import { shownDocument } from "@/lib/pages/quotes";
import { renderPage } from "@/lib/pages/render";
import { PAGE_REFUSE } from "@/lib/pages/words";
import { waitingWords } from "@/lib/outward/words";
import { archivePageAction, duplicatePageAction, publishAskedAction, publishPageAction, restorePageAction, restoreVersionAction, sendBackPageAction, unpublishPageAction } from "../actions";
import "@/components/pages/pages.css";
import { firstHeading, firstPicture } from "@/components/pages/poster";
import { TestCard } from "@/components/pages/TestCard";
import { testCardView } from "@/lib/pages/test-view";
import { createPageTestAction, endPageTestAction, promoteVariantAction, releaseTestAskAction, sendBackTestAskAction, startPageTestAction, undoPromotionAction, updatePageTestAction } from "../test-actions";
import { StateMark } from "@/components/moments/StateMark";
import { pageStateMark } from "@/components/pages/states";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import { aiReady } from "@/lib/ai/client";
import { TranslationsSection } from "@/components/pages/TranslationsSection";
import { SideSection } from "@/components/pages/SideSection";
import { languageLabel } from "@/lib/languages/codes";
import { languagesNow } from "@/lib/languages/now";
import { olderThanBaseOf, TRANSLATION_RULE } from "@/lib/languages/words";
import { pageGroup } from "@/lib/pages/translations";
import { translatePageAction } from "../translation-actions";

export const metadata: Metadata = { title: "Page" };
export const dynamic = "force-dynamic";

const ANSWER = { published: { label: "Published as asked", tone: "success" }, sent_back: { label: "Sent back", tone: "warning" }, closed: { label: "Closed", tone: "quiet" } } as const;

export default async function PageRecord({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const query = await searchParams;
  const days = resultDays(textParam(query.days));
  const look = lookOf(textParam(query.look));
  const device = textParam(query.device) === "phone" ? "phone" : "desktop";
  const db = getDb();
  const view = await pageView(db, id);
  if (!view) notFound();
  const site = await pageSite(db);
  const { page } = view;
  const versions = await listVersions(db, id);
  const everLive = Boolean(view.live) || versions.some((v) => v.publishedAt);
  const results = everLive ? await pageResults(db, id, days) : null;
  const booked = results ? await meetingsBooked(db, { pageId: id }, new Date(Date.now() - days * 86_400_000)) : 0;
  // A live version is drawn as a visitor gets it: under the name it froze, without a quote whose customer
  // withdrew.
  const kept = typeof look === "number" ? versions.find((v) => v.number === look) : look === "now" ? versions.find((v) => v.live) : undefined;
  if (look === null || (typeof look === "number" && !kept)) notFound();
  const shown = kept ? (kept.live ? await shownDocument(db, kept.document) : kept.document) : page.draft;
  const html = renderPage(shown, await pageContextFor(db, site, kept ? { ...page, name: kept.name } : page, view.domain, shown), { preview: true, noScript: true }).html;
  const poster = firstPicture(shown);
  const posterWords = poster ? null : firstHeading(shown) ?? page.name;
  const mark = pageStateMark(view.state, user.kind !== "agent", view.takenDownAt);
  const archived = view.state === "archived";
  const s = page.draft.settings;
  const host = view.domain?.host ?? site.host;
  const pictureUrl = s.image ? `${site.baseUrl.replace(/\/+$/, "")}${s.image}` : null;
  const draftChecked = await checkPageNow(db, page.draft, page.domainId);
  const fixes = draftChecked.problems.filter((p) => p.level === "fix").map((p) => p.sentence);
  const changes = changesBetween(view.live?.document ?? null, page.draft, view.live ? { live: view.live.name, now: page.name } : undefined);
  const publishable = !archived && (!view.live || view.changedSinceLive);
  const postAbout = view.live && !archived && (await aiReady("best"));
  const test = await testCardView(db, user, view, site);
  const testId = test.test?.id ?? "";
  const testCard = archived ? null : (
    <TestCard
      view={test}
      actions={{
        create: createPageTestAction.bind(null, id),
        start: startPageTestAction.bind(null, testId),
        end: endPageTestAction.bind(null, testId),
        promote: promoteVariantAction.bind(null, testId),
        undo: undoPromotionAction.bind(null, testId),
        update: updatePageTestAction.bind(null, testId),
        release: releaseTestAskAction.bind(null, testId),
        sendBack: sendBackTestAskAction.bind(null, testId),
      }}
    />
  );
  const [languages, group, studio] = await Promise.all([languagesNow(db), pageGroup(db, page), aiReady("fast")]);
  const inGroup = new Set(group.map((g) => g.language).concat(page.language));
  const translations =
    languages.on.length > 1 || group.length
      ? {
          rows: group.map((g) => ({ id: g.id, href: `/pages/${g.id}`, label: languageLabel(g.language), address: g.live ? g.address : null, live: g.live, base: g.isBase, current: g.id === id, stale: g.stale })),
          options: !archived && !page.translationOf ? languages.on.filter((c) => !inGroup.has(c)).map((code) => ({ code, label: languageLabel(code) })) : [],
        }
      : null;
  // A finding, never a stop.
  const older = olderThanBaseOf(group, id, "page");
  const asked = view.ask ? versions.find((v) => v.id === view.ask!.versionId) : undefined;
  const askView = asked
    ? {
        pageId: id,
        versionId: asked.id,
        number: asked.number,
        askedBy: asked.asked?.by ? { name: asked.asked.by.name, agent: asked.asked.by.agent } : null,
        askedAt: asked.asked!.at.toISOString(),
        note: asked.asked?.note ?? null,
        draftMoved: !sameDocument(asked.document, page.draft),
        blocked: ((f) => (f ? PAGE_REFUSE.cannotGoLive(f) : null))(firstFix((await checkPageNow(db, asked.document, page.domainId)).problems)),
        html: renderPage(asked.document, await pageContextFor(db, site, { ...page, name: asked.name }, view.domain, asked.document), { preview: true, noScript: true }).html,
        address: view.address,
      }
    : null;

  return (
    <>
      <PageHead composition="record"
          back={{ href: archived ? "/pages?show=archived" : "/pages", label: "Pages" }}
          title={page.name}
          state={<StateMark state={mark.state} label={mark.label} since={mark.since} />}
          description={
            view.live
              ? view.changedSinceLive
                ? "Anyone can open it at its address. The draft has changes that are not live yet."
                : "Anyone can open it at its address."
              : archived
                ? "It is off the web. Bring it back as a draft from the menu."
                : view.takenDownAt
                  ? "Nobody can open it until it is published again."
                  : "Not published yet: nobody can open it. Publish it when it is ready."
          }
          actions={
            <div className="growth-actions">
              {archived ? null : (
                <NextLink className={buttonClass({ variant: publishable || askView ? "secondary" : "primary" })} href={`/pages/${id}/edit`}>
                  <Icon name="pen-line" />
                  Edit
                </NextLink>
              )}
              {view.live && !archived ? <UnpublishButton name={page.name} unpublish={unpublishPageAction.bind(null, id)} testRunning={test.test?.state === "running"} /> : null}
              {/*
               * While a version waits, the head's Publish is the person's own draft, secondary: the card's Release is the
               * view's one primary, and a different act on a different version.
               */}
              {publishable ? <PublishButton address={view.address} changes={changes} fixes={fixes} fingerprint={pageFingerprint(page)} live={Boolean(view.live)} primary={!askView} publish={publishPageAction.bind(null, id)} editHref={`/pages/${id}/edit`} testRunning={test.test?.state === "running"} older={older} /> : null}
              <PageMenu id={id} name={page.name} postAboutHref={postAbout ? `/posts/new?from=${encodeURIComponent(`growth:page/${id}`)}` : null} archived={archived} live={Boolean(view.live)} testRunning={test.test?.state === "running"} actions={{ duplicate: duplicatePageAction, archive: archivePageAction, restore: restorePageAction }} />
            </div>
          }>
          {view.live ? <div className="growth-head-address"><CopyField value={view.address} label="The page's address" action="Copy" buttonClassName={buttonClass({ variant: "secondary" })} /></div> : null}
        </PageHead>
      <PageBody className="growth-page-record">
        {archived ? <Banner tone="info" title="This page is archived">It is off the web and kept as it was. Bring it back from the menu: it comes back as a draft.</Banner> : null}
        {askView ? <WaitingAsk ask={askView} decide={user.kind !== "agent"} publish={publishAskedAction.bind(null, askView.versionId, view.releaseFingerprint ?? "")} sendBack={sendBackPageAction.bind(null, askView.versionId)} reasonMax={SEND_BACK_MAX} testRunning={test.test?.state === "running"} older={older} /> : null}
        {test.test ? testCard : null}
        <div className="growth-page-record-grid">
          <RecordLook
            base={`/pages/${id}`}
            look={look}
            live={view.live?.number ?? null}
            draftDiffers={view.changedSinceLive}
            device={device}
            html={html}
            address={view.address}
            name={page.name}
            reader="visitor"
            note={shown.blocks.some((b) => b.type === "personalise") ? "Each personalised block shows both its versions, one under the other: a visitor gets one of them, chosen on our side." : undefined}
            poster={poster}
            posterWords={posterWords}
          />
          <div className="growth-page-record-side growth-side">
            {test.test ? null : testCard}
            {results ? (
              <SideSection title="Results">
                <PageResults live={Boolean(view.live)} results={results} href={(n) => (n === 30 ? `/pages/${id}` : `/pages/${id}?days=${n}`)} countryFile={await countryFileState(db)} manager={canManage(user) && user.kind !== "agent"} />
                {booked > 0 ? <p className="growth-muted">{BOOKING_WORDS.bookedLine(booked, "this page's Book a time button")}</p> : null}
              </SideSection>
            ) : null}
            <SideSection title="Where its link is shared" actions={archived ? undefined : (
              <Link asChild>
                <NextLink href={`/pages/${id}/edit?settings=1`}>Change it</NextLink>
              </Link>
            )}>
              <LinkPreview title={s.title || page.name} description={s.description} image={pictureUrl} host={host} />
            </SideSection>
            {translations ? (
              <TranslationsSection
                what="this page"
                rows={translations.rows}
                options={translations.options}
                studio={studio}
                run={page.translationOf ? null : translatePageAction.bind(null, id)}
                rule={page.translationOf ? `A translation into ${languageLabel(page.language)}: its own page, published on its own.` : TRANSLATION_RULE}
              />
            ) : null}
            {versions.length ? (
              <SideSection title="Versions" aside="Each version that went live or was asked for, kept as it was.">
                <VersionList
                  rows={versions.map((v) => ({
                    key: v.id,
                    number: v.number,
                    marks: (
                      <>
                        {v.live ? <StateMark state="published" label="Live" /> : null}
                        {v.asked ? v.answer ? <Chip size="sm" tone={ANSWER[v.answer.kind].tone}>{ANSWER[v.answer.kind].label}</Chip> : <StateMark state="waiting" label={waitingWords(user.kind !== "agent")} /> : null}
                      </>
                    ),
                    when: v.publishedAt ? { words: "Went live", at: v.publishedAt } : v.asked ? { words: "Asked", at: v.asked.at } : { words: "Kept", at: v.madeAt },
                    by: v.madeBy,
                    note: v.answer?.note,
                    actions: <VersionActions pageId={id} number={v.number} archived={archived} restore={restoreVersionAction.bind(null, id, v.number)} />,
                  }))}
                />
              </SideSection>
            ) : null}
          </div>
        </div>
      </PageBody>
    </>
  );
}
