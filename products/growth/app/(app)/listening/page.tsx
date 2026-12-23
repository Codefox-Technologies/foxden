import type { Metadata } from "next";
import NextLink from "next/link";
import { textParam } from "@codefox/shared/list/params.ts";
import { Sparkline } from "@/packages/brand/react/Charts";
import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Meter } from "@/packages/brand/react/Notice";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import { UrlDrawer } from "@/components/shell/UrlDrawer";
import { BoughtData } from "@/components/listening/BoughtData";
import { FollowedLinks } from "@/components/listening/FollowedLinks";
import { loadOwnChannels, OwnChannels } from "@/components/listening/OwnChannels";
import { SourceRows, type FeedRowData, type SourceRowData } from "@/components/listening/SourceRows";
import { TryWords } from "@/components/listening/TryWords";
import { WatchForm, type WatchValues } from "@/components/listening/WatchForm";
import { ArchivedWatchItems, WatchList } from "@/components/listening/WatchList";
import { WatchStateButtons } from "@/components/listening/WatchStateButtons";
import "@/components/listening/sources.css";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { listThreads } from "@/lib/listening/follows";
import { getListeningSettings } from "@/lib/listening/settings";
import { sourceOf } from "@/lib/listening/sources";
import { listProviders, redditAppView } from "@/lib/listening/sources/bought";
import { companyMastodonAccount } from "@/lib/listening/sources/mastodon";
import { listFeeds, listSources } from "@/lib/listening/sources/state";
import { PROVIDER_COPY, SOURCES_COPY } from "@/lib/listening/sources/words";
import { tokenOf } from "@/lib/listening/terms";
import { getWatchItem, listWatchItems, suggestFirstItem, wordsUsed } from "@/lib/listening/watch";
import { watchFormChoices } from "@/lib/listening/watch-page";
import { keepingDays, TO_INBOX_DEFAULT, WATCH_COPY, WATCH_KINDS } from "@/lib/listening/words";
import { addProviderAction, removeProviderAction } from "./source-actions";
import { createWatchItemAction, setWatchStateAction, updateWatchItemAction } from "./watch-actions";

export const metadata: Metadata = { title: "Listening" };
export const dynamic = "force-dynamic";

const isoOf = (d: Date | null) => (d ? d.toISOString() : null);

/** A manager's suggested first item is saved only when they press Save. */
export default async function ListeningPage({ searchParams }: { searchParams: Promise<{ follow?: string; watch?: string | string[] }> }) {
  const user = await requirePageUser();
  const q = await searchParams;
  const db = getDb();
  const manager = canManage(user) && user.kind !== "agent";
  const [items, archived, used, suggestion, settings, sources, feeds, company, own, reddit, providers, threads] = await Promise.all([
    listWatchItems(db),
    listWatchItems(db, { state: "archived" }),
    wordsUsed(db),
    manager ? suggestFirstItem(db) : Promise.resolve(null),
    getListeningSettings(db),
    listSources(db),
    listFeeds(db),
    companyMastodonAccount(db),
    loadOwnChannels(db),
    redditAppView(db),
    listProviders(db),
    listThreads(db),
  ]);
  const rows: SourceRowData[] = sources.map((s) => ({
    id: s.id,
    label: s.label,
    covers: s.covers,
    cannot: s.cannot,
    termsUrl: s.terms.url,
    everyMinutes: s.everyMinutes,
    on: s.on,
    state: s.state,
    waitingUntil: isoOf(s.waitingUntil),
    detail: s.detail,
    lastReadAt: isoOf(s.lastReadAt),
    lastFound: s.lastFound,
    editor: sourceOf(s.id)?.editor,
    credit: sourceOf(s.id)?.credit,
    note: s.note,
    dataChoices: manager ? s.dataChoices : undefined,
    setupProblem: s.setupProblem,
    watchProblem: s.watchProblem,
    servers: s.servers,
    caveat: s.caveat,
  }));
  const feedRows: FeedRowData[] = feeds.map((f) => ({ ...f, lastReadAt: isoOf(f.lastReadAt) }));
  const any = !!(items.length || suggestion || archived.length);
  const add = (
    <NextLink className={buttonClass({ variant: "primary" })} href="/listening?watch=new" scroll={false}>
      {WATCH_COPY.add}
    </NextLink>
  );
  return (
    <>
      <PageHead title="Listening" description={WATCH_COPY.lede} actions={manager && any ? add : undefined} />
      <PageBody>
        <div className="growth-sources">
          {any ? (
            <div className="growth-watch">
              {items.length || suggestion ? (
                <WatchList items={items} suggested={suggestion ? { name: suggestion.name, terms: suggestion.terms } : null} />
              ) : (
                <p className="growth-watch-archived-line">{WATCH_COPY.allArchived}</p>
              )}
              <div className="growth-watch-foot">
                <Meter className="growth-watch-used" label={WATCH_COPY.usedLabel} value={used} max={settings.watchWordsLimit} high={settings.watchWordsLimit * 0.9} optimum={0} aria-valuetext={WATCH_COPY.used(used, settings.watchWordsLimit)} />
                <p>{WATCH_COPY.limit(settings.watchItemsLimit, settings.watchWordsLimit)}</p>
                {manager ? (
                  <NextLink className={buttonClass({ size: "sm" })} href="/settings/listening#watch-limits">
                    Change limits
                  </NextLink>
                ) : null}
              </div>
              {archived.length ? <ArchivedWatchItems items={archived} turnOn={manager ? setWatchStateAction : null} /> : null}
            </div>
          ) : (
            <EmptyState headingLevel={2} title="Nothing on the watch list yet" hint={WATCH_COPY.empty} action={manager ? add : undefined} />
          )}
          <section id="sources" aria-labelledby="sources-open" className="growth-sources-section">
            <SectionHead id="sources-open" title={SOURCES_COPY.title} aside={SOURCES_COPY.openAside} />
            <SourceRows sources={rows} feeds={feedRows} manager={manager} companyServer={company?.server ?? null} reddit={reddit} />
          </section>
          <FollowedLinks rows={threads} manager={manager} address={q.follow} />
          <OwnChannels channels={own} user={user} />
          <section aria-labelledby="sources-bought" className="growth-sources-section">
            <SectionHead id="sources-bought" title={PROVIDER_COPY.title} aside={providers.length ? PROVIDER_COPY.line : undefined} />
            <BoughtData
              providers={providers.map((p) => ({ id: p.id, label: p.label, termsUrl: p.termsUrl, address: p.address, lastReadAt: isoOf(p.lastReadAt), lastFound: p.lastFound }))}
              manager={manager}
              items={items.map((i) => ({ value: i.id, label: i.name }))}
              maxKeepHours={keepingDays(settings.keepDays) * 24}
              add={addProviderAction}
              remove={removeProviderAction}
            />
          </section>
        </div>
      </PageBody>
      {textParam(q.watch) ? <WatchDrawer id={textParam(q.watch)!} manager={manager} suggestion={suggestion} /> : null}
    </>
  );
}

