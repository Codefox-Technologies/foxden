import type { Metadata } from "next";
import { HEAD } from "@/lib/brand/head";
import { cookies } from "next/headers";
import NextLink from "next/link";
import { textParam } from "@codefox/shared/list/params.ts";
import { Chip } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { ServiceMark } from "@/packages/brand/react/ServiceMark";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Accordion } from "@/packages/brand/react/Navigation";
import { Alert } from "@/packages/brand/react/Notice";
import { AccountFace } from "@/components/social/AccountFace";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { listAccounts, type AccountView } from "@/lib/social/accounts";
import { latestFollowers } from "@/lib/social/audience";
import { dayWords } from "@/lib/time/words";
import { readingLines } from "@/lib/listening/own";
import { OWN_WORDS } from "@/lib/listening/own/words";
import { connectTiles } from "@/lib/social/tiles";
import { SAID_COOKIE } from "@/lib/social/connect";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import { checkAccountAction, connectBlueskyAction, connectByHandAction, connectMastodonTokenAction, disconnectAccountAction, listBoardsAction, moveStrandedAction, setAccountPlaceAction, setPostingTimesAction, setSignatureAction } from "./actions";
import { ByHandConnect } from "@/components/social/ByHandConnect";
import { NETWORKS } from "@/lib/social/networks";
import { SERVICES } from "@/lib/social/services";
import { lastPosts, postingTimesInfo } from "./posting-data";
import { disconnectSummaries } from "@/lib/social/queue";
import { signatureRefusal, signaturesOf } from "@/lib/social/signatures";
import { ChoosePages } from "./ChoosePages";
import { ThroughService } from "./ThroughService";

