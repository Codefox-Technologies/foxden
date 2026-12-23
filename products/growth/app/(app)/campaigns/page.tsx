import type { Metadata } from "next";
import NextLink from "next/link";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { AutoRefresh } from "@/packages/brand/react/AutoRefresh";
import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { LinkSentence, type LinkSentencePart } from "@/packages/brand/react/LinkSentence";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Pagination } from "@/packages/brand/react/Navigation";
import { NextOutCard } from "@/packages/brand/react/NextOut";
import { Progress } from "@/packages/brand/react/Notice";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { count, figure } from "@/lib/audience/words";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { waitingForPeople } from "@/lib/outward/registry";
import { stateFilterOptions, waitsWords } from "@/lib/outward/words";
import { listCampaigns, type CampaignView } from "@/lib/campaigns/campaigns";
import { campaignTally, nextScheduled } from "@/lib/campaigns/tally";
import { CAMPAIGN_STATE_COPY, CAMPAIGN_STATES } from "@/lib/campaigns/words";
import { getDb } from "@/lib/db/client";
import type { CampaignState } from "@/lib/db/schema";
import { designContext } from "@/lib/design/context";
import type { EmailDocument } from "@/lib/design/document";
import { CampaignMark } from "@/components/campaigns/CampaignMark";
import { EmailThumb } from "@/components/campaigns/EmailThumb";
import "@/components/campaigns/emails.css";
import { WaitingForYou } from "@/components/outward/WaitingForYou";
import { waitingLooks } from "@/lib/home/brief";
import { ListFilters } from "./ListFilters";
import { Archives } from "./Archives";
import { NewCampaign } from "./NewCampaign";
import { PageHead } from "@/components/shell/PageHead";

export const metadata: Metadata = { title: "Emails" };
export const dynamic = "force-dynamic";

const CAMPAIGN_PAGE = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

function when(c: CampaignView) {
  if (c.state === "scheduled" && c.scheduledAt) return { label: "Goes", at: c.scheduledAt };
  if ((c.state === "sent" || c.state === "cancelled") && c.finishedAt) return { label: c.state === "sent" ? "Finished" : "Cancelled", at: c.finishedAt };
  if (c.startedAt) return { label: "Started", at: c.startedAt };
  return { label: "Changed", at: c.updatedAt };
}

function pictureOf(doc: EmailDocument): string | null {
  for (const b of doc.blocks) if (b.type === "image" && b.src) return b.src;
  return null;
}

