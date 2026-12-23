import Link from "next/link";
import { SETTINGS_HOME } from "@/lib/settings/pages";
import { EmptyState } from "@/packages/brand/react/feedback";

/**
 * Shown to someone who may not manage Vulpes, so it does not speak of pages moved or trashed, as the app's
 * general answer does.
 */
export default function SettingsNotFound() {
  return (
    <div className="lib-page lib-not-found">
      <EmptyState
        bare
        moment="notFound"
        headingLevel={1}
        title="There is nothing for you at this address"
        hint="Some pages of Settings are for the people who manage Vulpes, and some addresses lead nowhere. Settings' menu lists everything that is yours to change."
        action={
          <div className="lib-not-found-ways">
            <Link className="fx-btn fx-btn-primary" href={SETTINGS_HOME}>Go to Settings</Link>
            <Link className="fx-btn" href="/">Go home</Link>
          </div>
        }
      />
    </div>
  );
}
