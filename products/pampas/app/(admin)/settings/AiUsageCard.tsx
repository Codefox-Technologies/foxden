import type { AiMode } from "@codefox/shared/ai/mode.ts";
import { AI_OFF_WORDS } from "@/lib/ai/words";
import { SettingsGroup, SettingsRow, SuiteManagedRow } from "@/packages/brand/react/Frame";

/**
 * Where Pampas' AI is managed. Through Codefox Admin the model, the limits, the
 * spend, the prices and the record of what ran are all Admin's, so this group
 * only points there (a setting has one home). Pampas meters nothing of its own.
 */
export function AiUsageCard({
  mode,
  adminUsageUrl,
}: {
  mode: AiMode;
  adminUsageUrl?: string | null;
}) {
  return (
    <SettingsGroup title="AI usage">
      {mode === "off" ? (
        <SettingsRow label="AI is off" hint={AI_OFF_WORDS} />
      ) : (
        <SuiteManagedRow label="Model, limits and spend" value="Through Foxden Admin's gateway" href={adminUsageUrl} />
      )}
    </SettingsGroup>
  );
}
