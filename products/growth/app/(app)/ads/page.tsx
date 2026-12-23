import type { Metadata } from "next";
import NextLink from "next/link";
import { sql } from "drizzle-orm";
import { textParam } from "@codefox/shared/list/params.ts";
import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Link } from "@/packages/brand/react/Link";
import { LinkSentence } from "@/packages/brand/react/LinkSentence";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { Meter } from "@/packages/brand/react/Notice";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import { StateMark } from "@/components/moments/StateMark";
import { AD_CHANNEL } from "@/components/paid/marks";
import { audienceMark, unsent } from "@/components/paid/states";
import { PageHead } from "@/components/shell/PageHead";
import { isRefused } from "@/lib/access/manage";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { waitsWords } from "@/lib/outward/words";
import { waitingForPeople } from "@/lib/outward/registry";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { listAdAccounts } from "@/lib/paid/accounts";
import { listAudiences, listCounts, type AudienceView } from "@/lib/paid/audiences";
import { listConversions } from "@/lib/paid/conversions";
import { LIMITS } from "@/lib/paid/platforms/limits";
import { RULE_WORDS } from "@/lib/paid/words";
import { ADS_JOINS, adsReach, adsWhyNot } from "@/lib/paid/permission";
import { Accounts, ConnectAccount, ConnectResult } from "./Accounts";
import { Choose } from "./accounts/Choose";
import { Conversions } from "./Conversions";
import { NewAudience } from "./NewAudience";
import { NewConversion } from "./NewConversion";
import "@/components/paid/paid.css";

export const metadata: Metadata = { title: "Ads" };
export const dynamic = "force-dynamic";

const SHOW = [
  { value: "all", label: "All" },
  { value: "draft", label: "Drafts" },
  { value: "live", label: "In step" },
  { value: "paused", label: "Paused" },
] as const;
const n = (v: number) => v.toLocaleString("en-GB");

/**
 * Ads (DESIGN 3.1): the company's audiences and, under them, its conversions and its ad accounts. Every audience, what it sends where, and whether it is in step. What waits for a person
 * comes first; each row says the segment it follows, its destinations, its state, how many of the segment's people are
 * sent and the platforms' own size figures in their words.
 */
