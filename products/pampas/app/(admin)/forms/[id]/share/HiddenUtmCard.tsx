import { Chip } from "@/packages/brand/react/controls";
import { SettingsRow } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";

/**
 * Documents the WORKING definition's hidden fields and UTM capture setting (§5: "shown in
 * Share beside hidden fields"). These rows document intent; enforcement uses the published
 * definition — matching how the rest of Share behaves. Both are edited in the builder.
 */
export function HiddenUtmCard({ hiddenFields, captureUtm }: { hiddenFields: string[]; captureUtm: boolean }) {
  return (
    <>
      <SettingsRow
        label="Hidden fields"
        hint="URL parameters captured silently with each response. Edit these in the builder's form panel."
      >
        {hiddenFields.length > 0 ? (
          <ul className="flex flex-wrap gap-2" aria-label="Hidden fields">
            {hiddenFields.map((key) => (
              <li key={key}><code className="fx-code">{key}</code></li>
            ))}
          </ul>
        ) : (
          <span className="fx-settings-hint">None declared</span>
        )}
      </SettingsRow>
      <SettingsRow label="UTM capture" hint="Campaign parameters, such as utm_source, kept with each response.">
        {captureUtm
          ? <Chip tone="success" icon={<Icon name="check" size={14} />}>On</Chip>
          : <Chip tone="quiet" icon={<Icon name="minus" size={14} />}>Off</Chip>}
      </SettingsRow>
    </>
  );
}
