import type { ReactNode } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Activity, CalendarCheck, CircleCheck, Mail, Phone, StickyNote, type LucideIcon } from "lucide-react";
import type { activities } from "@/db/schema";
import { businessDateString } from "@/common/business-days";
import { businessTimeZone } from "@/config/env";
import { Badge } from "@/components/ui";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { TimelineItemActions } from "@/components/timeline-item-actions";
import { AgentNoteCard, type AgentNoteLabels } from "@/components/agent-note";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { arcticDisplayText, arcticMeetingLinkFromPayload } from "@/lib/arctic-display";
import { activitySourceKey } from "@/lib/activity-source";
import { parseAgentNote } from "@/lib/agent-notes";
import { db } from "@/db/client";
import { isConnectedOutcome } from "@/modules/leads/call-outcomes";
import { callOutcomeRoles, optionList } from "@/modules/settings/option-lists";
import { ACTIVITY_GROUPS, activityGroup, groupByDay, type ActivityGroup } from "@/modules/leads/detail-summary";
import { CardHead } from "./parts";
import { ClampedText } from "./clamped-text";
import styles from "./record.module.css";
import { hueFor } from "@/common/tones";
import { dateLocale } from "@/common/date-format";

type Entry = typeof activities.$inferSelect;

const EDITABLE_KINDS = new Set(["note", "meeting", "call"]);
const ICONS: Record<ActivityGroup, LucideIcon> = {
  calls: Phone,
  emails: Mail,
  meetings: CalendarCheck,
  notes: StickyNote,
  updates: Activity,
};

/**
 * The record's history, one card on both pages: Log activity in its head (a
 * dialog), chips that filter by kind and say how many of each there are, then
 * every entry newest first, by day, one icon each. Stage moves, paper and
 * system lines are Updates.
 *
 * The read is a page of `limit` entries and a full page probably has more
 * behind it, so `moreHref` reads one page deeper rather than passing the cap
 * off as the total.
 */
