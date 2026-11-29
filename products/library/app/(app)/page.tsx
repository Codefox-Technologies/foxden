import type { Metadata } from "next";
import Link from "next/link";
import { formatRelativeTime } from "@codefox/shared/format";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { firstStepSpace, homeFigures, pageFacts, spaceSummaries, type PageFacts } from "@/lib/pages/overview";
import { changedPages, favouritePages, hasWritten, recentPages, type ChangedPage } from "@/lib/pages/queries";
import { DECIDE_MAX } from "@/lib/waiting/decide";
import { waitingFor } from "@/lib/waiting/read";
import { countWords, waitingHref } from "@/lib/waiting/words";
import { anothersPersonal, canEditPages, listSpaces } from "@/lib/spaces/access";
import { accessRequestRows, pendingAccessRequests } from "@/lib/spaces/access-request";
import { AccessRequests } from "@/components/spaces/AccessRequests";
import { markOf } from "@/lib/spaces/look";
import { listSpaceTypes } from "@/lib/spaces/types";
import { shellTypeOf, WHAT_A_SPACE_IS } from "@/components/spaces/type-words";
import { inSentence } from "@/components/shell/rail-sections";
import { askOffered } from "@/lib/ask/limits";
import { listPeople } from "@/lib/people/people";
import { settingsInAdmin } from "@/lib/settings/in-admin";
import { pageGlyph } from "@/components/kinds";
import { PageRows } from "@/components/pages/PageRows";
import { StarIcon } from "@/components/icons";
import { NewSpaceDialog } from "@/components/shell/NewSpaceDialog";
import { HomeWelcome, type WelcomeStep } from "@/components/shell/HomeWelcome";
import { NewPageButton } from "@/components/shell/NewPageButton";
import { AskBox } from "@/components/ask/AskBox";
import { PageGlyphIcon } from "@/components/spaces/PageGlyph";
import { SpaceMark } from "@/components/spaces/SpaceMark";
import { SearchInput } from "@/packages/brand/react/inputs";
import { Button } from "@/packages/brand/react/controls";
import { ExactTitle } from "@/components/LocalTime";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Chip } from "@/packages/brand/react/controls";
import { rowOf } from "@/components/waiting/WaitingView";
import { WaitingList, type WaitingGroup } from "@/components/waiting/WaitingList";
import { Constellation } from "@/components/graph/Constellation";
import { env } from "@/lib/config/env";
import { PageBand } from "@/components/shell/PageBand";

export const metadata: Metadata = { title: "Home" };

const glyphOf = (facts: Map<string, PageFacts>, id: string) => pageGlyph(facts.get(id) ?? { kind: "doc" });

