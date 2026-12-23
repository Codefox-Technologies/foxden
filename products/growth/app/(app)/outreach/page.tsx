import type { Metadata } from "next";
import NextLink from "next/link";
import { textParam } from "@codefox/shared/list/params.ts";
import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { AvatarStack } from "@/packages/brand/react/Avatar";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { LinkSentence, type LinkSentencePart } from "@/packages/brand/react/LinkSentence";
import { Alert } from "@/packages/brand/react/Notice";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { WaitingForYou } from "@/components/outward/WaitingForYou";
import { HandoverSection } from "@/components/outbound/HandoverSection";
import { ByHand } from "./ByHand";
import { NewSequence } from "./NewSequence";
import { StarterTiles } from "@/components/outbound/StarterTiles";
import { sequenceMark } from "@/components/outbound/marks";
import { StateMark } from "@/components/moments/StateMark";
import { PageHead } from "@/components/shell/PageHead";
import { figure } from "@/lib/audience/words";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { OTHERS_ANCHOR, waitsWords } from "@/lib/outward/words";
import { getDb } from "@/lib/db/client";
import { waitingLooks } from "@/lib/home/brief";
import { activeMailboxCount, sequenceRows } from "@/lib/outbound/list";
import { listCallsWaiting, listTasks } from "@/lib/outbound/tasks";
import { sequenceSummary } from "@/lib/outbound/summary";
import { OUTREACH_COPY } from "@/lib/outbound/words";
import { waitingForPeople } from "@/lib/outward/registry";

export const metadata: Metadata = { title: "Outreach" };
export const dynamic = "force-dynamic";

