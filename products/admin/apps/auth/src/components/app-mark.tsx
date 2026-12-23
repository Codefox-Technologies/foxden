import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { SuiteHead } from "@brand/react/SuiteHead";
import { productName } from "@/lib/workspace-products";

const BY_ID = new Map(SUITE_APPS.map((app) => [app.id, app]));

export function appDisplayName(appId: AppId): string {
  return BY_ID.get(appId)?.name ?? appId;
}

/** For messages that carry persisted app ids: keep those strings exact and put the display name in only here. */
export function appMessageForDisplay(message: string): string {
  return message
    .replace(/\brecall\.codefox\.ai\b/gi, "meet.codefox.ai")
    .replace(/\brecall\b/gi, "Arctic");
}

export function AppLabel({ appId, className = "" }: { appId: AppId; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <SuiteHead app={appId} tile size={20} />
      <span className="text-fg">{productName(appId)}</span>
    </span>
  );
}