/** What changed lately: each page, who wrote it last (a person, or an AI, which is said), where it lives and when. */
function ChangedRows({ pages, facts }: { pages: ChangedPage[]; facts: Map<string, PageFacts> }) {
  return (
    <ul className="lib-rows lib-rows-ruled">
      {pages.map((p) => (
        <li key={p.id} className="lib-row-item">
          <PageGlyphIcon glyph={glyphOf(facts, p.id)} />
          <Link href={`/p/${p.id}`} className="lib-row-title">{p.title}</Link>
          {p.isNew && <Chip tone="accent">New</Chip>}
          {p.ai && <Chip tone="quiet">AI</Chip>}
          <span className="lib-row-meta">
            {p.by ? `${p.by} · ` : ""}
            {p.spaceName}
            {" · "}
            <ExactTitle at={p.at}>{formatRelativeTime(p.at)}</ExactTitle>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** How many of what waits, of what changed and of the spaces are drawn on Home; the rest are a link away. */
const WAITING_ON_HOME = 5;
const CHANGED_ON_HOME = 8;
const SPACES_ON_HOME = 8;

const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

/**
 * Home answers what a person came for, whatever the spaces are for (owner: Home counted pages and said
 * nothing a person came for): find something, what needs you, and what happened. Its head greets the person, says the
 * week in one sentence and holds the search, Ask beside it where Ask is offered, and New page and New space. Then what
 * waits for this person to accept or turn down, decided right here (the Inbox's Waiting for you, its first few), and
 * the pages that changed this week, newest first, with who wrote each and whether that was an AI (the whole list is /changes); beside them the
 * spaces they were last busy in, what they were reading and their favourites; under it all the graph of everything
 * they can open. A person's first visits get the welcome first, with the steps that are theirs (a manager in an empty
 * company: a space, a page, the team; someone invited: look around, a page, a favourite), and a company with nothing
 * written draws no empty shelves under it. All of it is already filtered by access.
 */
export default async function HomePage() {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const [spaces, types, summaries, favourites, recents, changed, waiting, wrote, ask, requests] = await Promise.all([
    listSpaces(getDb(), viewer),
    listSpaceTypes(getDb(), viewer.organisationId),
    spaceSummaries(getDb(), viewer),
    favouritePages(getDb(), viewer),
    // Home keeps what the person was reading in an archived space, marked (it still opens); every other list leaves it out.
    recentPages(getDb(), viewer, undefined, { archived: "marked" }),
    changedPages(getDb(), viewer, { limit: CHANGED_ON_HOME }),
    waitingFor(getDb(), viewer, { limit: WAITING_ON_HOME }),
    hasWritten(getDb(), viewer),
    askOffered(getDb(), viewer.organisationId),
    // Requests to edit a space they manage wait for them too, counted as Waiting for you counts them.
    pendingAccessRequests(getDb(), viewer),
  ]);
  const waits = waiting.total + requests.length;
  const [facts, figures] = await Promise.all([
    pageFacts(getDb(), viewer, [...new Set([...recents, ...favourites, ...changed].map((p) => p.id))]),
    homeFigures(getDb(), viewer, spaces.map((s) => s.id)),
  ]);
  const anyPages = [...summaries.values()].some((x) => x.pages > 0);
  const groups: WaitingGroup[] = waiting.spaces
    .map((s) => ({ slug: s.slug, name: s.name, summary: `${countWords(s.counts)} waiting`, total: s.total, rows: waiting.items.filter((i) => i.space.id === s.id).map(rowOf) }))
    .filter((g) => g.rows.length);
  // The spaces last worked in first; one nothing was ever written in comes last.
  const ordered = spaces
    .map((space) => ({ space, ...(summaries.get(space.id) ?? { pages: 0, changedAt: null }) }))
    .sort((a, b) => (b.changedAt?.getTime() ?? 0) - (a.changedAt?.getTime() ?? 0));
  const busy = ordered.slice(0, SPACES_ON_HOME);
  // Where a new page can go: the person's own space first (nobody else reads a first try), then where they were last
  // busy. An agent's personal space they manage beside it is not one of theirs (`anothersPersonal`), so it is not offered.
  const writable = [...ordered.filter((x) => x.space.kind === "personal"), ...ordered.filter((x) => x.space.kind !== "personal")]
    .filter((x) => x.space.kind !== "mirrored" && canEditPages(x.space) && !anothersPersonal(x.space, viewer))
    .map((x) => ({ id: x.space.id, name: x.space.name }));
  // The first steps, while one is left: a space beyond the person's own, and a page they wrote.
  const step = firstStepSpace(ordered);
  const shared = step?.at;
  const hasSpace = !!shared;
  const firstSteps = !hasSpace || !wrote;
  const manages = user.role === "admin";
  const shellTypes = types.map(shellTypeOf);
  const newSpace = (primary = false) => <NewSpaceDialog types={shellTypes} mayMirror={manages} primary={primary} />;
  // Whether anyone else is here yet: asked only of a manager on their first visits, the one person it is a step for.
  const alone = firstSteps && manages ? (await listPeople(getDb(), viewer)).length < 2 : false;
  const steps: WelcomeStep[] = !firstSteps
    ? []
    : [
        hasSpace
          ? {
              done: recents.length > 0,
              title: "Look around",
              doneTitle: "You have looked around",
              text: `You can open ${count(spaces.filter((x) => x.kind !== "personal").length, "shared space", "shared spaces")}. ${step!.latest ? `${shared!.space.name} is where the latest work is.` : `Start with ${shared!.space.name}.`}`,
              action: <Link className="fx-btn fx-btn-primary" href={`/s/${shared!.space.slug}`}>Open {shared!.space.name}</Link>,
            }
          : {
              done: false,
              title: "Make your first space",
              doneTitle: "You have a space",
              text: WHAT_A_SPACE_IS,
              action: newSpace(true),
            },
        {
          done: wrote,
          title: "Write your first page",
          doneTitle: "You have written a page",
          text: `A page is anything worth keeping: notes, a plan, a how-to.${writable[0] ? ` It starts in ${writable[0].name}, and you can move it later.` : ""}`,
          action: <NewPageButton spaces={writable.slice(0, 1)} label="Write a page" primary={hasSpace && recents.length > 0} />,
        },
        manages
          ? {
              done: !alone,
              title: "Bring your team in",
              doneTitle: "Your team is here",
              text: "Invite the people you work with. They see the spaces you share with them, and nothing else.",
              action: <a className="fx-btn" href={settingsInAdmin().people ?? "/settings/people"}>Invite people</a>,
            }
          : {
              done: favourites.length > 0,
              title: "Keep what matters close",
              doneTitle: "You have a favourite",
              text: "Star a page you come back to, and it waits for you here on Home.",
            },
      ];
  const week = !anyPages
    ? hasSpace
      ? "Nothing is written here yet. The first page is one press away."
      : "Nothing is written here yet. Start with a space for your team, then a page."
    : `${figures.changed ? `${count(figures.changed, "page", "pages")} changed this week${figures.byAgents ? `, ${figures.byAgents === 1 ? "1 of them" : `${figures.byAgents} of them`} first written by an AI` : ""}.` : "Nothing changed this week."} ${waits ? `${count(waits, "thing waits", "things wait")} for you.` : "Nothing is waiting for you."}`;
  return (
    <div className="lib-page lib-home">
      <PageBand>
        <PageHeader
          title={`${firstSteps ? "Welcome" : "Welcome back"}, ${user.name.split(" ")[0]}`}
          description={week}
          actions={
            <>
              {/* While the welcome holds the first steps, its buttons are the ones to press. */}
              {!firstSteps && <NewPageButton spaces={writable} />}
              {(hasSpace || !firstSteps) && <span className="lib-home-newspace">{newSpace()}</span>}
            </>
          }
        />
        {anyPages && (
          <div className="lib-home-find">
            <form action="/search" role="search" className="lib-home-search">
              <SearchInput name="q" aria-label="Search every page you can open" placeholder="Search your pages" clearable={false} />
              <Button type="submit" variant="primary">Search</Button>
            </form>
            {ask && <AskBox label="Ask a question" />}
          </div>
        )}
      </PageBand>

      {firstSteps && <HomeWelcome steps={steps} />}

      <div className="lib-home-body" data-empty={!anyPages || undefined}>
        {(anyPages || waits > 0) && (
          <div className="lib-home-main">
            {waits > 0 && (
              <section className="lib-section" aria-labelledby="home-waiting">
                <h2 id="home-waiting">Waiting for you</h2>
                {groups.length > 0 && <WaitingList groups={groups} max={DECIDE_MAX} />}
                {requests.length > 0 && <AccessRequests requests={accessRequestRows(requests)} showSpace />}
                {waiting.total > waiting.items.length && (
                  <p className="lib-home-more">
                    <Link className="lib-card-link" href={waitingHref()}>See all {waits} waiting</Link>
                  </p>
                )}
              </section>
            )}
            <section className="lib-section" aria-labelledby="home-changed">
              <h2 id="home-changed">What happened this week</h2>
              {changed.length ? <ChangedRows pages={changed} facts={facts} /> : <p className="lib-note">Nothing changed this week. New and edited pages show up here.</p>}
              {figures.changed > changed.length && (
                <p className="lib-home-more">
                  <Link className="lib-card-link" href="/changes">See all {figures.changed} that changed</Link>
                </p>
              )}
            </section>
          </div>
        )}

        <div className="lib-home-side">
          {busy.length > 0 && (
            <section className="lib-section lib-home-spaces" aria-labelledby="home-spaces">
              <h2 id="home-spaces">Your spaces</h2>
              <ul>
                {busy.map(({ space, pages, changedAt }) => (
                  <li key={space.id}>
                    <Link href={`/s/${space.slug}`} className="fx-card lib-home-space">
                      <span className="lib-home-space-name">
                        <SpaceMark mark={markOf(space)} name={space.name} slug={space.slug} />
                        <b>{space.name}</b>
                      </span>
                      <span>
                        {space.type?.singular ?? "Only you"} · {pages ? count(pages, "page", "pages") : "No pages yet"}
                        {changedAt && (
                          <>
                            {" · "}
                            <ExactTitle at={changedAt}>{formatRelativeTime(changedAt)}</ExactTitle>
                          </>
                        )}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              {spaces.length > busy.length && (
                <p className="lib-home-more">
                  {shellTypes.map((t) => (
                    <Link key={t.key} className="lib-card-link" href={`/spaces/${t.key}`}>All {inSentence(t.plural)}</Link>
                  ))}
                </p>
              )}
            </section>
          )}

          {anyPages && !recents.length && !favourites.length && (
            <section className="lib-section lib-home-recent" aria-labelledby="home-recent">
              <h2 id="home-recent">Pick up where you left off</h2>
              <p className="lib-note">
                <StarIcon size={14} /> The pages you open and star show up here.
              </p>
            </section>
          )}

          {anyPages && recents.length > 0 && (
            <section className="lib-section lib-home-recent" aria-labelledby="home-recent">
              <h2 id="home-recent">Recently opened</h2>
              <PageRows pages={recents} facts={facts} when />
            </section>
          )}

          {anyPages && favourites.length > 0 && (
            <section className="lib-section lib-home-favourites" aria-labelledby="home-favourites">
              <h2 id="home-favourites">Favourites</h2>
              <PageRows pages={favourites} facts={facts} />
            </section>
          )}
        </div>

        {/* The graph of everything this person can open, and where work is happening (§7.4). */}
        {anyPages && (
          <section className="lib-section lib-home-graph" aria-labelledby="home-graph">
            <h2 id="home-graph">How it all connects</h2>
            <Constellation label="Everything you can open, as a graph" clusterAt={env().LIBRARY_GRAPH_CLUSTER_AT} />
          </section>
        )}
      </div>
    </div>
  );
}
