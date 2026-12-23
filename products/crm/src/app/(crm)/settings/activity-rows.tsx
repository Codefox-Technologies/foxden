import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Bot } from "lucide-react";
import { Person } from "@brand/react/Avatar";
import { ActivityLog } from "@brand/react/ActivityLog";
import { ViewPane } from "@brand/react/ViewSwitch";
import { personHue } from "@/common/person-hue";
import { displayTimeZone } from "@/common/time-zone";
import { NoValue, Table, Td, Th, formatDateTime } from "@/components/ui";
import type { activityPage } from "./activity-query";
import { auditWords } from "./audit-words";

/**
 * Shared by /settings/audit and /settings/mcp, so they cannot diverge. Drawn as a table or a timeline
 * (`fennec.audit.view`), in the same zone.
 */

type ActivityRow = Awaited<ReturnType<typeof activityPage>>["rows"][number];

/** The types whose id is a route. Everything else has no detail page, so it stays plain text. */
const ENTITY_ROUTE: Record<string, string | undefined> = {
  lead: "leads",
  contact: "contacts",
  company: "companies",
  deal: "deals",
  partner: "partners",
  partner_lead: "partner-leads",
};

function EntityRef({
  type,
  id,
  label,
  className,
}: {
  type: string;
  id: string;
  label: string;
  className: string;
}) {
  const route = ENTITY_ROUTE[type];
  return route ? (
    <Link href={`/${route}/${id}`} className={`${className} hover:text-accent-700`}>
      {label}
    </Link>
  ) : (
    <span className={className}>{label}</span>
  );
}

export async function ActivityRows({
  rows,
  showActor = true,
}: {
  rows: ActivityRow[];
  showActor?: boolean;
}) {
  const [t, tw] = await Promise.all([getTranslations("settings.audit"), getTranslations("common.views")]);
  const locale = await getLocale();

  const timeline = (
    <ActivityLog
      caption={t("listTitle")}
      showWho={showActor}
      timeZone={displayTimeZone()}
      headings={{ details: tw("details") }}
      timeWords={{ today: tw("today"), yesterday: tw("yesterday") }}
      entries={rows.map(({ event, actorName }) => ({
        id: event.id,
        at: event.createdAt,
        who: actorName
          ? { name: actorName, hue: personHue(event.actorUserId), person: event.actorUserId }
          : { name: t("system"), kind: "machine" as const },
        what: <span title={event.action}>{auditWords(event.action)}</span>,
        detail: (
          <>
            {auditWords(event.entityType)}{" "}
            <EntityRef
              type={event.entityType}
              id={event.entityId}
              label={`${event.entityId.slice(0, 14)}…`}
              className="font-mono text-[11px] text-muted-foreground"
            />
          </>
        ),
        details:
          event.before || event.after ? (
            <pre className="max-w-md overflow-x-auto rounded-lg border border-border bg-secondary/40 p-3 text-xs whitespace-pre-wrap text-muted-foreground">
              {JSON.stringify({ before: event.before, after: event.after }, null, 2)}
            </pre>
          ) : undefined,
      }))}
    />
  );

  return (
    <>
      <ViewPane view="timeline">
        <div className="px-5 py-4">{timeline}</div>
      </ViewPane>
      <ViewPane view="table">
        <Table className="fx-table-stack table-fixed">
          <thead>
            <tr>
              <Th>{t("table.action")}</Th>
              {showActor ? <Th className="w-[20%]">{t("table.actor")}</Th> : null}
              <Th className="w-[18%]">{t("table.when")}</Th>
              <Th className="w-[14%]">{t("table.change")}</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ event, actorName }) => (
              <tr key={event.id}>
                <Td className="fx-cell-primary">
                  <span className="block truncate font-medium text-foreground" title={event.action}>
                    {auditWords(event.action)}
                  </span>
                  <span className="fx-cell-sub">
                    {auditWords(event.entityType)}{" "}
                    <EntityRef
                      type={event.entityType}
                      id={event.entityId}
                      label={`${event.entityId.slice(0, 14)}…`}
                      className="font-mono text-[11px] text-muted-foreground"
                    />
                  </span>
                </Td>
                {showActor ? (
                  <Td className="text-xs">
                    {actorName ? (
                      <Person name={actorName} hue={personHue(event.actorUserId)} person={event.actorUserId} size="xs" />
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                        <Bot className="size-3.5" aria-hidden />
                        {t("system")}
                      </span>
                    )}
                  </Td>
                ) : null}
                <Td className="text-xs text-muted-foreground tabular-nums">
                  {formatDateTime(event.createdAt, locale)}
                </Td>
                <Td>
                  {event.before || event.after ? (
                    <details className="text-xs">
                      <summary className="cursor-pointer font-medium text-accent-700 hover:underline">{t("diff")}</summary>
                      <pre className="mt-2 max-w-md overflow-x-auto rounded-lg border border-border bg-secondary/40 p-3 text-xs whitespace-pre-wrap text-muted-foreground">
                        {JSON.stringify({ before: event.before, after: event.after }, null, 2)}
                      </pre>
                    </details>
                  ) : (
                    <NoValue />
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </ViewPane>
    </>
  );
}
