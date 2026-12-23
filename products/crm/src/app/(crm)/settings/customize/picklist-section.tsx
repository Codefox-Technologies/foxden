import { CompanySizesEditor } from "@/components/edit-picklist";
import { OptionListEditor, type OptionRow } from "@/components/option-list-editor";
import { db } from "@/db/client";
import type { PicklistName } from "@/modules/leads/constants";
import { renameLead } from "@/modules/leads/noun";
import { listPicklists, type Held, type Picklist } from "@/modules/settings/picklists";
import { getSettings, LEAD_SOURCES_UNSAVED, savedLeadSources } from "@/modules/settings/registry";
import { SettingsSection } from "../components";
import { createPicklistOptionAction, mergePicklistOptionAction, updatePicklistOptionAction } from "./picklist-actions";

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

export async function PicklistSection({ list }: { list: PicklistName }) {
  const [picklists, settings, saved] = await Promise.all([listPicklists(db), getSettings(db), savedLeadSources(db)]);
  const noun = settings.leadNoun;
  const p = picklists.find((one) => one.list === list);
  if (!p) return null;
  const rowsOf = (p: Picklist): OptionRow[] =>
    p.options.map((o) => {
      const usage = usageText(o.held);
      return {
        value: o.value,
        label: o.label,
        tone: o.tone ?? "neutral",
        archived: o.archived,
        isDefault: o.isDefault,
        ...(p.list === "company_size" ? { text: o.minHeadcount === null ? null : String(o.minHeadcount) } : {}),
        ...(usage ? { usage: renameLead(usage, noun) } : {}),
        ...(usage && p.list === "lead_source" ? { href: `/leads?leadSource=${encodeURIComponent(o.value)}` } : {}),
      };
    });
  const copy = {
    lead_source: {
      title: renameLead("Lead sources", noun),
      description: renameLead("Where a lead came from, as the Lead source dropdown offers it, in this order.", noun),
      help: renameLead(
        "Archiving takes an option off the dropdowns and leaves it on the records that have it; Merge into moves those records to another option first. Forms, imports and agents are refused a source that is not here.",
        noun,
      ),
      note: saved ? null : LEAD_SOURCES_UNSAVED,
    },
    company_size: {
      title: "Company sizes",
      description: "The size bands the Company size dropdown offers, in this order.",
      help: renameLead(
        "LinkedIn capture and Lusha put a company in the band whose From (employees) is the highest at or below its headcount. With no From set, it arrives with no size.",
        noun,
      ),
      note: null,
    },
  } as const;

  return (
    <SettingsSection id={p.list} title={copy[p.list].title} description={copy[p.list].description} help={copy[p.list].help}>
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
  );
}
