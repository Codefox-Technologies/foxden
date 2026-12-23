import { cookies } from "next/headers";
import { textParam } from "@codefox/shared/list/params.ts";
import { Person } from "@/packages/brand/react/Avatar";
import { EmptyState } from "@/packages/brand/react/feedback";
import { CopyRow, SectionHead } from "@/packages/brand/react/Frame";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { RowActions, type RowAction } from "@/packages/brand/react/RowActions";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import { StateMark } from "@/components/moments/StateMark";
import { ConnectDialog } from "@/components/paid/ConnectDialog";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import type { AdAccountUse } from "@/lib/db/schema";
import { USES, type AccountView } from "@/lib/paid/accounts";
import { connectTiles } from "@/lib/paid/apps";
import { clicksSeen, TAG_PARAMETERS } from "@/lib/paid/clicks";
import { getAdsSettings } from "@/lib/paid/permission";
import { CLICK_KEEP_WORDS } from "@/lib/paid/words";
import { SAID_COOKIE } from "@/lib/paid/connect";
import { LIMITS, PLATFORM_ORDER } from "@/lib/paid/platforms/limits";
import { AD_CHANNEL, accountStateMark, USE_WORDS } from "@/components/paid/marks";
import { checkAccountAction, disconnectAccountAction, setUseAction, tickTermsAction } from "./accounts/actions";

const RESULTS: Record<string, { tone: "success" | "danger" | "info"; words: string }> = {
  connected: { tone: "success", words: "Connected." },
  cancelled: { tone: "info", words: "The sign-in was cancelled. Nothing changed." },
  failed: { tone: "danger", words: "The account did not connect." },
  ended: { tone: "info", words: "That sign-in has ended, or it was not yours. Connect an account to start again." },
};

/** What a sign-in that just came back says (`?result=`), over Ads. */
export async function ConnectResult({ query }: { query: Record<string, string | string[] | undefined> }) {
  const n = Number(textParam(query.n));
  const base = RESULTS[textParam(query.result) ?? ""];
  if (!base) return null;
  const words = textParam(query.result) === "connected" && n > 0 ? (n === 1 ? "Connected 1 ad account." : `Connected ${n} ad accounts.`) : base.words;
  const said = textParam(query.result) === "failed" ? decodeURIComponent((await cookies()).get(SAID_COOKIE)?.value ?? "") : "";
  return (
    <Alert tone={base.tone} title={words}>
      {said || null}
    </Alert>
  );
}

/** Connect an ad account, for a person who can manage Growth; null for anyone else. */
export async function ConnectAccount({ user }: { user: User }) {
  if (!canManage(user) || user.kind === "agent") return null;
  return <ConnectDialog tiles={await connectTiles(getDb())} />;
}

/**
 * Ad accounts (DESIGN 3.6), the last part of Ads (`/ads#accounts`): the company's ad accounts Growth sends audiences
 * and conversions to and reads spend from, each with what it is used for, its currency and zone, its state in words, who
 * connected it and when it was checked. A person who can manage Growth connects, checks, changes and disconnects them; a
 * member sees the rows without the actions. Below: the tracking parameters each platform's ads should carry, and how
 * many sign-ups came with a click id.
 */
