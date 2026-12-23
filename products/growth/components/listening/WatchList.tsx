"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { answerOf, useHeld } from "@/components/shell/answers";
import { Sparkline } from "@/packages/brand/react/Charts";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { SectionHead } from "@/packages/brand/react/Frame";
import { List, ListItem } from "@/packages/brand/react/List";
import { Tag } from "@/packages/brand/react/Marks";
import { Accordion } from "@/packages/brand/react/Navigation";
import { toast } from "@/packages/brand/react/Toaster";
import type { StoredTerm, WatchKind } from "@/lib/db/schema/listening";
import { termText } from "@/lib/listening/match";
import { parseTerms } from "@/lib/listening/terms";
import type { WatchItemView } from "@/lib/listening/watch";
import { TO_INBOX_WORDS, WATCH_COPY, WATCH_KINDS, WATCH_STATE_WORDS } from "@/lib/listening/words";
import "./watch.css";

/** The same in the list and in the form's preview. */
export const TERM_HUE = { word: "grey", phrase: "grey", hashtag: "teal", handle: "purple", domain: "blue" } as const satisfies Record<StoredTerm["t"], string>;

const SHOWN = 5;

export function TermTags({ terms }: { terms: readonly StoredTerm[] }) {
  const shown = terms.slice(0, SHOWN);
  return (
    <span className="growth-watch-terms">
      {shown.map((t) => (
        <Tag key={`${t.t}:${t.v}`} size="sm" hue={TERM_HUE[t.t]}>
          {termText(t)}
        </Tag>
      ))}
      {terms.length > SHOWN ? <span className="growth-watch-more">{WATCH_COPY.andMore(terms.length - SHOWN)}</span> : null}
    </span>
  );
}

/** Offered, not saved. */
export interface Suggested {
  name: string;
  terms: string[];
}

/**
 * A client component: the library's list reads its rows' words for its tooltips, and rows built on the
 * server hydrate differently.
 */
export function WatchList({ items, suggested }: { items: readonly WatchItemView[]; suggested: Suggested | null }) {
  const groups = WATCH_KINDS.map((k) => ({ ...k, items: items.filter((i) => i.kind === k.kind) })).filter((g) => g.items.length || (g.kind === "company" && suggested));
  return (
    <>
      {groups.map((g) => (
        <section key={g.kind} aria-labelledby={`watch-${g.kind}`} className="growth-watch-group">
          <SectionHead id={`watch-${g.kind}`} title={g.group} />
          <List label={g.group}>
            {g.kind === "company" && suggested && !g.items.length ? (
              <ListItem
                href="/listening?watch=new"
                title={suggested.name || WATCH_KINDS[0]!.group}
                sub={
                  <span className="growth-watch-suggest">
                    <TermTags terms={parseTerms(suggested.terms)} />
                    <span className="growth-watch-suggest-line">{WATCH_COPY.suggested}</span>
                  </span>
                }
                meta={<Chip size="sm" tone="accent">Suggested</Chip>}
              />
            ) : null}
            {g.items.map((i) => (
              <WatchRow key={i.id} item={i} kind={g.kind} />
            ))}
          </List>
        </section>
      ))}
    </>
  );
}

function WatchRow({ item, kind }: { item: WatchItemView; kind: WatchKind }) {
  return (
    <ListItem
      href={`/listening?watch=${item.id}`}
      title={item.name}
      sub={<TermTags terms={item.terms} />}
      meta={
        <span className="growth-watch-meta">
          {item.state !== "on" ? <Chip size="sm" tone="quiet">{WATCH_STATE_WORDS[item.state]}</Chip> : null}
          <span className="growth-watch-goes">
            <Icon name={item.toInbox === "none" ? "chart-column" : "inbox"} size={14} aria-hidden="true" />
            {TO_INBOX_WORDS[item.toInbox].line}
          </span>
        </span>
      }
      trail={
        <span className="growth-watch-trend">
          <Sparkline label={`${item.name}: mentions a day, the last 14 days`} values={item.days} width={84} height={24} tone={kind === "rival" ? "neutral" : "accent"} today />
          <span className="growth-watch-count">{WATCH_COPY.sevenDays(item.sevenDays)}</span>
        </span>
      }
    />
  );
}

/** Nothing is heard for an archived item; its counts stay. */
export function ArchivedWatchItems({ items, turnOn }: { items: readonly WatchItemView[]; turnOn: ((id: string, state: "on") => Promise<{ error?: string; notice?: string }>) | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const held = useHeld(pending);
  return (
    <Accordion
      items={[
        {
          value: "archived",
          title: WATCH_COPY.archivedGroup(items.length),
          content: (
            <List label={WATCH_COPY.archivedGroup(items.length)}>
              {items.map((i) => (
                <ListItem
                  key={i.id}
                  href={`/listening?watch=${i.id}`}
                  title={i.name}
                  sub={<TermTags terms={i.terms} />}
                  trail={
                    turnOn ? (
                      <Button
                        size="sm"
                        {...held(i.id, () =>
                          start(async () => {
                            const done = await answerOf(turnOn(i.id, "on"));
                            toast(done.error ?? done.notice ?? WATCH_COPY.saved, { tone: done.error ? "danger" : "success" });
                            router.refresh();
                          })
                        )}
                      >
                        {WATCH_COPY.turnOn}
                      </Button>
                    ) : undefined
                  }
                />
              ))}
            </List>
          ),
        },
      ]}
    />
  );
}