export default async function CampaignsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const query = await searchParams;
  const state = textParam(query.state);
  const states = state ? state.split(",").filter((s): s is CampaignState => (CAMPAIGN_STATES as string[]).includes(s)) : [];
  const cursor = textParam(query.cursor) ?? null;
  const before = textParam(query.before) ?? null;
  const at = Math.max(0, Number(textParam(query.at) ?? 0) || 0);
  const db = getDb();
  const first = !cursor && !before;
  const [held, tally, next, design] = await Promise.all([
    states.length === 0 ? waitingForPeople(db, user, "campaign") : Promise.resolve([]),
    campaignTally(db),
    first && states.length === 0 ? nextScheduled(db) : Promise.resolve(null),
    designContext(db),
  ]);
  // What waits is drawn above, on the first page; the table holds the rest, so no campaign is listed twice.
  const waiting = first ? held : [];
  const listed = states.length === 0 && held.length ? CAMPAIGN_STATES.filter((s) => s !== "waiting") : states;
  const page = await listCampaigns(db, { states: listed, cursor, before, limit: CAMPAIGN_PAGE });
  const looks = await waitingLooks(db, waiting);
  const going = tally.scheduled + tally.sending + tally.paused;
  const now = new Date();
  const soon = next && next.scheduledAt.getTime() - now.getTime() < DAY_MS ? next : null;
  const sentence: LinkSentencePart[] = [];
  // Counted only where Waiting for you is not drawn above.
  if (held.length && !waiting.length) sentence.push({ href: "/campaigns?state=waiting", count: held.length, words: waitsWords(held.length, canManage(user) && user.kind !== "agent") });
  if (going) sentence.push(...(sentence.length ? [", "] : []), { href: "/campaigns?state=scheduled,sending,paused", count: going, words: "going out" });
  if (tally.sentRecently) sentence.push(...(sentence.length ? [", "] : []), { href: "/campaigns?state=sent", count: tally.sentRecently, words: "went in the last 30 days" });
  if (tally.drafts) sentence.push(...(sentence.length ? [", and "] : []), { href: "/campaigns?state=draft", count: tally.drafts, words: tally.drafts === 1 ? "draft" : "drafts" });
  if (sentence.length) sentence.push(".");
  const any = page.rows.length > 0 || states.length > 0 || cursor !== null || before !== null;
  const sending = page.rows.some((c) => c.state === "sending");

  const filters = (
    <ListFilters
      facets={[{ name: "state", label: "State", multiple: true, options: stateFilterOptions(CAMPAIGN_STATES, CAMPAIGN_STATE_COPY) }]}
      values={{ state: states.join(",") }}
      matching={states.length ? count(page.rows.length + at, "campaign", "campaigns") + (page.next ? " and more" : "") : undefined}
    />
  );

  const newCampaign = (
    <NextLink className={buttonClass({ variant: "primary" })} href="/campaigns?new=1" scroll={false}>
      <Icon name="plus" /> New email
    </NextLink>
  );

  return (
    <>
      <AutoRefresh everyMs={5000} active={sending} />
      <PageHead
        title="Emails"
        description={sentence.length ? <LinkSentence as="span" className="growth-tallies" parts={sentence} /> : undefined}
        // On an empty page the empty state offers New campaign: one primary action, not two.
        actions={
          any ? (
            <>
              <NextLink className={buttonClass({ variant: "secondary" })} href="/campaigns?archive=1" scroll={false}>
                Public archives
              </NextLink>
              {newCampaign}
            </>
          ) : undefined
        }
      />
      <div className="growth-body">
        {waiting.length || soon ? (
          <div className="growth-emails-top">
            <WaitingForYou items={waiting} looks={looks} keyHint />
            {soon ? (
              <div className="growth-emails-next">
                <NextOutCard
                  title={soon.name}
                  at={soon.scheduledAt}
                  now={now}
                  label="Next to go"
                  marks={!pictureOf(soon.document) ? <EmailThumb document={soon.document} subject={soon.subject} companyAccent={design.companyAccent} /> : undefined}
                  image={pictureOf(soon.document) ? { src: pictureOf(soon.document)!, alt: "" } : undefined}
                  meta={<LocalTime at={soon.scheduledAt} format="datetime" />}
                  href={`/campaigns/${soon.id}`}
                />
              </div>
            ) : null}
          </div>
        ) : null}
        {!any ? (
          <EmptyState
            headingLevel={2}
            title="No emails yet"
            hint="Start from a template or a blank email."
            action={newCampaign}
          />
        ) : (
          <>
          {next && !soon ? (
            <p className="growth-campaigns-next">
              <Icon name="clock" />
              <span>
                Next to go:{" "}
                <Link asChild>
                  <NextLink href={`/campaigns/${next.id}`}>{next.name}</NextLink>
                </Link>
                , <LocalTime at={next.scheduledAt} format="datetime" />
              </span>
            </p>
          ) : null}
          <Table
            caption="Emails"
            stack="line"
            layout="fixed"
            className="growth-commas growth-campaign-table"
            toolbar={
              <ToolbarBand label="Which emails" className="fx-activity-band growth-campaigns-band">
                {filters}
              </ToolbarBand>
            }
          >
            <THead>
              <Tr>
                <Th>Email</Th>
                <Th width={180}>State</Th>
                <Th width={180}>Audience</Th>
                <Th width={170}>When</Th>
              </Tr>
            </THead>
            <TBody>
              {page.rows.length === 0 ? (
                <TableEmpty columns={4} filtered title="No emails in that state" hint="Choose another state, or see them all." action={<NextLink className={buttonClass({ variant: "secondary" })} href="/campaigns">Clear the filter</NextLink>} />
              ) : (
                page.rows.map((c) => {
                  const counts = c.countsNow;
                  const toSend = Math.max(0, counts.total - counts.skipped);
                  const time = when(c);
                  return (
                    <Tr key={c.id} href={`/campaigns/${c.id}`}>
                      <Td>
                        <IdentCell
                          lead={pictureOf(c.frozen?.document ?? c.document) ? <EmailThumb plain document={c.frozen?.document ?? c.document} subject={c.frozen?.subject ?? c.subject} companyAccent={design.companyAccent} /> : undefined}
                          title={
                            <Link asChild>
                              <NextLink href={`/campaigns/${c.id}`}>{c.name}</NextLink>
                            </Link>
                          }
                          titleText={c.name}
                          sub={(c.frozen?.subject ?? c.subject) ? ((c.frozen?.subject ?? c.subject)!.trim() === c.name.trim() ? undefined : (c.frozen?.subject ?? c.subject)) : "No subject yet"}
                        />
                      </Td>
                      <Td>
                        <span className="growth-stack-tight">
                          <span>
                            <CampaignMark campaign={c} decide={canManage(user)} />
                          </span>
                          {(c.state === "sending" || c.state === "paused") && toSend > 0 ? (
                            <Progress size="sm" className="growth-row-progress" tone={c.state === "paused" ? "warning" : "accent"} label={`${figure(counts.handed)} of ${figure(toSend)} sent`} value={counts.handed} max={toSend} showValue={false} />
                          ) : c.frozen && (c.state === "sent" || c.state === "cancelled") && counts.handed > 0 ? (
                            <span className="growth-muted growth-num">to {count(counts.handed, "person", "people")}</span>
                          ) : null}
                          {c.state === "sending" && c.waitingUntil && c.waitingUntil.getTime() > Date.now() ? <span className="growth-muted">Waiting for the daily limit</span> : null}
                        </span>
                      </Td>
                      <Td>
                        {c.audience === "segment" && c.segmentName && c.topicName ? (
                          <span className="growth-stack-tight">
                            <span>{c.segmentName}</span>
                            <span className="growth-muted growth-nowrap-cut">in {c.topicName}</span>
                          </span>
                        ) : (
                          (c.topicName ?? <span className="growth-muted">Not chosen yet</span>)
                        )}
                      </Td>
                      <Td end>
                        <span className="growth-when">
                          <span className="growth-when-label">{time.label} </span>
                          <LocalTime at={time.at} format={c.state === "scheduled" ? "date" : "relative"} zone={false} />
                        </span>
                      </Td>
                    </Tr>
                  );
                })
              )}
            </TBody>
          </Table>
          </>
        )}
        {page.next || page.prev ? (
          <Pagination
            from={page.rows.length ? at + 1 : 0}
            to={at + page.rows.length}
            prevHref={page.prev ? hrefWith("/campaigns", { state: state || undefined, before: page.prev, at: Math.max(0, at - CAMPAIGN_PAGE) || undefined }) : null}
            nextHref={page.next ? hrefWith("/campaigns", { state: state || undefined, cursor: page.next, at: at + page.rows.length }) : null}
          />
        ) : null}
      </div>
      {textParam(query.new) ? <NewCampaign user={user} plan={textParam(query.plan) ?? null} closeHref="/campaigns" /> : null}
      {textParam(query.archive) ? <Archives user={user} closeHref="/campaigns" /> : null}
    </>
  );
}
