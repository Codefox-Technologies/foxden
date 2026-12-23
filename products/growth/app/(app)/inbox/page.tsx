import type { Metadata } from "next";
import NextLink from "next/link";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SectionHead } from "@/packages/brand/react/Frame";
import { LinkSentence, type LinkSentencePart } from "@/packages/brand/react/LinkSentence";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Pagination } from "@/packages/brand/react/Navigation";
import { ReviewQueue } from "@/packages/brand/react/ReviewQueue";
import { postPicture } from "@/lib/listening/post-picture";
import { InboxOpening } from "@/components/listening/InboxOpening";
import { inboxRow } from "@/components/listening/InboxRow";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { inboxQueues } from "@/lib/inbox/queues";
import type { MentionKind, MentionStatus, Mood } from "@/lib/db/schema/listening";
import { assignable, countInbox, inboxCounts, inboxResponseTimes, lastReads, listening, listInbox, readFilter, type InboxFilter, type InboxItem as Item } from "@/lib/listening/inbox";
import { INBOX_COPY, inboxSentence, KIND_WORDS, MOOD_WORDS, NOT_READ, responseSentence } from "@/lib/listening/inbox-words";
import { SOURCE_WORDS } from "@/lib/listening/source-policy";
import { getListeningSettings } from "@/lib/listening/settings";
import { mayAnswer } from "@/lib/listening/hold";
import { listWatchItems } from "@/lib/listening/watch";
import { SummaryFilters } from "@/components/listening/SummaryFilters";
import { Heard } from "./Heard";
import { InboxItem } from "./InboxItem";
import { WhichItems } from "./WhichItems";

export const metadata: Metadata = { title: "Inbox" };
export const dynamic = "force-dynamic";

const answers = (i: Item) => i.kind !== "mention";

/**
 * Inbox (listening's DESIGN 3.2): everything that waits for a person, oldest unanswered first, in two queues: what needs
 * an answer (comments on the company's posts and mentions of its accounts), then the mentions the watch list sends.
 * J and K move, Enter opens the item in a drawer over the list (`open=` in the address). Done and Not for us are plain
 * lists, newest first, a page at a time; Everything heard is every mention, in the inbox or not (`./Heard.tsx`). The address carries every filter, so a count in the sentence is a link. An
 * area's own queue (`lib/inbox/queues.ts`: outbound's replies) is drawn after "Needs an answer", and `queue=` with
 * `open=` opens one of its items in its own drawer.
 */
