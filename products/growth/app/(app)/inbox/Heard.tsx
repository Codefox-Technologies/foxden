import NextLink from "next/link";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Tag } from "@/packages/brand/react/Marks";
import { Pagination } from "@/packages/brand/react/Navigation";
import { Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { InboxOpening } from "@/components/listening/InboxOpening";
import { SourceMark } from "@/components/listening/ItemFace";
import { MoveInButton } from "@/components/listening/MoveInButton";
import { SummaryFilters } from "@/components/listening/SummaryFilters";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import type { Mood } from "@/lib/db/schema/listening";
import { LIST_PAGE } from "@/lib/list-page";
import { assignable } from "@/lib/listening/inbox";
import { INBOX_COPY, MOOD_WORDS, NOT_READ } from "@/lib/listening/inbox-words";
import { listMentions } from "@/lib/listening/mentions";
import { mentionLine, MENTION_PERIODS, mentionsFilterOf } from "@/lib/listening/mentions-view";
import { getListeningSettings } from "@/lib/listening/settings";
import { SOURCE_WORDS } from "@/lib/listening/source-policy";
import { noWordsLine } from "@/lib/listening/sources/words";
import { listWatchItems } from "@/lib/listening/watch";
import { InboxItem } from "./InboxItem";
import { WhichItems } from "./WhichItems";
import "@/components/listening/inbox.css";

export async function Heard({ user, query: q }: { user: User; query: Record<string, string | string[] | undefined> }) {
  const db = getDb();
  const now = new Date();
  const { filter: f, period } = mentionsFilterOf({ period: textParam(q.period), watch: textParam(q.watch), source: textParam(q.source), mood: textParam(q.mood), inbox: textParam(q.inbox), cursor: textParam(q.cursor) }, now);
  const at = f.after ? Math.max(0, Number(textParam(q.at) ?? 0) || 0) : 0;
  const params = { status: "heard", period: period === "30" ? undefined : period, watch: f.watchItemId ?? undefined, source: f.sources?.join(","), mood: f.moods?.join(","), inbox: f.inInbox === null || f.inInbox === undefined ? undefined : f.inInbox ? "yes" : "no" };
  const [{ exportLeaveOutWho, authorsNameOnly }, got, items, people] = await Promise.all([getListeningSettings(db), listMentions(db, { ...f, limit: LIST_PAGE }), listWatchItems(db), assignable(db)]);
  // A cursor this list never gave: the first page again.
  const page = got === "bad_cursor" ? await listMentions(db, { ...f, after: null, limit: LIST_PAGE }).then((p) => (p === "bad_cursor" ? { rows: [], items: new Map<string, string>(), next: null } : p)) : got;
  const lines = page.rows.map((m) => mentionLine(m, page.items, now, authorsNameOnly));
  const filtered = !!(params.watch || params.source || params.mood || params.inbox);
  const here = { ...params, cursor: f.after ?? undefined, at: at || undefined };
  const hrefOf = (id: string) => hrefWith("/inbox", { ...here, open: id });
  const openId = textParam(q.open);
  return (
    <>
      <PageHead
        title={INBOX_COPY.title}
        description={INBOX_COPY.heardLede(Number(period))}
        actions={
          <>
            <WhichItems value="heard" />
            <a
              className={buttonClass({ variant: "secondary", size: "sm" })}
              href={hrefWith("/inbox/export", { from: f.from?.toISOString(), watch: params.watch, source: params.source, mood: params.mood, inbox: params.inbox })}
              title={exportLeaveOutWho ? INBOX_COPY.exportLineLeftOut : INBOX_COPY.exportLine}
              download
            >
              <Icon name="download" /> {INBOX_COPY.exportLabel}
            </a>
            <SummaryFilters
              restart
              facets={[
                { name: "period", label: "Period", options: MENTION_PERIODS.map((p) => ({ value: p, label: `${p} days` })) },
                { name: "watch", label: "Watch item", options: items.map((w) => ({ value: w.id, label: w.name })) },
                { name: "source", label: "Source", multiple: true, options: Object.entries(SOURCE_WORDS).map(([value, label]) => ({ value, label })) },
                { name: "mood", label: "Mood", multiple: true, options: [...(Object.keys(MOOD_WORDS) as Mood[]).map((m) => ({ value: m, label: MOOD_WORDS[m] })), { value: "unread", label: NOT_READ }] },
                { name: "inbox", label: "Inbox", options: [{ value: "yes", label: INBOX_COPY.inInbox }, { value: "no", label: INBOX_COPY.notInInbox }] },
              ]}
              values={{ period: params.period ?? "", watch: params.watch ?? "", source: params.source ?? "", mood: params.mood ?? "", inbox: params.inbox ?? "" }}
            />
          </>
        }
      />
      <PageBody className="growth-inbox-page">
        {lines.length === 0 && !filtered && !f.after ? (
          <EmptyState
            headingLevel={2}
            title="Nothing heard in this period"
            hint="Mentions land here as the watch list hears them."
            action={
              <NextLink className={buttonClass({ variant: "secondary" })} href="/listening">
                Listening
              </NextLink>
            }
          />
        ) : (
          <Table caption={INBOX_COPY.everything} stack="line" layout="fixed" className="growth-mentions">
            <THead>
              <Tr>
                <Th width={276}>{INBOX_COPY.whoWhen}</Th>
                <Th>Words</Th>
                <Th width={176}>Watch items</Th>
                <Th width={112}>{INBOX_COPY.moodColumn}</Th>
                <Th width={156}>{INBOX_COPY.inboxColumn}</Th>
              </Tr>
            </THead>
            <TBody>
              {lines.length === 0 ? (
                <TableEmpty columns={5} filtered title={INBOX_COPY.noMatchTitle} hint={INBOX_COPY.noMatchHint} />
              ) : (
                lines.map((m) => (
                  <Tr key={m.id} href={hrefOf(m.id)}>
                    <Td>
                      <span className="growth-mention-who">
                        <SourceMark source={m.source} network={m.network} size="row" />
                        <span className="growth-mention-who-text">
                          <span className="growth-mention-name">
                            {m.outlet && m.author === "Someone" ? m.outlet : m.author}
                            {m.followers !== null ? <span className="growth-muted growth-inbox-followers">{INBOX_COPY.followers(m.followers)}</span> : null}
                            {/* GDELT's terms ask for its credit and link wherever a story it found is shown. */}
                            {m.credit ? (
                              <>
                                {" "}
                                <Link className="growth-inbox-credit" href={m.credit.url} external>
                                  {m.credit.compact ?? m.credit.words}
                                </Link>
                              </>
                            ) : null}
                          </span>
                          <span className="growth-mention-where">
                            {m.sourceLabel}, <span className="growth-mention-time"><LocalTime at={m.heardAt} format="datetime" zone={false} /></span>
                          </span>
                        </span>
                      </span>
                    </Td>
                    <Td title={m.words ?? m.title ?? undefined}>
                      {/* One node, so a phone's row keeps the title and the words together; two lines at most. */}
                      <span className="growth-inbox-line">
                        {m.title && m.source !== "own" ? <b>{m.title}</b> : null} {m.words ?? (m.title ? null : <span className="growth-muted">{noWordsLine(m.source, m.wordsUntil, INBOX_COPY.wordsGone, now)}</span>)}
                      </span>
                      {m.watchItems.length ? (
                        <span className="growth-inbox-chips growth-mention-items-under">
                          {m.watchItems.map((w) => (
                            <Tag key={w.id} size="sm">
                              {w.name}
                            </Tag>
                          ))}
                        </span>
                      ) : null}
                    </Td>
                    <Td>
                      <span className="growth-inbox-chips">
                        {m.watchItems.map((w) => (
                          <Tag key={w.id} size="sm">
                            {w.name}
                          </Tag>
                        ))}
                      </span>
                    </Td>
                    <Td>
                      {m.mood ? (
                        <Tag size="sm" hue={m.mood === "negative" ? "red" : m.mood === "positive" ? "green" : "grey"} title={m.moodBy === "person" ? "Set by a person" : "The AI's reading"}>
                          {MOOD_WORDS[m.mood]}
                          {m.intent ? <span title="Intent suggested by AI">, {m.intent}</span> : null}
                          {m.moodBy === "person" ? <span className="growth-inbox-chip-terms">, by a person</span> : null}
                        </Tag>
                      ) : (
                        <span className="growth-muted">{NOT_READ}</span>
                      )}
                    </Td>
                    <Td end>
                      {m.inInbox ? (
                        <span className="growth-muted growth-mention-in">{INBOX_COPY.inInbox}</span>
                      ) : (
                        <MoveInButton id={m.id} />
                      )}
                    </Td>
                  </Tr>
                ))
              )}
            </TBody>
          </Table>
        )}
        {page.next || f.after ? (
          <Pagination
            from={page.rows.length ? at + 1 : 0}
            to={at + page.rows.length}
            prevHref={f.after ? hrefWith("/inbox", params) : null}
            nextHref={page.next ? hrefWith("/inbox", { ...params, cursor: page.next, at: at + page.rows.length }) : null}
          />
        ) : null}
      </PageBody>
      {openId ? <InboxItem user={user} id={openId} queue={lines.map((m) => m.id)} people={people} base={hrefWith("/inbox", here)} /> : null}
      <InboxOpening openId={openId ?? null} />
    </>
  );
}
