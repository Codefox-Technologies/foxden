import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Bot } from "lucide-react";
import { Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { NoValue, Table, Td, Th, formatDateTime } from "@/components/ui";
import type { activityPage } from "./activity-query";
import { auditWords } from "./audit-words";

/**
 * One page of the audit feed, on /settings/audit and /settings/mcp.
 *
 * Both screens read the same rows through the same `activityPage` and draw
 * them here, so they cannot diverge again (mcp once printed "System" and
 * "Diff" in English on a translated page, and rendered entity ids as plain
 * text where audit links the ones that have a page). Since FNC-239 it is one
 * table in the Leads list's row shape, which stacks into one record a row on
 * a phone: the action with the record it touched under it, who, when, and
 * the change behind a disclosure.
 */

type ActivityRow = Awaited<ReturnType<typeof activityPage>>["rows"][number];

/**
 * Audit rows name an entity by type and id; these are the types whose id is a
 * route. Everything else -- app_settings, company_alias, automation_rule,
 * job, partner_payout and friends -- has no detail page, so it stays plain
 * text rather than linking somewhere that 404s.
 */
const ENTITY_ROUTE: Record<string, string | undefined> = {
  lead: "leads",
  contact: "contacts",
  company: "companies",
  deal: "deals",
  partner: "partners",
  partner_lead: "partner-leads",
  acquisition_campaign_prospect: "acquisition",
};

/** One renderer for a record reference, so a new entity type links everywhere at once. */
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
  /** The actor column, which a personal feed has no use for — it is all one actor. */
  showActor?: boolean;
}) {
  const t = await getTranslations("settings.audit");
  const locale = await getLocale();

  return (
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
            {/* Wraps at its comma where the column is narrow (a tablet, a small laptop) rather than running under Change. */}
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
  );
}
