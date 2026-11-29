/**
 * A space's Brain section (B1): each part of the brain, and whether it runs here. Its managers switch a
 * part off (or back on) for this space; everyone else reads what holds. The organisation's switch comes first: a part
 * an admin switched off runs nowhere, whatever a space chose.
 */
import { BRAIN_CAPABILITIES, brainWords, CAPABILITIES, OFF_WORDS, orgSwitches, partTitle, spaceChoices, whyOff } from "@/lib/brain/settings";
import { getDb } from "@/lib/db/client";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { SpaceSwitch } from "@/components/spaces/SpaceSwitch";
import { StateChip } from "@/components/StateChip";
import { Chip } from "@/packages/brand/react/controls";
import { SettingsRow } from "@/packages/brand/react/Frame";

export async function SpaceBrain({ spaceId, organisationId, manage }: { spaceId: string; organisationId: string; manage: boolean }) {
  const db = getDb();
  const switches = await orgSwitches(db, organisationId);
  const choices = await spaceChoices(db, spaceId);
  const words = await brainWords(db, organisationId);
  const rows = await Promise.all(
    BRAIN_CAPABILITIES.map(async (capability) => {
      const off = await whyOff(db, organisationId, capability, spaceId);
      return { capability, on: choices[capability] ?? true, orgOn: switches[capability].on, off };
    }),
  );
  return (
    <SettingsCard id="space-brain" title="Brain" subtitle="Work Vulpes does here on its own. Everything it writes is marked as AI, and each run can be undone in one go." flush>
      <ul className="lib-switch-rows">
        {rows.map((r) => {
          const name = partTitle(r.capability, words);
          return (
            <li key={r.capability}>
              {manage && r.orgOn ? (
                <SpaceSwitch
                  setting="brain"
                  spaceId={spaceId}
                  capability={r.capability}
                  on={r.on}
                  label={name}
                  description={r.off && r.off !== "space-off" ? `${CAPABILITIES[r.capability].what(words)} ${OFF_WORDS[r.off]}` : CAPABILITIES[r.capability].what(words)}
                  failed={`Could not change ${name} here.`}
                />
              ) : (
                <SettingsRow label={name} hint={r.off ? OFF_WORDS[r.off] : "Runs here."}>
                  {r.off ? <Chip tone="quiet">Off</Chip> : <StateChip state="success">On</StateChip>}
                </SettingsRow>
              )}
            </li>
          );
        })}
      </ul>
    </SettingsCard>
  );
}
