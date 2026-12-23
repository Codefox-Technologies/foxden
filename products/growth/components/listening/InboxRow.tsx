import type { ReactNode } from "react";
import { Tag } from "@/packages/brand/react/Marks";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { WaitGauge } from "@/packages/brand/react/Now";
import type { ReviewQueueItem } from "@/packages/brand/react/ReviewQueue";
import type { InboxItem } from "@/lib/listening/inbox";
import { whoOf } from "@/lib/listening/inbox";
import { INBOX_COPY, MOOD_WORDS, waitWords } from "@/lib/listening/inbox-words";
import { noWordsLine } from "@/lib/listening/sources/words";
import { ItemFace, SourceName } from "./ItemFace";

const strip = (term: string) => term.replace(/^"|"$/g, "").replace(/^@/, "").trim();

export function Marked({ words, terms }: { words: string; terms: readonly string[] }): ReactNode {
  const needles = [...new Set(terms.map(strip).filter((t) => t.length > 1))].sort((a, b) => b.length - a.length);
  if (!needles.length) return words;
  const escaped = needles.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts = words.split(new RegExp(`(${escaped.join("|")})`, "giu"));
  return parts.map((p, n) => (n % 2 === 1 ? <mark key={n}>{p}</mark> : p));
}

export function inboxRow(i: InboxItem, opts: { href: string; now: Date; replyLineMinutes: number; breachMinutes: number; decide: boolean; pictures?: ReadonlyMap<string, string> }): ReviewQueueItem {
  const who = whoOf({ authorName: i.author.name, authorHandle: i.author.handle, network: i.network, source: i.source });
  const person = !!i.author.key;
  const terms = i.watchItems.flatMap((w) => w.terms);
  const text = i.words ?? i.heading ?? null;
  const waited = i.status === "open" && !i.firstAnswerAt && i.inboxAt ? opts.now.getTime() - i.inboxAt.getTime() : null;
  return {
    id: i.id,
    href: opts.href,
    thumb: <ItemFace who={i.outlet && !person ? i.outlet : who} person={person} hueKey={i.author.key ?? i.id} picture={i.post ? opts.pictures?.get(i.post.id) : null} />,
    title: i.title,
    line: text ? <span className="growth-inbox-line"><Marked words={text} terms={terms} /></span> : <span className="growth-muted">{noWordsLine(i.source, i.wordsUntil, INBOX_COPY.wordsGone, opts.now)}</span>,
    meta: (
      <span className="growth-inbox-meta">
        <span className="growth-inbox-where">
          <SourceName source={i.source} network={i.network} label={i.sourceLabel} />
          <span>
            , <LocalTime at={i.publishedAt ?? i.heardAt} format="relative" />
          </span>
        </span>
        {i.watchItems.slice(0, 2).map((w) => (
          <Tag key={w.id} size="sm">
            {w.name}
          </Tag>
        ))}
        {i.intent ? <Tag size="sm" title="Intent suggested by AI">{i.intent}</Tag> : null}
        {i.mood ? (
          <Tag size="sm" hue={i.mood === "negative" ? "red" : i.mood === "positive" ? "green" : "grey"} title={i.moodBy === "ai" ? INBOX_COPY.aiProvenance : i.moodSetBy ? INBOX_COPY.setBy(i.moodSetBy) : undefined}>
            {MOOD_WORDS[i.mood]}
            {i.moodBy === "person" && i.moodSetBy ? <span className="growth-inbox-chip-terms">, {INBOX_COPY.setBy(i.moodSetBy).replace(/^S/, "s")}</span> : null}
          </Tag>
        ) : null}
        {i.replyWaiting ? <span className="growth-inbox-aside">{INBOX_COPY.replyWaits(opts.decide)}</span> : null}
        {i.status !== "open" && i.doneBy ? <span className="growth-inbox-aside">{i.status === "done" ? INBOX_COPY.doneBy(i.doneBy) : INBOX_COPY.dismissedBy(i.doneBy)}</span> : null}
        {i.status === "open" && i.assignee ? <span className="growth-inbox-aside">{INBOX_COPY.assignedTo(i.assignee.name.split(" ")[0]!)}</span> : null}
        {waited !== null ? (
          <WaitGauge elapsed={waited / 60_000} line={opts.replyLineMinutes} breach={opts.breachMinutes}>
            {INBOX_COPY.waiting(waitWords(waited))}
          </WaitGauge>
        ) : null}
      </span>
    ),
  };
}
