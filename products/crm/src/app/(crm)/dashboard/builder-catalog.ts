import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { noteCallColumns, OBJECT_KEYS, OBJECTS, objectOn } from "@/modules/data-model/catalog";
import { customReportFields, listCustomFields } from "@/modules/custom-fields/service";
import { dashboardCatalog } from "@/modules/dashboards/templates";
import { listPipelinesWithStages } from "@/modules/pipelines/service";
import { humanizeOption } from "@/modules/leads/constants";
import { renameRecords, type RecordNouns } from "@/modules/leads/noun";
import { reportFields } from "@/modules/reporting/aggregate";
import { isOptionListName, optionLists } from "@/modules/settings/option-lists";
import { hiddenPages, type PageKey } from "@/modules/settings/pages";
import type { BuilderCatalog } from "./widget-builder";

/** A record type whose page the workspace switched off is not offered either. */
const OBJECT_PAGE: Partial<Record<(typeof OBJECT_KEYS)[number], PageKey>> = { partner: "partners", partner_lead: "partners" };

export async function builderCatalog(db: DbOrTx, nouns: RecordNouns & { pagesOff?: readonly string[] }): Promise<BuilderCatalog> {
  const [catalog, customFields, lists, pipelines] = await Promise.all([dashboardCatalog(db), listCustomFields(db), optionLists(db), listPipelinesWithStages(db), noteCallColumns(db)]);
  const off = hiddenPages(nouns.pagesOff ?? [], features.enabledModules());
  return {
    // Calls only where the catalogue offers them: CloudTalk, or a call logged by hand.
    objects: OBJECT_KEYS.filter((key) => objectOn(key) && !off.has(OBJECT_PAGE[key]!) && (key !== "call" || catalog.presets.some((p) => p.config.query.object === "call"))).map((key) => ({
      key,
      label: renameRecords(OBJECTS[key].label, nouns),
      // An admin's own fields after the built-in ones: the engine takes them by key.
      fields: [...reportFields(key), ...customReportFields(customFields.filter((f) => f.entity === key))]
        .filter((f) => f.report)
        .map((f) => ({
          key: f.key,
          label: renameRecords(f.label, nouns),
          ...(f.report?.group ? { group: true } : {}),
          ...(f.report?.measure ? { measure: true } : {}),
          ...(f.report?.distinct || (f.report?.group && !f.report.date && f.type !== "money") ? { distinct: true } : {}),
          ...(f.report?.date ? { date: true } : {}),
          ...(f.type === "checkbox"
            ? { options: [{ value: "true", label: "Yes" }, { value: "false", label: "No" }] }
            : f.closed && f.report?.filter
              ? { options: f.closed.map((value) => ({ value, label: f.labels?.[value] ?? humanizeOption(value) })) }
              : f.list && isOptionListName(f.list) && f.report?.filter
                ? { options: lists[f.list].map((o) => ({ value: o.key, label: o.label })) }
                : {}),
        })),
    })),
    presets: catalog.presets.map((p) => ({ ...p, config: p.config as Record<string, unknown> })),
    builtins: catalog.builtins,
    rates: catalog.rates,
    pipelines: pipelines.map((p) => ({ slug: p.slug, name: p.name })),
  };
}
