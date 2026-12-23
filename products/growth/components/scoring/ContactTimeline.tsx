import NextLink from "next/link";
import { Chip } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { ServiceMark } from "@/packages/brand/react/ServiceMark";
import { InLink } from "@/components/results/revenue/InLink";
import { serviceOfHost } from "@/components/results/TouchPath";
import { TimesInTimeline, type TimesInEvent } from "@/components/shell/TimesInTimeline";
import { getDb } from "@/lib/db/client";
import { contactTouches } from "@/lib/revenue/people";
import { iconOfTouch, touchWords } from "@/lib/revenue/touch-words";
import { contactActivityPage, overflowWords } from "@/lib/scoring/activity/history";
import { scoreLedger } from "@/lib/scoring/people";
import { ACTIVITY_COPY, ACTIVITY_FILTERS, signed } from "@/lib/scoring/words";
import "@/components/audience/audience.css";

const PAGE = 20;

/** `show` and `before` are the page's own address. */
export async function ContactTimeline({ contactId, show, before }: { contactId: string; show?: string; before?: string }) {
  const filter = ACTIVITY_FILTERS.find((f) => f.value === show) ?? ACTIVITY_FILTERS[0];
  const from = before && /^\d{1,15}$/.test(before) ? Number(before) : null;
  const base = `/contacts/${contactId}`;
  const address = (query: Record<string, string>) => {
    const q = new URLSearchParams(query).toString();
    return `${base}${q ? `?${q}` : ""}#activity`;
  };
  const kept: Record<string, string> = filter.value === "all" ? {} : { show: filter.value };
  const { events, more, last, notes } = await page(contactId, filter, from);
  return (
    <section className="growth-stack" id="activity">
      <SectionHead title={ACTIVITY_COPY.cardTitle} />
      <TimesInTimeline
        groupBy="day"
        filters={<SegmentedLinks label="Show" value={filter.value} options={ACTIVITY_FILTERS.map((f) => ({ value: f.value, label: f.label }))} href={(v) => address(v === "all" ? {} : { show: v })} />}
        empty={<p className="growth-muted">{filter.value === "points" ? ACTIVITY_COPY.emptyPoints : filter.value === "all" ? ACTIVITY_COPY.emptyHint : ACTIVITY_COPY.emptyFiltered}</p>}
        events={events}
      />
      {notes ? <p className="growth-muted growth-small">{notes}</p> : null}
      {more || from ? (
        <p className="growth-chips">
          {from ? <InLink href={address(kept)}>{ACTIVITY_COPY.newest}</InLink> : null}
          {more ? <InLink href={address({ ...kept, before: String(last) })}>{ACTIVITY_COPY.older}</InLink> : null}
        </p>
      ) : null}
    </section>
  );
}

async function page(contactId: string, filter: (typeof ACTIVITY_FILTERS)[number], before: number | null): Promise<{ events: TimesInEvent[]; more: boolean; last?: number; notes?: string }> {
  const db = getDb();
  if (filter.value === "points") {
    const { lines, more } = await scoreLedger(db, contactId, { before, limit: PAGE });
    return {
      more,
      last: lines.at(-1)?.id,
      events: lines.map((l) => ({
        key: String(l.id),
        at: l.at,
        icon: <Icon name="gauge" />,
        title: (
          <span className="growth-chips">
            <Chip size="sm" tone={l.points > 0 ? "accent" : "neutral"}>
              {signed(l.points)}
            </Chip>
            {l.reason ?? l.what}
          </span>
        ),
        children: <span className="growth-muted">{[l.by ? `Added by ${l.by}` : l.rule, `worth ${Math.round(l.worthNow)} now`].filter(Boolean).join(", ")}</span>,
      })),
    };
  }
  if (filter.value === "touches") {
    const { touches, more } = await contactTouches(db, contactId, { before, limit: PAGE });
    return {
      more,
      last: touches.at(-1)?.id,
      events: touches.map((t) => {
        const service = serviceOfHost(t.referrerHost || t.source);
        return {
          key: String(t.id),
          at: t.at,
          icon: service ? <ServiceMark service={service} size={16} /> : <Icon name={iconOfTouch(t)} />,
          title: touchWords(t),
          children: [t.channel === "Direct" ? null : t.channel, t.campaign ? `campaign ${t.campaign}` : null, t.referrerHost ? `from ${t.referrerHost}` : null, typeof t.detail.path === "string" ? `landed on ${t.detail.path}` : null].filter(Boolean).join(", ") || null,
        };
      }),
    };
  }
  const { lines, more, overflow } = await contactActivityPage(db, contactId, { kinds: filter.kinds, before, limit: PAGE });
  return {
    more,
    last: lines.at(-1)?.id,
    notes: overflow.length ? overflow.slice(0, 3).map((o) => overflowWords(o.n, o.day)).join(" ") : undefined,
    events: lines.map((l, i) => ({
      key: String(l.id),
      at: l.at,
      icon: <Icon name={l.icon} />,
      tone: l.kind === "unsubscribed" ? "danger" : l.kind === "signup" ? "success" : "neutral",
      title: l.href ? (
        <NextLink className="growth-quiet-link" href={l.href}>
          {l.words}
        </NextLink>
      ) : (
        l.words
      ),
      // Said once, on the newest of a run of visits from before they were known, not under every one of them.
      children: l.live || l.kind !== "page_view" || (i > 0 && !lines[i - 1]!.live && lines[i - 1]!.kind === "page_view") ? null : ACTIVITY_COPY.backfilled,
    })),
  };
}
