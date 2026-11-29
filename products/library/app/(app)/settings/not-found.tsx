import Link from "next/link";
import { EmptyState } from "@/packages/brand/react/feedback";

/**
 * A Settings address that answers notFound(): a page for the people who manage Vulpes opened by someone who does not
 * (`requireAdminPageUser`), or a space type that is not there. One answer for both, so neither is told from the
 * other, in Settings' own words: the app's general answer speaks of pages moved, trashed or never shared, which is
 * not what happened here. The way on is Settings' first page, which lists everything this person has.
 */
export default function SettingsNotFound() {
  return (
    <div className="lib-page lib-not-found">
      <EmptyState
        bare
        moment="notFound"
        headingLevel={1}
        title="There is nothing for you at this address"
        hint="Some pages of Settings are for the people who manage Vulpes, and some addresses lead nowhere. Everything that is yours to change is on Settings' first page."
        action={
          <div className="lib-not-found-ways">
            <Link className="fx-btn fx-btn-primary" href="/settings">Go to Settings</Link>
            <Link className="fx-btn" href="/">Go home</Link>
          </div>
        }
      />
    </div>
  );
}