export async function RecordActivity({
  items,
  actorNames,
  filter,
  filterHref,
  logActivity,
  head,
  capped,
  moreHref,
  pageSize,
  empty,
}: {
  items: Entry[];
  actorNames: Map<string, string>;
  /** The chip in the URL, or null for everything. */
  filter: ActivityGroup | null;
  filterHref: (group: ActivityGroup | "all") => string;
  /** The Log activity button: the record's own form, in a dialog. */
  logActivity: ReactNode;
  /** Entries shown before the fold; the rest are one <details> away. */
  head: number;
  /** The read filled its page, so the count is the newest N and says so. */
  capped: boolean;
  moreHref: string;
  pageSize: number;
  /** The empty feed's line, where there is no Log activity above to point to. */
  empty?: string;
}) {
  const [t, tt, outcomeItems, roles] = await Promise.all([
    getTranslations("record.activity"),
    getTranslations("timeline"),
    // A call's outcome in the list's own words: renamed or added, as its picker shows it.
    optionList(db, "call_outcome"),
    callOutcomeRoles(db),
  ]);
  const outcomeLabels = new Map(outcomeItems.map((o) => [o.key, o.label]));
  const zone = businessTimeZone();
  const today = businessDateString(new Date(), zone);
  const yesterday = businessDateString(new Date(Date.now() - 86_400_000), zone);
  const counts = new Map<ActivityGroup, number>();
  for (const item of items) counts.set(activityGroup(item), (counts.get(activityGroup(item)) ?? 0) + 1);
  const shown = filter ? items.filter((item) => activityGroup(item) === filter) : items;
  const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: zone });
  const dayLabel = (day: string) => {
    if (day === today) return t("today");
    if (day === yesterday) return t("yesterday");
    const date = new Date(`${day}T12:00:00Z`);
    return date.toLocaleDateString(dateLocale(), {
      weekday: "short",
      day: "numeric",
      month: "short",
      ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
      timeZone: "UTC",
    });
  };
  const agentLabels: AgentNoteLabels = {
    signalRead: tt("agent.signalRead"),
    tier: (tier) => tt("agent.tier", { tier }),
    presit: tt("agent.presit"),
    openPage: tt("agent.openPage"),
    copyLink: tt("agent.copyLink"),
    presitRoom: tt("agent.presitRoom"),
    openRoom: tt("agent.openRoom"),
  };

  const arcticOrigin = originFor("recall", process.env);
  const entry = (item: Entry) => {
    const group = activityGroup(item);
    const Icon = item.kind === "task_done" ? CircleCheck : ICONS[group];
    const actor = item.actorUserId ? actorNames.get(item.actorUserId) : null;
    const sourceKey = activitySourceKey(item.payload);
    // The SDR agent's Signal read and pre-sit notes have a fixed shape; drawn as
    // cards they read at a glance. Only a row an account wrote is one: the
    // website form and a partner's upload write a stranger's words with no
    // actor, and synced mail is never one either (activity.test.ts).
    const agentNote = sourceKey || !item.actorUserId ? null : parseAgentNote(item.body);
    const outcome = item.outcomeSummary;
    const outcomeLabel = outcome ? outcomeLabels.get(outcome) : undefined;
    // A call filed on this person by a shared or second number says which ("via HQ line"); a mobile goes unsaid.
    const via = item.kind === "call" ? (item.payload as { via?: unknown } | null)?.via : null;
    // A lead from a Culpeo chat links back to the conversation; only ever an http(s) address (FNC-550).
    const chatUrl = sourceKey === "culpeo" ? (item.payload as { url?: unknown } | null)?.url : null;
    const arcticHref = item.kind === "meeting" ? arcticMeetingLinkFromPayload(item.payload, arcticOrigin) : null;
    return (
      <li key={item.id} id={`activity-${item.id}`} className={`${styles.entry} scroll-mt-6`} data-activity={group}>
        <span className={styles.icon} data-group={group} aria-hidden>
          <Icon size={15} />
        </span>
        <div className="min-w-0 pt-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-sm font-medium">{item.title}</span>
            <span className="text-xs text-muted-foreground">
              {time.format(item.occurredAt)}
              {actor ? ` · ${actor}` : item.actorUserId === null ? ` · ${tt("system")}` : ""}
            </span>
            {sourceKey ? <Badge tone={hueFor(sourceKey)}>{tt(`source.${sourceKey}`)}</Badge> : null}
            {via === "direct" || via === "hq" || via === "company" ? <Badge tone="outline">{tt(`via.${via}`)}</Badge> : null}
            {item.durationMinutes ? <Badge tone="outline">{tt("minutes", { count: item.durationMinutes })}</Badge> : null}
            {outcome && outcomeLabel ? <Badge tone={isConnectedOutcome(outcome, roles) ? "good" : "neutral"}>{outcomeLabel}</Badge> : null}
            {EDITABLE_KINDS.has(item.kind) ? (
              <TimelineItemActions activityId={item.id} kind={item.kind} title={item.title} body={item.body} />
            ) : null}
          </div>
          {item.participants && item.participants.length > 0 ? (
            <p className="mt-0.5 text-xs break-words text-muted-foreground">{tt("with", { names: item.participants.join(", ") })}</p>
          ) : null}
          {agentNote ? (
            <AgentNoteCard note={agentNote} labels={agentLabels} />
          ) : item.body ? (
            // break-words: a long unbroken token (a calendar-invite URL in synced
            // mail) wraps instead of pushing the page wide.
            <ClampedText
              text={arcticDisplayText(item.body)}
              more={t("readMore")}
              less={t("readLess")}
              className="mt-1 text-sm break-words whitespace-pre-wrap text-muted-foreground"
            />
          ) : null}
          {typeof chatUrl === "string" && /^https?:\/\//i.test(chatUrl) ? (
            <a href={chatUrl} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block text-xs font-medium text-accent-700 hover:underline">
              {tt("openInCulpeo")}
            </a>
          ) : null}
          {arcticHref ? (
            <a href={arcticHref} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block text-xs font-medium text-accent-700 hover:underline">
              {tt("openInArctic")}
            </a>
          ) : null}
          {outcome && !outcomeLabel ? (
            <p className="mt-1.5 rounded-lg bg-success-50 px-2.5 py-1.5 text-xs break-words text-success-800">
              <span className="font-semibold">{tt("outcome")}</span> {outcome}
            </p>
          ) : null}
          {item.transcript ? (
            <details className="mt-1.5">
              <summary className="cursor-pointer text-xs font-medium text-accent-700 hover:text-accent-800">{tt("transcript")}</summary>
              <pre className="mt-1 max-h-56 overflow-auto rounded-lg border border-border bg-secondary/30 p-2.5 text-xs leading-relaxed break-words whitespace-pre-wrap text-foreground/90">
                {item.transcript}
              </pre>
            </details>
          ) : null}
        </div>
      </li>
    );
  };
  const days = (rows: Entry[]) =>
    groupByDay(rows, (at) => businessDateString(at, zone)).map(({ day, items: entries }) => (
      <section key={`${day}-${entries[0]!.id}`} className={styles.day} aria-label={dayLabel(day)}>
        <h3 className={styles.dayLabel}>{dayLabel(day)}</h3>
        <ol className={styles.entries}>{entries.map(entry)}</ol>
      </section>
    ));

  return (
    <section id="activity" className="fx-card flex scroll-mt-6 flex-col overflow-hidden">
      <CardHead title={t("title")}>
        {/* The read takes a LIMIT and no total, so a full page means the count
            IS the limit: printed flat it told a record with 400 entries it had 100. */}
        {items.length > 0 ? (
          <span className="text-xs tabular-nums text-muted-foreground">{t(capped ? "countCapped" : "count", { count: items.length })}</span>
        ) : null}
        {logActivity}
      </CardHead>
      <div className="flex flex-auto flex-col px-5 py-5">
        {items.length > 0 ? (
          <SegmentedLinks
            label={t("filterLabel")}
            className="mb-5 w-fit max-w-full overflow-x-auto"
            value={filter ?? "all"}
            href={filterHref}
            options={[
              {
                value: "all" as const,
                label: (
                  <>
                    {t("groups.all")} <span className="ml-1 font-normal tabular-nums text-muted-foreground">{items.length}</span>
                  </>
                ),
              },
              ...ACTIVITY_GROUPS.filter((group) => counts.get(group)).map((group) => ({
                value: group,
                label: (
                  <>
                    {t(`groups.${group}`)} <span className="ml-1 font-normal tabular-nums text-muted-foreground">{counts.get(group)}</span>
                  </>
                ),
              })),
            ]}
          />
        ) : null}
        {/* The history scrolls inside its card, not the page (Dorian):
            a record with a long past kept the facts and the next steps
            hundreds of pixels away. The cap sits on the inner box and the
            entries overflow it into the scroller, so the card asks the
            layout for no more than the cap, yet a card stretched down to the
            facts beside it (RecordColumns) fills with entries, not space. */}
        <div className="-mr-2 flex-auto overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
        <div className="max-h-[min(70dvh,720px)]">
        {shown.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{items.length ? t("noneInFilter") : (empty ?? t("empty"))}</p>
        ) : (
          <div>
            {days(shown.slice(0, head))}
            {shown.length > head ? (
              <details className="mt-5 border-t border-border/60 pt-4">
                <summary className="cursor-pointer text-xs font-medium text-accent-700 hover:text-accent-800">
                  {t("earlier", { count: shown.length - head })}
                </summary>
                <div className="mt-4">{days(shown.slice(head))}</div>
              </details>
            ) : null}
          </div>
        )}
        {/* A full page means there is probably more behind it: stopping dead at
            the cap with nothing admitting it reads as "nothing happened before". */}
        {capped ? (
          <Link href={moreHref} scroll={false} className="mt-4 inline-block text-xs font-medium text-accent-700 hover:underline">
            {t("more", { count: pageSize })}
          </Link>
        ) : null}
        </div>
        </div>
      </div>
    </section>
  );
}