async function WatchDrawer({ id, manager, suggestion }: { id: string; manager: boolean; suggestion: Awaited<ReturnType<typeof suggestFirstItem>> }) {
  const db = getDb();
  if (id === "new") {
    if (!manager) return null;
    const values: WatchValues = suggestion
      ? { kind: "company", name: suggestion.name, terms: suggestion.terms, ruleOut: [], accountIds: suggestion.accountIds, languages: [], sources: [], toInbox: TO_INBOX_DEFAULT.company }
      : { kind: "product", name: "", terms: [], ruleOut: [], accountIds: [], languages: [], sources: [], toInbox: TO_INBOX_DEFAULT.product };
    return (
      <UrlDrawer title="New watch item" closeHref="/listening">
        <WatchForm values={values} choices={await watchFormChoices(db)} save={createWatchItemAction} readOnly={false} submitLabel="Save to the watch list" aside={<TryWords />} />
      </UrlDrawer>
    );
  }
  const [item, choices] = await Promise.all([getWatchItem(db, id), watchFormChoices(db)]);
  if (!item) return null;
  const kind = WATCH_KINDS.find((k) => k.kind === item.kind)!;
  return (
    <UrlDrawer
      title={item.name}
      subtitle={item.state === "paused" ? WATCH_COPY.paused : item.state === "archived" ? WATCH_COPY.archived : `${kind.group}: ${WATCH_COPY.sevenDays(item.sevenDays)}.`}
      closeHref="/listening"
    >
      <WatchForm
        key={item.id}
        values={{ kind: item.kind, name: item.name, terms: item.terms.map(tokenOf), ruleOut: item.ruleOut, accountIds: item.accountIds, languages: item.languages, sources: item.sources, toInbox: item.toInbox, inboxIntents: item.inboxIntents }}
        choices={choices}
        save={updateWatchItemAction.bind(null, item.id)}
        readOnly={!manager}
        submitLabel="Save the changes"
        aside={
          <>
            <figure className="growth-watch-fortnight">
              <Sparkline label={`${item.name}: mentions a day, the last 14 days`} values={item.days} width={240} height={40} tone={item.kind === "rival" ? "neutral" : "accent"} today />
              <figcaption>
                {WATCH_COPY.fortnight}
                <span className="growth-watch-fortnight-figures">{WATCH_COPY.fortnightFigures(item.days.reduce((a, b) => a + b, 0), Math.max(0, ...item.days))}</span>
              </figcaption>
            </figure>
            <TryWords />
          </>
        }
        foot={manager ? <WatchStateButtons state={item.state} setState={setWatchStateAction.bind(null, item.id)} /> : undefined}
      />
    </UrlDrawer>
  );
}