export default async function AudiencesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const query = await searchParams;
  const asked = textParam(query.show);
  const making = textParam(query.new);
  const show = SHOW.find((s) => s.value === asked)?.value ?? "all";
  const db = getDb();
  const [audiences, conversions, accounts, waitingAudiences] = await Promise.all([listAudiences(db), listConversions(db), listAdAccounts(db), waitingForPeople(db, user, "ad_audience")]);
  const stories = await listCounts(db, audiences);
  // Under the workspace's own rule for audiences (everyone who has not said no, unless the company chose otherwise).
  const reach = await adsReach(db, "audiences");
  const [allowed] = (await db.execute(sql`SELECT count(*)::int AS n FROM contacts c ${ADS_JOINS} WHERE ${adsWhyNot(reach)} IS NULL`)) as unknown as Array<{ n: number }>;
  // What waits for a person leads the list; the rest keep their order.
  const shown = audiences.filter((a) => show === "all" || a.state === show).sort((x, y) => Number(y.state === "waiting") - Number(x.state === "waiting"));
  // Kept in step as the rows say it: live, nothing failing and its first sync run (a "First sync due" row is not yet).
  const inStep = audiences.filter((a) => a.state === "live" && !a.destinations.some((d) => d.state === "failed") && !unsent(a.destinations)).length;
  const newAudience = (
    <NextLink href="/ads?new=audience" className={buttonClass({ variant: "primary" })}>
      New audience
    </NextLink>
  );
  const head = (
    <PageHead
      title="Ads"
      description={
        <LinkSentence
          as="span"
          size="body"
          parts={[
            { href: "#audiences", count: inStep, words: inStep === 1 ? "audience kept in step" : "audiences kept in step" },
            ", ",
            // This tab's waiting audiences are rows of its table (marked Waiting, each record holding its release card):
            // the count leads to them there, never to a second list of the same (the UI pass).
            // None waiting is no link: a zero is never dressed as something to press.
            ...(waitingAudiences.length ? [{ href: "#audiences", count: waitingAudiences.length, words: waitsWords(waitingAudiences.length, user.kind !== "agent" && canManage(user)) }, ", "] : []),
            // The contacts list filters by a yes; under a wider rule the count is the rule's, which Settings, Ads names.
            { href: reach.rule === "said_yes" ? "/contacts?ads=yes" : "/settings/privacy#ads", count: allowed?.n ?? 0, words: (allowed?.n ?? 0) === 1 ? "person allowed ads" : "people allowed ads" },
            ".",
          ]}
        />
      }
      actions={
        audiences.length ? newAudience : undefined
      }
    />
  );

  const mayConnect = canManage(user) && user.kind !== "agent";
  // A sign-in that just came back: the accounts it reaches, to tick.
  const choose = textParam(query.choose) ? <Choose userId={user.id} /> : null;

  if (!accounts.length && !audiences.length && !conversions.length) {
    return (
      <>
        {head}
        <div className="growth-body">
          <ConnectResult query={query} />
          <EmptyState
            headingLevel={2}
            title="No ad account yet"
            hint={`Connect an ad account to keep a segment in step with it. Google Ads, Meta, LinkedIn and Microsoft Advertising are supported.${mayConnect ? "" : ` A person who can manage ${HEAD.place} connects them.`}`}
            action={mayConnect ? <ConnectAccount user={user} /> : undefined}
          />
        </div>
        {choose}
      </>
    );
  }

  /** Who of the segment goes: the figure, and a bar of sent against the segment so the rows can be compared at a glance. */
  const peopleCell = (a: AudienceView) => {
    const story = stories.get(a.id);
    if (!story || isRefused(story)) return <span className="growth-muted">Its segment cannot be read</span>;
    const sent = a.state === "live" || a.state === "paused";
    if (a.state === "removed") return <span className="growth-muted growth-ads-people-figure">Off the platforms</span>;
    return (
      <span className="growth-ads-people">
        <span className="growth-ads-people-figure">
          {n(story.willSend)} <span className="growth-muted">of {n(story.inSegment)} {sent ? "sent" : "to send"}</span>
        </span>
        <Meter inline tone="accent" className="growth-ads-people-bar" value={story.willSend} max={Math.max(1, story.inSegment)} label={`${n(story.willSend)} of the ${n(story.inSegment)} people in ${a.segment.name} ${sent ? "sent" : "would be sent"}`} />
      </span>
    );
  };

  return (
    <>
      {head}
      <div className="growth-body">
        <ConnectResult query={query} />
        {audiences.length === 0 ? (
          <EmptyState headingLevel={2} title="No audiences yet" hint={`Pick a segment and the ad accounts it should reach. ${RULE_WORDS[reach.rule].sent}`} action={newAudience} />
        ) : (
          <Table
            id="audiences"
            caption="Audiences"
            className="growth-lines"
            stack="line"
            layout="fixed"
            toolbar={
              <ToolbarBand label="Which audiences">
                <SegmentedLinks label="Show" size="sm" value={show} href={(v) => (v === "all" ? "/ads" : `/ads?show=${v}`)} options={SHOW.map((s) => ({ value: s.value, label: s.label }))} />
              </ToolbarBand>
            }
          >
            <THead>
              <Tr>
                <Th>Audience</Th>
                <Th width={200}>People</Th>
                <Th width={240}>At the platforms</Th>
                <Th width={130} className="growth-ads-mid-hide">
                  Synced
                </Th>
                <Th width={150}>State</Th>
              </Tr>
            </THead>
            <TBody>
              {shown.length === 0 ? (
                <TableEmpty columns={5} filtered title="None here" hint="No audience is in this state." />
              ) : (
                shown.map((a) => {
                  const mark = audienceMark(a.state, a.destinations.some((d) => d.state === "failed"), user.kind !== "agent" && canManage(user), unsent(a.destinations));
                  const live = a.destinations.filter((d) => d.state !== "removed");
                  const synced = live.map((d) => d.lastSyncedAt).filter((x): x is Date => Boolean(x)).sort((x, y) => y.getTime() - x.getTime())[0];
                  // The segment is named only when it says something the audience's own name does not.
                  const sub = a.kind === "companies" ? `Companies of ${a.segment.name}` : a.segment.name !== a.name ? `Follows ${a.segment.name}` : undefined;
                  return (
                    <Tr key={a.id} href={`/ads/${a.id}`} data-waiting={a.state === "waiting" || undefined}>
                      <Td className="growth-ads-name-fill">
                        <IdentCell
                          title={
                            <Link asChild>
                              <NextLink href={`/ads/${a.id}`}>{a.name}</NextLink>
                            </Link>
                          }
                          sub={sub}
                        />
                      </Td>
                      <Td>{peopleCell(a)}</Td>
                      <Td>
                        {live.length ? (
                          <span className="growth-ads-platforms">
                            {live.map((d) => (
                              <span key={d.accountId} className="growth-ads-platform" title={`${LIMITS[d.platform].company}: ${d.sizeWords ?? "not read yet"}`}>
                                <NetworkMark channel={AD_CHANNEL[d.platform]} size="md" />
                                <span className={d.sizeWords ? undefined : "growth-muted"}>{d.sizeWords ?? (d.lastSyncedAt ? "Not read yet" : "Not sent yet")}</span>
                              </span>
                            ))}
                          </span>
                        ) : (
                          <span className="growth-muted">Nowhere yet</span>
                        )}
                      </Td>
                      <Td label="Synced" className="growth-ads-mid-hide">{synced ? <LocalTime at={synced} format="relative" /> : <span className="growth-muted">Not yet</span>}</Td>
                      <Td>
                        <StateMark state={mark.state} label={mark.label} />
                      </Td>
                    </Tr>
                  );
                })
              )}
            </TBody>
          </Table>
        )}
        <Conversions user={user} conversions={conversions} accounts={accounts} />
        <Accounts user={user} accounts={accounts} />
      </div>
      {choose}
      {making === "audience" ? <NewAudience segmentId={textParam(query.segment) ?? ""} /> : making === "conversion" ? <NewConversion /> : null}
    </>
  );
}
