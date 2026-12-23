import { and, asc, eq, isNull } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { Bot, Plus } from "lucide-react";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { automationRules, brands, contactSource, ruleTrigger, users } from "@/db/schema";
import { Badge, LinkButton, Table, Th, cx } from "@/components/ui";
import { Popup } from "@/components/popup";
import { StatTile } from "@brand/react/feedback";
import { ListFilterBar } from "@/components/list-filter-bar";
import { FilterMenu } from "@brand/react/Filter";
import { EmptyState } from "@brand/react/feedback";
import { SettingsPageHeader, SettingsSection, SettingsStack } from "../components";
import { BackgroundOptions } from "./background-options";
import { NewRule } from "./new-rule";
import { RuleRow } from "./rule-row";
import { RoutingForm } from "./routing-form";
import { DateReminderForm } from "./date-reminder-form";
import { SequencesEnded } from "./sequences-ended";
import { routingRuleOf } from "@/modules/automations/routing";
import { dateReminderOf } from "@/modules/automations/date-reminder";
import { dealDateFields } from "@/modules/deals/date-rules";
import { withRuleState } from "@/modules/automations/rule-state";

export const dynamic = "force-dynamic";

export default async function RulesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const trigger = (ruleTrigger.enumValues as readonly string[]).includes(String(params.trigger))
    ? (params.trigger as (typeof ruleTrigger.enumValues)[number])
    : undefined;
  const state = params.state === "enabled" || params.state === "paused" || params.state === "inactive" ? params.state : undefined;
  // "Routing rules..." on the New lead form lists the lead_created rules, and opens the routing form while
  // there are none.
  const routing = params.new === "routing" && trigger === "lead_created";
  const filtered = Boolean(trigger || state);

  const [user, t, tc, tp, listed, brandRows, everyRule, people, tcm, dates] = await Promise.all([
    requireUser(),
    getTranslations("settings.rules"),
    getTranslations("common"),
    getTranslations("settings.pages"),
    db
      .select()
      .from(automationRules)
      .where(
        and(
          trigger ? eq(automationRules.trigger, trigger) : undefined,
          state === "enabled" || state === "paused" ? eq(automationRules.enabled, state === "enabled") : undefined,
        ),
      )
      .orderBy(asc(automationRules.createdAt)),
    db.select().from(brands),
    // The whole rule set, not the filtered view: these counters are the links that do the filtering.
    db.select({ enabled: automationRules.enabled, trigger: automationRules.trigger, conditions: automationRules.conditions, actions: automationRules.actions }).from(automationRules),
    // People, not agents, as round robin picks.
    db.select({ id: users.id, name: users.name }).from(users).where(and(isNull(users.disabledAt), eq(users.kind, "person"))).orderBy(asc(users.name)),
    getTranslations("common"),
    dealDateFields(db),
  ]);
  // A rule this instance cannot run is shown inactive, with why (rule-state.ts).
  const allRules = await withRuleState(db, everyRule);
  const rules = (await withRuleState(db, listed)).filter((r) => (state === "inactive") === Boolean(r.inactive) || !state);
  const channels = contactSource.enumValues.map((value) => ({ value, label: tcm(`sourceChannels.${value}`) }));
  const brandName = new Map(brandRows.map((b) => [b.id, b.name]));
  const brandOptions = brandRows.map((b) => ({ id: b.id, name: b.name }));
  const isAdmin = user.role === "admin";
  const enabledCount = allRules.filter((r) => r.enabled && !r.inactive).length;
  const inactiveCount = allRules.filter((r) => r.inactive).length;

  return (
    <div>
      <SettingsPageHeader
        icon={Bot}
        title={tp("automationTitle")}
        description={tp("automationDescription")}
        actions={
          isAdmin ? (
            <span className="flex flex-wrap gap-2">
              <Popup variant="secondary" size="default" label={t("routing.button")} title={t("routing.title")} description={t("routing.description")} dialogSize="lg" defaultOpen={routing && rules.length === 0}>
                <RoutingForm people={people} channels={channels} />
              </Popup>
              <Popup variant="secondary" size="default" label={t("reminder.button")} title={t("reminder.title")} description={t("reminder.description")} dialogSize="lg">
                <DateReminderForm dates={dates} />
              </Popup>
              <Popup variant="primary" size="default" icon={<Plus className="size-4" aria-hidden />} label={t("newRule")} title={t("newRule")} description={t("newRuleHint")} dialogSize="lg">
                <NewRule brands={brandOptions} triggers={ruleTrigger.enumValues} help={t("intro")} />
              </Popup>
            </span>
          ) : undefined
        }
      />
      <div className={cx("mb-5 grid gap-3", inactiveCount > 0 ? "grid-cols-3" : "grid-cols-2")}>
        <StatTile
          label={t("enabled")}
          value={enabledCount}
          tone="success"
          href="/settings/rules?state=enabled"
        />
        <StatTile
          label={t("paused")}
          value={allRules.length - enabledCount - inactiveCount}
          tone="neutral"
          href="/settings/rules?state=paused"
        />
        {inactiveCount > 0 ? (
          <StatTile label={t("inactive")} value={inactiveCount} tone="neutral" href="/settings/rules?state=inactive" />
        ) : null}
      </div>
      <SettingsStack>
      {isAdmin ? <SequencesEnded /> : null}
      <SettingsSection title={t("listTitle")} description={t("summary")} actions={<Badge tone="outline">{allRules.length}</Badge>} flush>
        <div className="px-5 pt-4">
          <ListFilterBar>
            <FilterMenu
              submitOnChange
              label={tc("filter")}
              clearLabel={tc("clearFilters")}
              defaultValue={{ trigger: trigger ?? "", state: state ?? "" }}
              facets={[
                {
                  name: "trigger",
                  label: t("filterTrigger"),
                  anyLabel: t("allTriggers"),
                  options: ruleTrigger.enumValues,
                },
                {
                  name: "state",
                  label: t("filterState"),
                  anyLabel: t("anyState"),
                  options: [
                    { value: "enabled", label: t("enabled") },
                    { value: "paused", label: t("paused") },
                    ...(inactiveCount > 0 ? [{ value: "inactive", label: t("inactive") }] : []),
                  ],
                },
              ]}
            />
          </ListFilterBar>
        </div>

        {rules.length === 0 ? (
          <div className="px-5 pb-5">
            {filtered ? (
              <EmptyState
                filtered
                title={tc("noMatches")}
                hint={tc("noMatchesHint")}
                action={
                  <LinkButton href="/settings/rules" size="sm">
                    {tc("clearFilters")}
                  </LinkButton>
                }
              />
            ) : (
              <EmptyState fox="blink" title={t("empty")} hint={t("emptyHint")} />
            )}
          </div>
        ) : (
          <Table className="fx-table-stack table-fixed">
            <thead>
              <tr>
                <Th className="w-24">{t("filterState")}</Th>
                <Th>{t("rule")}</Th>
                <Th className="w-28">
                  <span className="sr-only">{tc("edit")}</span>
                </Th>
              </tr>
            </thead>
            <tbody>
            {rules.map((rule) => (
              <RuleRow
                key={rule.id}
                rule={{
                  id: rule.id,
                  name: rule.name,
                  trigger: rule.trigger,
                  brandId: rule.brandId,
                  brandName: rule.brandId ? (brandName.get(rule.brandId) ?? null) : null,
                  conditions: JSON.stringify(rule.conditions, null, 2),
                  actions: JSON.stringify(rule.actions, null, 2),
                  enabled: rule.enabled,
                  inactive: rule.inactive,
                  stepsOff: rule.stepsOff,
                }}
                brands={brandOptions}
                triggers={ruleTrigger.enumValues}
                isAdmin={isAdmin}
                routing={routingRuleOf(rule)}
                reminder={dateReminderOf(rule)}
                dates={dates}
                people={people}
                channels={channels}
              />
            ))}
            </tbody>
          </Table>
        )}
      </SettingsSection>
      {isAdmin ? <BackgroundOptions /> : null}
      </SettingsStack>
    </div>
  );
}
