import Link from "next/link";
import { getDb } from "@/lib/db/client";
import { spaceTemplateSettings } from "@/lib/templates/settings";
import { PageGlyphIcon } from "@/components/spaces/PageGlyph";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { SpaceSwitch } from "@/components/spaces/SpaceSwitch";
import { FOR_WHOM, OFFER_LABEL, offerSays } from "./words";

/**
 * A space's templates on its settings (design §7.2): the space's own set, each opening its page, and its
 * managers' switch for whether the organisation's set is offered here too (everyone else reads where it
 * stands). The page has decided its person reads the space. A mirrored space makes no pages here, so it
 * has nothing to say about templates.
 */
export async function SpaceTemplatesForm({ spaceId, organisationId, manage }: { spaceId: string; organisationId: string; manage: boolean }) {
  const space = await spaceTemplateSettings(getDb(), organisationId, spaceId);
  if (!space || space.mirrored) return null;
  const { own } = space;
  return (
    <SettingsCard id="space-templates" title="Templates" subtitle="What New page offers to start from here.">
      <div className="lib-stack lib-setting-body">
        {own.length ? (
          <ul className="lib-rows lib-rows-ruled" aria-label="This space's templates">
            {own.map((t) => (
              <li key={t.id} className="lib-row-item">
                <PageGlyphIcon glyph="doc" template={t.scope} />
                <Link href={`/p/${t.id}`} className="lib-row-title">{t.title}</Link>
                <span className="lib-row-meta">{FOR_WHOM[t.scope]}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="fx-hint">This space has no templates of its own yet. Anyone who can edit a page here can make it one, from the page&apos;s menu.</p>
        )}
        {manage ? (
          <SpaceSwitch setting="templates" spaceId={spaceId} on={space.offers} label={OFFER_LABEL} description="Off, New page here offers this space's own templates only." failed="Could not change which templates are offered." />
        ) : (
          <p>{offerSays(space.offers)}</p>
        )}
      </div>
    </SettingsCard>
  );
}