export default async function InboxPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const q = await searchParams;
  const db = getDb();
  if (textParam(q.status) === "heard") return <Heard user={user} query={q} />;
  const raw = { status: textParam(q.status), assigned: textParam(q.who), kinds: textParam(q.kind), sources: textParam(q.source), moods: textParam(q.mood), watch_item_id: textParam(q.watch), after: textParam(q.cursor) };
  const read = readFilter(raw);
  const f: InboxFilter = "error" in read ? {} : read;
  const status: MentionStatus = f.status ?? "open";
  const at = f.after ? Math.max(0, Number(textParam(q.at) ?? 0) || 0) : 0;
  const params = { status: status === "open" ? undefined : status, who: f.assigned && f.assigned !== "anyone" ? f.assigned : undefined, kind: f.kinds?.join(","), source: f.sources?.join(","), mood: f.moods?.join(","), watch: f.watchItemId };
  const base = hrefWith("/inbox", params);
  const openId = textParam(q.open);
  const queues = inboxQueues();
  const opened = queues.find((x) => x.key === enumParam(q.queue, queues.map((x) => x.key)));

  const [page, counts, responses, settings, people, items, sources, heard] = await Promise.all([
    listInbox(db, user, { ...f, status, limit: status === "open" ? 200 : 50 }),
    inboxCounts(db, user),
    inboxResponseTimes(db),
    getListeningSettings(db),
    assignable(db),
    listWatchItems(db),
    lastReads(db),
    listening(db),
  ]);
  const now = new Date();
  const filtered = !!(f.assigned && f.assigned !== "anyone") || !!f.kinds?.length || !!f.sources?.length || !!f.moods?.length || !!f.watchItemId;
  // The company's posts the rows answer, by their first picture: a comment's row shows the post it is on.
  const postIds = [...new Set(page.rows.flatMap((i) => (i.post ? [i.post.id] : [])))];
  const pictures = new Map((await Promise.all(postIds.map(async (id) => [id, await postPicture(db, id)] as const))).flatMap(([id, src]) => (src ? [[id, src] as const] : [])));
  const row = (i: Item) => inboxRow(i, { href: hrefWith("/inbox", { ...params, cursor: f.after ?? undefined, at: at || undefined, open: i.id }), now, replyLineMinutes: settings.replyLineMinutes, breachMinutes: settings.breachMinutes, decide: mayAnswer(user, settings.answerBy), pictures });
  const needs = page.rows.filter(answers);
  const others = page.rows.filter((i) => !answers(i));
  // The drawer moves through the section its item is in ("1 of 7"), as the section's count says.
  const queue = (status === "open" ? (needs.some((i) => i.id === openId) ? needs : others) : page.rows).map((i) => i.id);
  // The areas' own queues, open items only: each row opens its item in the queue's own drawer. `forYou` is what the
  // rail counts of it (given to the viewer or to nobody); the rest of its rows are given to someone else.
  const queued = await Promise.all(
    queues.map(async (x) => ({
      queue: x,
      forYou: await x.count(db, user),
      items: status === "open" ? await x.rows(db, user, { href: (id) => hrefWith("/inbox", { ...params, queue: x.key, open: id }), now }) : [],
    })),
  );
  const inQueues = queued.reduce((n, x) => n + x.items.length, 0);
  const queueDrawer = opened && openId ? await opened.drawer(db, user, openId, { base: hrefWith("/inbox", { ...params, queue: opened.key }), queue: queued.find((x) => x.queue === opened)?.items.map((i) => i.id) ?? [] }) : null;
  const more = status === "open" && page.next ? (await countInbox(db, user, { ...f, status })) - page.rows.length : 0;

  // Include other areas in the queue total and count unanswered mentions separately.
  const queuedForYou = queued.reduce((n, x) => n + x.forYou, 0);
  const queuedElsewhere = queued.reduce((n, x) => n + Math.max(0, x.items.length - x.forYou), 0);
  const whole = { ...counts, forYou: counts.forYou + queuedForYou, others: counts.others + queuedElsewhere };
  const sentence: LinkSentencePart[] =
    status === "open"
      ? inboxSentence(whole)
      : [`${status === "done" ? INBOX_COPY.doneLede : INBOX_COPY.dismissedLede} `, { href: "/inbox", count: whole.forYou, words: whole.forYou === 1 ? "open item" : "open items" }, "."];

  sentence.push(responseSentence(responses));

  const segment = status === "done" ? "done" : status === "open" ? (f.assigned === "me" ? "mine" : "open") : "dismissed";
  // Which items, and the Filter, sit in the head beside the count they change: no band of their own.
  const controls = (
    <>
      <WhichItems value={segment} />
      <SummaryFilters
        restart
        facets={[
          { name: "who", label: "Given to", options: [{ value: "nobody", label: INBOX_COPY.nobody }, ...people.filter((p) => p.id !== user.id).map((p) => ({ value: p.id, label: p.name }))] },
          { name: "kind", label: "Kind", multiple: true, options: (["comment", "addressed", "mention", "review", "message"] as MentionKind[]).map((k) => ({ value: k, label: KIND_WORDS[k] })) },
          { name: "source", label: "Source", multiple: true, options: Object.entries(SOURCE_WORDS).map(([value, label]) => ({ value, label })) },
          { name: "mood", label: "Mood", multiple: true, options: [...(Object.keys(MOOD_WORDS) as Mood[]).map((m) => ({ value: m, label: MOOD_WORDS[m] })), { value: "not_read", label: NOT_READ }] },
          { name: "watch", label: "Watch item", options: items.map((w) => ({ value: w.id, label: w.name })) },
        ]}
        values={{ who: params.who ?? "", kind: params.kind ?? "", source: params.source ?? "", mood: params.mood ?? "", watch: params.watch ?? "" }}
      />
    </>
  );

  const lastRead = (
    <ul className="growth-inbox-reads">
      {sources.map((s) => (
        <li key={s.id}>
          <b>{s.label}</b> {s.lastReadAt ? <>{INBOX_COPY.lastRead.toLowerCase()} <LocalTime at={s.lastReadAt} format="relative" /></> : INBOX_COPY.neverRead.toLowerCase()}
        </li>
      ))}
    </ul>
  );

  const nothingYet = !heard && counts.open + counts.done + counts.dismissed === 0 && inQueues === 0;
  return (
    <>
      <PageHead
        title={INBOX_COPY.title}
        description={<LinkSentence as="span" className="growth-tallies" parts={sentence} />}
        actions={nothingYet ? undefined : controls}
      />
      <PageBody className="growth-inbox-page">
        {nothingYet ? (
          <EmptyState
            moment="welcome"
            headingLevel={2}
            title={INBOX_COPY.nothingHeardTitle}
            hint={INBOX_COPY.nothingHeard}
            action={
              <div className="growth-actions">
                <NextLink className={buttonClass({ variant: "primary" })} href="/listening">
                  Set up listening
                </NextLink>
              </div>
            }
          />
        ) : (
          <>
            {status === "open" ? (
              page.rows.length === 0 && inQueues === 0 ? (
                <EmptyState moment={filtered ? undefined : "empty"} filtered={filtered} headingLevel={2} title={filtered ? INBOX_COPY.noMatchTitle : INBOX_COPY.allDoneTitle} hint={filtered ? INBOX_COPY.noMatchHint : undefined}>
                  {filtered ? null : lastRead}
                </EmptyState>
              ) : (
                <>
                  <section aria-labelledby="inbox-answer" className="growth-inbox-queue">
                    <SectionHead id="inbox-answer" title={INBOX_COPY.needsAnswer} count={needs.length} />
                    <ReviewQueue items={needs.map(row)} label={INBOX_COPY.needsAnswer} goLabel={INBOX_COPY.goLabel} emptyTitle={INBOX_COPY.emptyTitle} emptyHint={INBOX_COPY.emptyHint} />
                  </section>
                  {queued.map(({ queue: x, items }) => (
                    <section key={x.key} aria-labelledby={`inbox-${x.key}`} className="growth-inbox-queue">
                      <SectionHead id={`inbox-${x.key}`} title={x.label} count={items.length} />
                      <ReviewQueue items={items} label={x.label} goLabel={INBOX_COPY.goLabel} emptyTitle={INBOX_COPY.emptyTitle} emptyHint={INBOX_COPY.emptyHint} />
                    </section>
                  ))}
                  <section aria-labelledby="inbox-mentions" className="growth-inbox-queue">
                    <SectionHead id="inbox-mentions" title={INBOX_COPY.mentions} count={others.length} />
                    <ReviewQueue items={others.map(row)} label={INBOX_COPY.mentions} goLabel={INBOX_COPY.goLabel} emptyTitle={INBOX_COPY.mentionsEmptyTitle} emptyHint={INBOX_COPY.mentionsEmptyHint} />
                  </section>
                  {more > 0 ? <p className="growth-muted">{INBOX_COPY.more(more)}</p> : null}
                </>
              )
            ) : page.rows.length === 0 && !f.after ? (
              <EmptyState filtered={filtered} headingLevel={2} title={filtered ? INBOX_COPY.noMatchTitle : status === "done" ? INBOX_COPY.doneEmpty : INBOX_COPY.dismissedEmpty} hint={filtered ? INBOX_COPY.noMatchHint : undefined} />
            ) : (
              <>
                {/* Done and Not for us wear the open queues' rows: the face, the words, where and when, and who dealt with it. */}
                <section aria-labelledby="inbox-closed" className="growth-inbox-queue">
                  <SectionHead id="inbox-closed" title={status === "done" ? INBOX_COPY.done : INBOX_COPY.dismissed} />
                  <ReviewQueue items={page.rows.map(row)} label={status === "done" ? INBOX_COPY.done : INBOX_COPY.dismissed} goLabel={INBOX_COPY.goLabel} />
                </section>
                {page.next || f.after ? (
                  <Pagination
                    from={page.rows.length ? at + 1 : 0}
                    to={at + page.rows.length}
                    prevHref={f.after ? base : null}
                    nextHref={page.next ? hrefWith("/inbox", { ...params, cursor: page.next, at: at + page.rows.length }) : null}
                  />
                ) : null}
              </>
            )}
          </>
        )}
      </PageBody>
      {openId && !opened ? (
        <InboxItem user={user} id={openId} queue={queue} people={people} base={hrefWith("/inbox", { ...params, cursor: f.after ?? undefined, at: at || undefined })} />
      ) : null}
      {queueDrawer}
      <InboxOpening openId={openId ?? null} />
    </>
  );
}