export default async function OutreachPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const query = await searchParams;
  const archived = textParam(query.archived) === "1";
  const manage = canManage(user);
  const everyone = manage && query.who === "all";
  const ownerId = everyone ? null : user.id;
  const db = getDb();
  const [rows, waiting, mailboxes, cards, calls] = await Promise.all([
    sequenceRows(db, { archived }),
    waitingForPeople(db, user, "sequence"),
    activeMailboxCount(db),
    listTasks(db, { ownerId }),
    listCallsWaiting(db, { ownerId }),
  ]);
  // Someone who manages the app is told when only the others have something to do, so the switch is there to
  // press.
  const others = manage && !everyone && !cards.length && !calls.length ? (await listTasks(db, { ownerId: null })).length + (await listCallsWaiting(db, { ownerId: null })).length : 0;
  const looks = await waitingLooks(db, waiting);
  const rank = (r: (typeof rows)[number]) => (r.state === "live" ? 0 : r.waiting ? 1 : r.state === "paused" ? 2 : 3);
  rows.sort((a, b) => rank(a) - rank(b));
  const live = rows.filter((r) => r.state === "live");
  const inNow = rows.reduce((n, r) => n + r.inNow, 0);
  const sentence: LinkSentencePart[] = [];
  if (live.length) sentence.push(`${figure(live.length)} ${live.length === 1 ? "sequence sends" : "sequences send"}`);
  if (inNow) sentence.push(`${sentence.length ? " to " : ""}${figure(inNow)} ${inNow === 1 ? "person now" : "people now"}`);
  // A start or a publish is a manager's; people held at the door are anyone's: counted apart.
  const mine = waiting.filter((w) => w.decide).length;
  const theirs = waiting.length - mine;
  if (mine) sentence.push(...(sentence.length ? [", and "] : []), { href: "#waiting", count: mine, words: waitsWords(mine, true) });
  if (theirs) sentence.push(...(sentence.length ? [mine ? ", " : ", and "] : []), { href: mine ? `#${OTHERS_ANCHOR}` : "#waiting", count: theirs, words: waitsWords(theirs, false) });
  if (sentence.length) sentence.push(".");
  const byHand = cards.length + calls.length;
  if (byHand) sentence.push(sentence.length ? " " : "", { href: "#by-hand", count: byHand, words: everyone ? "to do by hand" : "to do by hand, by you" }, ".");
  const any = rows.length > 0 || archived;
  const newSequence = (
    <NextLink className={buttonClass({ variant: "primary" })} href="/outreach?new=1">
      <Icon name="plus" /> New sequence
    </NextLink>
  );

  return (
    <>
      <PageHead title="Outreach" description={sentence.length ? <LinkSentence as="span" parts={sentence} /> : OUTREACH_COPY.intro} actions={any ? newSequence : undefined} />
      <div className="growth-body">
        <WaitingForYou items={waiting} looks={looks} />
        <HandoverSection user={user} />
        {mailboxes === 0 ? (
          <Alert tone="info" title={OUTREACH_COPY.noMailboxTitle}>
            {OUTREACH_COPY.noMailbox}
          </Alert>
        ) : null}
        {!any ? (
          <div className="growth-stack">
            <EmptyState headingLevel={2} title={OUTREACH_COPY.emptyTitle} hint={OUTREACH_COPY.emptyHint} />
            <StarterTiles />
          </div>
        ) : (
          <Table
            caption={archived ? "Archived sequences" : "Sequences"}
            className="growth-line-commas growth-seq-table"
            stack="line"
            layout="fixed"
            toolbar={
              <ToolbarBand label="Which sequences">
                <SegmentedLinks
                  label="Show"
                  size="sm"
                  value={archived ? "archived" : "use"}
                  href={(v) => (v === "archived" ? "/outreach?archived=1" : "/outreach")}
                  options={[
                    { value: "use", label: "In use" },
                    { value: "archived", label: "Archived" },
                  ]}
                />
              </ToolbarBand>
            }
          >
            <THead>
              <Tr>
                <Th>Sequence</Th>
                <Th width={180}>State</Th>
                <Th width={96} numeric>
                  In it now
                </Th>
                <Th width={96} numeric>
                  Replied
                </Th>
                <Th width={96} numeric>
                  Meetings
                </Th>
                <Th width={96}>From</Th>
              </Tr>
            </THead>
            <TBody>
              {rows.length === 0 ? (
                <TableEmpty columns={6} title={archived ? "No archived sequences" : "No sequences"} hint={archived ? "Archived sequences show here." : "Make one with New sequence."} />
              ) : (
                rows.map((r) => {
                  const mark = sequenceMark(r.state, r.waiting, user.kind !== "agent" && canManage(user));
                  // A sequence that has never sent has no figures yet: its state says so, never three zeros.
                  const unstarted = r.state === "draft";
                  const nobody = !unstarted && r.inNow === 0 && r.stopped === 0 && r.replied === 0 && r.booked === 0;
                  return (
                    <Tr key={r.id} href={`/outreach/${r.id}`}>
                      <Td>
                        <IdentCell
                          title={
                            <Link asChild>
                              <NextLink href={`/outreach/${r.id}`}>{r.name}</NextLink>
                            </Link>
                          }
                          titleText={r.name}
                          sub={r.definition ? sequenceSummary(r.definition) : "No steps yet"}
                        />
                      </Td>
                      <Td>
                        <StateMark state={mark.state} label={r.state === "draft" && r.inNow && !r.waiting ? `${mark.label}, ${figure(r.inNow)} waiting` : mark.label} />
                      </Td>
                      {unstarted || nobody ? (
                        <Td colSpan={3} align="end" className="growth-muted">
                          {unstarted ? null : <span className="growth-seq-nobody">Nobody let in yet</span>}
                        </Td>
                      ) : (
                        <>
                          <Td label="In it now" numeric>
                            {figure(r.inNow)}
                          </Td>
                          <Td label="Replied" numeric>
                            {figure(r.replied)}
                          </Td>
                          <Td label="Meetings" numeric>
                            {figure(r.booked)}
                          </Td>
                        </>
                      )}
                      <Td>{r.senders.length ? <AvatarStack people={r.senders.map((name) => ({ name }))} max={3} /> : <span className="growth-muted">No mailbox</span>}</Td>
                    </Tr>
                  );
                })
              )}
            </TBody>
          </Table>
        )}
        {cards.length || calls.length || everyone || others ? <ByHand viewerId={user.id} cards={cards} calls={calls} manage={manage} everyone={everyone} /> : null}
      </div>
      {textParam(query.new) || textParam(query.starter) ? <NewSequence asked={textParam(query.starter) ?? ""} plan={textParam(query.plan) || null} closeHref="/outreach" /> : null}
    </>
  );
}
