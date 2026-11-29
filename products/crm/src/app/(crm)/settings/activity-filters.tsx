import type { ReactNode } from "react";
import { DatePicker } from "@brand/react/DateField";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ListFilterBar } from "@/components/list-filter-bar";
import { FilterMenu } from "@brand/react/Filter";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import type { ActivityFilterValues } from "./activity-query";
import { auditWords } from "./audit-words";

/**
 * The filter bar over the audit feed, on both screens that draw it.
 *
 * It used to live under `mcp/` as a client component that rewrote the query
 * string on every `onChange` and hard-coded `/settings/mcp` in its push — which
 * is why the audit page, which needs exactly these five filters, had none at
 * all. It is the app's standard filter bar now: a `<form>` whose pickers submit
 * on pick (keeping every other field) and whose dates wait for the Filter
 * press, and both pages stay server components.
 *
 * Dropping `page` from the rebuilt query is what resets pagination — `FilterForm`
 * builds the URL from the bar's own fields, so a narrowed feed always lands on
 * page 1 rather than on an offset its new result set has no rows for.
 */
export async function ActivityFilters({
  path,
  scope,
  actions,
  entityTypes,
  users,
  values,
  summary,
}: {
  /** Where the Mine/Team links and the Clear link point. The form posts to the current path. */
  path: string;
  /** The Mine/Team switch, on the one screen that offers a choice of feed. */
  scope?: { value: "mine" | "team"; canViewTeam: boolean };
  actions: string[];
  entityTypes: string[];
  /** Actor options. Empty means no actor select — a member has no team feed to slice. */
  users: { id: string; name: string }[];
  values: ActivityFilterValues;
  /** What the filters matched, under the controls. */
  summary?: ReactNode;
}) {
  const [t, tc] = await Promise.all([
    getTranslations("settings.activity"),
    getTranslations("common"),
  ]);

  // Built from the values rather than from the live query string, because a
  // server component has no access to one. It drops `page` for the same reason
  // the form does.
  const scopeHref = (next: "mine" | "team") => {
    const q = new URLSearchParams({ scope: next });
    if (values.action) q.set("action", values.action);
    if (values.entityType) q.set("entityType", values.entityType);
    if (next === "team" && values.actor) q.set("actor", values.actor);
    if (values.from) q.set("from", values.from);
    if (values.to) q.set("to", values.to);
    return `${path}?${q.toString()}#activity`;
  };

  const showActor = Boolean(scope ? scope.value === "team" && users.length > 0 : users.length > 0);
  const clearHref = scope ? `${path}?scope=${scope.value}` : path;

  return (
    <>
      {scope?.canViewTeam ? (
        <SegmentedLinks
          className="mb-3"
          label={t("scope")}
          value={scope.value}
          href={scopeHref}
          options={[
            { value: "mine", label: t("mine") },
            { value: "team", label: t("team") },
          ]}
        />
      ) : null}

      <ListFilterBar
        submitLabel={tc("apply")}
        summary={summary}
        trailing={
          Object.values(values).some(Boolean) ? (
            <Link
              href={clearHref}
              scroll={false}
              className="text-xs font-semibold text-muted-foreground hover:text-foreground"
            >
              {tc("clearFilters")}
            </Link>
          ) : null
        }
      >
        {/* The feed the page is showing is not a field of this bar, and the form
            rebuilds the whole query from its fields — without this, filtering
            the team feed dropped you back into your own. */}
        {scope ? <input type="hidden" name="scope" value={scope.value} /> : null}
        <FilterMenu
          submitOnChange
          label={tc("filter")}
          clearLabel={tc("clearFilters")}
          defaultValue={{
            action: values.action ?? "",
            entityType: values.entityType ?? "",
            actor: values.actor ?? "",
          }}
          facets={[
            { name: "action", label: t("filterAction"), anyLabel: t("allActions"), options: actions.map((value) => ({ value, label: auditWords(value) })) },
            { name: "entityType", label: t("filterEntity"), anyLabel: t("allEntities"), options: entityTypes.map((value) => ({ value, label: auditWords(value) })) },
            ...(showActor
              ? [
                  {
                    name: "actor",
                    label: t("filterActor"),
                    anyLabel: t("allActors"),
                    options: users.map((u) => ({ value: u.id, label: u.name, avatar: true })),
                  },
                ]
              : []),
          ]}
        />
        <DatePicker
          size="sm"
          name="from"
          aria-label={t("fromDate")}
          defaultValue={values.from ?? ""}
        />
        <DatePicker
          size="sm"
          name="to"
          aria-label={t("toDate")}
          defaultValue={values.to ?? ""}
        />
      </ListFilterBar>
    </>
  );
}
