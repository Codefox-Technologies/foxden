import type { ReactNode } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Activity, CalendarCheck, CircleCheck, Mail, Phone, StickyNote, type LucideIcon } from "lucide-react";
import type { activities } from "@/db/schema";
import { businessTimeZone, features } from "@/config/env";
import { Badge } from "@/components/ui";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { Timeline, TimelineEvent } from "@brand/react/Timeline";
import { FromApp } from "@brand/react/OtherApp";
import { TimelineItemActions } from "@/components/timeline-item-actions";
import { AgentNoteCard, type AgentNoteLabels } from "@/components/agent-note";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { arcticDisplayText, arcticMeetingLinkFromPayload } from "@/lib/arctic-display";
import { activitySourceApp, activitySourceKey } from "@/lib/activity-source";
import { pampasResponseLinkFromPayload } from "@/lib/pampas-link";
import { parseAgentNote } from "@/lib/agent-notes";
import { db } from "@/db/client";
import { isConnectedOutcome } from "@/modules/leads/call-outcomes";
import { callOutcomeRoles, optionList } from "@/modules/settings/option-lists";
import { ACTIVITY_GROUPS, activityGroup, type ActivityGroup } from "@/modules/leads/detail-summary";
import { CardHead } from "./parts";
import { ClampedText } from "./clamped-text";
import { hueFor } from "@/common/tones";
import { dateLocale } from "@/common/date-format";
import { personHue } from "@/common/person-hue";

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
 * Timeline only: an entry here carries what a table row cannot. The read is a page of `limit` entries and
 * a full page probably has more behind it, so `moreHref` reads one page deeper rather than passing the cap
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
  logActivity: ReactNode;
  /** Entries shown before the fold. */
  head: number;
  capped: boolean;
  moreHref: string;
  pageSize: number;
  /** The empty feed's line, where there is no Log activity above to point to. */
  empty?: string;
}) {
  const [t, tt, tv, outcomeItems, roles] = await Promise.all([
    getTranslations("record.activity"),
    getTranslations("timeline"),
    getTranslations("common.views"),
    optionList(db, "call_outcome"),
    callOutcomeRoles(db),
  ]);
  const outcomeLabels = new Map(outcomeItems.map((o) => [o.key, o.label]));
  const zone = businessTimeZone();
  const counts = new Map<ActivityGroup, number>();
  for (const item of items) counts.set(activityGroup(item), (counts.get(activityGroup(item)) ?? 0) + 1);
  const shown = filter ? items.filter((item) => activityGroup(item) === filter) : items;
  const renderedAt = new Date();
  const timeWords = { today: t("today"), yesterday: t("yesterday"), timesIn: (name: string) => tv("timesIn", { zone: name }) };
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
  // Pampas is linked while this Fennec holds the secret its leads arrive with and knows where Pampas is.
  const pampasOrigin = features.websiteWebhook() ? originFor("pampas", process.env) : null;
  const entry = (item: Entry) => {
    const group = activityGroup(item);
    const Icon = item.kind === "task_done" ? CircleCheck : ICONS[group];
    const actor = item.actorUserId ? actorNames.get(item.actorUserId) : null;
    const sourceKey = activitySourceKey(item.payload);
    const sourceApp = sourceKey && activitySourceApp(sourceKey);
    // The SDR agent's notes have a fixed shape and are drawn as cards. Only a row an account wrote is one: the
    // website form, a partner's upload and synced mail carry a stranger's words with no actor.
    const agentNote = sourceKey || !item.actorUserId ? null : parseAgentNote(item.body);
    const outcome = item.outcomeSummary;
    const outcomeLabel = outcome ? outcomeLabels.get(outcome) : undefined;
    // A call filed by a shared or second number says which ("via HQ line"); a mobile goes unsaid.
    const via = item.kind === "call" ? (item.payload as { via?: unknown } | null)?.via : null;
    // Links back to the conversation; only ever an http(s) address.
    const chatUrl = sourceKey === "culpeo" ? (item.payload as { url?: unknown } | null)?.url : null;
    const callUrl = sourceKey === "cape" && item.kind === "system" ? (item.payload as { url?: unknown } | null)?.url : null;
    // A campaign Growth sent or a link clicked in it links back to the campaign; only ever an http(s) address.
    const campaignUrl = sourceKey === "growth" ? (item.payload as { url?: unknown } | null)?.url : null;
    const arcticHref = item.kind === "meeting" ? arcticMeetingLinkFromPayload(item.payload, arcticOrigin) : null;
    const pampasHref = pampasResponseLinkFromPayload(item.payload, pampasOrigin);
    return (
      <TimelineEvent
        key={item.id}
        id={`activity-${item.id}`}
        className="scroll-mt-6"
        data-activity={group}
        at={item.occurredAt}
        icon={<Icon size={15} aria-hidden />}
        title={
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-sm font-medium">{item.title}</span>
            {sourceApp ? <FromApp app={sourceApp}>{tt(`source.${sourceKey}`)}</FromApp> : sourceKey ? <Badge tone={hueFor(sourceKey)}>{tt(`source.${sourceKey}`)}</Badge> : null}
            {via === "direct" || via === "hq" || via === "company" ? <Badge tone="outline">{tt(`via.${via}`)}</Badge> : null}
            {item.durationMinutes ? <Badge tone="outline">{tt("minutes", { count: item.durationMinutes })}</Badge> : null}
            {outcome && outcomeLabel ? <Badge tone={isConnectedOutcome(outcome, roles) ? "good" : "neutral"}>{outcomeLabel}</Badge> : null}
            {EDITABLE_KINDS.has(item.kind) ? (
              <TimelineItemActions activityId={item.id} kind={item.kind} title={item.title} body={item.body} />
            ) : null}
          </span>
        }
        by={actor ? { name: actor, hue: personHue(item.actorUserId), person: item.actorUserId } : item.actorUserId === null ? tt("system") : undefined}
        machine={!actor && item.actorUserId === null}
        fold={false}
      >
        <div className="min-w-0">
          {item.participants && item.participants.length > 0 ? (
            <p className="mt-0.5 text-xs break-words text-muted-foreground">{tt("with", { names: item.participants.join(", ") })}</p>
          ) : null}
          {agentNote ? (
            <AgentNoteCard note={agentNote} labels={agentLabels} />
          ) : item.body ? (
            // break-words: a long unbroken token (a calendar-invite URL in synced mail) wraps instead of pushing the
            // page wide.
            <ClampedText
              text={arcticDisplayText(item.body)}
              more={t("readMore")}
              less={t("readLess")}
              className="mt-1 text-sm break-words whitespace-pre-wrap text-muted-foreground"
            />
          ) : null}
          {typeof chatUrl === "string" && /^https?:\/\//i.test(chatUrl) ? (
            <div className="mt-1"><FromApp app="communications" href={chatUrl}>{tt("openInCulpeo")}</FromApp></div>
          ) : null}
          {typeof callUrl === "string" && /^https?:\/\//i.test(callUrl) ? (
            <div className="mt-1"><FromApp app="cape" href={callUrl}>{tt("openInCape")}</FromApp></div>
          ) : null}
          {typeof campaignUrl === "string" && /^https?:\/\//i.test(campaignUrl) ? (
            <div className="mt-1"><FromApp app="growth" href={campaignUrl}>{tt("openInGrowth")}</FromApp></div>
          ) : null}
          {arcticHref ? (
            <div className="mt-1"><FromApp app="recall" href={arcticHref}>{tt("openInArctic")}</FromApp></div>
          ) : null}
          {pampasHref ? (
            <div className="mt-1"><FromApp app="pampas" href={pampasHref}>{tt("openInPampas")}</FromApp></div>
          ) : null}
          {outcome && !outcomeLabel && !(item.body ?? "").trim().startsWith(outcome.trim()) ? (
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
      </TimelineEvent>
    );
  };
  const days = (rows: Entry[]) => (
    <Timeline order="descending" groupBy="day" timeZone={zone} today={renderedAt} lang={dateLocale()} words={timeWords}>
      {rows.map(entry)}
    </Timeline>
  );

  return (
    <section id="activity" className="fx-card flex scroll-mt-6 flex-col overflow-hidden">
      <CardHead title={t("title")}>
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
        {/*
         * The history scrolls inside its card. The cap sits on the inner box and the entries overflow it into the
         * scroller, so a card stretched down to the facts beside it (RecordColumns) fills with entries, not space.
         */}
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
