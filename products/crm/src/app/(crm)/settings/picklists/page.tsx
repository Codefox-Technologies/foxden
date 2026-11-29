import { ListOrdered } from "lucide-react";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { renameLead } from "@/modules/leads/noun";
import { getSettings, LEAD_SOURCES_UNSAVED, savedLeadSources } from "@/modules/settings/registry";
import { listPicklists, type Held, type Picklist } from "@/modules/settings/picklists";
import { OptionListEditor, type OptionRow } from "@/components/option-list-editor";
import { SettingsPageHeader, SettingsSection, SettingsStack } from "../components";
import { createPicklistOptionAction, mergePicklistOptionAction, updatePicklistOptionAction } from "./actions";
import { SETTINGS_HEADS } from "../heads";
import { CompanySizesEditor } from "@/components/edit-picklist";

export const dynamic = "force-dynamic";

const KINDS = [
  ["leads", "lead", "leads"],
  ["contacts", "contact", "contacts"],
  ["companies", "company", "companies"],
] as const;

/** Who holds a value, in words: "37 leads and 12 contacts". Undefined when nothing does. */
function usageText(held: Held): string | undefined {
  const parts = KINDS.filter(([kind]) => held[kind]).map(([kind, one, many]) => `${held[kind]} ${held[kind] === 1 ? one : many}`);
  if (parts.length < 2) return parts[0];
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/**
 * Settings → Picklists (runtime configurability; Corwin): the lead
 * sources and company sizes as rows, each with its label, colour, place and
 * default, archived rather than lost, and merged into another with every
 * record that holds it. Twenty gives every picklist that much; Fennec's were
 * comma-separated slugs on Settings → Options, edited here now and only here.
 *
 * Every edit is one server action into `modules/settings/picklists.ts`, the
 * same service `set_picklist_option` and `merge_picklist_option` call.
 */
export default async function PicklistsPage() {
  await requireAdmin();
  const [picklists, settings, saved] = await Promise.all([listPicklists(db), getSettings(db), savedLeadSources(db)]);
  const noun = settings.leadNoun;
  const rowsOf = (p: Picklist): OptionRow[] =>
    p.options.map((o) => {
      const usage = usageText(o.held);
      return {
        value: o.value,
        label: o.label,
        tone: o.tone ?? "neutral",
        archived: o.archived,
        isDefault: o.isDefault,
        // A band's "From (employees)" (PLAT-16).
        ...(p.list === "company_size" ? { text: o.minHeadcount === null ? null : String(o.minHeadcount) } : {}),
        ...(usage ? { usage: renameLead(usage, noun) } : {}),
        // The Leads list filters by a lead source; nothing lists by size.
        ...(usage && p.list === "lead_source" ? { href: `/leads?leadSource=${encodeURIComponent(o.value)}` } : {}),
      };
    });
  const copy = {
    lead_source: {
      title: renameLead("Lead sources", noun),
      description: renameLead("Where a lead came from, as the Lead source dropdown offers it, in this order.", noun),
      help: renameLead(
        "Rename an option in place, give it a colour, move it, or make it the one the New Lead form starts on. The stored value under each never changes. Archiving takes an option off the dropdowns and leaves it on every record that has it; Merge into moves those records to another option first, then archives it. This is the only list a lead source can be written from: the forms, a CSV import and an agent are refused anything else.",
        noun,
      ),
      note: saved ? null : LEAD_SOURCES_UNSAVED,
    },
    company_size: {
      title: "Company sizes",
      description: "The size bands the Company size dropdown offers, in this order.",
      help: renameLead(
        "The same controls as the lead sources, and each band's From (employees): LinkedIn capture and Lusha enrichment put a company in the band that starts highest at or below its headcount. A band with no start is never picked by a headcount, so with none set a captured or enriched company arrives with no size.",
        noun,
      ),
      note: null,
    },
  } as const;

  return (
    <div>
      <SettingsPageHeader
        icon={ListOrdered}
        title={SETTINGS_HEADS.picklists.title}
        description={renameLead(SETTINGS_HEADS.picklists.description, noun)}
      />
      <SettingsStack>
        {picklists.map((p) => (
          <SettingsSection key={p.list} id={p.list} title={copy[p.list].title} description={copy[p.list].description} help={copy[p.list].help}>
            {copy[p.list].note ? <p className="mb-4 text-xs text-muted-foreground">{copy[p.list].note}</p> : null}
            {p.list === "company_size" ? (
              <CompanySizesEditor
                title={copy[p.list].title}
                rows={rowsOf(p)}
                offList={p.offList.map((off) => ({ key: off.value, spellings: off.spellings, usage: renameLead(usageText(off.held) ?? "", noun) }))}
                merge={mergePicklistOptionAction.bind(null, p.list)}
              />
            ) : (
              <OptionListEditor
                mode="options"
                label={copy[p.list].title}
                rows={rowsOf(p)}
                offList={p.offList.map((off) => ({ key: off.value, spellings: off.spellings, usage: renameLead(usageText(off.held) ?? "", noun) }))}
                actions={{
                  create: createPicklistOptionAction.bind(null, p.list),
                  update: updatePicklistOptionAction.bind(null, p.list),
                  merge: mergePicklistOptionAction.bind(null, p.list),
                }}
                editable
                defaults
              />
            )}
          </SettingsSection>
        ))}
      </SettingsStack>
    </div>
  );
}