export async function Accounts({ user, accounts }: { user: User; accounts: AccountView[] }) {
  const manage = canManage(user) && user.kind !== "agent";
  const db = getDb();
  const [seen, settings] = await Promise.all([clicksSeen(db), getAdsSettings(db)]);
  const platforms = PLATFORM_ORDER.filter((p) => accounts.some((a) => a.platform === p));
  const connect = manage ? <ConnectAccount user={user} /> : undefined;
  // A value the same on every row is said once, in the head, not as a column (the redesign's list rule).
  const same = <T,>(f: (a: AccountView) => T) => accounts.every((a) => f(a) === f(accounts[0]!));
  const sameUses = same((a) => [...a.uses].sort().join(","));
  const sameMoney = same((a) => `${a.currency ?? ""} ${a.timeZone ?? ""}`);
  const clicksOf = (a: AccountView) => seen.byPlatform[a.platform] ?? 0;
  const sameClicks = same(clicksOf);
  const usesWords = (a: AccountView) => (a.uses.length === USES.length ? "audiences, conversions and spend" : a.uses.length ? a.uses.map((u) => USE_WORDS[u].toLowerCase()).join(" and ") : "nothing yet");
  const first = accounts[0];
  const description = [
    "Where your audiences and conversions go, and where spend is read from.",
    // What every account shares is said once: what it is used for (when not everything), its money and its zone.
    first && sameUses && accounts.length > 1 && first.uses.length !== USES.length ? ` Each is used for ${usesWords(first)}.` : "",
    first && sameMoney && first.currency && accounts.length > 1 ? ` All in ${first.currency}${first.timeZone ? `, ${first.timeZone.replace(/_/g, " ")}` : ""}.` : "",
    // That nothing leaves is said once when every account is a practice one, and on its own row when only some are.
    accounts.length && accounts.every((a) => a.practice) ? ` ${accounts.length === 1 ? "A practice account" : "Practice accounts"}: nothing leaves this server.` : "",
  ].join("");
  const somePractice = accounts.some((a) => a.practice) && !accounts.every((a) => a.practice);

  const actionsOf = (a: AccountView): RowAction[] => [
    { label: "Check now", run: checkAccountAction.bind(null, a.id), done: "Checked." },
    ...(a.termsTick.asked && !a.termsTick.at ? [{ label: `The company accepted ${LIMITS[a.platform].company}'s Customer Match terms`, run: tickTermsAction.bind(null, a.id), done: "Noted, and checked again.", confirm: { title: `${LIMITS[a.platform].company}'s Customer Match terms`, message: `You say, for the company, that it accepted ${LIMITS[a.platform].company}'s Customer Match terms for ${a.name}. ${LIMITS[a.platform].company} asks for that to be said with each list that is sent.`, confirmLabel: "The company accepted them", tone: "primary" as const } }] : []),
    ...USES.map((u) => {
      const on = a.uses.includes(u);
      const next = on ? a.uses.filter((x) => x !== u) : USES.filter((x) => x === u || a.uses.includes(x));
      return { label: on ? `Stop using for ${USE_WORDS[u].toLowerCase()}` : `Use for ${USE_WORDS[u].toLowerCase()}`, run: setUseAction.bind(null, a.id, next as AdAccountUse[]), done: "Saved." };
    }),
    { label: "Disconnect", tone: "danger" as const, run: disconnectAccountAction.bind(null, a.id), done: `${a.name} is disconnected.`, confirm: { title: `Disconnect ${a.name}?`, message: `It is no longer used here. Its lists stay at ${a.platformLabel} until you remove them there, or reconnect and remove them here.`, confirmLabel: "Disconnect", tone: "danger" as const } },
  ];

  return (
    <section className="growth-stack" id="accounts" aria-labelledby="ads-accounts">
        <SectionHead id="ads-accounts" title="Ad accounts" aside={description} actions={accounts.length ? connect : undefined} />
        {accounts.length === 0 ? (
          <EmptyState
            headingLevel={3}
            title="No ad accounts yet"
            hint={manage ? "Connect one to sync audiences, send conversions and read spend." : `Connect one to sync audiences, send conversions and read spend. A person who can manage ${HEAD.place} connects them.`}
            action={connect}
          />
        ) : (
          <Table caption="Ad accounts" className="growth-lines" stack="line" layout="fixed">
            <THead>
              <Tr>
                <Th>Account</Th>
                {!sameUses ? <Th width={200}>Used for</Th> : null}
                {!sameMoney ? <Th width={150}>Currency and zone</Th> : null}
                {!sameClicks ? <Th width={120} numeric>Click ids</Th> : null}
                <Th width={200}>Connected by</Th>
                <Th width={240}>State</Th>
                {manage ? <Th width={56} align="end"><span className="fx-sr-only">Actions</span></Th> : null}
              </Tr>
            </THead>
            <TBody>
              {accounts.map((a) => (
                <Tr key={a.id}>
                  <Td>
                    <IdentCell lead={<NetworkMark channel={AD_CHANNEL[a.platform]} size="lg" />} title={a.name} sub={`${a.platformLabel}, ${a.remoteId}${a.via ? `, through ${a.via}` : ""}${somePractice && a.practice ? ". A practice account: nothing leaves this server" : ""}`} />
                  </Td>
                  {sameUses ? null : <Td className="growth-phone-hide">{a.uses.length ? a.uses.map((u) => USE_WORDS[u]).join(", ") : <span className="growth-muted">Nothing</span>}</Td>}
                  {sameMoney ? null : (
                    <Td className="growth-phone-hide">
                      {a.currency ?? <span className="growth-muted">Not read yet</span>}
                      {a.timeZone ? <span className="growth-muted">, {a.timeZone.replace(/_/g, " ")}</span> : null}
                    </Td>
                  )}
                  {sameClicks ? null : (
                  <Td numeric className="growth-phone-hide" title={`Of the ${seen.signups} sign-ups confirmed in the last 30 days, the ones that came with ${LIMITS[a.platform].label}'s click id`}>
                    {seen.byPlatform[a.platform] ? (
                      <>
                        {seen.byPlatform[a.platform]} <span className="growth-muted">of {seen.signups}</span>
                      </>
                    ) : (
                      <span className="growth-muted">None</span>
                    )}
                  </Td>
                  )}
                  <Td className="growth-phone-hide">
                    {a.connectedBy ? <Person name={a.connectedBy} detail={<LocalTime at={a.connectedAt} format="date" />} /> : <LocalTime at={a.connectedAt} format="date" />}
                  </Td>
                  <Td>
                    <span className="growth-ads-cell">
                      <StateMark state={accountStateMark(a.state)} label={a.words} />
                      {a.problem ? <span className="growth-ads-problem">{a.problem}</span> : null}
                      {a.checkedAt ? (
                        <span className="growth-muted growth-phone-hide">
                          Checked <LocalTime at={a.checkedAt} format="relative" />
                        </span>
                      ) : null}
                    </span>
                  </Td>
                  {manage ? (
                    <Td end>
                      <RowActions label={`Actions for ${a.name}`} actions={actionsOf(a)} />
                    </Td>
                  ) : null}
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        {platforms.length ? (
          <section className="growth-stack growth-ads-tags" aria-labelledby="ads-tags">
            <SectionHead id="ads-tags" title="Tag your ads' links" aside="Add these to each platform's ads, so a sign-up names the campaign that brought it. The click id each platform adds by itself (auto-tagging) is what conversions need: keep it on." />
            {TAG_PARAMETERS.filter((t) => platforms.includes(t.platform)).map((t) => (
              <CopyRow key={t.platform} label={t.where} value={t.value} />
            ))}
            <p className="growth-muted growth-ads-ask-more">
              {sameClicks && first
                ? `${clicksOf(first) ? `${clicksOf(first)} of` : "None of"} the ${seen.signups} sign-ups confirmed in the last 30 days came with ${accounts.length > 1 ? "each platform's" : `${LIMITS[first.platform].label}'s`} click id. `
                : `Click ids, in the list above, count the ${seen.signups} sign-ups confirmed in the last 30 days. `}
              {settings.clickIdsYesOnly ? CLICK_KEEP_WORDS.yesOnly : CLICK_KEEP_WORDS.everyone}
            </p>
          </section>
        ) : null}
    </section>
  );
}