function disconnectWords(s: { drafted: number; elsewhere: number; waiting: number }): string | null {
  const n = (k: number, one: string, many: string) => (k === 1 ? one : `${k} ${many}`);
  const parts = [
    s.drafted ? `${n(s.drafted, "One scheduled post goes only here: it becomes a draft again, its time kept, and whoever released it is told.", "scheduled posts go only here: they become drafts again, their times kept, and whoever released them is told.")}` : null,
    s.elsewhere ? `${n(s.elsewhere, "One scheduled post goes elsewhere too: it still goes there, without this account.", "scheduled posts go elsewhere too: they still go there, without this account.")}` : null,
    s.waiting ? `${n(s.waiting, "One post waiting for a person goes here: it cannot be released until the account is connected again or left out.", "posts waiting for a person go here: they cannot be released until the account is connected again or left out.")}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" ") : null;
}
import { AccountMenu, Connect, ReconnectButton, type Tile } from "./AccountsClient";
import { PageHead } from "@/components/shell/PageHead";
import { workspaceBrand } from "@/lib/settings/workspace";

export const metadata: Metadata = { title: "Social accounts" };

/** A connection checked longer ago than this says when, so a stale check is seen. */
const CHECK_STALE_MS = 2 * 24 * 60 * 60 * 1000;

const AND = new Intl.ListFormat("en-GB", { type: "conjunction" });
export const dynamic = "force-dynamic";

/** The address carries a code; the page has the words. */
const RESULTS: Record<string, { tone: "success" | "danger" | "info"; words: string }> = {
  connected: { tone: "success", words: "The account is connected." },
  reconnected: { tone: "success", words: "The account is reconnected." },
  cancelled: { tone: "info", words: "The sign-in was cancelled on the server. Nothing changed." },
  failed: { tone: "danger", words: "The account did not connect." },
};

/**
 * Other people's accounts are listed for a manager so a leaver's connection can be cut; nobody can post as
 * them.
 */
/** Sentences that share most of their words with the row's own are left out, so the row says each thing once. */
function newInSaid(said: string, sentence: string): string {
  const words = (t: string) => t.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [];
  const known = new Set(words(sentence));
  return (said.match(/[^.!?]+[.!?]*/g) ?? [said])
    .map((part) => part.trim())
    .filter((part) => {
      const w = words(part);
      return w.length > 0 && w.filter((x) => known.has(x)).length / w.length < 0.6;
    })
    .join(" ");
}

export default async function AccountsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const query = await searchParams;
  const manage = canManage(user) && user.kind !== "agent";
  const accounts = await listAccounts(getDb(), user, { whose: "everyone" });
  const tiles: Tile[] = await connectTiles(getDb());
  const posting = await postingTimesInfo(getDb(), user, accounts);
  const sigs = await signaturesOf(getDb(), accounts.map((a) => a.id));
  const last = await lastPosts(getDb(), user, accounts);
  const followers = await latestFollowers(getDb(), accounts.map((a) => a.id));
  const summaries = await disconnectSummaries(getDb(), accounts.filter((a) => a.mayDisconnect).map((a) => a.id));
  const offSaid = Object.fromEntries([...summaries].map(([id, s]) => [id, disconnectWords(s)]));
  const reading = await readingLines(getDb());
  const company = accounts.filter((a) => a.whose === "company");
  const mine = accounts.filter((a) => a.whose === "mine");
  const others = accounts.filter((a) => a.whose === "someone");
  const result = RESULTS[textParam(query.result) ?? ""];
  const said = result && textParam(query.result) === "failed" ? decodeURIComponent((await cookies()).get(SAID_COOKIE)?.value ?? "") : "";
  const logo = workspaceBrand()?.logoUrl ?? null;
  const actions = { check: checkAccountAction, disconnect: disconnectAccountAction, bluesky: connectBlueskyAction, mastodonToken: connectMastodonTokenAction };

  const notReadOf = (list: AccountView[]) => list.filter((a) => a.whose === "company" && reading[a.id] === OWN_WORDS.notRead);
  const mostlyPractice = (list: AccountView[]) => list.filter((a) => a.practice).length * 2 > list.length;
  const named = (list: AccountView[]) => {
    const seen = new Map<string, AccountView>();
    for (const a of list) if (!seen.has(a.networkLabel)) seen.set(a.networkLabel, a);
    const marks = [...seen.values()].map((a) => (
      <span key={a.networkLabel} className="growth-acct-service">
        <NetworkMark channel={a.network} size="md" named={a.networkLabel} />
        {a.networkLabel}
      </span>
    ));
    return marks.flatMap((m, i) => (i === 0 ? [m] : [i === marks.length - 1 ? " and " : ", ", m]));
  };
  const practiceWords = (list: AccountView[]) => {
    const real = list.filter((a) => !a.practice);
    if (real.length === 0) return <>{list.length === 1 ? "Practice account" : "Practice accounts"}: what is posted here stays on a practice network.</>;
    return <>Practice accounts, all but {named(real)}: what is posted to them stays on a practice network.</>;
  };
  const sharedLast = (list: AccountView[]) => {
    const counts = new Map<string, number>();
    for (const a of list) {
      const id = last[a.id]?.id;
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return [...counts]
      .filter(([, n]) => n >= 3)
      .sort((x, y) => y[1] - x[1])
      .map(([id, count]) => ({ id, count, post: last[list.find((a) => last[a.id]?.id === id)!.id]! }));
  };
  const listNote = (list: AccountView[]) => {
    const notRead = notReadOf(list);
    const by = oneConnector(list);
    const shared = sharedLast(list);
    const parts = [
      mostlyPractice(list) ? practiceWords(list) : null,
      by ? <>{by === user.name ? "You connected all of them." : `All connected by ${by}.`}</> : null,
      shared.length ? (
        <>
          {shared.length > 1 ? "Last posts" : shared[0]!.count === list.length ? "Last post to all of them" : "Last post"}:{" "}
          {shared.map((x, i) => (
            <span key={x.id}>
              {i ? "; " : ""}
              <Link asChild>
                <NextLink href={`/posts/${x.id}`}>{x.post.name}</NextLink>
              </Link>
              {shared.length === 1 && x.count === list.length ? ", " : ` to ${x.count} of them, `}
              <LocalTime at={x.post.at} format="date" />
            </span>
          ))}
          .
        </>
      ) : null,
      notRead.length ? <>Comments on {named(notRead)} are not read from here.</> : null,
    ].filter(Boolean);
    return parts.length ? (
      <div className="growth-acct-notes">
        {parts.map((part, i) => (
          <p key={i} className="growth-acct-note">
            {part}
          </p>
        ))}
      </div>
    ) : null;
  };

  const oneConnector = (list: AccountView[]) => {
    const names = new Set(list.map((a) => a.connectedByName ?? ""));
    const [only] = names;
    return list.length > 1 && names.size === 1 && only && !list.every((a) => a.whose === "mine") ? only : null;
  };
  const rows = (list: AccountView[]) => {
    const practiceSaid = mostlyPractice(list);
    const bySaid = !!oneConnector(list);
    const lastSaid = new Set(sharedLast(list).map((x) => x.id));
    return (
      <ul className="growth-social-accounts" aria-label="Accounts">
        {list.map((a) => {
          const line = a.whose === "company" ? reading[a.id] : undefined;
          const broken = a.state === "broken" && a.mayUse;
          const asksReconnect = broken || (a.mayUse && (a.state === "expiring" || line === OWN_WORDS.needsPermissionRow));
          const said = a.said && a.sentence ? newInSaid(a.said, a.sentence) : a.said;
          return (
            <li key={a.id} className="growth-social-account" data-state={a.state}>
              <AccountFace network={a.network} networkName={a.networkLabel} name={a.displayName || a.handle} whose={a.whose} logo={a.whose === "company" ? logo : null} />
              <div className="growth-social-account-main">
                <span className="growth-social-account-name">{a.displayName || a.handle}</span>
                <span className="growth-acct-what">
                  {a.practice && !practiceSaid ? "Practice. " : ""}
                  {a.networkLabel} {a.kind === "page" ? "page" : "profile"}
                  {a.profileUrl ? <>, <Link href={a.profileUrl} external>{a.handle}</Link></> : a.handle !== a.displayName ? `, ${a.handle}` : ""}
                  {a.whose === "someone" && a.ownerName ? `, ${a.ownerName}'s own` : ""}
                  {a.service ? (
                    <>
                      , through{" "}
                      <span className="growth-acct-service">
                        <ServiceMark service={a.service} size={14} />
                        {SERVICES[a.service].name}
                      </span>
                    </>
                  ) : null}
                  {a.place ? (NETWORKS[a.network].limits.place === "board" ? `, to board ${a.place}` : `, to r/${a.place}`) : ""}
                  . Connected <LocalTime at={a.connectedAt} format="date" />
                  {a.connectedByName && !bySaid && a.whose !== "mine" ? ` by ${a.connectedByName === user.name ? "you" : a.connectedByName}` : ""}.
                  {a.checkedAt && a.route !== "manual" && Date.now() - new Date(a.checkedAt).getTime() > CHECK_STALE_MS ? (
                    <>
                      {" "}
                      Last checked <LocalTime at={a.checkedAt} format="relative" />.
                    </>
                  ) : null}
                </span>
                {last[a.id] && !lastSaid.has(last[a.id]!.id) ? (
                  <span className="growth-acct-what growth-acct-last">
                    Last post <LocalTime at={last[a.id]!.at} format="date" />:{" "}
                    <Link asChild>
                      <NextLink href={`/posts/${last[a.id]!.id}`}>{last[a.id]!.name}</NextLink>
                    </Link>
                  </span>
                ) : null}
                {a.route !== "manual" && followers.get(a.id) ? (
                  <span className="growth-acct-what">
                    {followers.get(a.id)!.followers.toLocaleString("en-GB")} followers on {dayWords(followers.get(a.id)!.day)}
                  </span>
                ) : null}
                {line && line !== OWN_WORDS.notRead ? <span className="growth-acct-what">{/[.!?]$/.test(line) ? line : `${line}.`}</span> : null}
                {a.sentence ? (
                  <span className="growth-social-account-problem" data-tone={a.state === "broken" ? "danger" : "warning"}>
                    {a.sentence}
                    {said ? <span className="growth-acct-said">{a.networkLabel} said: {said}</span> : null}
                  </span>
                ) : null}
              </div>
              <span className="growth-actions growth-social-account-trail">
                {asksReconnect ? (
                  <ReconnectButton account={{ account: a.id, network: a.network, whose: a.whose === "company" ? "company" : "own", handle: a.handle, server: a.server }} tiles={tiles} manage={manage} bluesky={actions.bluesky} mastodonToken={actions.mastodonToken} />
                ) : a.state !== "connected" || a.route === "manual" ? (
                  <Chip size="sm" tone={a.tone}>
                    {a.words}
                  </Chip>
                ) : null}
                <AccountMenu
                  account={{ account: a.id, network: a.network, whose: a.whose === "company" ? "company" : "own", handle: a.handle, server: a.server, label: a.networkLabel }}
                  tiles={tiles}
                  manage={manage}
                  mayUse={a.mayUse}
                  mayDisconnect={a.mayDisconnect}
                  posting={posting[a.id] ?? null}
                  disconnectSaid={offSaid[a.id] ?? null}
                  signature={a.whose !== "someone" ? { words: sigs.get(a.id) ?? null, mayChange: signatureRefusal(user, a) === null } : null}
                  saveSignature={setSignatureAction}
                  savePostingTimes={setPostingTimesAction}
                  moveStranded={moveStrandedAction}
                  place={NETWORKS[a.network].limits.place ? { kind: NETWORKS[a.network].limits.place!, value: a.place } : null}
                  savePlace={setAccountPlaceAction}
                  listBoards={listBoardsAction}
                  {...actions}
                />
              </span>
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <>
      <PageHead
        title="Social accounts"
        actions={
          <span className="growth-actions">
            {user.kind !== "agent" ? <ByHandConnect networks={Object.values(NETWORKS).map((n) => ({ id: n.id, label: n.label }))} manage={manage} connect={connectByHandAction} /> : null}
            {accounts.length ? <Connect tiles={tiles} manage={manage} bluesky={actions.bluesky} mastodonToken={actions.mastodonToken} /> : null}
          </span>
        }
      />
      <div className="growth-body">
        {result ? (
          <Alert tone={result.tone} title={result.words}>
            {said || null}
          </Alert>
        ) : null}
        {accounts.length === 0 ? (
          <EmptyState
            moment="welcome"
            headingLevel={2}
            title="No accounts yet"
            hint={`The company's Bluesky and Mastodon connect in a minute. LinkedIn, Facebook and Instagram need a one-time setup on Settings, Connections, by a person who can manage ${HEAD.place}.`}
            action={<Connect tiles={tiles} manage={manage} bluesky={actions.bluesky} mastodonToken={actions.mastodonToken} />}
          />
        ) : (
          <>
            <section aria-labelledby="growth-acct-company" className="growth-acct-section">
              <SectionHead id="growth-acct-company" title="The company's accounts" count={company.length || undefined} aside={manage ? "Posts as the company. You connect and disconnect them." : `Posts as the company. A person who can manage ${HEAD.place} connects them.`} />
              {listNote(company)}
              {company.length ? rows(company) : <EmptyState bare headingLevel={3} title="None connected yet" hint={manage ? "Connect the company's first account with Connect an account." : `A person who can manage ${HEAD.place} connects them.`} />}
            </section>
            <section aria-labelledby="growth-acct-mine" className="growth-acct-section">
              <SectionHead id="growth-acct-mine" title="Your accounts" count={mine.length || undefined} aside="Your own: a post to one is only ever published by you." />
              {listNote(mine)}
              {mine.length ? rows(mine) : <p className="growth-acct-note">You have not connected one of your own.</p>}
            </section>
            {manage && others.length ? (
              <Accordion
                items={[
                  {
                    value: "others",
                    title: "Other people's accounts",
                    meta: `${others.length}`,
                    content: (
                      <div className="growth-stack">
                        <p className="growth-acct-note">Who has connected what. You can disconnect one (a leaver&apos;s, say); nobody can post as another person.</p>
                        {listNote(others)}
                        {rows(others)}
                      </div>
                    ),
                  },
                ]}
              />
            ) : null}
          </>
        )}
      </div>
      {textParam(query.choose) === "pages" ? <ChoosePages userId={user.id} /> : textParam(query.through) === "service" ? <ThroughService user={user} whose={textParam(query.whose) === "own" ? "own" : "company"} /> : null}
    </>
  );
}
